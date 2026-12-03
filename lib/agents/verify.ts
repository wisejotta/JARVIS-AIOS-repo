// ============================================================================
// Shared Verification
// ============================================================================
// Both MockAgentRuntime and LLMAgentRuntime end a run the same way: check
// that every tool call either completed or is legitimately waiting on a
// human. Kept in one place so the two runtimes can't drift on what "passed
// verification" means (spec §24 — domain-specific verifiers can extend
// this, but the baseline check should be identical everywhere).
//
// The baseline check only ever asks "did the call error" — it is transport-
// level, not outcome-level: a `workspace.create_file` call that returns
// success is marked passed here whether or not a file actually exists
// afterward. POSTCONDITION_CHECKS below is the extension the original
// comment called for: a small, honest set of REAL, read-only checks that
// confirm a capability's claimed effect actually happened, keyed by tool
// slug. Same discipline as lib/context/seed.ts's one real resolver: a tool
// slug gets an entry here only when a genuine, read-only way exists to
// confirm its outcome — no fake "health.check"/"deployment.status" entries
// for systems this codebase has no real access to. A tool slug with no
// entry here is governed by the baseline check alone, exactly as before
// this file was extended.
// ============================================================================

import type { InMemoryToolRegistry } from '../tools/registry';
import type { TaskResult, ToolCallRecord, VerificationCheck, VerificationResult } from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** One real, read-only postcondition check for a single completed tool
 * call. Must never cause a side effect itself — see checkViaReadOnlyTool,
 * which refuses to run anything but an executionSemantics: 'read_only'
 * tool, enforced at call time rather than merely assumed from the slug. */
export type PostconditionCheck = (call: ToolCallRecord, registry: InMemoryToolRegistry) => Promise<VerificationCheck>;

async function checkViaReadOnlyTool(
  name: string,
  registry: InMemoryToolRegistry,
  readToolSlug: string,
  input: unknown,
  call: ToolCallRecord
): Promise<VerificationCheck> {
  const tool = registry.get(readToolSlug);
  if (!tool) {
    return { name, passed: false, detail: `Postcondition check tool "${readToolSlug}" is not registered.` };
  }
  if (tool.executionSemantics !== 'read_only') {
    // A postcondition check must never be able to cause a side effect.
    // Fail loudly rather than silently proceed if this is ever misconfigured.
    return {
      name,
      passed: false,
      detail: `Postcondition check tool "${readToolSlug}" is not read_only (${tool.executionSemantics ?? 'unspecified'}) — refusing to run it as a verification step.`,
    };
  }
  try {
    // Same organizationId/agentId the original call ran under — a
    // postcondition check reads back state under the identity that
    // produced it, not a separate/elevated one.
    const result = await tool.execute(input, { organizationId: call.organizationId, agentId: call.agentId, taskId: call.taskId, isDemoMode: true });
    return { name, passed: result.success, detail: result.success ? undefined : result.error };
  } catch (err) {
    return { name, passed: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/** Real postcondition checks, keyed by the tool slug whose call they
 * verify. Deliberately small at v1: file-write postconditions only,
 * because `workspace.get_file_metadata` is a genuine, already-existing,
 * read-only way to confirm a write actually landed. */
export const POSTCONDITION_CHECKS: Record<string, PostconditionCheck> = {
  'workspace.create_file': (call, registry) => {
    const input = isRecord(call.input) ? call.input : {};
    return checkViaReadOnlyTool('postcondition:workspace.create_file:file_exists', registry, 'workspace.get_file_metadata', { path: input.path }, call);
  },
  'workspace.update_file': (call, registry) => {
    const input = isRecord(call.input) ? call.input : {};
    return checkViaReadOnlyTool('postcondition:workspace.update_file:file_exists', registry, 'workspace.get_file_metadata', { path: input.path }, call);
  },
};

/** `registry` is optional and additive — omitting it (every call site
 * before this change, and any future one that doesn't care) skips
 * postcondition checks entirely and this behaves exactly as the old
 * synchronous version did, just wrapped in a Promise. */
export async function verifyToolCallResult(result: TaskResult, registry?: InMemoryToolRegistry): Promise<VerificationResult> {
  const baseline: VerificationCheck[] = result.toolCalls.map((c) => ({
    name: `tool:${c.toolSlug}`,
    passed: c.status === 'completed' || c.status === 'approval_required',
    detail: c.error,
  }));

  // Only worth checking postconditions for calls that actually completed —
  // nothing to verify about a call that never ran, was denied, or errored;
  // the baseline check above already marks those failed.
  const postconditions: VerificationCheck[] = [];
  if (registry) {
    for (const call of result.toolCalls) {
      if (call.status !== 'completed') continue;
      const checker = POSTCONDITION_CHECKS[call.toolSlug];
      if (!checker) continue;
      postconditions.push(await checker(call, registry));
    }
  }

  const outputText = typeof result.output === 'string'
    ? result.output
    : isRecord(result.output) && typeof result.output.text === 'string'
      ? result.output.text
      : '';
  const acceptance: VerificationCheck = {
    name: 'task:declared_outcome_has_evidence',
    passed: Boolean(result.expectedOutcome?.trim()) && (result.requiresToolExecution
      ? result.toolCalls.some((call) => call.status === 'completed')
      : outputText.trim().length > 0),
    detail: !result.expectedOutcome?.trim()
      ? 'The task did not declare an expected outcome.'
      : result.requiresToolExecution && !result.toolCalls.some((call) => call.status === 'completed')
        ? `Expected outcome was not backed by a completed tool operation: ${result.expectedOutcome}`
        : !result.requiresToolExecution && !outputText.trim()
          ? `Expected outcome has no non-empty text evidence: ${result.expectedOutcome}`
          : undefined,
  };
  const checks = [...baseline, ...postconditions, acceptance];
  if (checks.length === 0) checks.push({ name: 'task:verification_criteria_present', passed: false, detail: 'No verification criteria were supplied.' });
  const passed = checks.every((c) => c.passed);
  return {
    taskId: result.taskId,
    passed,
    checks,
    recommendation: passed ? undefined : 'Review failed tool calls and retry or escalate.',
  };
}
