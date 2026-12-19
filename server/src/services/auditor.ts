import { AuditLog, truncateQuestion, type AgentToolName } from '../models/AuditLog.js';
import { redactSecrets } from './redactor.js';
import { logger } from '../utils/logger.js';
import type { Types } from 'mongoose';

/**
 * R7 - every agent query leaves an audit record, R11 - and nothing personal.
 *
 * WHY the question is redacted before it is stored: users paste stack traces and
 * config files into the question box. The audit trail must not become the one place
 * where a leaked key is copied back into the database in clear text.
 *
 * WHY the write never throws: an audit failure is an operator problem, not a reason
 * to fail the user's answer. The failure is logged loudly instead.
 */

export interface AuditRecord {
  readonly repoId?: Types.ObjectId;
  readonly repoName?: string;
  readonly question: string;
  readonly toolsUsed: readonly AgentToolName[];
  readonly responseTimeMs: number;
  readonly tokenCount: number;
  readonly iterations: number;
  readonly outcome: 'answered' | 'insufficient_context' | 'error';
}

export async function recordQuery(record: AuditRecord): Promise<void> {
  try {
    await AuditLog.create({
      timestamp: new Date(),
      repoId: record.repoId,
      repoName: record.repoName,
      question: truncateQuestion(redactSecrets(record.question)),
      toolsUsed: [...record.toolsUsed],
      responseTimeMs: Math.max(0, Math.round(record.responseTimeMs)),
      tokenCount: Math.max(0, Math.round(record.tokenCount)),
      iterations: record.iterations,
      outcome: record.outcome
    });
  } catch (error) {
    logger.error({ err: error, outcome: record.outcome }, 'audit write failed - the query is not recorded');
  }
}

/** Used by /api/audit to show the trail; counts only, so no question text leaves the server. */
export async function auditSummary(repoId: Types.ObjectId): Promise<{ queries: number; lastQuery: Date | null }> {
  const rows = await AuditLog.aggregate<{ queries: number; lastQuery: Date | null }>([
    { $match: { repoId } },
    { $group: { _id: null, queries: { $sum: 1 }, lastQuery: { $max: '$timestamp' } } }
  ]);
  const row = rows[0];
  return { queries: row?.queries ?? 0, lastQuery: row?.lastQuery ?? null };
}
