// ============================================================================
// Workflow Verification
// ============================================================================
// Proves providerType: 'workflow' end to end for the first time: it was
// modeled in the type system from the start but CapabilityMatcher always
// reported it unavailable. This suite proves (a) it can now be genuinely
// AVAILABLE and actually ASSIGNED by the real CapabilityGapDetector, (b)
// ranking still prefers a native tool over an available workflow (the
// existing policy, now actually exercised against a real available
// workflow candidate for the first time), (c) planning an assignment never
// executes anything — only an explicit runWorkflow() call does, and (d)
// running one for real, through the real MockAgentRuntime, actually
// produces the file a 2-step workflow claims to.
// ============================================================================

import { InMemoryToolRegistry } from '../lib/tools/registry';
import { WORKSPACE_TOOLS } from '../lib/tools/workspace-tool';
import { CapabilityRegistry } from '../lib/capabilities/registry';
import { CapabilityMatcher } from '../lib/capabilities/matcher';
import { CapabilityGapDetector } from '../lib/capabilities/gap-detector';
import { WorkflowRegistry } from '../lib/workflows/registry';
import { runWorkflow } from '../lib/workflows/runner';
import { InMemoryAuditSink, AuditLogger } from '../lib/audit/logger';
import { InMemoryApprovalStore, ApprovalEngine } from '../lib/approvals/engine';
import type { AgentDefinition } from '../lib/types';
import type { WorkflowDefinition } from '../lib/workflows/types';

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

