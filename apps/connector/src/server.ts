import { ConnectorError } from './errors.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The device token travels to this origin, so anything unusual is refused (ADR-010, section 9). */
export function parseServer(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (
    !url ||
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    /[?#]/.test(text)
  ) {
    throw new ConnectorError(
      'The server must be an origin, such as https://crewboard.example.com, without a path or a user.',
    );
  }
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
    throw new ConnectorError('The server must use https. Only localhost can use http.');
  }
  return url.origin;
}
