import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const SECRET = 'x'.repeat(40);

const local = {
  PUBLIC_BASE_URL: 'http://localhost:3000',
  AUTH_SECRET: SECRET,
  DATABASE_URL: 'postgresql://crewboard@localhost:5432/crewboard',
};
const published = {
  ...local,
  PUBLIC_BASE_URL: 'https://crewboard.example.test',
  TRUSTED_PROXIES: '10.0.0.5, 172.16.0.0/12,fd00::/16',
};

describe('loadConfig', () => {
  it('has safe defaults', () => {
    expect(loadConfig(local)).toEqual({
      publicOrigin: 'http://localhost:3000',
      authSecret: SECRET,
      databaseUrl: local.DATABASE_URL,
      registrationMode: 'invite_only',
      trustedProxies: [],
      deviceOfflineAfterSeconds: 45,
      eventRetentionDays: 30,
      githubHost: 'github.com',
      githubWebhookKey: null,
      host: '127.0.0.1',
      port: 3001,
      logLevel: 'info',
    });
  });

  it('accepts a published instance behind a proxy', () => {
    expect(loadConfig(published)).toMatchObject({
      publicOrigin: 'https://crewboard.example.test',
      trustedProxies: ['10.0.0.5', '172.16.0.0/12', 'fd00::/16'],
    });
  });

  it('accepts another GitHub, in any case', () => {
    expect(loadConfig({ ...local, GITHUB_HOST: 'Git.Example.test' }).githubHost).toBe(
      'git.example.test',
    );
  });

  it('enables the webhook only with a key', () => {
    const keyOf = (GITHUB_WEBHOOK_KEY: string) =>
      loadConfig({ ...local, GITHUB_WEBHOOK_KEY }).githubWebhookKey;
    expect(keyOf('')).toBeNull();
    expect(keyOf(SECRET)).toBe(SECRET);
  });

  it.each(['http://127.0.0.1:3000', 'http://[::1]:3000', 'https://localhost'])(
    'accepts %s without a proxy',
    (url) => {
      expect(loadConfig({ ...local, PUBLIC_BASE_URL: url }).publicOrigin).toBe(url);
    },
  );

  const rejected: [string, Record<string, string | undefined>][] = [
    ['BETTER_AUTH_SECRETS', { ...local, BETTER_AUTH_SECRETS: '1:x' }],
    ['BETTER_AUTH_ in lowercase', { ...local, better_auth_url: 'x' }],
    ['no PUBLIC_BASE_URL', { ...local, PUBLIC_BASE_URL: undefined }],
    ['http in public', { ...published, PUBLIC_BASE_URL: 'http://crewboard.example.test' }],
    [
      'a host that only starts like localhost',
      { ...local, PUBLIC_BASE_URL: 'http://localhost.example.test' },
    ],
    ['a path in PUBLIC_BASE_URL', { ...local, PUBLIC_BASE_URL: 'http://localhost:3000/app' }],
    ['credentials in PUBLIC_BASE_URL', { ...local, PUBLIC_BASE_URL: 'http://a:b@localhost:3000' }],
    ['another scheme', { ...local, PUBLIC_BASE_URL: 'ftp://localhost' }],
    ['no AUTH_SECRET', { ...local, AUTH_SECRET: undefined }],
    ['a short AUTH_SECRET', { ...local, AUTH_SECRET: 'x'.repeat(31) }],
    ['the example AUTH_SECRET', { ...local, AUTH_SECRET: 'replace-with-random-secret' }],
    ['the example, longer', { ...local, AUTH_SECRET: 'replace-with-random-secret'.repeat(2) }],
    ['no DATABASE_URL', { ...local, DATABASE_URL: undefined }],
    ['another database', { ...local, DATABASE_URL: 'mysql://localhost/x' }],
    ['another REGISTRATION_MODE', { ...local, REGISTRATION_MODE: 'closed' }],
    ['another LOG_LEVEL', { ...local, LOG_LEVEL: 'loud' }],
    ['another API_PORT', { ...local, API_PORT: '70000' }],
    ...['29', '3601', '45.5', 'soon'].map((value): [string, Record<string, string>] => [
      `DEVICE_OFFLINE_AFTER_SECONDS=${value}`,
      { ...local, DEVICE_OFFLINE_AFTER_SECONDS: value },
    ]),
    ...['0', '3651', '1.5', 'soon'].map((value): [string, Record<string, string>] => [
      `EVENT_RETENTION_DAYS=${value}`,
      { ...local, EVENT_RETENTION_DAYS: value },
    ]),
    ...['https://github.com', 'github.com/', 'git.example.test:8443', 'localhost', 'a b.c'].map(
      (value): [string, Record<string, string>] => [
        `GITHUB_HOST=${value}`,
        { ...local, GITHUB_HOST: value },
      ],
    ),
    ['a short GITHUB_WEBHOOK_KEY', { ...local, GITHUB_WEBHOOK_KEY: 'x'.repeat(31) }],
    ['no TRUSTED_PROXIES in public', { ...published, TRUSTED_PROXIES: '' }],
    ...[
      'true',
      '*',
      '0.0.0.0/0',
      '::/0',
      '10.0.0.1/0',
      '10.0.0.1/00',
      '10.0.0.0/33',
      'fd00::/129',
      '::ffff:0:0/96',
      '::ffff:10.0.0.1',
      'loopback',
      'proxy.example.test',
      '10.0.0.1,',
      '10.0.0.1/8/8',
      '0.0.0.0/1,128.0.0.0/1',
      '10.0.0.0/7',
      '::/1,8000::/1',
      '2000::/15',
      // It includes ::ffff:0:0/96, which is every IPv4 address.
      '::/16',
      '::1/80',
      '2',
    ].flatMap((value): [string, Record<string, string>][] => [
      [`TRUSTED_PROXIES=${value}`, { ...published, TRUSTED_PROXIES: value }],
      [`TRUSTED_PROXIES=${value} in localhost`, { ...local, TRUSTED_PROXIES: value }],
    ]),
  ];

  it.each(rejected)('refuses %s, also in development', (_name, env) => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      expect(() => loadConfig({ ...env, NODE_ENV })).toThrow(ConfigError);
    }
  });

  it('names the variables without repeating their values', () => {
    const env = { ...published, AUTH_SECRET: 'too-short', DATABASE_URL: 'mysql://me:pass@host/x' };
    expect(() => loadConfig(env)).toThrow(/AUTH_SECRET[^]*DATABASE_URL/);
    expect(() => loadConfig(env)).not.toThrow(/too-short|me:pass/);
  });
});