async function setupWorkspaceRoot(): Promise<string> {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = path.default.join(os.default.tmpdir(), `jarvis-verify-workflow-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await fs.default.mkdir(dir, { recursive: true });
  process.env.JARVIS_WORKSPACE_ROOT = dir;
  return dir;
}

export async function main(): Promise<{ passCount: number; failCount: number; results: CheckResult[] }> {
  passCount = 0;
  failCount = 0;
  results = [];
  console.log('=== Workflow Verification ===\n');

  const workspaceRoot = await setupWorkspaceRoot();

  const toolRegistry = new InMemoryToolRegistry();
  WORKSPACE_TOOLS.forEach((t) => toolRegistry.register(t));

  const createAndConfirm: WorkflowDefinition = {
    id: 'workflow.create_and_confirm_file',
    name: 'Create and confirm file',
    description: 'Creates a file, then reads its metadata back to confirm it genuinely exists. Test-only fixture — not in lib/capabilities/seed.ts.',
    steps: [
      { toolSlug: 'workspace.create_file', input: { path: 'workflow-output.txt', content: 'written by a workflow' } },
      { toolSlug: 'workspace.get_file_metadata', input: { path: 'workflow-output.txt' } },
    ],
  };

  // ---- 1. WorkflowRegistry bookkeeping -------------------------------------------
  const workflowRegistry = new WorkflowRegistry();
  workflowRegistry.register(createAndConfirm);
  check('WorkflowRegistry.get() returns the registered definition', workflowRegistry.get('workflow.create_and_confirm_file') === createAndConfirm);
  check('WorkflowRegistry.list() includes it', workflowRegistry.list().some((w) => w.id === 'workflow.create_and_confirm_file'));
  let collisionCaught = false;
  try {
    workflowRegistry.register(createAndConfirm);
  } catch {
    collisionCaught = true;
  }
  check('Registering the same workflow id twice throws (same fail-loud pattern as CapabilityRegistry/InMemoryToolRegistry)', collisionCaught);

  // ---- 2. Backward compatibility: no WorkflowRegistry -> unavailable, as before --
  const capabilityRegistry = new CapabilityRegistry();
  capabilityRegistry.registerDefinition({
    id: 'test.workflow_capability',
    name: 'Test: workflow-backed capability',
    domain: 'test',
    description: 'Fixture whose only provider is a workflow.',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['workflow'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.workflow_capability', providerType: 'workflow', providerRef: 'workflow.create_and_confirm_file' });

  const matcherNoWorkflows = new CapabilityMatcher(capabilityRegistry, toolRegistry); // no 3rd arg
  const matchNoWorkflows = matcherNoWorkflows.match('test.workflow_capability');
  check(
    'CapabilityMatcher with no WorkflowRegistry: the workflow candidate is unavailable, exactly as before lib/workflows existed',
    matchNoWorkflows.covered === false && matchNoWorkflows.candidates[0]?.available === false,
    JSON.stringify(matchNoWorkflows.candidates)
  );

  // ---- 3. Unknown workflow id -> unavailable with a clear reason -----------------
  const matcherWithWorkflows = new CapabilityMatcher(capabilityRegistry, toolRegistry, workflowRegistry);
  capabilityRegistry.registerDefinition({
    id: 'test.unknown_workflow_capability',
    name: 'Test: unknown workflow',
    domain: 'test',
    description: 'Fixture pointing at a workflow id that was never registered.',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['workflow'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.unknown_workflow_capability', providerType: 'workflow', providerRef: 'workflow.does_not_exist' });
  const unknownMatch = matcherWithWorkflows.match('test.unknown_workflow_capability');
  check(
    'A WorkflowRegistry is supplied but the referenced workflow id is not registered: unavailable, reason names it',
    unknownMatch.candidates[0]?.available === false && (unknownMatch.candidates[0]?.reason ?? '').includes('workflow.does_not_exist'),
    JSON.stringify(unknownMatch.candidates)
  );

  // ---- 4. The core claim: every step available -> the workflow is available ------
  const availableMatch = matcherWithWorkflows.match('test.workflow_capability');
  check(
    'A registered workflow whose every step tool is available: the workflow candidate is itself available',
    availableMatch.covered === true && availableMatch.candidates[0]?.available === true,
    JSON.stringify(availableMatch.candidates)
  );

  // ---- 5. One unavailable step makes the whole workflow unavailable --------------
  const brokenWorkflow: WorkflowDefinition = {
    id: 'workflow.broken_step',
    name: 'Broken step fixture',
    description: 'Second step references a tool slug that is not registered.',
    steps: [
      { toolSlug: 'workspace.create_file', input: { path: 'x.txt', content: 'x' } },
      { toolSlug: 'tool.that.does.not.exist', input: {} },
    ],
  };
  workflowRegistry.register(brokenWorkflow);
  capabilityRegistry.registerDefinition({
    id: 'test.broken_workflow_capability',
    name: 'Test: broken workflow',
    domain: 'test',
    description: 'Fixture whose workflow has one unavailable step.',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['workflow'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.broken_workflow_capability', providerType: 'workflow', providerRef: 'workflow.broken_step' });
  const brokenMatch = matcherWithWorkflows.match('test.broken_workflow_capability');
  check(
    'A workflow with one unavailable step (tool not registered) is itself reported unavailable, naming the failing step',
    brokenMatch.candidates[0]?.available === false && (brokenMatch.candidates[0]?.reason ?? '').includes('tool.that.does.not.exist'),
    JSON.stringify(brokenMatch.candidates)
  );

  // ---- 6. Gap Detector: a workflow-only capability is genuinely ASSIGNED ---------
  const gapDetector = new CapabilityGapDetector(capabilityRegistry, matcherWithWorkflows);
  const plan = await gapDetector.plan([{ capabilityId: 'test.workflow_capability' }]);
  check(
    'CapabilityGapDetector assigns the available workflow (not a gap) — providerType: "workflow" is a real, pickable assignment for the first time',
    plan.assignments.length === 1 && plan.assignments[0]?.providerType === 'workflow' && plan.assignments[0]?.providerRef === 'workflow.create_and_confirm_file',
    JSON.stringify(plan)
  );

  // ---- 7. Planning never executes anything -----------------------------------------
  // A genuine proof, not a tautology: the plan above (step 6) assigned
  // workflow.create_and_confirm_file, whose first step writes
  // 'workflow-output.txt'. If matching/planning had actually executed
  // anything, that file would already exist on disk right now — it must
  // not, since runWorkflow() (the only thing that ever executes a
  // workflow) has not been called yet at this point in the script.
  const fsCheck = await import('node:fs/promises');
  const pathCheck = await import('node:path');
  const fileExistsBeforeExecution = await fsCheck.default
    .access(pathCheck.default.join(workspaceRoot, 'workflow-output.txt'))
    .then(() => true)
    .catch(() => false);
  check(
    "Matching and planning a workflow assignment did not execute anything — the workflow's output file does not exist yet, before runWorkflow() is ever called",
    fileExistsBeforeExecution === false
  );

  // ---- 8. Ranking: native_tool still outranks an available workflow --------------
  capabilityRegistry.registerDefinition({
    id: 'test.native_vs_workflow',
    name: 'Test: native tool and workflow both available',
    domain: 'test',
    description: 'Exercises ranking with a REAL available workflow candidate for the first time (previously always unavailable, so this branch of the ranking policy was asserted but never meaningfully exercised).',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool', 'workflow'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.native_vs_workflow', providerType: 'workflow', providerRef: 'workflow.create_and_confirm_file' });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.native_vs_workflow', providerType: 'native_tool', providerRef: 'workspace.create_file' });
  const rankedPlan = await gapDetector.plan([{ capabilityId: 'test.native_vs_workflow' }]);
  check(
    'Given a choice between an available native tool and an available workflow, the native tool is still picked (ranking policy unchanged, now genuinely tested against a real alternative)',
    rankedPlan.assignments[0]?.providerType === 'native_tool' && rankedPlan.assignments[0]?.providerRef === 'workspace.create_file',
    JSON.stringify(rankedPlan)
  );

  // ---- 9. Real execution: runWorkflow() actually runs both steps -----------------
  const audit = new AuditLogger(new InMemoryAuditSink(), 'org-verify');
  const approvalEngine = new ApprovalEngine(new InMemoryApprovalStore());
  const agent: AgentDefinition = {
    id: 'agent-workflow-verify',
    organizationId: 'org-verify',
    slug: 'engineering',
    name: 'Engineering (verify)',
    purpose: 'workflow execution verification',
    status: 'online',
    capabilities: [],
    modelPolicy: { primaryModel: 'test-model' },
    approvalPolicy: { alwaysRequireApprovalFor: ['critical'], autoApproveUpTo: 'medium' },
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const runResult = await runWorkflow(
    createAndConfirm,
    { agent, registry: toolRegistry, approvalEngine, audit, orgAutonomy: 'supervised' },
    { taskId: 'task-workflow-e2e', objectiveId: 'obj-workflow-e2e' }
  );
  check(
    'runWorkflow() actually executes both steps through the real MockAgentRuntime, in order, both completed',
    runResult.status === 'completed' &&
      runResult.toolCalls.length === 2 &&
      runResult.toolCalls[0]?.toolSlug === 'workspace.create_file' &&
      runResult.toolCalls[0]?.status === 'completed' &&
      runResult.toolCalls[1]?.toolSlug === 'workspace.get_file_metadata' &&
      runResult.toolCalls[1]?.status === 'completed',
    JSON.stringify(runResult.toolCalls.map((c) => ({ slug: c.toolSlug, status: c.status })))
  );

  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const fileExists = await fs.default
    .access(path.default.join(workspaceRoot, 'workflow-output.txt'))
    .then(() => true)
    .catch(() => false);
  check('The file the workflow claims to have created genuinely exists on disk afterward', fileExists);

  const auditEvents = await audit.recent({ limit: 100 });
  check(
    'Real audit events were logged for the workflow run (not a separate/parallel audit path)',
    auditEvents.some((e) => e.action === 'tool_call_completed') && auditEvents.some((e) => e.action === 'agent_run_finished'),
    JSON.stringify(auditEvents.map((e) => e.action))
  );

  await fs.default.rm(workspaceRoot, { recursive: true, force: true });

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
