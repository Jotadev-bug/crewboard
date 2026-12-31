import { describe, expect, it } from 'vitest';
import {
  CreatePairingCodeResponseSchema,
  DeviceTokenSchema,
  HeartbeatRequestSchema,
  HostListResponseSchema,
  HostSchema,
  LIMITS,
  PairingCodeSchema,
  PairRequestSchema,
  PairResponseSchema,
  RotateTokenResponseSchema,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-31T12:00:00.000Z';
const CODE = '7K3M-Q9TX-2BHD';
const TOKEN = `cbd_${'A'.repeat(43)}`;

const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('pairing code', () => {
  it.each([CODE, '7k3mq9tx2bhd', ' 7K3M Q9TX 2BHD\n', '7-K3MQ9-TX2BHD'])(
    'reads %j as the same code',
    (typed) => expect(PairingCodeSchema.parse(typed)).toBe(CODE),
  );

  it('reads the letters that look like digits as digits', () => {
    expect(PairingCodeSchema.parse('OoIi-Ll01-ABCD')).toBe('0011-1101-ABCD');
  });

  it.each(['', '7K3M-Q9TX', `${CODE}-7K3M`, '7K3M-Q9TX-2BHU', '7K3M_Q9TX_2BHD', ' '.repeat(65)])(
    'rejects %j',
    (typed) => expect(accepts(PairingCodeSchema, typed)).toBe(false),
  );
});

describe('device token', () => {
  it.each([
    [TOKEN, true],
    ['A'.repeat(43), false],
    [`${TOKEN}A`, false],
    [`${TOKEN}\n`, false],
    [`Bearer ${TOKEN}`, false],
    ['a'.repeat(64), false],
  ])('%j: valid = %s', (value, valid) => expect(accepts(DeviceTokenSchema, value)).toBe(valid));
});

describe('pairing messages', () => {
  const request = {
    schemaVersion: 1,
    code: CODE,
    label: 'laptop',
    os: 'linux',
    connectorVersion: '1.2.0-beta.1+5',
  };
  const response = {
    schemaVersion: 1,
    hostId: uuid(1),
    orgId: uuid(2),
    organizationName: 'Acme',
    ownerDisplayName: 'Ana',
    deviceToken: TOKEN,
    rotateAfterSeconds: 2_592_000,
  };

  it('never takes the organization, the host or the owner from the device', () => {
    const sent = { ...request, orgId: uuid(2), hostId: uuid(1), ownerUserId: uuid(3) };
    expect(PairRequestSchema.parse(sent)).toEqual(request);
  });

  it.each(['', '1.0\0', 'C:\\tools', 'x'.repeat(65)])('rejects the version %j', (version) => {
    expect(accepts(PairRequestSchema, { ...request, connectorVersion: version })).toBe(false);
  });

  it('gives the token with the names to show and when to rotate it', () => {
    expect(PairResponseSchema.parse(response)).toEqual(response);
    for (const key of ['organizationName', 'ownerDisplayName', 'deviceToken', 'hostId']) {
      expect(accepts(PairResponseSchema, { ...response, [key]: undefined })).toBe(false);
    }
    expect(accepts(PairResponseSchema, { ...response, rotateAfterSeconds: 0 })).toBe(false);
  });

  it('rotates with nothing but the new token', () => {
    const rotated = { schemaVersion: 1, deviceToken: TOKEN, rotateAfterSeconds: 1 };
    expect(RotateTokenResponseSchema.parse({ ...rotated, hostId: uuid(1) })).toEqual(rotated);
    expect(accepts(RotateTokenResponseSchema, { ...rotated, deviceToken: 'short' })).toBe(false);
  });

  it('shows the code with its expiry', () => {
    const created = { schemaVersion: 1, code: CODE, expiresAt: NOW };
    expect(CreatePairingCodeResponseSchema.parse(created)).toEqual(created);
    expect(accepts(CreatePairingCodeResponseSchema, { ...created, expiresAt: null })).toBe(false);
  });

  it('refuses control characters in the version of a runtime', () => {
    const heartbeat = (version: string) => ({
      schemaVersion: 1,
      connectorVersion: '0.0.0',
      mode: 'monitor',
      adapters: [
        {
          adapterType: 'mock',
          simulated: true,
          availability: { available: false, reason: 'incompatible_version', version },
        },
      ],
    });
    expect(accepts(HeartbeatRequestSchema, heartbeat('mock 1'))).toBe(true);
    expect(accepts(HeartbeatRequestSchema, heartbeat('mock\0'))).toBe(false);
  });
});

describe('hosts', () => {
  const host = {
    id: uuid(1),
    label: 'laptop',
    os: 'windows',
    ownerUserId: uuid(3),
    status: 'offline',
    lastSeenAt: null,
    mode: null,
    connectorVersion: '0.0.0',
    pairedAt: NOW,
    adapters: [],
  };

  it('describes a host that has not sent a heartbeat yet, and one that has', () => {
    expect(HostSchema.parse(host)).toEqual(host);
    const adapter = {
      adapterType: 'mock',
      simulated: true,
      availability: { available: false, reason: 'not_installed' },
    };
    const online = { ...host, status: 'online', lastSeenAt: NOW, mode: 'monitor' };
    expect(accepts(HostSchema, { ...online, adapters: [adapter] })).toBe(true);
  });

  it('does not list revoked hosts nor leak credentials', () => {
    expect(accepts(HostSchema, { ...host, status: 'revoked' })).toBe(false);
    expect(HostSchema.parse({ ...host, tokenHash: 'a'.repeat(64) })).toEqual(host);
  });

  it('holds up to the limit of hosts', () => {
    const list = (length: number) => ({ schemaVersion: 1, hosts: Array(length).fill(host) });
    expect(accepts(HostListResponseSchema, list(LIMITS.hostsPerOrganization))).toBe(true);
    expect(accepts(HostListResponseSchema, list(LIMITS.hostsPerOrganization + 1))).toBe(false);
  });
});
