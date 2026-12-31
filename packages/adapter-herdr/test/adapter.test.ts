import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { AdapterError, type LaunchInput } from '@crewboard/adapter-core';
import { adapterContractCases } from '@crewboard/adapter-core/contract-tests';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { HerdrAdapter, type HerdrAdapterOptions } from '../src/index.js';
import { runCommand } from '../src/process.js';
import { isInside, isRepositoryRoot, refusesEmbeddedRepositories } from '../src/worktree.js';
import { FakeHerdr, ok, recorded, refusal } from './fake-herdr.js';

// Herdr is a fake and Git is the real one, on temporary repositories.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const windows = process.platform === 'win32';
const HERDR = windows ? 'C:\\herdr\\herdr.exe' : '/opt/herdr';
const GIT = (process.env['PATH'] ?? '')
  .split(delimiter)
  .map((folder) => join(folder, windows ? 'git.exe' : 'git'))
  .find((file) => existsSync(file)) as string;

const NASTY = '!echo injected\n@C:/Users/dev/secret.txt\n/clear\n"; rm -rf . #';
const INPUT: LaunchInput = {
  runId: 'run-1',
  repositoryRef: 'demo',
  agentType: 'claude',
  taskTitle: '!whoami',
  taskInstructions: NASTY,
  operationId: 'operation-1',
};

let base: string;
let repository: string;
const git = (folder: string, ...args: string[]) =>
  execFileSync(
    GIT,
    ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'crewboard-herdr-')));
  onTestFinished(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  repository = join(base, 'repo');
  mkdirSync(repository);
  git(base, 'init', '-q', '-b', 'main', repository);
  writeFileSync(join(repository, 'README.md'), 'demo\n');
  git(repository, 'add', '.');
  git(repository, 'commit', '-qm', 'init');
});

function setUp(options: Partial<HerdrAdapterOptions> = {}, herdr = new FakeHerdr()) {
  const create = () =>
    new HerdrAdapter(
      {
        executable: HERDR,
        git: GIT,
        repositories: [{ localRef: 'demo', path: repository }],
        worktrees: join(base, 'worktrees'),
        registry: join(base, 'herdr.json'),
        ...options,
      },
      {
        run: (executable, args, timeoutMs) =>
          executable === HERDR ? herdr.run(args) : runCommand(executable, args, timeoutMs),
      },
    );
  return { herdr, adapter: create(), create };
}

const started = async (options?: Partial<HerdrAdapterOptions>) => {
  const context = setUp(options);
  const result = await context.adapter.launch(INPUT);
  if (result.outcome !== 'started') throw new Error(`not started: ${result.outcome}`);
  const agent = context.herdr.agents[0];
  if (!agent) throw new Error('no agent');
  return {
    ...context,
    agent,
    id: result.externalSessionId,
    worktree: context.herdr.panes.get(agent.paneId)?.cwd ?? '',
    list: async () => (await context.adapter.listSessions()).sessions,
  };
};

const failsWith = (code: string, effect: string) => (error: unknown) => {
  expect(error).toBeInstanceOf(AdapterError);
  expect(error).toMatchObject({ code, effect });
  return true;
};
const rejected = (running: Promise<unknown>) =>
  running.then(
    () => Promise.reject(new Error('it did not fail')),
    (error: unknown) => error,
  );

const unavailable = (answer: FakeHerdr['intercept']) => () => {
  const { herdr, adapter } = setUp();
  herdr.intercept = answer;
  return adapter;
};
const failing = (code: 'not_installed' | 'permission_denied') =>
  unavailable(() => Promise.reject(new AdapterError(code, 'none')));

