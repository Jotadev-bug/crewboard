import { authAccounts, authSessions, users } from '@crewboard/database';
import type {
  ChangePasswordRequest,
  RegisterRequest,
  ResetPasswordRequest,
  SignInRequest,
} from '@crewboard/protocol';
import { isAPIError } from 'better-auth/api';
import { and, eq } from 'drizzle-orm';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RegistrationMode } from '../../config.js';
import type { Db } from '../../database.js';
import { ApiError } from '../../errors.js';
import { createQueue } from '../../one-at-a-time.js';
import { findRedeemable } from '../organizations/invitations.js';
import { type Auth, createAuth } from './better-auth.js';
import { isTooOld, sweepSessions } from './sessions.js';

export interface Person {
  id: string;
  email: string;
  displayName: string;
}

export interface SignedIn {
  person: Person;
  /** Goes to the browser as `Set-Cookie`. The token never travels in a body. */
  cookies: string[];
}

export interface AccountOptions {
  db: Db;
  publicOrigin: string;
  authSecret: string;
  registrationMode: RegistrationMode;
  logLibraryErrors: (level: string, errors: Error[]) => void;
  /** A session opened with the previous password may still be alive. */
  onSweepFailed: (userId: string, error: unknown) => void;
}

export type AccountService = ReturnType<typeof createAccountService>;

const toPerson = (user: { id: string; email: string; name: string }): Person => ({
  id: user.id,
  email: user.email,
  displayName: user.name,
});

const libraryCodeOf = (error: unknown) => (isAPIError(error) ? error.body?.code : undefined);

/**
 * Accounts and sessions on top of Better Auth. `headers` must hold only what the library needs: the
 * cookie, the user agent and the address that Fastify determined.
 */
