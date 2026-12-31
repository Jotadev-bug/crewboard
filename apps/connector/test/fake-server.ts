import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

export interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface Answer {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** `lost`: the request arrives but the connection is cut without an answer. */
export type Handler = (request: Received) => Answer | 'lost';

/** Simulates the API: only what docs/protocol/README.md says about /connector. */
export async function fakeServer(handler: Handler) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      const path = (request.url ?? '').replace('/api/v1/connector/', '');
      const entry = { path, headers: request.headers, body };
      received.push(entry);
      const answer = handler(entry);
      if (answer === 'lost') {
        request.socket.destroy();
        return;
      }
      response.writeHead(answer.status, answer.headers);
      response.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  onTestFinished(close);
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    paths: () => received.map(({ path }) => path),
    close,
  };
}

export const apiError = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: 'text of the server', requestId: 'req-1' } },
});
