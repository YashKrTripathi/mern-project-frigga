import { fileURLToPath } from 'node:url';
import { githubRouter, workspace } from './routes/github.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import mongoSanitize from 'express-mongo-sanitize';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { requestId } from './middleware/request-id.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.js';
import { reposRouter } from './routes/repos.js';
import { chatRouter } from './routes/chat.js';

/**
 * Middleware order is the security design, so it is written top-to-bottom on purpose:
 *
 *  1. helmet        - safe response headers (R10, R12).
 *  2. cors          - fixed allowlist; no `origin: true`, never a wildcard (R10).
 *  3. json, 1mb cap - a 50 MB body is a denial-of-service attempt, not a request (R12).
 *  4. mongoSanitize - strips `$`/`.` keys before anything reaches Mongoose, so
 *                     operator-query injection cannot survive validation (R12).
 *  5. requestId     - one id per request, echoed back and attached to every log line.
 *  6. access log    - metadata only; no bodies, no questions (R7, R11).
 *  7. routes        - each router adds its own limiter and Zod schema (R5, R12).
 *  8. 404 then error handler - the error handler is always last, or Express skips it.
 */
export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Number of proxy hops to believe, from TRUST_PROXY_HOPS (default 0 = believe none).
  // 0 behaves exactly like `false`: req.ip is the socket address, so a client cannot
  // forge X-Forwarded-For to escape a limiter bucket (R5, R10). Set it to the real hop
  // count (1 for nginx on the same host) when a proxy in front rewrites the address,
  // otherwise every user of that proxy shares one bucket. Never `true`.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  app.use(helmet());
  app.use(
    cors({
      origin: env.CLIENT_ORIGIN,
      methods: ['GET', 'POST', 'DELETE'],
      credentials: false,
      maxAge: 600
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(mongoSanitize({ replaceWith: '_' }));
  app.use(requestId);
  app.use(accessLog);

  app.use('/api', healthRouter);
  app.use('/api', workspace);
  app.use('/api/github', githubRouter);
  app.use('/api/repos', reposRouter);
  app.use('/api/chat', chatRouter);

  // A single web service can serve the same Vite build as the nginx deployment.
  // Only expose generated assets, never the project directory or server configuration.
  if (process.env.SERVE_CLIENT === 'true') {
    const root = fileURLToPath(new URL('../../client/dist/', import.meta.url));
    app.use(express.static(root, { index: 'index.html', dotfiles: 'deny' }));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

function accessLog(request: express.Request, response: express.Response, next: express.NextFunction): void {
  const startedAt = Date.now();
  response.on('finish', () => {
    logger.info(
      {
        requestId: request.requestId,
        method: request.method,
        path: request.path,
        status: response.statusCode,
        durationMs: Date.now() - startedAt
      },
      'request'
    );
  });
  next();
}