export function createAccountService(options: AccountOptions) {
  const { db } = options;
  // The library reports whose password a link reset only through its callback.
  const resetOf = new AsyncLocalStorage<{ userId?: string }>();
  // Registering, it replaces the cause of a failure with its own error and only logs the cause.
  const failureOf = new AsyncLocalStorage<{ cause?: Error }>();
  // The library checks the session and the old password before it writes. Without a queue, a change
  // that had passed both would undo another change, or outlive the closing of every session.
  const inOrder = createQueue();

  const sweep = async (userId: string, keepToken?: string) => {
    try {
      await sweepSessions(db, userId, keepToken);
    } catch (error) {
      options.onSweepFailed(userId, error);
      throw new ApiError('unavailable', { cause: error });
    }
  };

  const auth: Auth = createAuth({
    db,
    publicBaseUrl: options.publicOrigin,
    authSecret: options.authSecret,
    log: (level, errors) => {
      const failure = failureOf.getStore();
      if (failure && errors[0]) failure.cause = errors[0];
      options.logLibraryErrors(level, errors);
    },
    onPasswordReset: async (userId) => {
      const reset = resetOf.getStore();
      if (reset) reset.userId = userId;
      await sweep(userId);
    },
  });

  const emailExists = async (email: string) => {
    const rows = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
    return rows.length > 0;
  };

  const passwordHashOf = async (email: string) => {
    const [row] = await db
      .select({ password: authAccounts.password })
      .from(authAccounts)
      .innerJoin(users, eq(users.id, authAccounts.userId))
      .where(and(eq(users.email, email), eq(authAccounts.providerId, 'credential')));
    return row?.password ?? null;
  };

  const clearedCookies = async (headers: Headers) => {
    const { headers: sent } = await auth.api.signOut({ headers, returnHeaders: true });
    return sent.getSetCookie();
  };

  /** Why the library refused the session: it answers 401 also when it could not read it. */
  const refusalOf = async (headers: Headers): Promise<ApiError> => {
    try {
      const alive = await auth.api.getSession({ headers, query: { disableRefresh: true } });
      return new ApiError(alive ? 'unavailable' : 'unauthenticated');
    } catch (cause) {
      return new ApiError('unavailable', { cause });
    }
  };

  const changePassword = async (
    userId: string,
    { currentPassword, newPassword }: ChangePasswordRequest,
    headers: Headers,
  ): Promise<string[]> => {
    let result;
    try {
      result = await auth.api.changePassword({
        body: { currentPassword, newPassword, revokeOtherSessions: true },
        headers,
        returnHeaders: true,
      });
    } catch (error) {
      const code = libraryCodeOf(error);
      // The second one: the operator has just cleared the password.
      if (code === 'INVALID_PASSWORD' || code === 'CREDENTIAL_ACCOUNT_NOT_FOUND') {
        throw new ApiError('invalid_credentials');
      }
      if (isAPIError(error) && error.statusCode === 401) throw await refusalOf(headers);
      throw error;
    }
    await sweep(userId, result.response.token ?? undefined);
    return result.headers.getSetCookie();
  };

  return {
    async register(input: RegisterRequest, headers: Headers): Promise<SignedIn> {
      const { email, displayName, password, invitationToken } = input;
      if (invitationToken !== undefined) {
        const invitation = await findRedeemable(db, invitationToken);
        if (!invitation) throw new ApiError('invitation_invalid');
        if (invitation.email.toLowerCase() !== email) {
          throw new ApiError('invitation_email_mismatch');
        }
      } else if (options.registrationMode === 'invite_only') {
        throw new ApiError('registration_closed');
      }
      if (await emailExists(email)) throw new ApiError('email_taken');
      const failure: { cause?: Error } = {};
      try {
        const result = await failureOf.run(failure, () =>
          auth.api.signUpEmail({
            body: { email, password, name: displayName },
            headers,
            returnHeaders: true,
          }),
        );
        return {
          person: toPerson(result.response.user),
          cookies: result.headers.getSetCookie(),
        };
      } catch (error) {
        // Two registrations at once.
        if (isAPIError(error) && (await emailExists(email))) throw new ApiError('email_taken');
        throw failure.cause ?? error;
      }
    },

    async signIn({ email, password }: SignInRequest, headers: Headers): Promise<SignedIn> {
      const before = await passwordHashOf(email);
      let result;
      try {
        result = await auth.api.signInEmail({
          body: { email, password },
          headers,
          returnHeaders: true,
        });
      } catch (error) {
        if (isAPIError(error) && error.statusCode === 401) {
          throw new ApiError('invalid_credentials');
        }
        throw error;
      }
      // The library does not look at the password again after creating the session. Together with
      // sweepSessions, this leaves no session opened with a password that was being replaced.
      const { token, user } = result.response;
      try {
        if ((await passwordHashOf(email)) !== before) {
          await db.delete(authSessions).where(eq(authSessions.token, token));
          throw new ApiError('invalid_credentials');
        }
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError('unavailable', { cause: error });
      }
      return { person: toPerson(user), cookies: result.headers.getSetCookie() };
    },

    /** Undefined means there is no valid session. Fails if it could not be checked. */
    async authenticate(headers: Headers): Promise<(SignedIn & { sessionId: string }) | undefined> {
      let result;
      try {
        result = await auth.api.getSession({ headers, returnHeaders: true });
      } catch (error) {
        // Deleted while the library was renewing it.
        if (isAPIError(error) && error.statusCode === 401) return undefined;
        throw error;
      }
      if (!result.response) return undefined;
      const { session, user } = result.response;
      if (isTooOld(session.createdAt)) {
        await db.delete(authSessions).where(eq(authSessions.id, session.id));
        return undefined;
      }
      // Not empty when the session was renewed: without it the cookie would expire anyway.
      const cookies = result.headers.getSetCookie();
      return { person: toPerson(user), sessionId: session.id, cookies };
    },

    /** Returns the person who had the session, if any, and the headers that delete the cookie. */
    async signOut(headers: Headers): Promise<{ userId?: string; cookies: string[] }> {
      // The library ignores a failure to delete the session, and would leave it alive.
      const current = await auth.api.getSession({ headers, query: { disableRefresh: true } });
      if (current) await db.delete(authSessions).where(eq(authSessions.id, current.session.id));
      const cookies = await clearedCookies(headers);
      return current ? { userId: current.user.id, cookies } : { cookies };
    },

    revokeSessions: (userId: string, headers: Headers): Promise<string[]> =>
      inOrder(userId, async () => {
        await db.delete(authSessions).where(eq(authSessions.userId, userId));
        return clearedCookies(headers);
      }),

    changePassword: (
      userId: string,
      input: ChangePasswordRequest,
      headers: Headers,
    ): Promise<string[]> => inOrder(userId, () => changePassword(userId, input, headers)),

    /** Closes every session and does not open one. Returns whose password it was. */
    async resetPassword({ token, newPassword }: ResetPasswordRequest): Promise<string | undefined> {
      const reset: { userId?: string } = {};
      try {
        await resetOf.run(reset, () => auth.api.resetPassword({ body: { token, newPassword } }));
      } catch (error) {
        const code = libraryCodeOf(error);
        if (code === 'INVALID_TOKEN' || code === 'USER_NOT_FOUND') {
          throw new ApiError('reset_token_invalid');
        }
        throw error;
      }
      return reset.userId;
    },
  };
}
