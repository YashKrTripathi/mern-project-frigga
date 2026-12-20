import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from '../utils/logger.js';

/**
 * Mongoose connection with bounded retry.
 *
 * WHY: Atlas DNS warm-up and cold clusters regularly reject the first connection
 * attempt. A short bounded retry removes the most common false alarm; the bound
 * keeps a genuinely wrong MONGODB_URI from hanging the boot forever.
 */

export const MAX_CONNECT_ATTEMPTS = 5;
export const CONNECT_RETRY_BASE_MS = 500;

let connecting: Promise<typeof mongoose> | undefined;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function connectDatabase(): Promise<typeof mongoose> {
  if (connecting) return connecting;
  connecting = openWithRetry().finally(() => {
    connecting = undefined;
  });
  return connecting;
}

async function openWithRetry(): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
    try {
      const conn = await mongoose.connect(env.MONGODB_URI, {
        serverSelectionTimeoutMS: 8000,
        maxPoolSize: 10,
        autoIndex: false
      });
      logger.info({ attempt, db: conn.connection.name }, 'MongoDB connected');
      return conn;
    } catch (error) {
      lastError = error;
      const wait = CONNECT_RETRY_BASE_MS * 2 ** (attempt - 1);
      logger.warn({ attempt, retryInMs: wait, err: error }, 'MongoDB connection attempt failed');
      if (attempt < MAX_CONNECT_ATTEMPTS) await delay(wait);
    }
  }
  throw new Error(
    `Could not connect to MongoDB after ${MAX_CONNECT_ATTEMPTS} attempts. ` +
      'Check MONGODB_URI, the Atlas IP allowlist and that the cluster is running.',
    { cause: lastError }
  );
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
  logger.info('MongoDB connection closed');
}

export function databaseReady(): boolean {
  return mongoose.connection.readyState === 1;
}

/**
 * Create the indexes the schemas declare.
 *
 * WHY this has to exist at all: `autoIndex: false` above (the right setting for
 * production - it stops every process from racing an index build on first query), and
 * nothing else in the project ever asked MongoDB for those indexes. A schema that
 * declares an index which is never created is documentation pretending to be a
 * constraint: the unique guard in `models/Repo.ts` enforced nothing until this call
 * was added to the boot sequence.
 *
 * WHY `createIndexes` and never `syncIndexes`/`cleanIndexes`: those *drop* every index
 * the schema does not mention, which would silently delete an Atlas index you built by
 * hand. Creating is idempotent, dropping is not.
 *
 * Throws: the caller decides whether a missing index is fatal. It usually is not - the
 * API works, only the guard is weaker - but it must never be silent.
 */
export async function ensureIndexes(): Promise<string[]> {
  const ready: string[] = [];
  for (const name of mongoose.modelNames()) {
    const model = mongoose.model(name);
    try {
      await model.createIndexes();
      ready.push(name);
    } catch (error) {
      throw new Error(
        `Could not create the indexes declared on "${name}". If the message names an ` +
          `index-key conflict, an index with the same name but different options already ` +
          `exists: run db.${model.collection.name}.getIndexes() in Atlas and drop the old ` +
          `one, then restart.`,
        { cause: error }
      );
    }
  }
  logger.info({ models: ready }, 'indexes ensured');
  return ready;
}

/** True for MongoDB error 11000 (E11000), the duplicate-key the unique index reports. */
export function isDuplicateKeyError(error: unknown): boolean {
  const code = (error as { code?: unknown; cause?: { code?: unknown } } | null)?.code
    ?? (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return code === 11000;
}
