import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { createQueue } from './one-at-a-time.js';

it('runs one at a time for each key, in order, also after a failure', async () => {
  const inOrder = createQueue();
  const steps: string[] = [];
  const work = (name: string, ms: number) => async () => {
    steps.push(`${name} starts`);
    await sleep(ms);
    steps.push(`${name} ends`);
    if (name === 'fails') throw new Error(name);
    return name;
  };
  const results = await Promise.allSettled([
    inOrder('a', work('fails', 60)),
    inOrder('a', work('second', 1)),
    inOrder('b', work('other', 1)),
  ]);
  expect(results.map(({ status }) => status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  expect(steps).toEqual([
    'fails starts',
    'other starts',
    'other ends',
    'fails ends',
    'second starts',
    'second ends',
  ]);
});
