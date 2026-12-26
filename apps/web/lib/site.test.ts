import { describe, expect, it } from 'vitest';
import { SITE_NAME } from './site';

describe('@crewboard/web', () => {
  it('names the product', () => {
    expect(SITE_NAME).toBe('Crewboard');
  });
});
