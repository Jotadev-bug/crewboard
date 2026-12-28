import { authAccounts, authSessions, authVerifications, users } from '@crewboard/database';
import { LIMITS } from '@crewboard/protocol';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

export interface AuthOptions {
  db: NodePgDatabase;
  publicBaseUrl: string;
  authSecret: string;
  /** Receives the level only: the library's own text includes emails and SQL parameters. */
  log: (level: string) => void;
  /** Only the operator command defines it, so the web instance cannot issue reset links. */
  sendResetToken?: (token: string) => void;
}

/**
 * Better Auth with the mandatory configuration of ADR-002, point 1. It is only a library here:
 * `auth.api.*` skips its origin check and rate limit, so every route that calls it needs ours.
 */
export function createAuth({ db, publicBaseUrl, authSecret, log, sendResetToken }: AuthOptions) {
  const secure = new URL(publicBaseUrl).protocol === 'https:';
  return betterAuth({
    baseURL: publicBaseUrl,
    // Not `secret`: a BETTER_AUTH_SECRETS variable would silently replace it.
    secrets: [{ version: 1, value: authSecret }],
    database: drizzleAdapter(db, {
      provider: 'pg',
      transaction: true,
      schema: { users, authSessions, authAccounts, authVerifications },
    }),
    user: { modelName: 'users', fields: { name: 'displayName' } },
    session: {
      modelName: 'authSessions',
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      cookieCache: { enabled: false },
    },
    account: { modelName: 'authAccounts' },
    verification: { modelName: 'authVerifications', storeIdentifier: 'hashed' },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: LIMITS.passwordMin,
      maxPasswordLength: LIMITS.passwordMax,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      ...(sendResetToken && {
        sendResetPassword: async ({ token }: { token: string }) => sendResetToken(token),
      }),
    },
    advanced: {
      database: { generateId: false },
      // It would add `__Secure-`, which a subdomain can also set. The prefix below replaces it.
      useSecureCookies: false,
      cookiePrefix: secure ? '__Host-crewboard' : 'crewboard',
      defaultCookieAttributes: { secure },
      ipAddress: { ipAddressHeaders: ['x-crewboard-client-ip'] },
    },
    logger: { log: (level) => log(level) },
    telemetry: { enabled: false },
  });
}
