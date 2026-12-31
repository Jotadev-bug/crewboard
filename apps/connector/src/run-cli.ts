import type { Context } from './context.js';
import { main } from './main.js';

const MAX_LINE = 1_024;

async function readLine(): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text += chunk as string;
    if (text.includes('\n') || text.length > MAX_LINE) break;
  }
  return text.split('\n', 1)[0] ?? '';
}

/** Runs the command line of this process. */
export async function runCli(createAdapters: Context['createAdapters']): Promise<void> {
  const stop = new AbortController();
  // Only `start` stops little by little. Elsewhere the signals end the process, as usual.
  if (process.argv[2] === 'start') {
    // `once`: a second Ctrl+C ends it at once.
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
  }
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    readLine,
    signal: stop.signal,
    createAdapters,
  });
}
