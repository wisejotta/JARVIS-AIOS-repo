// ============================================================================
// Shared Verification
// ============================================================================
// Both MockAgentRuntime and LLMAgentRuntime end a run the same way: check
// that every tool call either completed or is legitimately waiting on a
// human. Kept in one place so the two runtimes can't drift on what "passed
// verification" means (spec §24 — domain-specific verifiers can extend
// this, but the baseline check should be identical everywhere).
// ============================================================================

import type { TaskResult, VerificationResult } from '../types';

export function verifyToolCallResult(result: TaskResult): VerificationResult {
  const checks = result.toolCalls.map((c) => ({
    name: `tool:${c.toolSlug}`,
    passed: c.status === 'completed' || c.status === 'approval_required',
    detail: c.error,
  }));
  const passed = checks.every((c) => c.passed);
  return {
    taskId: result.taskId,
    passed,
    checks,
    recommendation: passed ? undefined : 'Review failed tool calls and retry or escalate.',
  };
}
