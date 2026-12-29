import {
  ChangePasswordRequestSchema,
  MeResponseSchema,
  PROTOCOL_VERSION,
  RegisterRequestSchema,
  ResetPasswordRequestSchema,
  SignInRequestSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, publicCodeOf } from '../../errors.js';
import { authHeaders, type Guards, personOf, setCookies } from '../../plugins/guards.js';
import { parseBody, send } from '../../plugins/http.js';
import type { AccountService, Person } from './accounts.js';

const me = ({ id, email, displayName }: Person) => ({
  schemaVersion: PROTOCOL_VERSION,
  user: { id, email, displayName },
});

/** What does not belong to an organization is logged instead of audited. Never with the email. */
function logEvent(request: FastifyRequest, event: string, userId?: string) {
  request.log.info({ event, userId, ip: request.ip }, event);
}

export function authRoutes(app: FastifyInstance, accounts: AccountService, guards: Guards): void {
  app.post('/auth/register', { onRequest: guards.perIp(5, '1 minute') }, async (request, reply) => {
    const input = parseBody(RegisterRequestSchema, request.body);
    const { person, cookies } = await accounts.register(input, authHeaders(request));
    logEvent(request, 'auth.registered', person.id);
    setCookies(reply, cookies);
    return send(reply, 201, MeResponseSchema, me(person));
  });

  const perEmail = guards.perEmail(30, '15 minutes');
  app.post('/auth/sign-in', { onRequest: guards.perIp(10, '1 minute') }, async (request, reply) => {
    const input = parseBody(SignInRequestSchema, request.body);
    request.body = input;
    await perEmail(request, reply);
    try {
      const { person, cookies } = await accounts.signIn(input, authHeaders(request));
      logEvent(request, 'auth.signed_in', person.id);
      setCookies(reply, cookies);
      return await send(reply, 200, MeResponseSchema, me(person));
    } catch (error) {
      if (error instanceof ApiError && error.publicCode === 'invalid_credentials') {
        logEvent(request, 'auth.sign_in_failed');
      }
      throw error;
    }
  });

  app.post('/auth/sign-out', { onRequest: guards.mutation }, async (request, reply) => {
    const { userId, cookies } = await accounts.signOut(authHeaders(request));
    if (userId) logEvent(request, 'auth.signed_out', userId);
    setCookies(reply, cookies);
    return reply.status(204).send();
  });

  app.post(
    '/auth/change-password',
    {
      onRequest: [
        guards.session,
        guards.perIp(5, '1 minute'),
        // Whoever steals a session could try passwords from many addresses.
        guards.perPerson(10, '15 minutes'),
      ],
    },
    async (request, reply) => {
      const input = parseBody(ChangePasswordRequestSchema, request.body);
      const { id } = personOf(request);
      try {
        const cookies = await accounts.changePassword(id, input, authHeaders(request));
        logEvent(request, 'auth.password_changed', id);
        setCookies(reply, cookies);
        return await reply.status(204).send();
      } catch (error) {
        // The password may be the new one, and then the renewed cookie belongs to no session.
        if (publicCodeOf(error) === 'unavailable') setCookies(reply, []);
        throw error;
      }
    },
  );

  app.post(
    '/auth/revoke-sessions',
    { onRequest: [guards.session, guards.mutation] },
    async (request, reply) => {
      const { id } = personOf(request);
      const cookies = await accounts.revokeSessions(id, authHeaders(request));
      logEvent(request, 'auth.sessions_revoked', id);
      setCookies(reply, cookies);
      return reply.status(204).send();
    },
  );

  app.post(
    '/auth/reset-password',
    { onRequest: guards.perIp(5, '1 minute') },
    async (request, reply) => {
      const input = parseBody(ResetPasswordRequestSchema, request.body);
      const userId = await accounts.resetPassword(input);
      logEvent(request, 'auth.password_reset', userId);
      return reply.status(204).send();
    },
  );

  app.get('/me', { onRequest: guards.session }, async (request, reply) =>
    send(reply, 200, MeResponseSchema, me(personOf(request))),
  );
}
