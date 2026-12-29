import type { FastifyInstance } from 'fastify';

/** What a request in progress has to finish once the API is closing. */
const GRACE_MS = 5_000;

/**
 * Node closes the idle connections when the server closes, but not the ones that become idle later:
 * each would hold the process for as long as keep-alive lasts, over a minute.
 */
export function closePromptly(app: FastifyInstance): void {
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    if (!app.server.listening) return;
    const timer = setTimeout(() => app.server.closeAllConnections(), GRACE_MS);
    app.server.once('close', () => clearTimeout(timer));
  });
  app.addHook('onSend', async (_request, reply) => {
    if (closing) reply.header('connection', 'close');
  });
}