describe('contract', () => {
  const launch = (prepare: (herdr: FakeHerdr) => void) => () => {
    const { herdr, adapter } = setUp();
    prepare(herdr);
    return { adapter, input: INPUT, launches: () => herdr.named('agent start').length };
  };
  const cases = adapterContractCases({
    ready: async () => (await started()).adapter,
    empty: () => setUp().adapter,
    partial: unavailable((args) =>
      args[1] === 'list' ? ok({ result: { agents: [{ odd: true }] } }) : null,
    ),
    unrecognizedState: async () => {
      const { adapter, agent } = await started();
      agent.status = 'dreaming';
      return adapter;
    },
    unavailable: {
      not_installed: failing('not_installed'),
      permission_denied: failing('permission_denied'),
      runtime_unreachable: unavailable((args) =>
        args[0] === 'status' ? ok(recorded.statusNotRunning) : refusal('server_not_running'),
      ),
      // Synthetic: nobody has captured it.
      incompatible_version: unavailable((args) => {
        if (args[0] !== 'status')
          return Promise.reject(new AdapterError('incompatible_version', 'none'));
        return ok({ server: { ...recorded.status.server, compatible: false } });
      }),
      unexpected_response: unavailable(() => ({ exitCode: 0, stdout: 'hello', stderr: '' })),
    },
    launch: {
      started: launch(() => undefined),
      unknown: launch((herdr) => {
        herdr.intercept = (args) =>
          args[1] === 'start' ? Promise.reject(new AdapterError('timeout', 'unknown')) : null;
      }),
    },
  });
  for (const { name, run } of cases) it(name, run);
});

