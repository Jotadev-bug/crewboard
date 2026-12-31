import { EmailSchema, OrganizationSchema } from '@crewboard/protocol';
import { parseArgs } from 'node:util';
import { type Config, ConfigError, loadConfig } from '../../config.js';
import { connect } from '../../database.js';
import { serializeError } from '../../logging.js';
import {
  createOrganization,
  issueResetLink,
  type OperatorDeps,
  OperatorError,
  reissueOwnerLink,
  revokeAllHosts,
  revokeAllSessions,
} from './commands.js';

const USAGE = `Usage:
  create-organization --name <name> --slug <slug> --owner-email <email>
  create-organization --reissue --slug <slug> --owner-email <email>
  reset-password --email <email>
  revoke-all-sessions        (with the API stopped)
  revoke-all-hosts           (with the API stopped)`;

export interface Terminal {
  /** Only the link. Nothing else may print it. */
  out: (text: string) => void;
  err: (text: string) => void;
}

type Command = (deps: OperatorDeps) => Promise<{ link?: string; event?: string; userId?: string }>;

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

function read<T>(schema: Schema<T>, option: string, value: string | undefined): T {
  if (value === undefined) throw new OperatorError(`Missing --${option}.\n${USAGE}`);
  const result = schema.safeParse(value);
  // Without repeating the value, which may be an email.
  if (!result.success) throw new OperatorError(`The value of --${option} is not valid.`);
  return result.data;
}

function optionsOf(args: string[], names: readonly string[], flags: readonly string[] = []) {
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: Object.fromEntries([
        ...names.map((name) => [name, { type: 'string' as const }]),
        ...flags.map((name) => [name, { type: 'boolean' as const }]),
      ]),
    });
    return values as Record<string, string | boolean | undefined>;
  } catch {
    throw new OperatorError(`The options are not valid.\n${USAGE}`);
  }
}

function parseCommand([command, ...args]: string[]): Command {
  switch (command) {
    case 'create-organization': {
      const values = optionsOf(args, ['name', 'slug', 'owner-email'], ['reissue']);
      const text = (option: string) => values[option] as string | undefined;
      const slug = read(OrganizationSchema.shape.slug, 'slug', text('slug'));
      const ownerEmail = read(EmailSchema, 'owner-email', text('owner-email'));
      if (values['reissue']) {
        if (text('name') !== undefined) {
          throw new OperatorError('--reissue does not change the name: remove --name.');
        }
        return async (deps) => ({ link: await reissueOwnerLink(deps, { slug, ownerEmail }) });
      }
      const name = read(OrganizationSchema.shape.name, 'name', text('name'));
      return async (deps) => ({ link: await createOrganization(deps, { name, slug, ownerEmail }) });
    }
    case 'reset-password': {
      const values = optionsOf(args, ['email']);
      const email = read(EmailSchema, 'email', values['email'] as string | undefined);
      return async (deps) => ({
        ...(await issueResetLink(deps, { email })),
        event: 'auth.reset_link_issued',
      });
    }
    case 'revoke-all-sessions':
      optionsOf(args, []);
      return async (deps) => {
        await revokeAllSessions(deps);
        return { event: 'auth.sessions_revoked' };
      };
    case 'revoke-all-hosts':
      optionsOf(args, []);
      return async (deps) => {
        await revokeAllHosts(deps);
        return { event: 'hosts.all_revoked' };
      };
    default:
      throw new OperatorError(USAGE);
  }
}

/** Returns the exit code. The link is printed once everything is committed, and only then. */
export async function runOperator(
  args: string[],
  env: NodeJS.ProcessEnv,
  { out, err }: Terminal,
  options: Pick<OperatorDeps, 'settleMs'> = {},
): Promise<number> {
  const logError = (event: string, error: unknown) =>
    err(JSON.stringify({ level: 'error', event, err: serializeError(error) }));
  try {
    const command = parseCommand(args);
    const config: Config = loadConfig(env);
    const { db, close } = connect(config.databaseUrl, (error) => logError('database.idle', error));
    try {
      const { link, event, userId } = await command({
        db,
        publicOrigin: config.publicOrigin,
        authSecret: config.authSecret,
        logLibraryErrors: (_level, errors) => {
          for (const error of errors) logError('auth.library', error);
        },
        ...options,
      });
      if (event) err(JSON.stringify({ level: 'info', event, userId }));
      if (link) out(link);
    } finally {
      await close();
    }
    return 0;
  } catch (error) {
    // Never the original: the message of an SQL error repeats the parameters.
    if (error instanceof OperatorError || error instanceof ConfigError) err(error.message);
    else logError('operator.failed', error);
    return 1;
  }
}
