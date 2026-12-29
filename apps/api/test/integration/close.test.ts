import { Agent, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type App,
  createHarness,
  describeWithDatabase,
  type Harness,
  ORIGIN,
  PASSWORD,
  pauseOn,
  uniqueEmail,
} from './harness.js';

describeWithDatabase('closing the API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  /** A real connection that the client wants to keep open. Undefined if it was cut. */
  const registerIn = (app: App, agent: Agent) =>
    new Promise<number | undefined>((resolve) => {
      const { port } = app.server.address() as AddressInfo;
      const sent = request({
        agent,
        port,
        host: '127.0.0.1',
        method: 'POST',
        path: '/api/v1/auth/register',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
      });
      sent.on('response', (response) => {
        response.resume().on('end', () => resolve(response.statusCode));
      });
      sent.on('error', () => resolve(undefined));
      sent.end(
        JSON.stringify({
          schemaVersion: 1,
          email: uniqueEmail(),
          displayName: 'Ana',
          password: PASSWORD,
        }),
      );
    });

  const closeWhileRegistering = async () => {
    const app = await h.start();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const agent = new Agent({ keepAlive: true });
    const pause = await pauseOn(h.pool, 'users', 'insert');
    const answer = registerIn(app, agent);
    await pause.reached();
    const closed = app.close();
    await sleep(200);
    return { answer, closed, pause, agent };
  };

  it('answers the request in progress and does not wait for its connection', async () => {
    const { answer, closed, pause, agent } = await closeWhileRegistering();
    await pause.release();
    expect(await answer).toBe(201);
    const start = Date.now();
    await closed;
    expect(Date.now() - start).toBeLessThan(2_000);
    agent.destroy();
  }, 20_000);

  it('cuts a request that does not finish in time', async () => {
    const { answer, closed, pause, agent } = await closeWhileRegistering();
    const start = Date.now();
    const outcome = await Promise.race([answer, sleep(9_000, 'still open')]);
    expect(outcome).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(9_000);
    await pause.release();
    await closed;
    agent.destroy();
  }, 100_000);
});
