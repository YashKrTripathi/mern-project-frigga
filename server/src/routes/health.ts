import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { databaseReady } from '../config/db.js';

/**
 * Liveness probe. Deliberately tiny and dependency-free: a load balancer must be able
 * to ask "is the process up" without costing a database read or an API key call.
 * The database state is reported, but never turns the probe red on its own.
 *
 * `/health` and `/readyz` are two different questions and must not be merged: liveness
 * ("the process is running - do not restart it") answers 200 even with the database down,
 * because restarting a process cannot fix Atlas. Readiness ("send me traffic") goes red,
 * so a platform stops routing to an instance that can only produce 500s.
 */
export const healthRouter = Router();

const CONNECTION_STATES: Readonly<Record<number, string>> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting'
};

healthRouter.get('/health', (_request, response) => {
  response.json({
    status: 'ok',
    service: 'reposense-server',
    environment: env.NODE_ENV,
    database: CONNECTION_STATES[mongoose.connection.readyState] ?? 'disconnected',
    uptimeSeconds: Math.round(process.uptime())
  });
});

/**
 * Readiness probe for a load balancer or a deploy pipeline (200 ready / 503 not ready).
 *
 * WHY 503 and not 500: 503 means "this instance is fine, it just cannot serve yet", which
 * is what every orchestrator is looking for; 500 reads as a bug and can trigger a restart
 * loop. WHY it only checks the connection: every endpoint that matters (`/api/chat`,
 * ingest) is useless without MongoDB, and readiness must not depend on the OpenAI quota,
 * which is outside this process's control. No body is read, no key is called - a probe
 * that costs money gets disabled by whoever is woken up at 3am.
 */
healthRouter.get('/readyz', (_request, response) => {
  const ready = databaseReady();
  response.status(ready ? 200 : 503).json({
    ready,
    database: CONNECTION_STATES[mongoose.connection.readyState] ?? 'disconnected'
  });
});
