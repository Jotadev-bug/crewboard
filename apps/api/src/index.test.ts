import { PROTOCOL_VERSION } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME, SUPPORTED_PROTOCOL_VERSION } from './index.js';

describe(PACKAGE_NAME, () => {
  it('speaks the current protocol version', () => {
    expect(SUPPORTED_PROTOCOL_VERSION).toBe(PROTOCOL_VERSION);
  });
});
