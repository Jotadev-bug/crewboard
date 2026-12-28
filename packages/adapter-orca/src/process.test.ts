import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from './process.js';

// Real processes, with Node standing in for the Orca executable.
const LIMITS = { timeoutMs: 20_000, maxOutputBytes: 1024 };
const node = (script: string, ...args: string[]) =>
  runCommand(process.execPath, ['-e', script, '--', ...args], LIMITS);

describe('runCommand', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('returns stdout and the exit code, also when it is not zero', async () => {
    const script =
      'process.stderr.write("private"); process.stdout.write("out"); process.exitCode = 3';
    expect(await node(script)).toEqual({ exitCode: 3, stdout: 'out' });
  });

  it('passes arguments literally, without a shell', async () => {
    const args = ['a b', '"quoted"', '$HOME', '%PATH%', '& echo injected', '; ls', '*'];
    const { stdout } = await node('console.log(JSON.stringify(process.argv.slice(1)))', ...args);
    expect(JSON.parse(stdout)).toEqual(args);
  });

  it('does not pass on variables that redirect Orca, alter its runtime or hold our secrets', async () => {
    const removed = [
      'ORCA_ENVIRONMENT',
      'Orca_Pairing_Code',
      'CREWBOARD_TOKEN',
      'DATABASE_URL',
      'ELECTRON_RUN_AS_NODE',
      'ELECTRON_ENABLE_LOGGING',
    ];
    for (const name of removed) vi.stubEnv(name, 'synthetic');
    vi.stubEnv('NODE_OPTIONS', '--no-warnings');
    vi.stubEnv('SYNTHETIC_KEPT', 'synthetic');
    const { stdout } = await node(
      `const pattern = /^(orca_|crewboard_|electron_|database_url$|node_options$|synthetic_)/i;
       console.log(Object.keys(process.env).filter((name) => pattern.test(name)).join())`,
    );
    expect(stdout.trim()).toBe('SYNTHETIC_KEPT');
  });

  it('does not leave the process waiting for input', async () => {
    const script = 'process.stdin.resume().on("end", () => console.log("closed"))';
    expect((await node(script)).stdout.trim()).toBe('closed');
  });

  it('kills a process that takes too long', async () => {
    const running = runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      ...LIMITS,
      timeoutMs: 200,
    });
    await expect(running).rejects.toMatchObject({ code: 'timeout', effect: 'none' });
  });

  it('does not wait for the children of a process that takes too long', async () => {
    // The grandchild keeps stdout open for 5 s and then ends by itself.
    const script = `
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
        stdio: 'inherit',
      });
      setInterval(() => {}, 1000)`;
    const started = performance.now();
    const running = runCommand(process.execPath, ['-e', script], { ...LIMITS, timeoutMs: 1_000 });
    await expect(running).rejects.toMatchObject({ code: 'timeout' });
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it.each(['stdout', 'stderr'])('stops a process that writes too much to %s', async (stream) => {
    const script = `setInterval(() => process.${stream}.write("x".repeat(1000)), 1)`;
    await expect(node(script)).rejects.toMatchObject({ code: 'unexpected_response' });
  });

  it('reports a missing executable', async () => {
    const missing = join(tmpdir(), 'crewboard-missing', 'orca.exe');
    await expect(runCommand(missing, [], LIMITS)).rejects.toMatchObject({ code: 'not_installed' });
  });

  it.skipIf(process.platform === 'win32')('reports a file it may not execute', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'crewboard-orca-'));
    try {
      const file = join(directory, 'orca');
      writeFileSync(file, '', { mode: 0o600 });
      await expect(runCommand(file, [], LIMITS)).rejects.toMatchObject({
        code: 'permission_denied',
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
