import { organizationMembers } from '@crewboard/database';
import { IdSchema, type MemberRole } from '@crewboard/protocol';
import { type CreateRateLimitOptions, normalizeIP } from '@fastify/rate-limit';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../database.js';
import { ApiError } from '../errors.js';
import type { AccountService, Person } from '../modules/auth/accounts.js';
import { CLIENT_IP_HEADER } from '../modules/auth/better-auth.js';
import type { Device, DeviceService } from '../modules/hosts/devices.js';
import { isAtLeast } from '../modules/organizations/roles.js';
import { createFailureLimit } from './failures.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the `session` guard. Read it with `personOf`. */
    person: Person | null;
    /** Id of the session, not its token. Set by the `session` guard. Read it with `sessionOf`. */
    sessionId: string | null;
    /** Role in `:orgId`, set by the `member` guard. Read it with `roleOf`. Read again inside every write transaction. */
    memberRole: MemberRole | null;
    /** Set by the `device` guard. Read it with `deviceOf`. */
    device: Device | null;
  }
}

/** Clients that each limit remembers. Past them, it forgets the one that came longest ago. */
const REMEMBERED_CLIENTS = 20_000;

export type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

export function personOf(request: FastifyRequest): Person {
  if (!request.person) throw new Error('This route does not use the session guard');
  return request.person;
}

export function roleOf(request: FastifyRequest): MemberRole {
  if (!request.memberRole) throw new Error('This route does not use the member guard');
  return request.memberRole;
}

export function sessionOf(request: FastifyRequest): string {
  if (!request.sessionId) throw new Error('This route does not use the session guard');
  return request.sessionId;
}

export function deviceOf(request: FastifyRequest): Device {
  if (!request.device) throw new Error('This route does not use the device guard');
  return request.device;
}

/** In lower case, as PostgreSQL returns them: they are compared and used as keys. */
export function paramOf(request: FastifyRequest, name: string): string {
  const parsed = IdSchema.safeParse((request.params as Record<string, unknown>)[name]);
  if (!parsed.success) throw new ApiError('not_found');
  return parsed.data.toLowerCase();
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

/** Always throws. */
function refuse(request: FastifyRequest, reply: FastifyReply, retryAfter: number): never {
  request.log.warn(
    {
      event: 'auth.rate_limited',
      userId: request.person?.id,
      hostId: request.device?.hostId,
      ip: request.ip,
    },
    'rate limited',
  );
  reply.header('retry-after', retryAfter);
  throw new ApiError('rate_limited');
}

export type Guards = ReturnType<typeof createGuards>;

/**
 * They run in `onRequest`, before the body is read, in the order of docs/protocol/rest.md: session,
 * rate limit, membership and role. `app` needs @fastify/rate-limit already loaded.
 */
export function createGuards(
  app: FastifyInstance,
  db: Db,
  accounts: AccountService,
  devices: DeviceService,
) {
  const limit = (
    max: number,
    timeWindow: string,
    keyGenerator: NonNullable<CreateRateLimitOptions['keyGenerator']>,
  ): Guard => {
    // Each limit has its own store, which ignores the `cache` of the plugin. Its type omits it.
    const options: CreateRateLimitOptions & { cache: number } = {
      max,
      timeWindow,
      keyGenerator,
      cache: REMEMBERED_CLIENTS,
    };
    const count = app.createRateLimit(options);
    return async (request, reply) => {
      const result = await count(request);
      if (result.isAllowed || !result.isExceeded) return;
      refuse(request, reply, result.ttlInSeconds);
    };
  };

  /**
   * Refuses the work that a person asks for while `max` of theirs is still being done: a limit per
   * minute does not stop a burst from taking every connection. It is not a guard, because the place
   * is free when the work ends and not when the client leaves.
   */
  const atOnce = (max: number) => {
    const busy = new Map<string, number>();
    return async <T>(
      request: FastifyRequest,
      reply: FastifyReply,
      work: () => Promise<T>,
    ): Promise<T> => {
      const { id } = personOf(request);
      const others = busy.get(id) ?? 0;
      if (others >= max) refuse(request, reply, 1);
      busy.set(id, others + 1);
      try {
        return await work();
      } finally {
        const left = (busy.get(id) ?? 1) - 1;
        if (left > 0) busy.set(id, left);
        else busy.delete(id);
      }
    };
  };

  const session: Guard = async (request, reply) => {
    const current = await accounts.authenticate(authHeaders(request));
    if (!current) throw new ApiError('unauthenticated');
    request.person = current.person;
    request.sessionId = current.sessionId;
    if (current.cookies.length > 0) setCookies(reply, current.cookies);
  };

  /** Only `Authorization`, never the cookie. If it cannot be checked it fails: a 401 stops the connector. */
  const badTokens = createFailureLimit(300, 60_000, REMEMBERED_CLIENTS);
  const deviceToken: Guard = async (request, reply) => {
    const attempt = badTokens.begin(ipOf(request));
    if ('retryAfter' in attempt) return refuse(request, reply, attempt.retryAfter);
    const [, token] = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '') ?? [];
    let device: Device | undefined;
    try {
      device = token ? await devices.authenticate(token) : undefined;
    } catch (error) {
      // It says nothing about the token.
      attempt.forgive();
      throw error;
    }
    if (!device) throw new ApiError('unauthenticated');
    attempt.forgive();
    request.device = device;
  };
  const hostIdOf = (request: FastifyRequest) => deviceOf(request).hostId;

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
      const isSelf = orSelf && paramOf(request, 'userId') === person.id;
      if (!isAtLeast(row.role, minimum) && !isSelf) throw new ApiError('forbidden');
      request.memberRole = row.role;
    };

  return {
    session,
    member,
    /** For every route of a connector but `pair`. They share the limit. */
    device: [deviceToken, limit(300, '1 minute', hostIdOf)],
    /** After `device`. */
    perHost: (max: number, timeWindow: string) => limit(max, timeWindow, hostIdOf),
    /** One counter per call, so each route that needs its own must call it. */
    perIp: (max: number, timeWindow: string) => limit(max, timeWindow, ipOf),
    /** After `session`. */
    perPerson: (max: number, timeWindow: string) =>
      limit(max, timeWindow, (request) => personOf(request).id),
    /** After validating the body. */
    perEmail: (max: number, timeWindow: string) =>
      limit(max, timeWindow, (request) => (request.body as { email: string }).email),
    /** After `member`: otherwise an outsider could use it up. */
    perOrganization: (max: number, timeWindow: string) =>
      limit(max, timeWindow, (request) => paramOf(request, 'orgId')),
    /** Shared by every mutation without a limit of its own. */
    mutation: limit(120, '1 minute', (request) => request.person?.id ?? ipOf(request)),
    /** After `session`. Shared by every read of an organization, and by their list. */
    reading: limit(600, '1 minute', (request) => personOf(request).id),
    atOnce,
    /**
     * Shared by the reads that hold a connection for longer: boards, sessions and runs. An open
     * board asks for the three, and the task on top of it for two more.
     */
    slowReading: atOnce(6),
  };
}
