import { describe, expect, it } from 'vitest';
import { initials } from './avatar.js';

describe('initials', () => {
  it.each([
    ['Marta Ibáñez', 'MI'],
    ['  Ana  de la Torre ', 'AT'],
    ['óscar', 'Ó'],
    ['🦊 Zorro', '🦊Z'],
    ['', ''],
  ])('of %j are %j', (name, expected) => {
    expect(initials(name)).toBe(expected);
  });
});
