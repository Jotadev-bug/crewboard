import {
  CreateInvitationRequestSchema,
  CreateInvitationResponseSchema,
  InvitationListResponseSchema,
  InvitationPreviewResponseSchema,
  InvitationTokenRequestSchema,
  MemberListResponseSchema,
  MemberResponseSchema,
  OrganizationListResponseSchema,
  OrganizationResponseSchema,
  PROTOCOL_VERSION,
  RemoveMemberRequestSchema,
  UpdateMemberRequestSchema,
} from '@crewboard/protocol';
import type { FastifyInstance } from 'fastify';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseBody, send } from '../../plugins/http.js';
import type { InvitationService } from './invitations.js';
import type { MemberService } from './members.js';

const schemaVersion = PROTOCOL_VERSION;

/** There is no route to create an organization: only the operator does (ADR-002, point 5). */
export function organizationRoutes(
  app: FastifyInstance,
  members: MemberService,
  invitations: InvitationService,
  guards: Guards,
): void {
  const { session, member, mutation, reading } = guards;

  app.get('/organizations', { onRequest: [session, reading] }, async (request, reply) => {
    const organizations = await members.organizationsOf(personOf(request).id);
    return send(reply, 200, OrganizationListResponseSchema, { schemaVersion, organizations });
  });

  app.get(
    '/organizations/:orgId/members',
    { onRequest: [session, reading, member('viewer')] },
    async (request, reply) => {
      const reader = { id: personOf(request).id, role: request.memberRole ?? 'viewer' };
      const list = await members.list(paramOf(request, 'orgId'), reader);
      return send(reply, 200, MemberListResponseSchema, { schemaVersion, members: list });
    },
  );

  app.patch(
    '/organizations/:orgId/members/:userId',
    { onRequest: [session, mutation, member('admin')] },
    async (request, reply) => {
      const input = parseBody(UpdateMemberRequestSchema, request.body);
      const changed = await members.changeRole(
        paramOf(request, 'orgId'),
        personOf(request).id,
        paramOf(request, 'userId'),
        input,
      );
      return send(reply, 200, MemberResponseSchema, { schemaVersion, member: changed });
    },
  );

  app.post(
    '/organizations/:orgId/members/:userId/remove',
    { onRequest: [session, mutation, member('admin', { orSelf: true })] },
    async (request, reply) => {
      const { reassignTasksTo } = parseBody(RemoveMemberRequestSchema, request.body);
      await members.remove(
        paramOf(request, 'orgId'),
        personOf(request).id,
        paramOf(request, 'userId'),
        reassignTasksTo?.toLowerCase() ?? null,
      );
      return reply.status(204).send();
    },
  );

  app.get(
    '/organizations/:orgId/invitations',
    { onRequest: [session, reading, member('admin')] },
    async (request, reply) => {
      const list = await invitations.list(paramOf(request, 'orgId'));
      return send(reply, 200, InvitationListResponseSchema, { schemaVersion, invitations: list });
    },
  );

  app.post(
    '/organizations/:orgId/invitations',
    { onRequest: [session, mutation, member('admin'), guards.perOrganization(30, '1 hour')] },
    async (request, reply) => {
      const input = parseBody(CreateInvitationRequestSchema, request.body);
      const orgId = paramOf(request, 'orgId');
      const created = await invitations.create(orgId, personOf(request).id, input);
      return send(reply, 201, CreateInvitationResponseSchema, { schemaVersion, ...created });
    },
  );

  app.post(
    '/organizations/:orgId/invitations/:invitationId/revoke',
    { onRequest: [session, mutation, member('admin')] },
    async (request, reply) => {
      await invitations.revoke(
        paramOf(request, 'orgId'),
        personOf(request).id,
        paramOf(request, 'invitationId'),
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/invitations/preview',
    { onRequest: guards.perIp(10, '1 minute') },
    async (request, reply) => {
      const { token } = parseBody(InvitationTokenRequestSchema, request.body);
      const preview = await invitations.preview(token);
      return send(reply, 200, InvitationPreviewResponseSchema, { schemaVersion, ...preview });
    },
  );

  app.post(
    '/invitations/accept',
    { onRequest: [session, guards.perIp(10, '1 minute')] },
    async (request, reply) => {
      const { token } = parseBody(InvitationTokenRequestSchema, request.body);
      const organization = await invitations.accept(personOf(request).id, token);
      return send(reply, 200, OrganizationResponseSchema, { schemaVersion, organization });
    },
  );
}
