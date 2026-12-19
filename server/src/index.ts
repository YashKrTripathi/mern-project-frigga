import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env, describeSecret } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { logger } from './utils/logger.js';

/**
 * Process bootstrap.
 *
 * Importing `config/env.js` is itself the startup validation: the schema is parsed at
 * module load, so a missing OPENAI_API_KEY or a malformed MONGODB_URI kills the process
 * here, before a single request is accepted, with a message that names the variable.
 * That is the difference between "fails at startup" and "fails at 2am on the first query".
 *
 * WHY the database connects before listen(): answering a question with an unconnected
 * pool produces a confusing 500 for the first users and hides the real misconfiguration.
 */

const FORCE_EXIT_MS = 5_000;

function shutdown(server: Server, signal: string): void {
  logger.info({ signal }, 'shutting down');
  server.close(() => {
    void disconnectDatabase().finally(() => process.exit(0));
  });
  // A stuck keep-alive connection must not hold a container open past its grace period.
  setTimeout(() => process.exit(0), FORCE_EXIT_MS).unref();
}

async function main(): Promise<void> {
  await connectDatabase();
  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        environment: env.NODE_ENV,
        allowedOrigins: env.CLIENT_ORIGIN,
        openAiKey: describeSecret(env.OPENAI_API_KEY),
        chatLimit: `${String(env.CHAT_RATE_LIMIT_MAX)} / ${String(env.CHAT_RATE_LIMIT_WINDOW_MS)}ms`,
        ingestLimit: `${String(env.INGEST_RATE_LIMIT_MAX)} / ${String(env.INGEST_RATE_LIMIT_WINDOW_MS)}ms`
      },
      'RepoSense server listening'
    );
  });

  process.on('SIGINT', () => shutdown(server, 'SIGINT'));
  process.on('SIGTERM', () => shutdown(server, 'SIGTERM'));
  process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'unhandled promise rejection'));
  process.on('uncaughtException', (error) => {
    logger.error({ err: error }, 'uncaught exception');
    process.exit(1);
  });
}

void main().catch((error: unknown) => {
  logger.error({ err: error }, 'startup failed');
  process.exit(1);
});
