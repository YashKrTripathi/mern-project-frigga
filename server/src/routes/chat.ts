import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import { chatLimiter } from '../middleware/rateLimiters.js';
import { askSchema, askHandler } from '../controllers/chatController.js';

/**
 * Question surface: rate limited (30/min, R5), body-validated (R12), and the only
 * endpoint that is allowed to spend OpenAI tokens. The agent's tool loop runs inside
 * the handler, so a runaway agent is bounded by MAX_ITERATIONS, not by a timer.
 */
export const chatRouter = Router();

chatRouter.post('/', chatLimiter, validate({ body: askSchema }), askHandler);
