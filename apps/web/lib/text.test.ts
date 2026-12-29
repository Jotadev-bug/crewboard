import { expect, it } from 'vitest';
import { text } from './text';

const now = Date.parse('2026-12-29T12:00:00.000Z');

it.each([
  ['2026-12-29T12:00:40.000Z', 'ahora mismo'],
  ['2026-12-29T11:59:30.000Z', 'ahora mismo'],
  ['2026-12-29T11:13:00.000Z', 'hace 47 min'],
  ['2026-12-29T09:01:00.000Z', 'hace 2 h'],
  ['2026-12-27T11:00:00.000Z', 'hace 2 d'],
  ['2026-11-12T12:00:00.000Z', '12 nov 2026'],
])('says how long ago %s was', (iso, expected) => {
  expect(text.card.ago(iso, now)).toBe(expected);
});
