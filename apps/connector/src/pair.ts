import { hostname } from 'node:os';
import {
  LIMITS,
  nameText,
  PairingCodeSchema,
  PROTOCOL_VERSION,
  type HostOs,
  type PairResponse,
} from '@crewboard/protocol';
import { pairHost, RequestError, unpairHost } from './client.js';
import { readConfig } from './config.js';
import { CONNECTOR_VERSION, type Context } from './context.js';
import {
  connectorFolder,
  credentialsFile,
  hasCredentials,
  rotateAtFrom,
  writeCredentials,
} from './credentials.js';
import { ConnectorError } from './errors.js';
import { preparePrivateFolder } from './private-folder.js';
import { parseServer } from './server.js';

function currentOs(): HostOs {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'linux') return 'linux';
  throw new ConnectorError(`Crewboard does not support ${process.platform}.`);
}

function pairingFailure(error: unknown): unknown {
  if (!(error instanceof RequestError)) return error;
  if (error.code === 'pairing_code_invalid') {
    return new ConnectorError(
      'The code is not valid: it lasts 10 minutes, works once and a newer one replaces it. Ask for another in the web.',
    );
  }
  if (error.code === 'limit_reached') {
    return new ConnectorError(
      'The organization has too many hosts. Revoke one in the web and use the same code again.',
    );
  }
  if (error.status !== null && error.status >= 400 && error.status < 500) {
    return new ConnectorError(`Not paired: ${error.reason}.`);
  }
  return new ConnectorError(
    `Not paired: ${error.reason}. If a host that never connected appears in the web, revoke it. ` +
      'Then ask for another code.',
  );
}

/** Nobody else has the token, so if it cannot be saved the host must not stay active. */
async function undoPairing(server: string, deviceToken: string): Promise<string> {
  try {
    await unpairHost({ server, deviceToken });
    return 'The host was revoked. Fix the problem and ask for another code.';
  } catch {
    return 'The host could not be revoked either: revoke it in the web.';
  }
}

export async function pair(
  context: Context,
  options: { server: string; label?: string | undefined },
): Promise<void> {
  const { env, out, err } = context;
  // Everything that can fail here is checked before asking for the code.
  const server = parseServer(options.server);
  const os = currentOs();
  const label = nameText(LIMITS.hostLabel).safeParse(options.label ?? hostname());
  if (!label.success) {
    throw new ConnectorError(
      `The name of the host must have 1 to ${LIMITS.hostLabel} visible characters. Set it with --label.`,
    );
  }
  const folder = connectorFolder(env);
  if (await hasCredentials(folder)) {
    throw new ConnectorError('This machine is already paired. Run "crewboard unpair" first.');
  }
  await preparePrivateFolder(folder);
  const { repositories } = await readConfig(folder);

  err(`This machine will appear as "${label.data}" in ${server}.`);
  err('Pairing code:');
  const code = PairingCodeSchema.safeParse(await context.readLine());
  if (!code.success) {
    throw new ConnectorError('That is not a pairing code. It looks like 7K3M-Q9TX-2BHD.');
  }

  let paired: PairResponse;
  try {
    paired = await pairHost(
      { server },
      {
        schemaVersion: PROTOCOL_VERSION,
        code: code.data,
        label: label.data,
        os,
        connectorVersion: CONNECTOR_VERSION,
      },
    );
  } catch (error) {
    throw pairingFailure(error);
  }

  const { orgId, hostId, deviceToken } = paired;
  try {
    await writeCredentials(folder, {
      server,
      orgId,
      hostId,
      deviceToken,
      rotateAt: rotateAtFrom(paired.rotateAfterSeconds),
    });
  } catch (error) {
    const reason =
      error instanceof ConnectorError ? error.message : 'Could not save the credential.';
    throw new ConnectorError(`${reason} ${await undoPairing(server, deviceToken)}`);
  }

  out(`Paired with "${paired.organizationName}", as a host of ${paired.ownerDisplayName}.`);
  out('If you do not recognize them, run "crewboard unpair" now.');
  out(
    `The credential is in ${credentialsFile(folder)}. Other users of this machine cannot read it,`,
  );
  out('but any program that you run can, including your agents.');
  if (repositories.length > 0) {
    // They may have been chosen for another organization.
    const refs = repositories.map(({ localRef }) => localRef).join(', ');
    out(`This organization will see your agents in: ${refs}. See "crewboard repositories".`);
  } else {
    out('Nothing about your agents is published until you run "crewboard repositories add".');
  }
  out('Run "crewboard start" to connect.');
}
