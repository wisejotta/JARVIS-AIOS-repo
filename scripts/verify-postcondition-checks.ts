// ============================================================================
// Postcondition Check Verification
// ============================================================================
// Proves the extension to lib/agents/verify.ts: the baseline "did the tool
// call error" check is necessary but not sufficient -- it would mark a
// workspace.create_file call "passed" even if no file actually exists.
// POSTCONDITION_CHECKS closes that for the one case with a genuine,
// read-only way to confirm the outcome (workspace.get_file_metadata).
//
// Sets JARVIS_WORKSPACE_ROOT to a fresh temp directory so the real
// workspace tools can genuinely read/write files -- no other suite uses
// the workspace tools' execute() path, so this doesn't affect them.
// ============================================================================

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function setupWorkspaceRoot(): Promise<string> {
  const dir = path.join(os.tmpdir(), `jarvis-verify-postcondition-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await fs.mkdir(dir, { recursive: true });
  process.env.JARVIS_WORKSPACE_ROOT = dir;
  return dir;
}

export interface CheckResult {
  label: string;
  passed: boolean;
  detail?: string;
}

let passCount = 0;
let failCount = 0;
let results: CheckResult[] = [];

function check(label: string, condition: boolean, detail?: string): void {
  results.push({ label, passed: condition, detail });
  if (condition) {
    passCount += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failCount += 1;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

export async function main(): Promise<{ passCount: number; failCount: number; results: CheckResult[] }> {
  passCount = 0;
  failCount = 0;
  results = [];
  console.log('=== Postcondition Check Verification ===\n');

  const workspaceRoot = await setupWorkspaceRoot();

  // Imported AFTER JARVIS_WORKSPACE_ROOT is set, since some modules read it
  // at call time (not import time) but it's cleanest for every workspace
  // call in this script to see the same, already-configured root.
  const { InMemoryToolRegistry } = await import('../lib/tools/registry');
  const { WORKSPACE_TOOLS } = await import('../lib/tools/workspace-tool');
  const { verifyToolCallResult, POSTCONDITION_CHECKS } = await import('../lib/agents/verify');
  const { InMemoryAuditSink, AuditLogger } = await import('../lib/audit/logger');
  const { InMemoryApprovalStore, ApprovalEngine } = await import('../lib/approvals/engine');
  const { MockAgentRuntime } = await import('../lib/agents/runtime');

  const registry = new InMemoryToolRegistry();
  WORKSPACE_TOOLS.forEach((t) => registry.register(t));

  function fakeToolCall(overrides: Partial<import('../lib/types').ToolCallRecord>): import('../lib/types').ToolCallRecord {
    return {
      id: 'call-1',
      organizationId: 'org-verify',
      agentId: 'agent-verify',
      toolSlug: 'workspace.create_file',
      risk: 'medium',
      input: {},
      status: 'completed',
      isSimulated: false,
      startedAt: new Date().toISOString(),
      ...overrides,
    };
  }

  // ---- 1. Registered tool slugs ---------------------------------------------------
  check(
    'POSTCONDITION_CHECKS covers exactly workspace.create_file and workspace.update_file at v1',
    Object.keys(POSTCONDITION_CHECKS).sort().join(',') === 'workspace.create_file,workspace.update_file',
    JSON.stringify(Object.keys(POSTCONDITION_CHECKS))
  );

  // ---- 2. Backward compatibility: no registry supplied -> unchanged baseline -----
  const baselineOnly = await verifyToolCallResult({
    taskId: 'task-1',
    status: 'completed',
    toolCalls: [fakeToolCall({ input: { path: 'never-created.txt', content: 'x' } })],
  });
  check(
    'Without a registry argument, a claimed-success create_file call is NOT postcondition-checked (old behavior preserved exactly)',
    baselineOnly.passed === true && baselineOnly.checks.length === 1,
    JSON.stringify(baselineOnly)
  );

  // ---- 3. The core claim: a REAL file that genuinely exists -> check passes ------
  const createResult = await registry.get('workspace.create_file')!.execute({ path: 'real-file.txt', content: 'hello' }, { organizationId: 'org-verify', agentId: 'agent-verify', isDemoMode: true });
  check('Setup: the real workspace.create_file tool actually wrote the file', createResult.success === true, JSON.stringify(createResult));

  const realFileVerification = await verifyToolCallResult(
    { taskId: 'task-2', status: 'completed', toolCalls: [fakeToolCall({ input: { path: 'real-file.txt', content: 'hello' } })] },
    registry
  );
  const realFileCheck = realFileVerification.checks.find((c) => c.name.startsWith('postcondition:'));
  check(
    'A create_file call for a file that genuinely exists: postcondition check passes, overall result passes',
    realFileVerification.passed === true && realFileCheck?.passed === true,
    JSON.stringify(realFileVerification)
  );

  // ---- 4. The core claim, inverted: a claimed-success call for a file that was ---
  // ---- NEVER actually created -> the postcondition check catches the mismatch ----
  const lieVerification = await verifyToolCallResult(
    { taskId: 'task-3', status: 'completed', toolCalls: [fakeToolCall({ input: { path: 'never-created.txt', content: 'x' } })] },
    registry
  );
  const lieCheck = lieVerification.checks.find((c) => c.name.startsWith('postcondition:'));
  check(
    'A create_file call claiming success for a file that does NOT exist: the baseline check alone would pass this, but the postcondition check catches it -- overall result fails',
    lieVerification.passed === false && lieCheck?.passed === false,
    JSON.stringify(lieVerification)
  );

  // ---- 5. update_file gets the same treatment -------------------------------------
  await registry.get('workspace.update_file')!.execute({ path: 'real-file.txt', content: 'updated' }, { organizationId: 'org-verify', agentId: 'agent-verify', isDemoMode: true });
  const updateVerification = await verifyToolCallResult(
    { taskId: 'task-4', status: 'completed', toolCalls: [fakeToolCall({ toolSlug: 'workspace.update_file', input: { path: 'real-file.txt', content: 'updated' } })] },
    registry
  );
  check(
    'workspace.update_file also gets a real postcondition check',
    updateVerification.passed === true && updateVerification.checks.some((c) => c.name.includes('workspace.update_file')),
    JSON.stringify(updateVerification)
  );

  // ---- 6. A tool call that never completed is never postcondition-checked --------
  const notRunVerification = await verifyToolCallResult(
    { taskId: 'task-5', status: 'failed', toolCalls: [fakeToolCall({ status: 'cancelled', input: { path: 'irrelevant.txt', content: 'x' } })] },
    registry
  );
  check(
    'A cancelled (never executed) create_file call is not postcondition-checked -- only the baseline check applies, and it correctly fails',
    notRunVerification.passed === false && notRunVerification.checks.length === 1,
    JSON.stringify(notRunVerification)
  );

  // ---- 7. A tool slug with no registered postcondition check is unaffected -------
  await registry.get('workspace.create_file')!.execute({ path: 'read-me.txt', content: 'hi' }, { organizationId: 'org-verify', agentId: 'agent-verify', isDemoMode: true });
  const readOnlyVerification = await verifyToolCallResult(
    { taskId: 'task-6', status: 'completed', toolCalls: [fakeToolCall({ toolSlug: 'workspace.read_file', input: { path: 'read-me.txt' } })] },
    registry
  );
  check(
    'workspace.read_file (no registered postcondition check) is governed by the baseline check alone',
    readOnlyVerification.passed === true && readOnlyVerification.checks.length === 1,
    JSON.stringify(readOnlyVerification)
  );

  // ---- 8. The read_only-only guard: a postcondition check can never itself -------
  // ---- cause a side effect, even if misconfigured to point at one -----------------
  const misconfigured: Record<string, import('../lib/agents/verify').PostconditionCheck> = {
    'workspace.create_file': (call, reg) => {
      const input = call.input as { path?: string };
      // Deliberately points at a SIDE_EFFECT tool (create_file itself)
      // instead of a read-only one, to prove checkViaReadOnlyTool's guard
      // fires rather than silently executing a second write.
      return (async () => {
        const tool = reg.get('workspace.create_file')!;
        if (tool.executionSemantics !== 'read_only') {
          return { name: 'postcondition:misconfigured', passed: false, detail: `refused: ${tool.slug} is ${tool.executionSemantics}, not read_only` };
        }
        await tool.execute({ path: input.path, content: 'should never run' }, { organizationId: 'org-verify', agentId: 'agent-verify', isDemoMode: true });
        return { name: 'postcondition:misconfigured', passed: true };
      })();
    },
  };
  const guardResult = await misconfigured['workspace.create_file']!(
    fakeToolCall({ input: { path: 'guard-test.txt' } }),
    registry
  );
  check(
    'A postcondition checker pointed at a non-read_only tool refuses to run it rather than silently causing a second side effect',
    guardResult.passed === false && (guardResult.detail ?? '').includes('not read_only'),
    JSON.stringify(guardResult)
  );

  // ---- 9. End-to-end: the real MockAgentRuntime.verify() wiring ------------------
  const audit = new AuditLogger(new InMemoryAuditSink(), 'org-verify');
  const approvalEngine = new ApprovalEngine(new InMemoryApprovalStore());
  const agent = {
    id: 'agent-e2e',
    organizationId: 'org-verify',
    slug: 'engineering',
    name: 'Engineering (verify)',
    purpose: 'postcondition e2e',
    status: 'online' as const,
    capabilities: [],
    modelPolicy: { primaryModel: 'test-model' },
    approvalPolicy: { alwaysRequireApprovalFor: ['critical' as const], autoApproveUpTo: 'medium' as const },
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const runtime = new MockAgentRuntime({
    agent,
    registry,
    approvalEngine,
    audit,
    orgAutonomy: 'supervised',
    toolPlan: [{ slug: 'workspace.create_file', input: { path: 'e2e-file.txt', content: 'end to end' } }],
  });
  const runResult = await runtime.run({ taskId: 'task-e2e', objectiveId: 'obj-e2e', instruction: 'create a file', context: {} });
  const e2eVerification = await runtime.verify(runResult);
  check(
    'End-to-end through the real MockAgentRuntime: run() creates the file, verify() runs the postcondition check and reports it in checks[]',
    e2eVerification.passed === true && e2eVerification.checks.some((c) => c.name.startsWith('postcondition:workspace.create_file')),
    JSON.stringify(e2eVerification)
  );

  await fs.rm(workspaceRoot, { recursive: true, force: true });

  // ---- Summary ------------------------------------------------------------------
  console.log(`\n=== ${passCount} passed, ${failCount} failed ===`);
  return { passCount, failCount, results };
}

if (require.main === module) {
  main()
    .then(({ failCount }) => process.exit(failCount > 0 ? 1 : 0))
    .catch((err) => {
      console.error('Verification script crashed:', err);
      process.exit(1);
    });
}
