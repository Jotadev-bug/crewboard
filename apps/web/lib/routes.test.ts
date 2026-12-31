import { expect, it } from 'vitest';
import { nextPath } from './routes';

it.each([
  ['/org/faro/project/1/board?q=boya', '/org/faro/project/1/board?q=boya'],
  [null, '/organizations'],
  ['https://evil.test/a', '/organizations'],
  ['//evil.test/a', '/organizations'],
  ['/\\evil.test/a', '/organizations'],
  ['/.//evil.test/a', '/organizations'],
  ['javascript:alert(1)', '/organizations'],
])('after signing in, %s leads to %s', (next, expected) => {
  expect(nextPath(next)).toBe(expected);
});
