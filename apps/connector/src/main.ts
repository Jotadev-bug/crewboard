import { parseArgs } from 'node:util';
import {
  addRepository,
  listRepositories,
  removeRepository,
  setControl,
  setHerdr,
  setMaxAgents,
  setOrca,
} from './config.js';
import type { Context } from './context.js';
import { ConnectorError } from './errors.js';
import { pair } from './pair.js';
import { start } from './start.js';
import { unpair } from './unpair.js';

const USAGE = `Usage:
  crewboard pair --server <origin> [--label <name>]   Pair this machine. Asks for the code of the web
  crewboard start                                     Connect, in the foreground. Only reads
  crewboard start --control                           The same, and accept the orders you allowed
  crewboard unpair                                    Revoke this host and delete its credential
  crewboard repositories                              Show what is published. By default, nothing
  crewboard repositories add <folder> --ref <name>    Publish the agents of a repository, as <name>
  crewboard repositories remove <name>                Stop publishing them
  crewboard control <name> --allow <actions> [--agents <types>]
                                                      Orders that a repository accepts, separated by
                                                      commas: launch_agent, send_message, cancel_agent
  crewboard control <name> --off                      Accept no orders in it. This is the default
  crewboard control --max-agents <n>                  Launch only with fewer than <n> at work. 1 to 20
  crewboard orca <executable>                         Where Orca is. "off" to stop using it
  crewboard herdr <executable> [--model <name>] [--max-open <n>]
                                                      Where Herdr is, to launch agents, and how many
                                                      can be open. "off" to stop`;

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        server: { type: 'string' },
        label: { type: 'string' },
        ref: { type: 'string' },
        control: { type: 'boolean' },
        allow: { type: 'string' },
        agents: { type: 'string' },
        off: { type: 'boolean' },
        model: { type: 'string' },
        'max-open': { type: 'string' },
        'max-agents': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch {
    // The message of parseArgs repeats what was typed, which may be a code.
    return null;
  }
}

type Options = NonNullable<ReturnType<typeof parse>>['values'];

const listOf = (text: string): string[] => [
  ...new Set(
    text
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  ),
];

type Command = (context: Context) => Promise<boolean | void>;

/** Null if it does not exist or has options or arguments of another. */
function commandOf([command, ...args]: readonly string[], options: Options): Command | null {
  const [first, second] = args;
  const { server, label, ref, allow, agents = '' } = options;
  const given = Object.keys(options).sort().join();
  const shape = `${command} ${args.length} ${given}`;
  if (
    command === 'pair' &&
    args.length === 0 &&
    server !== undefined &&
    /^(label,)?server$/.test(given)
  ) {
    return (context) => pair(context, { server, label });
  }
  if (shape === 'start 0 ') return (context) => start(context, 'monitor');
  if (shape === 'start 0 control') return (context) => start(context, 'control');
  if (shape === 'unpair 0 ') return unpair;
  if (shape === 'repositories 0 ') return listRepositories;
  if (command === 'control') {
    const maxAgents = options['max-agents'];
    if (shape === 'control 0 max-agents' && maxAgents !== undefined) {
      return (context) => setMaxAgents(context, maxAgents);
    }
    if (shape === 'control 1 off' && first) return (context) => setControl(context, first, null);
    if (args.length !== 1 || !first || allow === undefined || !/^(agents,)?allow$/.test(given)) {
      return null;
    }
    return (context) =>
      setControl(context, first, { allowed: listOf(allow), agentTypes: listOf(agents) });
  }
  if (command === 'herdr' && args.length === 1 && first && /^(max-open)?,?(model)?$/.test(given)) {
    const { model, 'max-open': maxOpen } = options;
    return (context) => setHerdr(context, first, { model, maxOpen });
  }
  if (shape === 'orca 1 ' && first) return (context) => setOrca(context, first);
  if (command !== 'repositories' || args.length !== 2 || !second) return null;
  if (first === 'add' && given === 'ref' && ref !== undefined) {
    return (context) => addRepository(context, { path: second, localRef: ref });
  }
  if (first === 'remove' && given === '') return (context) => removeRepository(context, second);
  return null;
}

/** Returns the exit code. */
export async function main(args: readonly string[], context: Context): Promise<number> {
  const parsed = parse(args);
  if (parsed?.values.help) {
    context.out(USAGE);
    return 0;
  }
  const run = parsed && commandOf(parsed.positionals, parsed.values);
  if (!run) {
    context.err(USAGE);
    return 2;
  }

  try {
    // Node would accept any certificate, and with it anybody could receive the token.
    if (context.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new ConnectorError('Remove NODE_TLS_REJECT_UNAUTHORIZED: it disables certificates.');
    }
    return (await run(context)) === false ? 1 : 0;
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    context.err(error.message);
    return 1;
  }
}
