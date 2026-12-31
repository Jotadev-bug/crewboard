import { BlockList, isIP } from 'node:net';

export type RegistrationMode = 'invite_only' | 'open';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Config {
  /** Origin of PUBLIC_BASE_URL, without a trailing slash. */
  publicOrigin: string;
  authSecret: string;
  databaseUrl: string;
  registrationMode: RegistrationMode;
  /** IPs or CIDR ranges whose X-Forwarded-For is believed. */
  trustedProxies: string[];
  /** Without a heartbeat for this long, a host is offline. */
  deviceOfflineAfterSeconds: number;
  /** Older events are deleted. */
  eventRetentionDays: number;
  /** The only host whose repositories can be registered. */
  githubHost: string;
  /** The secret of each webhook comes from it. Null: there are no webhooks. */
  githubWebhookKey: string | null;
  host: string;
  port: number;
  logLevel: LogLevel;
}

/** Its message names variables and never repeats their values, so it can be shown and logged. */
export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  }
}

const EXAMPLE_SECRET = 'replace-with-random-secret';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function parseOrigin(value: string | undefined): URL | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const isOrigin = url.href === `${url.origin}/`;
  return isOrigin && ['http:', 'https:'].includes(url.protocol) ? url : undefined;
}

/** Whole /8 (IPv4) and /16 (IPv6) at most. Two halves of the Internet would add up to all of it. */
const MIN_PREFIX = { 4: 8, 6: 16 };

/** ::ffff:0:0/96 is every IPv4 address, so a range of IPv6 must not include it. */
function includesIPv4(address: string, prefix: number): boolean {
  const range = new BlockList();
  range.addSubnet(address, prefix, 'ipv6');
  return range.check('::ffff:0:0', 'ipv6');
}

/** False for anything that would trust every client, not only a proxy. */
function isProxyRange(entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0 || address.includes('%')) return false;
  // A proxy seen that way matches its plain IPv4 form.
  if (version === 6 && new URL(`http://[${address}]`).hostname.startsWith('[::ffff:')) return false;
  if (prefix === undefined) return true;
  if (!/^[1-9]\d{0,2}$/.test(prefix)) return false;
  const bits = Number(prefix);
  if (version === 4) return bits >= MIN_PREFIX[4] && bits <= 32;
  return bits >= MIN_PREFIX[6] && bits <= 128 && !includesIPv4(address, bits);
}

/**
 * The checks do not depend on NODE_ENV: a deployment that forgets it must not become less strict
 * (ADR-002, points 1, 2 and 4).
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];

  if (Object.keys(env).some((name) => /^BETTER_AUTH_/i.test(name))) {
    problems.push('Remove every BETTER_AUTH_* variable: the library would read them on its own.');
  }

  const url = parseOrigin(env['PUBLIC_BASE_URL']);
  const isLocal = url !== undefined && LOCAL_HOSTS.includes(url.hostname);
  if (!url) {
    problems.push('PUBLIC_BASE_URL must be an http(s) origin without path, such as https://host.');
  } else if (url.protocol !== 'https:' && !isLocal) {
    problems.push('PUBLIC_BASE_URL must use https unless it is localhost.');
  }

  const authSecret = env['AUTH_SECRET'] ?? '';
  if (authSecret.length < 32 || authSecret.includes(EXAMPLE_SECRET)) {
    problems.push('AUTH_SECRET must be a random value of at least 32 characters.');
  }

  const databaseUrl = env['DATABASE_URL'] ?? '';
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    problems.push('DATABASE_URL must start with postgresql:// or postgres://.');
  }

  const registrationMode = env['REGISTRATION_MODE'] || 'invite_only';
  if (registrationMode !== 'invite_only' && registrationMode !== 'open') {
    problems.push('REGISTRATION_MODE must be invite_only or open.');
  }

  const proxies = env['TRUSTED_PROXIES']?.trim() ?? '';
  const trustedProxies = proxies === '' ? [] : proxies.split(',').map((entry) => entry.trim());
  if (!trustedProxies.every(isProxyRange)) {
    problems.push(
      'TRUSTED_PROXIES must be a comma-separated list of IPs or CIDR ranges, /8 or smaller (/16 in IPv6).',
    );
  } else if (trustedProxies.length === 0 && !isLocal) {
    problems.push('TRUSTED_PROXIES is required unless PUBLIC_BASE_URL is localhost.');
  }

  const port = Number(env['API_PORT'] || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    problems.push('API_PORT must be a port number.');
  }

  const deviceOfflineAfterSeconds = Number(env['DEVICE_OFFLINE_AFTER_SECONDS'] || 45);
  if (
    !Number.isInteger(deviceOfflineAfterSeconds) ||
    deviceOfflineAfterSeconds < 30 ||
    deviceOfflineAfterSeconds > 3600
  ) {
    problems.push('DEVICE_OFFLINE_AFTER_SECONDS must be a whole number from 30 to 3600.');
  }

  const eventRetentionDays = Number(env['EVENT_RETENTION_DAYS'] || 30);
  if (
    !Number.isInteger(eventRetentionDays) ||
    eventRetentionDays < 1 ||
    eventRetentionDays > 3650
  ) {
    problems.push('EVENT_RETENTION_DAYS must be a whole number from 1 to 3650.');
  }

  const githubHost = (env['GITHUB_HOST'] || 'github.com').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(githubHost)) {
    problems.push('GITHUB_HOST must be a host name with a dot, without scheme, port or path.');
  }

  const githubWebhookKey = env['GITHUB_WEBHOOK_KEY'] || null;
  if (githubWebhookKey !== null && githubWebhookKey.length < 32) {
    problems.push('GITHUB_WEBHOOK_KEY must have at least 32 characters, or be empty.');
  }

  const logLevel = (env['LOG_LEVEL'] || 'info') as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) {
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}.`);
  }

  if (problems.length > 0 || !url) throw new ConfigError(problems);
  return {
    publicOrigin: url.origin,
    authSecret,
    databaseUrl,
    registrationMode: registrationMode as RegistrationMode,
    trustedProxies,
    deviceOfflineAfterSeconds,
    eventRetentionDays,
    githubHost,
    githubWebhookKey,
    host: env['API_HOST'] || '127.0.0.1',
    port,
    logLevel,
  };
}
