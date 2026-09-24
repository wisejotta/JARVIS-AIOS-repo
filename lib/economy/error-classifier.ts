// ============================================================================
// Error Classifier
// ============================================================================
// "Don't do: API failed -> retry -> retry -> retry -> retry." A failure's
// category decides what happens next, not a blanket retry policy. Pattern
// matching on the error message is a pragmatic starting point — tool
// implementations don't currently carry structured error codes, so this
// reads the message text. A tool that wants precise classification can
// throw an Error whose message includes one of the recognized markers
// (e.g. "PERMISSION:", "RATE_LIMIT:") to short-circuit the heuristics.
// ============================================================================

import type { ClassifiedError, ErrorCategory } from '../types';

const RATE_LIMIT_BACKOFF_MS = 2_000;

const PATTERNS: [RegExp, ErrorCategory][] = [
  [/^RATE_LIMIT:|rate limit|too many requests|429/i, 'rate_limit'],
  [/^AUTH:|unauthorized|invalid api key|401|forbidden.*credential/i, 'auth'],
  [/^PERMISSION(_ERROR)?:|permission denied|not permitted|access denied|EACCES/i, 'permission'],
  [/^NOT_FOUND:|not found|ENOENT|404/i, 'not_found'],
  [/^(INVALID_INPUT|VALIDATION_ERROR):|invalid|validation failed|bad request|400/i, 'invalid_input'],
  // MCP servers report SERVER_ERROR/5xx and TIMEOUT/NETWORK_ERROR under their
  // own labels (see lib/mcp) — both map onto the existing 'transient'
  // category rather than becoming new categories, per the "one error
  // classifier" rule: a 5xx or a network blip is worth one bounded retry,
  // same as any other transient failure.
  [/^(TRANSIENT|NETWORK_ERROR|SERVER_ERROR):|ECONNRESET|ETIMEDOUT|ECONNREFUSED|network|fetch failed|socket hang up|timeout|5\d\d\b|internal (server )?error/i, 'transient'],
];

const RETRYABLE_CATEGORIES: ErrorCategory[] = ['transient', 'rate_limit'];

export function classifyError(err: unknown): ClassifiedError {
  const message = err instanceof Error ? err.message : String(err);

  for (const [pattern, category] of PATTERNS) {
    if (pattern.test(message)) {
      return {
        category,
        retryable: RETRYABLE_CATEGORIES.includes(category),
        backoffMs: category === 'rate_limit' ? RATE_LIMIT_BACKOFF_MS : undefined,
        message,
      };
    }
  }

  // Unclassified failures escalate rather than loop — an UNKNOWN error is
  // exactly the case where blind retrying is most likely to waste budget
  // without new information.
  return { category: 'unknown', retryable: false, message };
}
