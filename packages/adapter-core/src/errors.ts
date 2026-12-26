import type { AdapterErrorCode } from '@crewboard/protocol';

/** Whether the failed operation may have changed something outside the connector. */
export type AdapterEffect = 'none' | 'unknown';

/**
 * The only error an adapter throws on purpose. It takes no message or cause: runtime messages can
 * contain absolute paths and this error ends up in logs.
 */
export class AdapterError extends Error {
  override readonly name = 'AdapterError';
  readonly code: AdapterErrorCode;
  readonly effect: AdapterEffect;

  constructor(code: AdapterErrorCode, effect: AdapterEffect) {
    super(`Adapter operation failed: ${code}`);
    this.code = code;
    this.effect = effect;
  }
}

/** Anything that is not an explicit "no effect" is uncertain, including unexpected exceptions. */
export const effectOf = (error: unknown): AdapterEffect =>
  error instanceof AdapterError ? error.effect : 'unknown';
