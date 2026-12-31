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

  async #reload(): Promise<boolean> {
    const saved = await readCredentials(this.folder).catch(() => null);
    if (!saved || saved.deviceToken === this.#credentials.deviceToken) return false;
    this.#credentials = saved;
    return true;
  }

  /**
   * Returns why it could not, or null. The current token works until the first heartbeat with the
   * new one, so any failure can wait.
   */
  async rotateIfDue(): Promise<string | null> {
    const current = this.#credentials;
    if (!isRotationDue(current.rotateAt) || performance.now() < this.#nextRotation) return null;
    this.#nextRotation = performance.now() + this.rotateRetryMs;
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
