import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { connect } from './database.js';
import { serializeError } from './logging.js';
import { EXPIRY_INTERVAL_MS, expireCommands } from './modules/runs/expiry.js';
import { deleteExpired } from './modules/auth/sessions.js';

/** Docker kills the process after 10 seconds. */
const EXIT_DEADLINE_MS = 9_000;
const DAY_MS = 24 * 60 * 60 * 1000;

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  let onIdleError: (error: Error) => void = () => {};
  const { db, close } = connect(config.databaseUrl, (error) => onIdleError(error));
  const app = await buildApp({ config, db });
  onIdleError = (err) => app.log.warn({ err }, 'idle database connection lost');
  app.addHook('onClose', close);

  const cleanUp = () =>
    deleteExpired(db).catch((err: unknown) => app.log.error({ err }, 'session cleanup failed'));
  const timer = setInterval(cleanUp, DAY_MS);
  app.addHook('onClose', () => clearInterval(timer));

  // One round after another, never two at once.
  let expiry: NodeJS.Timeout | undefined;
  let closing = false;
  const expire = async () => {
    await expireCommands(db, app.log).catch((err: unknown) =>
      app.log.error({ event: 'commands.expiry_failed', err }, 'commands not expired'),
    );
    if (!closing) expiry = setTimeout(() => void expire(), EXPIRY_INTERVAL_MS);
  };
  app.addHook('preClose', async () => {
    closing = true;
    clearTimeout(expiry);
  });

  const stop = () => {
    // A query may outlive the request that started it. PostgreSQL undoes what was not committed.
    setTimeout(() => process.exit(1), EXIT_DEADLINE_MS).unref();
    void app.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await app.close();
    throw error;
  }
  void cleanUp();
  void expire();
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ConfigError ? error.message : JSON.stringify(serializeError(error)),
  );
  process.exitCode = 1;
});
