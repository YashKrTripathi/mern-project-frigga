import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../config/env.js';

/**
 * Liveness probe. Deliberately tiny and dependency-free: a load balancer must be able
 * to ask "is the process up" without costing a database read or an API key call.
 * The database state is reported, but never turns the probe red on its own.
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
