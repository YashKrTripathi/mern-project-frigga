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
