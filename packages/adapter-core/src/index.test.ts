import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from './index.js';

describe(PACKAGE_NAME, () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@crewboard/adapter-core');
  });
});
