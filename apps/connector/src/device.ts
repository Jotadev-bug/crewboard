import { RequestError, rotateToken, type DeviceAddress } from './client.js';
import {
  isRotationDue,
  readCredentials,
  rotateAtFrom,
  writeCredentials,
  type Credentials,
} from './credentials.js';
import { ConnectorError } from './errors.js';

/** The credential of a running connector, which changes while several requests use it. */
export class Device {
  #credentials: Credentials;
  #nextRotation = 0;

  constructor(
    readonly folder: string,
    credentials: Credentials,
    readonly signal: AbortSignal,
    /** Between attempts to rotate. */
    readonly rotateRetryMs: number,
  ) {
    this.#credentials = credentials;
  }

  get hostId(): string {
    return this.#credentials.hostId;
  }

  /** Throws `ConnectorError` if the server no longer accepts the credential, which is final. */
  async call<T>(request: (address: DeviceAddress) => Promise<T>): Promise<T> {
    const used = this.#credentials;
    try {
      return await request({ ...used, signal: this.signal });
    } catch (error) {
      if (!(error instanceof RequestError) || !error.unauthenticated) throw error;
      // It was sent just before the token was replaced, here or by another `start`.
      if (this.#credentials.deviceToken !== used.deviceToken || (await this.#reload())) {
        throw new RequestError('the credential has just been replaced');
      }
      throw new ConnectorError(
        'The server no longer accepts this machine: its host was revoked or its credential expired or was replaced. ' +
          'Run "crewboard unpair" and then "crewboard pair". ' +
          'If nobody revoked the old host, revoke it in the web: someone else may have its credential.',
      );
    }
  }

  /** Only a newer token of the same pairing. What was typed at the start was not for another one. */
  async #reload(): Promise<boolean> {
    const saved = await readCredentials(this.folder).catch(() => null);
    if (!saved || saved.deviceToken === this.#credentials.deviceToken) return false;
    this.#assertSamePairing(saved);
    this.#credentials = saved;
    return true;
  }

  #assertSamePairing({ server, orgId, hostId }: Credentials): void {
    const current = this.#credentials;
    if (server === current.server && orgId === current.orgId && hostId === current.hostId) return;
    throw new ConnectorError(
      'This machine was paired again while this was running. Run "crewboard start" again to use the new pairing.',
    );
  }

  /** Throws `ConnectorError` if this machine was unpaired, or paired again, since the start. */
  async assertStillPaired(): Promise<void> {
    const saved = await readCredentials(this.folder);
    if (!saved) throw new ConnectorError('The saved credential is damaged.');
    this.#assertSamePairing(saved);
  }

  /**
   * Returns why it could not, or null. The current token works until the first heartbeat with the
   * new one, so any failure can wait.
   */
  async rotateIfDue(): Promise<string | null> {
    const current = this.#credentials;
    if (!isRotationDue(current.rotateAt) || performance.now() < this.#nextRotation) return null;
    this.#nextRotation = performance.now() + this.rotateRetryMs;
    // Otherwise the new token would be written over another pairing, or after an "unpair".
    await this.assertStillPaired();
    let renewed: Credentials;
    try {
      const rotated = await this.call(rotateToken);
      renewed = {
        ...current,
        deviceToken: rotated.deviceToken,
        rotateAt: rotateAtFrom(rotated.rotateAfterSeconds),
      };
    } catch (error) {
      if (error instanceof RequestError) return error.reason;
      throw error;
    }
    try {
      // Saved before it is used. Otherwise a crash would leave only the old one, already revoked.
      await writeCredentials(this.folder, renewed);
    } catch (error) {
      if (error instanceof ConnectorError) return error.message;
      throw error;
    }
    this.#credentials = renewed;
    return null;
  }
}