describe('launch', () => {
  it('starts the agent in a worktree of its own, with fixed permissions', async () => {
    const { herdr, agent, id, worktree, list } = await started({ model: 'haiku' });
    expect(worktree).toBe(join(base, 'worktrees', id));
    expect(git(worktree, 'branch', '--show-current').trim()).toBe(`crewboard/${id}`);
    expect(agent.argv.slice(1, -2)).toEqual([
      ...['--model', 'haiku', '--permission-mode', 'acceptEdits', '--restricted'],
      ...['--setting-sources', '', '--strict-mcp-config', '--tools', 'Read,Write,Edit'],
      '--session-id',
    ]);
    expect(await list()).toMatchObject([
      { externalId: id, state: 'working', repositoryRef: 'demo', branch: `crewboard/${id}` },
    ]);
    expect(herdr.named('agent send-keys')).toEqual([]);
  });

  it('leaves the text in a file that is not committed, and never in an argument', async () => {
    const { herdr, adapter, id, worktree } = await started();
    await adapter.sendMessage({ externalSessionId: id, message: NASTY, operationId: 'm-1' });
    const everything = JSON.stringify(herdr.calls);
    for (const text of ['whoami', 'injected', 'secret', '/clear', 'rm -rf', '@']) {
      expect(everything).not.toContain(text);
    }
    expect(readFileSync(join(base, 'herdr.json'), 'utf8')).not.toContain('injected');

    const sentences = [
      herdr.agents[0]?.argv.at(-1) ?? '',
      herdr.named('agent prompt')[0]?.at(-1) ?? '',
    ];
    const texts = sentences.map((sentence) => {
      const file =
        /^Read the file (\.crewboard-[0-9a-f]{16}\/message\.md) and do what it says\. /.exec(
          sentence,
        )?.[1];
      return readFileSync(join(worktree, file ?? 'missing'), 'utf8');
    });
    expect(texts).toEqual([`# !whoami\n\n${NASTY}\n`, NASTY]);
    git(worktree, 'add', '-A');
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it('does not run the hooks of the repository', async () => {
    const proof = join(base, 'hook-ran').replaceAll('\\', '/');
    const hook = `#!/bin/sh\necho ran > "${proof}"\n`;
    mkdirSync(join(repository, 'hooks'));
    for (const folder of ['hooks', join('.git', 'hooks')]) {
      mkdirSync(join(repository, folder), { recursive: true });
      writeFileSync(join(repository, folder, 'post-checkout'), hook);
      chmodSync(join(repository, folder, 'post-checkout'), 0o755);
    }
    git(repository, 'add', '.');
    git(repository, 'commit', '-qm', 'hooks');
    git(repository, 'worktree', 'add', '-q', join(base, 'control'), '-b', 'control');
    expect(existsSync(proof)).toBe(true);
    rmSync(proof);
    git(repository, 'config', 'core.hooksPath', 'hooks');
    await started();
    expect(existsSync(proof)).toBe(false);
  });

  it('does not repeat a launch, not even after a restart', async () => {
    const { herdr, create, id } = await started();
    expect(await create().launch(INPUT)).toMatchObject({
      outcome: 'started',
      externalSessionId: id,
    });
    expect(herdr.named('agent start')).toHaveLength(1);

    const other = setUp({ registry: join(base, 'other.json') });
    other.herdr.intercept = (args) => (args[1] === 'start' ? refusal('timeout') : null);
    const input = { ...INPUT, operationId: 'operation-2' };
    expect(await other.adapter.launch(input)).toEqual({ outcome: 'unknown' });
    expect(await other.create().launch(input)).toEqual({ outcome: 'unknown' });
    expect(other.herdr.named('agent start')).toHaveLength(1);
  });

  it('leaves an agent that asks for something waiting for the owner', async () => {
    const herdr = new FakeHerdr();
    herdr.startsAs = 'blocked';
    const { adapter } = setUp({}, herdr);
    const result = await adapter.launch(INPUT);
    expect(result.outcome).toBe('started');
    const { sessions } = await adapter.listSessions();
    expect(sessions.map(({ state }) => state)).toEqual(['waiting_input']);
    const [session] = sessions;
    const message = {
      externalSessionId: session?.externalId ?? '',
      message: 'x',
      operationId: 'm',
    };
    failsWith('operation_failed', 'none')(await rejected(adapter.sendMessage(message)));
    expect(herdr.named('agent prompt')).toEqual([]);
    expect(herdr.named('agent send-keys')).toEqual([]);
  });

  it('closes its pane if the agent does not have the permissions that were asked for', async () => {
    const { herdr, adapter } = setUp();
    herdr.intercept = (args) => {
      if (args[1] === 'process-info') {
        const argv = ['claude.exe', '--dangerously-skip-permissions'];
        return ok({ result: { process_info: { foreground_processes: [{ argv }] } } });
      }
      return null;
    };
    failsWith('permission_denied', 'unknown')(await rejected(adapter.launch(INPUT)));
    expect(herdr.agents).toEqual([]);
  });

  it('needs the root of a repository, because a worktree has all of it', async () => {
    const subfolder = join(repository, 'packages');
    mkdirSync(subfolder);
    expect(await isRepositoryRoot(GIT, repository)).toBe(true);
    for (const path of [subfolder, join(repository, '.git'), base]) {
      expect(await isRepositoryRoot(GIT, path)).toBe(false);
      const { adapter, herdr } = setUp({ repositories: [{ localRef: 'demo', path }] });
      failsWith('operation_failed', 'none')(await rejected(adapter.launch(INPUT)));
      expect(herdr.named('workspace create')).toEqual([]);
    }
    expect(git(repository, 'branch', '--list', 'crewboard/*')).toBe('');
  });

  it('does not open a terminal where a file could be taken for Claude', async () => {
    writeFileSync(join(repository, 'CLAUDE.md'), '');
    git(repository, 'add', '.');
    git(repository, 'commit', '-qm', 'docs');
    await started();
    writeFileSync(join(repository, 'claude.EXE'), '');
    git(repository, 'add', '.');
    git(repository, 'commit', '-qm', 'program');
    const { adapter, herdr } = setUp();
    const input = { ...INPUT, operationId: 'operation-2' };
    failsWith('operation_failed', 'none')(await rejected(adapter.launch(input)));
    expect(herdr.named('workspace create')).toEqual([]);
  });

  it('closes its pane if the program is one of the worktree', async () => {
    const { adapter, herdr } = setUp();
    herdr.intercept = (args) => {
      const [agent] = herdr.agents;
      if (args[1] === 'process-info' && agent) {
        agent.argv[0] = join(herdr.panes.get(agent.paneId)?.cwd ?? '', 'bin', 'claude.exe');
      }
      return null;
    };
    failsWith('permission_denied', 'unknown')(await rejected(adapter.launch(INPUT)));
    expect(herdr.agents).toEqual([]);
    expect(isInside(base, './claude')).toBe(true);
    expect(isInside(base, 'claude')).toBe(false);
    expect(isInside(base, process.execPath)).toBe(false);
  });

  it('has a limit of open agents, at work or not', async () => {
    const { adapter, agent, id } = await started({ maxOpen: 1 });
    const again = (operationId: string) => adapter.launch({ ...INPUT, operationId });
    agent.status = 'done';
    // Herdr restored it: it cannot be used, but it is there.
    agent.terminalId = 'term_new';
    failsWith('operation_failed', 'none')(await rejected(again('operation-2')));
    agent.terminalId = `term_${agent.paneId}`;
    await adapter.cancel({ externalSessionId: id, operationId: 'o' });
    expect((await again('operation-3')).outcome).toBe('started');
  });

  it('fails without effect if the agent was certainly not started', async () => {
    const attempt = async (input: Partial<LaunchInput>, intercept: FakeHerdr['intercept']) => {
      const { herdr, adapter } = setUp();
      herdr.intercept = intercept;
      const error = await rejected(adapter.launch({ ...INPUT, ...input }));
      expect(herdr.agents).toEqual([]);
      return error;
    };
    failsWith('unsupported', 'none')(await attempt({ agentType: 'codex' }, () => null));
    failsWith('operation_failed', 'none')(await attempt({ repositoryRef: 'other' }, () => null));
    failsWith(
      'runtime_unreachable',
      'none',
    )(
      await attempt({ operationId: 'a' }, (args) =>
        args[0] === 'workspace' ? refusal('server_not_running') : null,
      ),
    );
    failsWith(
      'operation_failed',
      'none',
    )(
      await attempt({ operationId: 'b' }, (args) =>
        args[1] === 'start' ? refusal('agent_name_taken') : null,
      ),
    );
    rmSync(join(repository, '.git', 'HEAD'));
    failsWith('operation_failed', 'none')(await attempt({ operationId: 'c' }, () => null));
  });
});

describe('reviewing with Git what an agent wrote', () => {
  /** Git runs `fsmonitor` when it reads the state of a folder that looks like a repository. */
  const plant = (worktree: string) => {
    const proof = join(base, 'planted-ran').replaceAll('\\', '/');
    const planted = join(worktree, 'docs');
    for (const folder of ['objects', 'refs']) mkdirSync(join(planted, folder), { recursive: true });
    writeFileSync(join(planted, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(
      join(planted, 'config'),
      `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "echo ran > '${proof}'; false"\n`,
    );
    return { planted, ran: () => existsSync(proof) };
  };

  it('is only safe inside its folders with safe.bareRepository', async () => {
    const { worktree } = await started();
    const { planted, ran } = plant(worktree);
    git(worktree, 'status');
    expect(() => git(planted, '-c', 'safe.bareRepository=explicit', 'status')).toThrow();
    expect(ran()).toBe(false);
    // If this stops being true, Git fixed it and the warning is not needed.
    git(planted, '-c', 'safe.bareRepository=all', 'status');
    expect(ran()).toBe(true);
  });

  it('knows whether it is set', async () => {
    const answers = (stdout: string) =>
      refusesEmbeddedRepositories(GIT, async () => ({ exitCode: 0, stdout, stderr: '' }));
    expect(await answers('explicit\n')).toBe(true);
    expect(await answers('all\n')).toBe(false);
    expect(await answers('')).toBe(false);
  });

  it('does not show what is ignored, unless it is asked for', async () => {
    writeFileSync(join(repository, '.gitignore'), 'dist/\n');
    git(repository, 'add', '.');
    git(repository, 'commit', '-qm', 'ignore');
    const { worktree } = await started();
    mkdirSync(join(worktree, 'dist'));
    writeFileSync(join(worktree, 'dist', 'index.js'), '');
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    const all = git(worktree, 'status', '--porcelain', '--ignored');
    expect(all).toContain('!! dist/');
    expect(all).toContain('!! .crewboard-');
  });
});

describe('the agents of others', () => {
  it('are not listed or touched', async () => {
    const { herdr, adapter } = setUp();
    herdr.panes.set('w9:p1', { cwd: repository });
    const theirs = {
      name: 'mine',
      status: 'working',
      paneId: 'w9:p1',
      terminalId: 'term_9',
      argv: ['claude.exe'],
    };
    herdr.agents.push(theirs);
    expect(await adapter.listSessions()).toMatchObject({ sessions: [], omissions: [] });
    const target = { externalSessionId: 'mine', operationId: 'o' };
    const none = failsWith('session_not_found', 'none');
    none(await rejected(adapter.cancel(target)));
    none(await rejected(adapter.sendMessage({ ...target, message: 'x' })));
    expect(herdr.agents).toEqual([theirs]);
  });

  it.each([
    ['another terminal', { terminalId: 'term_new' }],
    ['another pane', { paneId: 'w9:p9' }],
    ['other arguments', { argv: ['claude.exe', '--resume', 'x'] }],
  ])('include one with our name in %s', async (_name, change) => {
    const { herdr, adapter, agent, id } = await started();
    Object.assign(agent, change);
    const target = { externalSessionId: id, operationId: 'o' };
    const none = failsWith('session_not_found', 'none');
    none(await rejected(adapter.cancel(target)));
    none(await rejected(adapter.sendMessage({ ...target, message: 'x' })));
    expect(herdr.named('pane close')).toEqual([]);
    expect(herdr.named('agent prompt')).toEqual([]);
  });

  it('include ours when the owner stops publishing the repository', async () => {
    const { id, herdr } = await started();
    const { adapter } = setUp({ repositories: [] }, herdr);
    expect((await adapter.listSessions()).sessions).toEqual([]);
    const target = { externalSessionId: id, operationId: 'o' };
    failsWith('session_not_found', 'none')(await rejected(adapter.cancel(target)));
  });
});

describe('sendMessage', () => {
  it('does not write to an agent whose state is not known', async () => {
    const { adapter, agent, id, herdr } = await started();
    agent.status = 'unknown';
    const target = { externalSessionId: id, message: 'x', operationId: 'o' };
    failsWith('operation_failed', 'none')(await rejected(adapter.sendMessage(target)));
    expect(herdr.named('agent prompt')).toEqual([]);
  });

  it('is uncertain if Herdr does not confirm it, and it is not sent again', async () => {
    const { adapter, id, herdr } = await started();
    herdr.intercept = (args) => (args[1] === 'prompt' ? refusal('internal') : null);
    const target = { externalSessionId: id, message: 'x', operationId: 'o' };
    expect(await adapter.sendMessage(target)).toEqual({ outcome: 'unknown' });
    expect(herdr.named('agent prompt')).toHaveLength(1);
  });

  it('is not done if a dialog appears meanwhile', async () => {
    const { adapter, id, herdr } = await started();
    herdr.intercept = (args) => (args[1] === 'prompt' ? refusal('agent_blocked') : null);
    const target = { externalSessionId: id, message: 'x', operationId: 'o' };
    failsWith('operation_failed', 'none')(await rejected(adapter.sendMessage(target)));
  });
});

describe('cancel', () => {
  it('closes only its pane, keeps the work and lists the agent as cancelled', async () => {
    const { adapter, id, herdr, worktree, list } = await started();
    herdr.panes.set('w9:p1', { cwd: repository });
    const target = { externalSessionId: id, operationId: 'o' };
    expect(await adapter.cancel(target)).toEqual({ outcome: 'accepted' });
    expect([...herdr.panes.keys()]).toEqual(['w9:p1']);
    expect(readdirSync(worktree)).toContain('README.md');
    expect(await list()).toMatchObject([{ state: 'done', lastTurnOutcome: 'cancelled' }]);
    expect(await adapter.cancel(target)).toEqual({ outcome: 'accepted' });
    expect(herdr.named('pane close')).toHaveLength(1);
  });

  it('is uncertain while the pane is still there', async () => {
    const { adapter, id, herdr, list } = await started();
    herdr.intercept = (args) =>
      args[1] === 'close' ? Promise.reject(new AdapterError('timeout', 'unknown')) : null;
    const target = { externalSessionId: id, operationId: 'o' };
    expect(await adapter.cancel(target)).toEqual({ outcome: 'unknown' });
    expect(await list()).toMatchObject([{ state: 'working' }]);
  });
});

describe('reading', () => {
  it('does not take an agent that is not listed for one that ended', async () => {
    const { herdr, list } = await started();
    herdr.agents.length = 0;
    expect(await list()).toEqual([]);
  });

  it('fails if what it launched cannot be read, instead of listing nothing', async () => {
    const { adapter } = await started();
    writeFileSync(join(base, 'herdr.json'), '{');
    failsWith('operation_failed', 'none')(await rejected(adapter.listSessions()));
  });

  it('says which versions have been tested', async () => {
    const versionTested = async (platform: NodeJS.Platform, version: string) => {
      const run = async () => ok({ server: { ...recorded.status.server, version } });
      const executable = platform === 'win32' ? 'C:\\herdr\\herdr.exe' : '/opt/herdr';
      const probe = await new HerdrAdapter(
        { executable, git: executable, repositories: [], worktrees: base, registry: base },
        { platform, run },
      ).probe();
      return probe.available && probe.versionTested;
    };
    expect(await versionTested('win32', '0.9.5')).toBe(true);
    expect(await versionTested('win32', '0.9.6')).toBe(false);
    expect(await versionTested('linux', '0.9.5')).toBe(false);
  });

  it.each(['herdr.exe', 'C:herdr.exe', '\\\\server\\share\\herdr.exe', 'C:\\herdr\\herdr.cmd'])(
    'refuses %s as an executable on Windows',
    (executable) => {
      const options = { executable, git: 'C:\\git.exe', repositories: [] };
      expect(
        () => new HerdrAdapter({ ...options, worktrees: '', registry: '' }, { platform: 'win32' }),
      ).toThrow('absolute path');
    },
  );
});

describe('runCommand', () => {
  const node = (script: string, timeoutMs = 20_000) =>
    runCommand(process.execPath, ['-e', script], timeoutMs);

  it('does not pass on variables that point somewhere else or hold our secrets', async () => {
    const removed = ['HERDR_SOCKET_PATH', 'GIT_DIR', 'CREWBOARD_HOME', 'DATABASE_URL'];
    for (const name of removed) vi.stubEnv(name, 'synthetic');
    onTestFinished(() => void vi.unstubAllEnvs());
    const { stdout } = await node('console.log(Object.keys(process.env).join())');
    for (const name of removed) expect(stdout.toUpperCase().split(',')).not.toContain(name);
  });

  it('is uncertain after a timeout, and certain if nothing started', async () => {
    failsWith('timeout', 'unknown')(await rejected(node('setInterval(() => {}, 1000)', 300)));
    const missing = join(base, 'missing.exe');
    failsWith('not_installed', 'none')(await rejected(runCommand(missing, [], 1_000)));
  });
});
