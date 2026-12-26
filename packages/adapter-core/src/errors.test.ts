import { expect, it } from 'vitest';
import { AdapterError, effectOf } from './index.js';

it('treats every error as uncertain unless it says there was no effect', () => {
  expect(effectOf(new AdapterError('unsupported', 'none'))).toBe('none');
  expect(effectOf(new AdapterError('timeout', 'unknown'))).toBe('unknown');
  expect(effectOf(new Error('spawn failed'))).toBe('unknown');
  expect(effectOf(undefined)).toBe('unknown');
});
