import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { LocalRefSchema } from '@crewboard/protocol';
import { z } from 'zod';
import type { Context } from './context.js';
import { connectorFolder } from './credentials.js';
import { ConnectorError, systemCode } from './errors.js';
import { preparePrivateFolder } from './private-folder.js';

/**
 * What the owner of the machine lets out of it. Only they write it: nothing that comes from the
 * server changes it. Strict, so that a misspelled rule is an error and not a rule that is ignored.
 */
const ConfigSchema = z.strictObject({
  version: z.literal(1),
  orca: z.strictObject({ executable: z.string().min(1).max(4_096) }).optional(),
  /** Only the sessions of these are published, under `localRef`. The path never leaves. */
  repositories: z
    .array(z.strictObject({ localRef: LocalRefSchema, path: z.string().min(1).max(4_096) }))
    .max(200)
    .refine((list) => new Set(list.map((r) => r.localRef)).size === list.length),
});

export type Config = z.infer<typeof ConfigSchema>;

const configFile = (folder: string): string => join(folder, 'config.json');

/** Without a file, nothing is published. */
export async function readConfig(folder: string): Promise<Config> {
  const file = configFile(folder);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const code = systemCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { version: 1, repositories: [] };
    throw new ConnectorError(`Could not read ${file} (${code}).`);
  }
  try {
    return ConfigSchema.parse(JSON.parse(text));
  } catch {
    throw new ConnectorError(`${file} is not valid. Fix it, or delete it to publish nothing.`);
  }
}

async function writeConfig(folder: string, config: Config): Promise<void> {
  const temporary = `${configFile(folder)}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, configFile(folder));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new ConnectorError(`Could not save the configuration (${systemCode(error)}).`);
  }
}

async function change(context: Context, update: (config: Config) => Config): Promise<void> {
  const folder = connectorFolder(context.env);
  const parsed = ConfigSchema.safeParse(update(await readConfig(folder)));
  if (!parsed.success) {
    throw new ConnectorError(
      'The name must have only letters, digits, dots, hyphens and underscores.',
    );
  }
  // The adapters have rules of their own, such as not repeating a path.
  context.createAdapters(parsed.data);
  await preparePrivateFolder(folder);
  await writeConfig(folder, parsed.data);
  context.out('Saved. If "crewboard start" is running, restart it.');
}

async function requireKind(path: string, kind: 'file' | 'folder'): Promise<string> {
  const absolute = resolve(path);
  const found = await stat(absolute).catch(() => null);
  if (!(kind === 'file' ? found?.isFile() : found?.isDirectory())) {
    throw new ConnectorError(`There is no ${kind} at ${absolute}.`);
  }
  return absolute;
}

export async function listRepositories({ env, out }: Context): Promise<void> {
  const { orca, repositories } = await readConfig(connectorFolder(env));
  out(orca ? `Orca: ${orca.executable}` : 'Orca: not configured. Set it with "crewboard orca".');
  if (repositories.length === 0) out('No repositories: nothing about your agents is published.');
  for (const { localRef, path } of repositories) out(`${localRef}  ${path}`);
}

export async function addRepository(
  context: Context,
  { path, localRef }: { path: string; localRef: string },
): Promise<void> {
  const absolute = await requireKind(path, 'folder');
  await change(context, (config) => {
    if (config.repositories.some((repository) => repository.localRef === localRef)) {
      throw new ConnectorError('There is already a repository with that name.');
    }
    return { ...config, repositories: [...config.repositories, { localRef, path: absolute }] };
  });
  context.out(
    'Your organization will see its agents: the name you gave it, the state, the type of agent and the branch.',
  );
}

export async function removeRepository(context: Context, localRef: string): Promise<void> {
  await change(context, (config) => {
    const repositories = config.repositories.filter((r) => r.localRef !== localRef);
    if (repositories.length === config.repositories.length) {
      throw new ConnectorError('There is no repository with that name.');
    }
    return { ...config, repositories };
  });
}

/** `off` stops using Orca. */
export async function setOrca(context: Context, executable: string): Promise<void> {
  const orca = executable === 'off' ? null : { executable: await requireKind(executable, 'file') };
  await change(context, ({ version, repositories }) => ({
    version,
    ...(orca && { orca }),
    repositories,
  }));
}
