import { RUN_STATES, TERMINAL_RUN_STATES } from '@crewboard/protocol';
import { expect, it } from 'vitest';
import { ACTIVE_RUN_STATES } from './states.js';

// A run state in neither list would allow a second run; one in both would block the task forever.
it('classifies every run state as either active or terminal', () => {
  expect([...ACTIVE_RUN_STATES, ...TERMINAL_RUN_STATES].sort()).toEqual([...RUN_STATES].sort());
});
