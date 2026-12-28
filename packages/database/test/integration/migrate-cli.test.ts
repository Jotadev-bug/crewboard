import { afterEach, expect, it, vi } from 'vitest';
import { describeWithDatabase } from './database.js';

const SECRET = 's3cret';

describeWithDatabase('migrate-cli', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  /** Runs the command, which must fail, and returns everything it printed. */
  async function failingRun(databaseUrl: string): Promise<string> {
    const output: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void output.push(...args));
    }
    vi.stubEnv('DATABASE_URL', databaseUrl);
    vi.resetModules();
    await import('../../src/migrate-cli.js');
    expect(process.exitCode).toBe(1);
    return output.map(String).join('\n');
  }

  // pg does not reject these: part of the URL ends up as a database name or a socket path, which
  // the error message repeats.
  it.each([
    `crewboard:${SECRET}@localhost:5432/crewboard`,
    `localhost/${SECRET}`,
    `/${SECRET}`,
    `postgresql//crewboard:${SECRET}@localhost/crewboard`,
    `https://crewboard:${SECRET}@localhost/crewboard`,
  ])('rejects %s before connecting', async (url) => {
    expect(await failingRun(url)).toBe(
      'DATABASE_URL must start with postgresql:// or postgres://.',
    );
  });

  it('prints only the code when pg cannot parse the URL', async () => {
    // An unescaped # in the password.
    expect(await failingRun(`postgresql://crewboard:${SECRET}#1@localhost/crewboard`)).toBe(
      'Migration failed. Error code: ERR_INVALID_URL',
    );
  });

  it('prints only the code of a server error', async () => {
    const url = new URL(process.env['DATABASE_URL'] ?? '');
    url.pathname = `/${SECRET}`;
    // 3D000: invalid_catalog_name. On Windows the server's close can reset the connection before
    // the client reads that error, even though the server logs it.
    const codes = process.platform === 'win32' ? '3D000|ECONNRESET' : '3D000';
    expect(await failingRun(url.href)).toMatch(
      new RegExp(`^Migration failed\\. Error code: (${codes})$`),
    );
  });

  it('prints only the code of a connection error', async () => {
    expect(await failingRun(`postgresql://crewboard:${SECRET}@127.0.0.1:1/crewboard`)).toBe(
      'Migration failed. Error code: ECONNREFUSED',
    );
  });
});
