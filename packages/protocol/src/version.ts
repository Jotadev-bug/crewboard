import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

/** Every top-level message carries it. Nested objects do not. */
export const SchemaVersionSchema = z.literal(PROTOCOL_VERSION);
