import { organizationMembers } from '@crewboard/database';
import { IdSchema, MEMBER_ROLES, type MemberRole } from '@crewboard/protocol';
import { type CreateRateLimitOptions, normalizeIP } from '@fastify/rate-limit';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../database.js';
import { ApiError } from '../errors.js';
import type { AccountService, Person } from '../modules/auth/accounts.js';
import { CLIENT_IP_HEADER } from '../modules/auth/better-auth.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the `session` guard. Read it with `personOf`. */
    person: Person | null;
    /** Role in `:orgId`, set by the `member` guard. Read again inside every write transaction. */
    memberRole: MemberRole | null;
  }
}

export type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** From least to most. */
const isAtLeast = (role: MemberRole, minimum: MemberRole) =>
  MEMBER_ROLES.indexOf(role) <= MEMBER_ROLES.indexOf(minimum);

export function personOf(request: FastifyRequest): Person {
  if (!request.person) throw new Error('This route does not use the session guard');
  return request.person;
}

export function paramOf(request: FastifyRequest, name: string): string {
  const parsed = IdSchema.safeParse((request.params as Record<string, unknown>)[name]);
  if (!parsed.success) throw new ApiError('not_found');
  return parsed.data;
}

/** Only what Better Auth needs. A client address sent by the client never gets here. */
export function authHeaders(request: FastifyRequest): Headers {
  const headers = new Headers({ [CLIENT_IP_HEADER]: request.ip });
  if (request.headers.cookie) headers.set('cookie', request.headers.cookie);
  const userAgent = request.headers['user-agent'];
  if (userAgent) headers.set('user-agent', userAgent.slice(0, 500));
  return headers;
}

/** Replaces the cookie that renewing the session may have set earlier in the same request. */
export function setCookies(reply: FastifyReply, cookies: string[]): void {
  reply.removeHeader('set-cookie');
  if (cookies.length > 0) reply.header('set-cookie', cookies);
}

const ipOf = (request: FastifyRequest) => normalizeIP(request.ip);

export type Guards = ReturnType<typeof createGuards>;

/**
 * They run in `onRequest`, before the body is read, in the order of docs/protocol/rest.md: session,
 * rate limit, membership and role. `app` needs @fastify/rate-limit already loaded.
 */
export function createGuards(app: FastifyInstance, db: Db, accounts: AccountService) {
  const limit = (
    max: number,
    timeWindow: string,
    keyGenerator: NonNullable<CreateRateLimitOptions['keyGenerator']>,
  ): Guard => {
    const count = app.createRateLimit({ max, timeWindow, keyGenerator });
    return async (request, reply) => {
      const result = await count(request);
      if (result.isAllowed || !result.isExceeded) return;
      request.log.warn(
        { event: 'auth.rate_limited', userId: request.person?.id, ip: request.ip },
        'rate limited',
      );
      reply.header('retry-after', result.ttlInSeconds);
      throw new ApiError('rate_limited');
    };
  };

  const session: Guard = async (request, reply) => {
    const current = await accounts.authenticate(authHeaders(request));
    if (!current) throw new ApiError('unauthenticated');
    request.person = current.person;
    if (current.cookies.length > 0) setCookies(reply, current.cookies);
  };

  const member =
    (minimum: MemberRole, { orSelf = false } = {}): Guard =>
    async (request) => {
      const person = personOf(request);
      const orgId = paramOf(request, 'orgId');
      const [row] = await db
        .select({ role: organizationMembers.role })
        .from(organizationMembers)
        .where(
          and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, person.id)),
        );
      if (!row) throw new ApiError('not_found');
      const { userId } = request.params as { userId?: string };
      const isSelf = orSelf && userId?.toLowerCase() === person.id;
      if (!isAtLeast(row.role, minimum) && !isSelf) throw new ApiError('forbidden');
      request.memberRole = row.role;
    };

  return {
    session,
    member,
    /** One counter per call, so each route that needs its own must call it. */
    perIp: (max: number, timeWindow: string) => limit(max, timeWindow, ipOf),
    /** After validating the body. */
    perEmail: (max: number, timeWindow: string) =>
      limit(max, timeWindow, (request) => (request.body as { email: string }).email),
    /** After `member`: otherwise an outsider could use it up. */
    perOrganization: (max: number, timeWindow: string) =>
      limit(max, timeWindow, (request) => paramOf(request, 'orgId')),
    /** Shared by every mutation without a limit of its own. */
    mutation: limit(120, '1 minute', (request) => request.person?.id ?? ipOf(request)),
  };
}
