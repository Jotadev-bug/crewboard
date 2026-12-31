import {
  CreatePairingCodeResponseSchema,
  HeartbeatRequestSchema,
  HostGrantListResponseSchema,
  HostListResponseSchema,
  InventoryRequestSchema,
  InventoryResponseSchema,
  LIMITS,
  PairRequestSchema,
  PairResponseSchema,
  PROTOCOL_VERSION,
  RotateTokenResponseSchema,
  SetHostGrantsRequestSchema,
} from '@crewboard/protocol';
import type { FastifyInstance } from 'fastify';
import { deviceOf, type Guards, paramOf, personOf, roleOf } from '../../plugins/guards.js';
import { parseBody, send } from '../../plugins/http.js';
import type { DeviceService } from './devices.js';
import type { GrantService } from './grants.js';
import type { HostService } from './hosts.js';

const schemaVersion = PROTOCOL_VERSION;

export function hostRoutes(
  app: FastifyInstance,
  hosts: HostService,
  grants: GrantService,
  guards: Guards,
): void {
  const { session, member, mutation, reading } = guards;

  app.get(
    '/organizations/:orgId/hosts',
    { onRequest: [session, reading, member('viewer')] },
    async (request, reply) => {
      const list = await hosts.list(paramOf(request, 'orgId'), {
        id: personOf(request).id,
        role: roleOf(request),
      });
      return send(reply, 200, HostListResponseSchema, { schemaVersion, hosts: list });
    },
  );

  app.post(
    '/organizations/:orgId/pairing-codes',
    { onRequest: [session, mutation, guards.perPerson(20, '1 hour'), member('member')] },
    async (request, reply) => {
      const created = await hosts.createCode(paramOf(request, 'orgId'), personOf(request).id);
      return send(reply, 201, CreatePairingCodeResponseSchema, { schemaVersion, ...created });
    },
  );

  app.post(
    '/organizations/:orgId/hosts/:hostId/revoke',
    { onRequest: [session, mutation, member('member')] },
    async (request, reply) => {
      await hosts.revoke(
        paramOf(request, 'orgId'),
        personOf(request).id,
        paramOf(request, 'hostId'),
      );
      return reply.status(204).send();
    },
  );

  app.get(
    '/organizations/:orgId/hosts/:hostId/grants',
    { onRequest: [session, reading, member('viewer')] },
    async (request, reply) => {
      const list = await grants.list(paramOf(request, 'orgId'), paramOf(request, 'hostId'));
      return send(reply, 200, HostGrantListResponseSchema, { schemaVersion, grants: list });
    },
  );

  app.put(
    '/organizations/:orgId/hosts/:hostId/grants/:userId',
    { onRequest: [session, mutation, member('member')] },
    async (request, reply) => {
      const body = parseBody(SetHostGrantsRequestSchema, request.body);
      const target = {
        orgId: paramOf(request, 'orgId'),
        hostId: paramOf(request, 'hostId'),
        userId: paramOf(request, 'userId'),
      };
      await grants.set(target, personOf(request).id, body.grants);
      return reply.status(204).send();
    },
  );
}

/**
 * They never read a cookie, and human routes never read `Authorization`. Every one but `pair` uses
 * the `device` guard, which also has the limit that they share.
 */
export function connectorRoutes(app: FastifyInstance, devices: DeviceService, guards: Guards) {
  const { device } = guards;
  const bodyLimit = LIMITS.connectorBodyBytes;

  app.post(
    '/connector/pair',
    { onRequest: guards.perIp(10, '1 minute') },
    async (request, reply) => {
      const paired = await devices.pair(parseBody(PairRequestSchema, request.body));
      return send(reply, 201, PairResponseSchema, { schemaVersion, ...paired });
    },
  );

  app.post(
    '/connector/rotate',
    { bodyLimit, onRequest: [...device, guards.perHost(10, '1 hour')] },
    async (request, reply) => {
      const rotated = await devices.rotate(deviceOf(request));
      return send(reply, 201, RotateTokenResponseSchema, { schemaVersion, ...rotated });
    },
  );

  app.post('/connector/unpair', { bodyLimit, onRequest: device }, async (request, reply) => {
    await devices.unpair(deviceOf(request));
    return reply.status(204).send();
  });

  app.post('/connector/heartbeat', { bodyLimit, onRequest: device }, async (request, reply) => {
    await devices.heartbeat(deviceOf(request), parseBody(HeartbeatRequestSchema, request.body));
    return reply.status(204).send();
  });

  app.post('/connector/inventory', { bodyLimit, onRequest: device }, async (request, reply) => {
    const inventory = parseBody(InventoryRequestSchema, request.body);
    const applied = await devices.inventory(deviceOf(request), inventory);
    return send(reply, 200, InventoryResponseSchema, { schemaVersion, applied });
  });
}
