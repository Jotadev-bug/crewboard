import { parseArgs } from 'node:util';
import type { Context } from './context.js';
import { ConnectorError } from './errors.js';
import { pair } from './pair.js';
import { start } from './start.js';
import { unpair } from './unpair.js';

const USAGE = `Usage:
  crewboard pair --server <origin> [--label <name>]   Pair this machine. Asks for the code of the web
  crewboard start                                     Connect, in the foreground
  crewboard unpair                                    Revoke this host and delete its credential`;

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        server: { type: 'string' },
        label: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch {
    // The message of parseArgs repeats what was typed, which may be a code.
    return null;
  }
}

/** Returns the exit code. */
export async function main(args: readonly string[], context: Context): Promise<number> {
  const parsed = parse(args);
  if (parsed?.values.help) {
    context.out(USAGE);
    return 0;
  }
  const [command, ...extra] = parsed?.positionals ?? [];
  const { server, label } = parsed?.values ?? {};
  const isPair = command === 'pair' && server !== undefined;
  const isOther =
    (command === 'start' || command === 'unpair') && server === undefined && label === undefined;
  if (extra.length > 0 || !(isPair || isOther)) {
    context.err(USAGE);
    return 2;
  }

  try {
    // Node would accept any certificate, and with it anybody could receive the token.
    if (context.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new ConnectorError('Remove NODE_TLS_REJECT_UNAUTHORIZED: it disables certificates.');
    }
    if (isPair) await pair(context, { server, label });
    else if (command === 'start') await start(context);
    else return (await unpair(context)) ? 0 : 1;
    return 0;
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    context.err(error.message);
    return 1;
  }
}
