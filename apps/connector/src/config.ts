import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { isRepositoryRoot, refusesEmbeddedRepositories } from '@crewboard/adapter-herdr';
import {
  AgentTypeSchema,
  CommandKindListSchema,
  LIMITS,
  LocalRefSchema,
  type CommandKind,
} from '@crewboard/protocol';
import { z } from 'zod';
import type { Context } from './context.js';
import { connectorFolder } from './credentials.js';
import { ConnectorError, systemCode } from './errors.js';
import { preparePrivateFolder } from './private-folder.js';

/** Which orders a repository accepts, and only with `start --control` (ADR-006). No wildcards. */
const ControlSchema = z
  .strictObject({
    allowed: CommandKindListSchema,
    /** Empty if and only if launching is not allowed. */
    agentTypes: z.array(AgentTypeSchema).max(LIMITS.agentTypesPerRepository).default([]),
  })
  .refine(({ allowed, agentTypes }) => allowed.includes('launch_agent') === agentTypes.length > 0);

/** An alias, such as `haiku`, or a full name. It becomes an argument: it cannot look like an option. */
const ModelSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/);

const MaxOpenSchema = z.int().min(1).max(50);

const MaxActiveAgentsSchema = z.int().min(1).max(20);

/**
 * What the owner of the machine lets out of it. Only they write it: nothing that comes from the
 * server changes it. Strict, so that a misspelled rule is an error and not a rule that is ignored.
 */
const ConfigSchema = z.strictObject({
  version: z.literal(1),
  orca: z.strictObject({ executable: z.string().min(1).max(4_096) }).optional(),
  /** Launches agents (ADR-013). `git` is where it was found when this was set. */
  herdr: z
    .strictObject({
      executable: z.string().min(1).max(4_096),
      git: z.string().min(1).max(4_096),
      model: ModelSchema.optional(),
      /** Agents of Herdr that can be open at once, at work or not. */
      maxOpen: MaxOpenSchema.optional(),
    })
    .optional(),
  /** No agent is launched while there are this many at work. One, if it is not set. */
  maxActiveAgents: MaxActiveAgentsSchema.optional(),
  /** Only the sessions of these are published, under `localRef`. The path never leaves. */
  repositories: z
    .array(
      z.strictObject({
        localRef: LocalRefSchema,
        path: z.string().min(1).max(4_096),
        control: ControlSchema.optional(),
      }),
    )
    .max(200)
    .refine((list) => new Set(list.map((r) => r.localRef)).size === list.length)
    .refine((list) => list.filter((r) => r.control).length <= LIMITS.controlledRepositoriesPerHost),
});

export type Config = z.infer<typeof ConfigSchema>;

export const configFile = (folder: string): string => join(folder, 'config.json');

/** Without a file, nothing is published. */
export async function readConfig(folder: string): Promise<Config> {
  const file = configFile(folder);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const code = systemCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { version: 1, repositories: [] };
    throw new ConnectorError(`Could not read ${file} (${code}).`);
  }
  try {
    return ConfigSchema.parse(JSON.parse(text));
  } catch {
    throw new ConnectorError(`${file} is not valid. Fix it, or delete it to publish nothing.`);
  }
}

