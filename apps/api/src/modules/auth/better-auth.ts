import { authAccounts, authSessions, authVerifications, users } from '@crewboard/database';
import { LIMITS } from '@crewboard/protocol';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

/** Set by the API with `request.ip`. The one a client may send is never passed on. */
export const CLIENT_IP_HEADER = 'x-crewboard-client-ip';

export interface AuthOptions {
  db: NodePgDatabase;
  publicBaseUrl: string;
  authSecret: string;
  /** Without the library's text, which includes emails. Serialize the errors before writing them. */
  log: (level: string, errors: Error[]) => void;
  /** Runs once the new password is committed. If it fails, so does the request. */
  onPasswordReset?: (userId: string) => Promise<void>;
  /** Only the operator command defines it, so the web instance cannot issue reset links. */
  sendResetToken?: (token: string) => void;
}

/**
 * Better Auth with the mandatory configuration of ADR-002, point 1. It is only a library here:
 * `auth.api.*` skips its origin check and rate limit, so every route that calls it needs ours.
 */
export function createAuth({
  db,
  publicBaseUrl,
  authSecret,
  log,
  onPasswordReset,
  sendResetToken,
}: AuthOptions) {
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
      ...(onPasswordReset && {
        onPasswordReset: ({ user }: { user: { id: string } }) => onPasswordReset(user.id),
      }),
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
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    logger: {
      level: 'error',
      log: (level, _message, ...args: unknown[]) =>
        log(
          level,
          args.filter((arg) => arg instanceof Error),
        ),
    },
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;
