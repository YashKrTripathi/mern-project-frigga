import { checkAccess } from '../routes/github.js';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { Repo } from '../models/Repo.js';
import { readValidated, objectIdSchema } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { badRequest, notFound } from '../utils/httpError.js';
import { runAgent, ANSWER_MODEL, INSUFFICIENT_CONTEXT_MESSAGE } from '../services/agent.js';
import { recordQuery } from '../services/auditor.js';

/**
 * The single question endpoint (R5, R6, R7, R9).
 *
 * WHY the response carries sources[] and toolsUsed[]: an answer with no citations is
 * a claim, and a claim about someone's code is worth nothing. The client renders both
 * lists, so a reader can check the line the model means without trusting the model.
 *
 * WHY every outcome is audited, including the error path: R7 is about the trail, not
 * about success. A failed query is exactly the kind of event an audit wants to see.
 */

export const askSchema = z.object({
  repoId: objectIdSchema,
  /** 1000 characters: long enough for a real question, short enough to bound token cost. */
  question: z.string().trim().min(3, 'Question is too short to be a question.').max(1000, 'Question must be 1000 characters or fewer.')
});

export const askHandler = asyncHandler(async (request: Request, response: Response) => {
  const startedAt = Date.now();
  const { repoId, question } = readValidated<{ repoId: string; question: string }>(request, 'body');
  const repo = await Repo.findById(repoId);
  if (!repo || repo.workspace !== request.workspace) throw notFound('No repository with that id. Ingest it first.', 'REPO_NOT_FOUND');
  if (repo.githubId) await checkAccess(request.github, repo.name, repo.githubId);
  if (repo.status !== 'ready') {
    throw badRequest(`This repository is not indexed yet (status: ${repo.status}). Wait for ingestion to finish.`, 'REPO_NOT_READY');
  }

  try {
    const result = await runAgent(repo, question);
    const responseTimeMs = Date.now() - startedAt;
    await recordQuery({
      repoId: repo._id,
      repoName: repo.name,
      question,
      toolsUsed: result.toolsUsed,
      responseTimeMs,
      tokenCount: result.tokenCount,
      iterations: result.iterations,
      outcome: result.outcome
    });

    response.json({
      answer: result.answer,
      sources: result.sources,
      toolsUsed: result.toolsUsed,
      meta: {
        model: ANSWER_MODEL,
        outcome: result.outcome,
        iterations: result.iterations,
        tokenCount: result.tokenCount,
        responseTimeMs,
        /** R6: the UI labels this answer as machine-generated because the API says so. */
        aiGenerated: true,
        aiGeneratedLabel: 'AI-generated answer from indexed repository content. Verify against the cited lines.'
      }
    });
  } catch (error) {
    await recordQuery({
      repoId: repo._id,
      repoName: repo.name,
      question,
      toolsUsed: [],
      responseTimeMs: Date.now() - startedAt,
      tokenCount: 0,
      iterations: 0,
      outcome: 'error'
    });
    throw error;
  }
});

/** Exposed so a test can assert the exact refusal string travels through the API unchanged (R9). */
export const refusalText = INSUFFICIENT_CONTEXT_MESSAGE;
