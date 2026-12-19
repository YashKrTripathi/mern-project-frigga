/**
 * Secret redaction (R2 - data poisoning, R10 - data leakage, R11 - privacy).
 *
 * WHY this runs BEFORE chunking and embedding: a credential committed to a public
 * repository must never end up in an embedding vector, in a Mongo document, or in
 * a prompt sent to the model. Once it has been embedded, the secret is
 * recoverable by anyone who can query the index, so this is a one-way gate, not a
 * display filter.
 *
 * Note: redaction is deliberately lossy and conservative. A false positive costs
 * one line of context; a false negative leaks a live credential.
 */

export const REDACTED_TOKEN = '[REDACTED]';

export interface RedactionResult {
  readonly text: string;
  readonly total: number;
  readonly byRule: Readonly<Record<string, number>>;
}

interface SecretRule {
  readonly name: string;
  readonly pattern: RegExp;
  /** Keep the surrounding key name so the developer still recognises what was hidden. */
  readonly keep?: (match: RegExpExecArray) => string;
}

/** Prefix kept in front of the token, e.g. `API_KEY = ` so the file still reads correctly. */
function keepKeyAndSeparator(match: RegExpExecArray): string {
  const key = match[1] ?? '';
  const separator = match[2] ?? ': ';
  return `${key}${separator}${REDACTED_TOKEN}`;
}

const KEY_VALUE_RULE: SecretRule = {
  name: 'key-value',
  // WHY not one greedy pattern: the value is bounded to quotes or a single
  // unquoted token so a long config file cannot backtrack explosively.
  pattern:
    /\b(api[_-]?key|apikey|api[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|secret|password|passwd|pwd|token|credential|bearer)\b(\s*[:=]\s*)("[^"\r\n]{3,}"|'[^'\r\n]{3,}'|[A-Za-z0-9+/=_.\-]{3,})/gi,
  keep: keepKeyAndSeparator
};

const SECRET_RULES: readonly SecretRule[] = [
  {
    name: 'pem-private-key',
    pattern: /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE)-----[\s\S]*?-----END [A-Z0-9 ]*(?:PRIVATE KEY|CERTIFICATE)-----/g
  },
  { name: 'openai-key', pattern: /\bsk-(?:proj-|svc\.|prod-)?[A-Za-z0-9_-]{16,}\b/g },
  { name: 'anthropic-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
  { name: 'aws-access-key', pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  { name: 'aws-secret-key', pattern: /(?:aws|secret)[_-]?(?:secret|access)[_-]?key(?:[_-]?id)?\s*[:=]\s*["']?[A-Za-z0-9/+=]{30,}["']?/gi },
  { name: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { name: 'slack-token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { name: 'stripe-key', pattern: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { name: 'sendgrid-key', pattern: /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: 'huggingface-token', pattern: /\bhf_[A-Za-z0-9]{20,}\b/g },
  { name: 'telegram-bot-token', pattern: /\b\d{8,10}:AA[A-Za-z0-9_-]{20,}\b/g },
  KEY_VALUE_RULE
];

interface Tally {
  total: number;
  readonly counts: Record<string, number>;
}

/**
 * One rule at a time, with an explicit exec loop instead of String.replace: the
 * `keep` formatters need the capture groups of the rule that matched, and doing
 * the loop by hand keeps that unambiguous (and never recurses on replacement
 * text, which is how a `[REDACTED]` marker could otherwise be re-matched).
 */
function applyRule(text: string, rule: SecretRule, tally: Tally): string {
  const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
  let output = '';
  let cursor = 0;
  let match: RegExpExecArray | null = pattern.exec(text);

  while (match !== null) {
    output += text.slice(cursor, match.index);
    output += rule.keep ? rule.keep(match) : REDACTED_TOKEN;
    tally.total += 1;
    tally.counts[rule.name] = (tally.counts[rule.name] ?? 0) + 1;
    cursor = match.index + (match[0].length || 1);
    if (match[0].length === 0) pattern.lastIndex += 1;
    match = pattern.exec(text);
  }

  return output + text.slice(cursor);
}

/** Scan and redact one file body. Pure - no I/O, safe to unit test with fake keys. */
export function redactSecretsDetailed(source: string): RedactionResult {
  const tally: Tally = { total: 0, counts: {} };
  let text = source;
  for (const rule of SECRET_RULES) {
    text = applyRule(text, rule, tally);
  }
  return { text, total: tally.total, byRule: tally.counts };
}

export function redactSecrets(source: string): string {
  return redactSecretsDetailed(source).text;
}

export function containsSecrets(source: string): boolean {
  return redactSecretsDetailed(source).total > 0;
}

/**
 * Escape a delimiter that an ingested file could use to break out of the
 * <code_context> wrapper in the agent prompt (R1 - adversarial content).
 */
export function neutralizeContextDelimiters(source: string): string {
  return source
    .replace(/<\/?\s*code_context[^>]*>/gi, (match) => match.replace(/[<>]/g, ''))
    .slice(0, 200000);
}
