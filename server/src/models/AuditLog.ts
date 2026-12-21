import { Schema, model, type HydratedDocument, type Types } from 'mongoose';

/**
 * Governance record for every agent query (R7 - shadow AI, R11 - privacy).
 *
 * Logs include a redacted question excerpt, repo identifier and tool use.
 * Never log tokens or session cookies. Redaction cannot detect every secret.
 */

export const AUDIT_QUESTION_MAX_CHARS = 200;
export const AGENT_TOOLS = ['semantic_search', 'read_file', 'list_files'] as const;
export type AgentToolName = (typeof AGENT_TOOLS)[number];

export interface AuditLogAttrs {
  timestamp: Date;
  repoId?: Types.ObjectId;
  repoName?: string;
  question: string;
  toolsUsed: AgentToolName[];
  responseTimeMs: number;
  tokenCount: number;
  iterations: number;
  outcome: 'answered' | 'insufficient_context' | 'error';
}

export interface AuditLogDoc extends HydratedDocument<AuditLogAttrs> {
  _id: Types.ObjectId;
}

const auditLogSchema = new Schema<AuditLogAttrs>(
  {
    timestamp: { type: Date, default: () => new Date(), index: true },
    repoId: { type: Schema.Types.ObjectId, ref: 'Repo', index: true },
    repoName: { type: String, trim: true, maxlength: 200 },
    /** Truncated by design: the log is evidence, not a copy of user data (R11). */
    question: { type: String, required: true, trim: true, maxlength: AUDIT_QUESTION_MAX_CHARS },
    toolsUsed: { type: [String], enum: AGENT_TOOLS, default: [] },
    responseTimeMs: { type: Number, required: true, min: 0 },
    tokenCount: { type: Number, required: true, min: 0 },
    iterations: { type: Number, required: true, min: 0 },
    outcome: { type: String, enum: ['answered', 'insufficient_context', 'error'], required: true }
  },
  { timestamps: true, versionKey: false }
);

/** The retention story documented in README: query metadata only, oldest first to prune. */
auditLogSchema.index({ timestamp: -1 });

export const AuditLog = model<AuditLogAttrs>('AuditLog', auditLogSchema);

export function truncateQuestion(question: string): string {
  return question.slice(0, AUDIT_QUESTION_MAX_CHARS);
}
