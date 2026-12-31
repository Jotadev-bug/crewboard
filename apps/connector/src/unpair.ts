import { RequestError, unpairHost } from './client.js';
import type { Context } from './context.js';
import {
  connectorFolder,
  deleteCredentials,
  hasCredentials,
  readCredentials,
} from './credentials.js';
import { ConnectorError } from './errors.js';
import { clearStore } from './store.js';

/** Returns false if the server did not confirm that the host is revoked. */
export async function unpair({ env, out, err }: Context): Promise<boolean> {
  const folder = connectorFolder(env);
  if (!(await hasCredentials(folder))) throw new ConnectorError('This machine is not paired.');

  const credentials = await readCredentials(folder);
  let problem = credentials ? null : 'the saved credential is damaged';
  if (credentials) {
    try {
      await unpairHost(credentials);
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      // The token no longer works, which is what was wanted.
      if (!error.unauthenticated) problem = error.reason;
    }
  }

  await deleteCredentials(folder);
  try {
    clearStore(folder);
  } catch (error) {
    // The credential is what matters, and it is already gone.
    err((error as Error).message);
  }
  if (problem !== null) {
    err(`The credential was deleted, but the host may still be active: ${problem}.`);
    err('Revoke it in the web.');
    return false;
  }
  out('Unpaired. The credential was deleted. Agents that were running are still running.');
  return true;
}
