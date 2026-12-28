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

  it('does not pass ORCA_* variables on', async () => {
    vi.stubEnv('ORCA_ENVIRONMENT', 'someone-elses-orca');
    vi.stubEnv('ORCA_PAIRING_CODE', 'orca://pair?synthetic');
    vi.stubEnv('Orca_User_Data_Path', 'elsewhere');
    vi.stubEnv('CREWBOARD_TEST_KEPT', 'yes');
    const { stdout } = await node(
      'console.log(Object.keys(process.env).filter((name) => /^(orca_|crewboard_test)/i.test(name)).join())',
    );
    expect(stdout.trim()).toBe('CREWBOARD_TEST_KEPT');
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
