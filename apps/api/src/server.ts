import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { connect } from './database.js';
import { serializeError } from './logging.js';
import { deleteExpired } from './modules/auth/sessions.js';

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

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void app.close());
  }
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    await app.close();
    throw error;
  }
  void cleanUp();
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ConfigError ? error.message : JSON.stringify(serializeError(error)),
  );
  process.exitCode = 1;
});
