/** Its message is shown as is to whoever runs the command. Never put a token or a code in it. */
export class ConnectorError extends Error {
  override readonly name = 'ConnectorError';
}

/** `code` of a system error, such as `EACCES`. The message is left out: it may carry paths or data. */
export function systemCode(error: unknown): string {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code } = cause as NodeJS.ErrnoException;
    if (typeof code === 'string' && /^\w{1,64}$/.test(code)) return code;
  }
  return error instanceof Error ? error.name : 'unknown error';
}
