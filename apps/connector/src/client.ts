import {
  CommandReceiptResponseSchema,
  ErrorResponseSchema,
  InventoryResponseSchema,
  LIMITS,
  PairResponseSchema,
  PROTOCOL_VERSION,
  RotateTokenResponseSchema,
  type CommandReceipt,
  type CommandState,
  type HeartbeatRequest,
  type InventoryRequest,
  type PairRequest,
  type PairResponse,
  type RotateTokenResponse,
} from '@crewboard/protocol';
import { ConnectorError, systemCode } from './errors.js';

const REQUEST_TIMEOUT_MS = 10_000;
/** The server keeps the request for up to 20 s while there are no orders. */
const ORDER_TIMEOUT_MS = 30_000;

/** The expected answer did not arrive. The server may have done what was asked. */
export class RequestError extends Error {
  override readonly name = 'RequestError';

  constructor(
    /** Safe to print: never text chosen by the server. */
    readonly reason: string,
    readonly status: number | null = null,
    /** Error code of the Crewboard API. Null if something else answered, such as a proxy. */
    readonly code: string | null = null,
  ) {
    super(reason);
  }

  /** The only answer that stops the connector (ADR-010, section 9). */
  get unauthenticated(): boolean {
    return this.status === 401 && this.code === 'unauthenticated';
  }
}

export interface ServerAddress {
  server: string;
  signal?: AbortSignal | undefined;
}

export interface DeviceAddress extends ServerAddress {
  deviceToken: string;
}

async function readLimited(response: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > LIMITS.webBodyBytes) throw new RequestError('the answer is too large');
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

function toRequestError(status: number, text: string): RequestError {
  const parsed = ErrorResponseSchema.safeParse(parseJson(text));
  const code = parsed.success ? parsed.data.error.code : null;
  const shown = code !== null && /^[a-z_]+$/.test(code) ? `: ${code}` : '';
  return new RequestError(`the server answered ${status}${shown}`, status, code);
}

async function exchange(
  path: string,
  { server, signal, deviceToken }: ServerAddress & { deviceToken?: string },
  body?: PairRequest | HeartbeatRequest | InventoryRequest | CommandReceipt,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<{ status: number; text: string }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(`${server}/api/v1/connector/${path}`, {
      method: 'POST',
      // The token and the code must not reach any other place.
      redirect: 'error',
      headers: {
        accept: 'application/json',
        ...(deviceToken !== undefined && { authorization: `Bearer ${deviceToken}` }),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : null,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return { status: response.status, text: await readLimited(response) };
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(`no answer from the server (${systemCode(error)})`);
  }
}

async function post(
  path: string,
  expectedStatus: number,
  address: ServerAddress & { deviceToken?: string },
  body?: Parameters<typeof exchange>[2],
): Promise<unknown> {
  const { status, text } = await exchange(path, address, body);
  if (status !== expectedStatus) throw toRequestError(status, text);
  return parseJson(text);
}

/** With a status, there was an answer: repeating the request would not help. */
export const invalidAnswer = (status: number | null = null) =>
  new RequestError('the answer of the server is not valid', status);

export async function pairHost(
  address: ServerAddress,
  request: PairRequest,
): Promise<PairResponse> {
  const parsed = PairResponseSchema.safeParse(await post('pair', 201, address, request));
  if (!parsed.success) throw invalidAnswer();
  return parsed.data;
}

export async function rotateToken(address: DeviceAddress): Promise<RotateTokenResponse> {
  const parsed = RotateTokenResponseSchema.safeParse(await post('rotate', 201, address));
  if (!parsed.success) throw invalidAnswer();
  return parsed.data;
}

export async function unpairHost(address: DeviceAddress): Promise<void> {
  await post('unpair', 204, address);
}

export async function sendHeartbeat(
  address: DeviceAddress,
  heartbeat: HeartbeatRequest,
): Promise<void> {
  await post('heartbeat', 204, address, heartbeat);
}

export async function sendInventory(
  address: DeviceAddress,
  inventory: InventoryRequest,
): Promise<void> {
  const answer = await post('inventory', 200, address, inventory);
  if (!InventoryResponseSchema.safeParse(answer).success) throw invalidAnswer();
}

/** What the server answered, still to be validated. Null if there are no orders. */
export async function nextCommand(address: DeviceAddress): Promise<unknown> {
  const { status, text } = await exchange('commands/next', address, undefined, ORDER_TIMEOUT_MS);
  if (status === 204) return null;
  if (status !== 200) throw toRequestError(status, text);
  const received = parseJson(text);
  if (typeof received !== 'object' || received === null) throw invalidAnswer(status);
  if ('schemaVersion' in received && received.schemaVersion !== PROTOCOL_VERSION) {
    throw new ConnectorError('The server uses another version of the protocol. Update Crewboard.');
  }
  return received;
}

/** Returns the state in which the server has the order. */
export async function sendReceipt(
  address: DeviceAddress,
  commandId: string,
  receipt: CommandReceipt,
): Promise<CommandState> {
  const answer = await post(`commands/${commandId}/result`, 200, address, receipt);
  const parsed = CommandReceiptResponseSchema.safeParse(answer);
  if (!parsed.success || parsed.data.commandId !== commandId) throw invalidAnswer(200);
  return parsed.data.state;
}
