import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env, describeSecret } from './config/env.js';
import { connectDatabase, disconnectDatabase, ensureIndexes } from './config/db.js';
import { reconcileInterruptedIngestion } from './services/ingester.js';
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

/**
 * Put the database back into a state the code assumes, before the first request.
 *
 * WHY indexes are created here: `autoIndex` is off, so an index exists only if someone
 * asks for it - and until now nobody did, which left the unique guard on `Repo` as a
 * comment. Creating is idempotent, so this is cheap on every boot.
 *
 * WHY a failure is logged and not fatal: a half-migrated collection (an old index with
 * the same name but different options) is an operator problem with a documented fix, and
 * taking the whole API down over it would punish the users for it. The log says exactly
 * which guarantee is weaker until it is fixed.
 */
async function prepareDatabase(): Promise<void> {
  try {
    await ensureIndexes();
  } catch (error: unknown) {
    logger.error(
      { err: error },
      'index creation failed - the API works, but "one pending ingest per URL" is NOT enforced by the database until this is fixed'
    );
  }

  const interrupted = await reconcileInterruptedIngestion();
  if (interrupted > 0) {
    logger.warn({ interrupted }, 'stale pending repositories marked failed');
  }
}

async function main(): Promise<void> {
  await connectDatabase();
  await prepareDatabase();
  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        environment: env.NODE_ENV,
        allowedOrigins: env.CLIENT_ORIGIN,
        openAiKey: describeSecret(env.OPENAI_API_KEY),
        chatLimit: `${String(env.CHAT_RATE_LIMIT_MAX)} / ${String(env.CHAT_RATE_LIMIT_WINDOW_MS)}ms`,
        ingestLimit: `${String(env.INGEST_RATE_LIMIT_MAX)} / ${String(env.INGEST_RATE_LIMIT_WINDOW_MS)}ms`,
        // Worth logging because a wrong value is invisible otherwise: behind a proxy with
        // 0 hops every user shares one rate-limit bucket; with too many, anyone can spoof.
        trustProxyHops: env.TRUST_PROXY_HOPS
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
