import { createHash, randomBytes } from 'node:crypto';

// Both are shown once and only their hash is stored (ADR-010, points 1 and 3).

/** Crockford's base32: 32 characters, so 5 bits of a random byte choose one without bias. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 60 random bits, already in the form that `PairingCodeSchema` gives to what people type. */
export function createPairingCode(): string {
  const characters = Array.from(randomBytes(12), (byte) => ALPHABET[byte & 31]).join('');
  return characters.replace(/(.{4})(?=.)/g, '$1-');
}

export const createDeviceToken = () => `cbd_${randomBytes(32).toString('base64url')}`;

export const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex');