async function writeConfig(folder: string, config: Config): Promise<void> {
  const temporary = `${configFile(folder)}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, configFile(folder));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new ConnectorError(`Could not save the configuration (${systemCode(error)}).`);
  }
}

async function change(context: Context, update: (config: Config) => Config): Promise<void> {
  const folder = connectorFolder(context.env);
  const parsed = ConfigSchema.safeParse(update(await readConfig(folder)));
  if (!parsed.success) {
    throw new ConnectorError(
      'The name must have only letters, digits, dots, hyphens and underscores.',
    );
  }
  // The adapters have rules of their own, such as not repeating a path.
  context.createAdapters(parsed.data, folder);
  await preparePrivateFolder(folder);
  await writeConfig(folder, parsed.data);
  context.out('Saved. If "crewboard start" is running, restart it.');
}

async function requireKind(path: string, kind: 'file' | 'folder'): Promise<string> {
  const absolute = resolve(path);
  const found = await stat(absolute).catch(() => null);
  if (!(kind === 'file' ? found?.isFile() : found?.isDirectory())) {
    throw new ConnectorError(`There is no ${kind} at ${absolute}.`);
  }
  return absolute;
}

export async function listRepositories({ env, out }: Context): Promise<void> {
  const { orca, herdr, repositories } = await readConfig(connectorFolder(env));
  out(orca ? `Orca: ${orca.executable}` : 'Orca: not configured. Set it with "crewboard orca".');
  if (herdr)
    out(`Herdr: ${herdr.executable}${herdr.model ? `, with the model ${herdr.model}` : ''}`);
  if (repositories.length === 0) out('No repositories: nothing about your agents is published.');
  for (const { localRef, path, control } of repositories) {
    out(`${localRef}  ${path}`);
    if (control) out(`  with "start --control" accepts: ${describeControl(control)}`);
  }
}

export async function addRepository(
  context: Context,
  { path, localRef }: { path: string; localRef: string },
): Promise<void> {
  const absolute = await requireKind(path, 'folder');
  await change(context, (config) => {
    if (config.repositories.some((repository) => repository.localRef === localRef)) {
      throw new ConnectorError('There is already a repository with that name.');
    }
    return { ...config, repositories: [...config.repositories, { localRef, path: absolute }] };
  });
  context.out(
    'Your organization will see its agents: the name you gave it, the state, the type of agent and the branch.',
  );
}

export async function removeRepository(context: Context, localRef: string): Promise<void> {
  await change(context, (config) => {
    const repositories = config.repositories.filter((r) => r.localRef !== localRef);
    if (repositories.length === config.repositories.length) {
      throw new ConnectorError('There is no repository with that name.');
    }
    return { ...config, repositories };
  });
}

/** `off` stops using Orca. */
export async function setOrca(context: Context, executable: string): Promise<void> {
  const orca = executable === 'off' ? null : { executable: await requireKind(executable, 'file') };
  await change(context, (config) => {
    const next = { ...config };
    delete next.orca;
    return { ...next, ...(orca && { orca }) };
  });
}

/** Full path of the first `git` of PATH. Only full paths count: the others depend on the folder. */
async function findGit(env: NodeJS.ProcessEnv): Promise<string> {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const folder of (env['PATH'] ?? env['Path'] ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const file = join(folder, name);
    if ((await stat(file).catch(() => null))?.isFile()) return file;
  }
  throw new ConnectorError('Git was not found in PATH. Agents need it for their own folder.');
}

/** `off` stops using Herdr. The agents that it launched go on. */
export async function setHerdr(
  context: Context,
  executable: string,
  { model, maxOpen: openText }: { model?: string | undefined; maxOpen?: string | undefined } = {},
): Promise<void> {
  const maxOpen =
    openText === undefined ? undefined : /^\d+$/.test(openText) ? Number(openText) : 0;
  if (maxOpen !== undefined && !MaxOpenSchema.safeParse(maxOpen).success) {
    throw new ConnectorError('--max-open must be a number from 1 to 50.');
  }
  if (model !== undefined && !ModelSchema.safeParse(model).success) {
    throw new ConnectorError('--model takes the name of a model, such as "haiku".');
  }
  const herdr =
    executable === 'off'
      ? null
      : {
          executable: await requireKind(executable, 'file'),
          git: await findGit(context.env),
          ...(model !== undefined && { model }),
          ...(maxOpen !== undefined && { maxOpen }),
        };
  await change(context, (config) => {
    const next = { ...config };
    delete next.herdr;
    return { ...next, ...(herdr && { herdr }) };
  });
  if (!herdr) return;
  context.out(`Git: ${herdr.git}`);
  context.out(
    'Agents start only with "crewboard start --control", where you allow it. They can read and edit files in a folder of their own, and nothing else.',
  );
  if (!(await refusesEmbeddedRepositories(herdr.git))) {
    context.err(
      'Warning: an agent can write files that make Git run a command when you use it in their folder. ' +
        'Prevent it with "git config --global safe.bareRepository explicit".',
    );
  }
  await warnAboutSubfolders(context);
}

/** Herdr refuses to launch in these. */
async function warnAboutSubfolders({ env, err }: Context): Promise<void> {
  const { herdr, repositories } = await readConfig(connectorFolder(env));
  if (!herdr) return;
  for (const { localRef, path, control } of repositories) {
    if (!control?.allowed.includes('launch_agent')) continue;
    if (await isRepositoryRoot(herdr.git, path)) continue;
    err(
      `Warning: "${localRef}" is not the root of a Git repository. Herdr will launch no agents in it, because they would get the whole repository.`,
    );
  }
}

export const describeControl = ({ allowed, agentTypes }: z.infer<typeof ControlSchema>): string =>
  allowed
    .map((kind) => (kind === 'launch_agent' ? `${kind} (${agentTypes.join(', ')})` : kind))
    .join(', ');

/** Replaces what the repository accepts. Null stops accepting orders in it. */
export async function setControl(
  context: Context,
  localRef: string,
  requested: { allowed: string[]; agentTypes: string[] } | null,
): Promise<void> {
  const parsed = requested && ControlSchema.safeParse(requested);
  if (parsed && !parsed.success) {
    throw new ConnectorError(
      '--allow takes one or more of launch_agent, send_message and cancel_agent, separated by commas. ' +
        'launch_agent also needs --agents, such as "--agents claude", and the others do not take it.',
    );
  }
  const control = parsed?.data;
  await change(context, (config) => {
    const found = config.repositories.find((repository) => repository.localRef === localRef);
    if (!found) throw new ConnectorError('There is no repository with that name.');
    const others = config.repositories.filter(({ control }) => control).length;
    if (control && !found.control && others >= LIMITS.controlledRepositoriesPerHost) {
      throw new ConnectorError(
        `At most ${LIMITS.controlledRepositoriesPerHost} repositories can accept orders.`,
      );
    }
    return {
      ...config,
      repositories: config.repositories.map((repository) =>
        repository.localRef === localRef
          ? { localRef, path: repository.path, ...(control && { control }) }
          : repository,
      ),
    };
  });
  if (!control) {
    context.out(
      `"${localRef}" will accept no orders, from the next one on. Agents that are running are not stopped.`,
    );
    return;
  }
  const can: Record<CommandKind, string> = {
    launch_agent: `start agents (${control.agentTypes.join(', ')}) with any instructions`,
    send_message: 'write to the agents that this connector started',
    cancel_agent: 'cancel the agents that this connector started',
  };
  context.out(`With "crewboard start --control", others will be able to do this in "${localRef}":`);
  for (const kind of control.allowed) context.out(`  - ${can[kind]}`);
  context.out(
    'Who: you and the people you choose in the web. Also anyone who gets hold of your account or of the server.',
  );
  context.out(
    'An agent runs as your user. Its folder does not isolate it from the rest of this machine.',
  );
  await warnAboutSubfolders(context);
}

export async function setMaxAgents(context: Context, text: string): Promise<void> {
  const parsed = MaxActiveAgentsSchema.safeParse(/^\d+$/.test(text) ? Number(text) : null);
  if (!parsed.success) throw new ConnectorError('--max-agents must be a number from 1 to 20.');
  await change(context, (config) => ({ ...config, maxActiveAgents: parsed.data }));
}
