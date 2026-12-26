import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findViolations, isAllowed } from './license-policy.mjs';

test('accepts the licenses in the policy and their combinations', () => {
  for (const ok of [
    'MIT',
    'MPL-2.0',
    'Apache-2.0 AND LGPL-3.0-or-later',
    '(GPL-3.0-only OR MIT)',
  ]) {
    assert.equal(isAllowed(ok), true, ok);
  }
});

test('rejects forbidden, unknown and malformed licenses', () => {
  const bad = [
    'GPL-3.0-only',
    'AGPL-3.0-or-later',
    'SSPL-1.0',
    'BUSL-1.1',
    'BlueOak-1.0.0',
    'Unknown',
    'UNLICENSED',
    'SEE LICENSE IN LICENSE.md',
    'MIT AND GPL-2.0-only',
    'MIT OR',
    '(MIT',
    'MIT WITH Classpath-exception-2.0',
    '',
    undefined,
  ];
  for (const license of bad) assert.equal(isAllowed(license), false, String(license));
});

test('lists each offending version unless it is an explicit exception', () => {
  const report = {
    MIT: [{ name: 'fine', versions: ['1.0.0'] }],
    'GPL-3.0-only': [{ name: 'copyleft', versions: ['1.0.0', '2.0.0'] }],
  };
  assert.deepEqual(findViolations(report, new Set(['copyleft@1.0.0'])), [
    { id: 'copyleft@2.0.0', license: 'GPL-3.0-only' },
  ]);
});
