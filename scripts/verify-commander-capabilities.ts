// ============================================================================
// Commander + Capability Pre-flight Integration Verification
// ============================================================================
// Proves the wiring described in docs/CAPABILITY_REGISTRY_V1.md's "next
// step": Commander.runObjective() now runs a capability pre-flight when an
// Objective declares requiredCapabilities AND capabilityRegistry/registry
// are both supplied — informing the planner's context, auditing the
// result, and hard-blocking ONLY the unambiguous all-gap case. Runs
// against the real Commander, real CapabilityRegistry/Matcher/GapDetector,
// and the real default tool graph (DEMO_TOOLS + WORKSPACE_TOOLS) — a fake
// AgentRuntime stands in only for the 'commander' planner itself, so we
// can inspect exactly what context it was called with.
// ============================================================================

import { InMemoryToolRegistry } from '../lib/tools/registry';
import { DEMO_TOOLS } from '../lib/tools/demo-tools';
import { WORKSPACE_TOOLS } from '../lib/tools/workspace-tool';
import { InMemoryAuditSink, AuditLogger } from '../lib/audit/logger';
import { CapabilityRegistry } from '../lib/capabilities/registry';
import { seedCapabilityRegistry, CAPABILITY_DEFINITIONS } from '../lib/capabilities/seed';
import { ContextRegistry } from '../lib/context/registry';
import { seedContextRegistry } from '../lib/context/seed';
import { Commander, InMemoryTaskStore } from '../lib/orchestration/commander';
import type { AgentDefinition, AgentInput, AgentResult, AgentRuntime, Objective, Plan, PlanningInput, Task, TaskResult, VerificationResult } from '../lib/types';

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

/** Records every plan() call's input and always returns an empty task
 * graph — sufficient here since this script only verifies the pre-flight
 * step and what the planner is called with, not task execution (that's
 * exercised elsewhere). run/execute/verify are never expected to be
 * called with an empty task graph; they throw loudly if they are. */
class RecordingPlannerRuntime implements AgentRuntime {
  planCalls: PlanningInput[] = [];

  async plan(input: PlanningInput): Promise<Plan> {
    this.planCalls.push(input);
    return { id: `plan-${this.planCalls.length}`, objectiveId: input.objective.id, version: 1, summary: 'test plan', agentSlugs: [], tasks: [] };
  }
  async run(_input: AgentInput): Promise<AgentResult> {
    throw new Error('run() should not be called \u2014 the test plans always produce zero tasks');
  }
  async execute(_task: Task): Promise<TaskResult> {
    throw new Error('execute() should not be called \u2014 the test plans always produce zero tasks');
  }
  async verify(_result: TaskResult): Promise<VerificationResult> {
    throw new Error('verify() should not be called \u2014 the test plans always produce zero tasks');
  }
}

function makeObjective(id: string, requiredCapabilities?: string[]): Objective {
  const now = new Date().toISOString();
  return {
    id,
    organizationId: 'org-verify',
    title: `Test objective ${id}`,
    rawCommand: 'do something',
    status: 'pending',
    actualCostUsd: 0,
    createdAt: now,
    updatedAt: now,
    requiredCapabilities,
  };
}

export async function main(): Promise<{ passCount: number; failCount: number; results: CheckResult[] }> {
  passCount = 0;
  failCount = 0;
  results = [];
  console.log('=== Commander + Capability Pre-flight Verification ===\n');

  const toolRegistry = new InMemoryToolRegistry();
  WORKSPACE_TOOLS.forEach((t) => toolRegistry.register(t));
  DEMO_TOOLS.forEach((t) => toolRegistry.register(t));

  const capabilityRegistry = new CapabilityRegistry();
  seedCapabilityRegistry(capabilityRegistry);

  const commanderAgent: AgentDefinition = {
    id: 'agent-commander-verify',
    organizationId: 'org-verify',
    slug: 'commander',
    name: 'Commander (verify)',
    purpose: 'Verification harness planner',
    status: 'online',
    capabilities: [],
    modelPolicy: { primaryModel: 'test-model' },
    approvalPolicy: { alwaysRequireApprovalFor: ['critical'], autoApproveUpTo: 'medium' },
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  function newCommander(plannerRuntime: RecordingPlannerRuntime) {
    const auditSink = new InMemoryAuditSink();
    const audit = new AuditLogger(auditSink, 'org-verify');
    const commander = new Commander({
      organizationId: 'org-verify',
      orgAutonomy: 'supervised',
      agents: new Map([['commander', commanderAgent]]),
      runtimes: new Map([['commander', plannerRuntime]]),
      taskStore: new InMemoryTaskStore(),
      audit,
      registry: toolRegistry,
      capabilityRegistry,
    });
    return { commander, auditSink };
  }

  // ---- 1. No requiredCapabilities -> fully backward compatible -------------------
  {
    const runtime = new RecordingPlannerRuntime();
    const { commander, auditSink } = newCommander(runtime);
    const report = await commander.runObjective(makeObjective('obj-1'));
    const events = await auditSink.list('org-verify');

    check('Objective with no requiredCapabilities: not blocked', report.status !== 'blocked', report.status);
    check('Objective with no requiredCapabilities: planner still called', runtime.planCalls.length === 1);
    check(
      'Objective with no requiredCapabilities: planner context has no capabilityPlan (unchanged from before this wiring)',
      runtime.planCalls[0]?.context.capabilityPlan === undefined
    );
    check(
      'Objective with no requiredCapabilities: no capability_plan_created audit event logged',
      !events.some((e) => e.action === 'capability_plan_created')
    );
  }

  // ---- 2. Fully coverable requiredCapabilities -> informs context, doesn't block -
  {
    const runtime = new RecordingPlannerRuntime();
    const { commander, auditSink } = newCommander(runtime);
    const report = await commander.runObjective(makeObjective('obj-2', ['research.web_search']));
    const events = await auditSink.list('org-verify');
    const planEvent = events.find((e) => e.action === 'capability_plan_created');

    check('Fully coverable requiredCapabilities: not blocked', report.status !== 'blocked', report.status);
    check('Fully coverable requiredCapabilities: planner still called', runtime.planCalls.length === 1);
    check(
      'Fully coverable requiredCapabilities: planner context.capabilityPlan carries the real assignment (native tool searchWeb)',
      runtime.planCalls[0]?.context.capabilityPlan?.assignments[0]?.providerRef === 'searchWeb',
      JSON.stringify(runtime.planCalls[0]?.context.capabilityPlan)
    );
    check(
      'Fully coverable requiredCapabilities: capability_plan_created audit event logged with assignedCount 1, gapCount 0',
      (planEvent?.metadata as any)?.assignedCount === 1 && (planEvent?.metadata as any)?.gapCount === 0,
      JSON.stringify(planEvent?.metadata)
    );
  }

  // ---- 3. Partially coverable -> still not blocked, gaps surfaced ----------------
  {
    const runtime = new RecordingPlannerRuntime();
    const { commander } = newCommander(runtime);
    const report = await commander.runObjective(
      makeObjective('obj-3', ['research.web_search', 'this.capability.does.not.exist'])
    );

    check('Partially coverable requiredCapabilities: not blocked (at least one covered)', report.status !== 'blocked', report.status);
    check('Partially coverable requiredCapabilities: planner still called', runtime.planCalls.length === 1);
    const capPlan = runtime.planCalls[0]?.context.capabilityPlan;
    check(
      'Partially coverable requiredCapabilities: context has 1 assignment and 1 gap',
      capPlan?.assignments.length === 1 && capPlan?.gaps.length === 1,
      JSON.stringify(capPlan)
    );
  }

  // ---- 4. Every requiredCapability gaps -> hard block BEFORE the planner runs ----
  {
    const runtime = new RecordingPlannerRuntime();
    const { commander, auditSink } = newCommander(runtime);
    const report = await commander.runObjective(makeObjective('obj-4', ['this.capability.does.not.exist']));
    const events = await auditSink.list('org-verify');

    check('All-gap requiredCapabilities: objective is blocked', report.status === 'blocked', report.status);
    check(
      'All-gap requiredCapabilities: planner was NEVER called \u2014 blocked before wasting a plan() call',
      runtime.planCalls.length === 0
    );
    check(
      'All-gap requiredCapabilities: objective_blocked_no_capability_coverage audit event logged',
      events.some((e) => e.action === 'objective_blocked_no_capability_coverage')
    );
    check('All-gap requiredCapabilities: summary names the missing capability', report.summary.includes('this.capability.does.not.exist'), report.summary);
  }

  // ---- 5. capabilityRegistry provided but registry (tool registry) is not --------
  // Confirms pre-flight requires BOTH deps, same "additive, never a silent
  // partial mode" principle as fast-path requiring both registry+approvalEngine.
  {
    const runtime = new RecordingPlannerRuntime();
    const auditSink = new InMemoryAuditSink();
    const audit = new AuditLogger(auditSink, 'org-verify');
    const commander = new Commander({
      organizationId: 'org-verify',
      orgAutonomy: 'supervised',
      agents: new Map([['commander', commanderAgent]]),
      runtimes: new Map([['commander', runtime]]),
      taskStore: new InMemoryTaskStore(),
      audit,
      capabilityRegistry, // registry (tool registry) deliberately omitted
    });
    const report = await commander.runObjective(makeObjective('obj-5', ['research.web_search']));
    check(
      'capabilityRegistry without the tool registry: pre-flight is skipped entirely (no crash, no partial behavior)',
      report.status !== 'blocked' && runtime.planCalls[0]?.context.capabilityPlan === undefined,
      report.status
    );
  }

  // ---- 6. Inferred (from rawCommand, no explicit requiredCapabilities) ----------
  // Objective declares nothing explicitly, but its rawCommand has a clear,
  // classifiable signal (see lib/capabilities/classifier.ts). Pre-flight
  // should still run, using the real default tool graph where
  // 'engineering.deploy' IS coverable (deployProduction is registered).
  {
    const runtime = new RecordingPlannerRuntime();
    const { commander, auditSink } = newCommander(runtime);
    const objective = makeObjective('obj-6');
    objective.rawCommand = 'Please deploy the app to production';
    const report = await commander.runObjective(objective);
    const events = await auditSink.list('org-verify');
    const planEvent = events.find((e) => e.action === 'capability_plan_inferred');

    check('Inferred capability from rawCommand: not blocked', report.status !== 'blocked', report.status);
    check(
      'Inferred capability from rawCommand: context.capabilityPlan carries the inferred assignment (deployProduction)',
      runtime.planCalls[0]?.context.capabilityPlan?.assignments.some((a) => a.providerRef === 'deployProduction') ?? false,
      JSON.stringify(runtime.planCalls[0]?.context.capabilityPlan)
    );
    check(
      'Inferred capability from rawCommand: logged as capability_plan_inferred (not capability_plan_created) with source: "inferred"',
      (planEvent?.metadata as any)?.source === 'inferred',
      JSON.stringify(planEvent?.metadata)
    );
    check(
      'Inferred capability from rawCommand: no capability_plan_created (explicit-source) event also logged',
      !events.some((e) => e.action === 'capability_plan_created')
    );
  }

  // ---- 7. Inferred capability that totally gaps -> still NEVER blocks -----------
  // Every seeded capability has BOTH a tool mapping AND a specialist
  // mapping (from AGENT_CAPABILITIES) — a specialist candidate's
  // availability never depends on the tool registry at all, so an empty
  // tool registry alone can't produce a genuine total gap for any of the
  // real 10 ids. To get a real total-gap scenario without inventing a
  // fake capability id, this uses a bespoke registry carrying ONLY
  // 'engineering.deploy''s definition + its native_tool mapping (no
  // specialist, no mcp) paired with an empty tool registry — zero
  // candidates can possibly be available. Because this requirement is
  // inferred, not asserted by a caller, it must not be allowed to block
  // the objective no matter how total the gap is.
  {
    const gapOnlyRegistry = new CapabilityRegistry();
    const deployDef = CAPABILITY_DEFINITIONS.find((d) => d.id === 'engineering.deploy')!;
    gapOnlyRegistry.registerDefinition(deployDef);
    gapOnlyRegistry.registerProviderMapping({ capabilityId: 'engineering.deploy', providerType: 'native_tool', providerRef: 'deployProduction' });
    const emptyToolRegistry = new InMemoryToolRegistry();

    const runtime = new RecordingPlannerRuntime();
    const auditSink = new InMemoryAuditSink();
    const audit = new AuditLogger(auditSink, 'org-verify');
    const commander = new Commander({
      organizationId: 'org-verify',
      orgAutonomy: 'supervised',
      agents: new Map([['commander', commanderAgent]]),
      runtimes: new Map([['commander', runtime]]),
      taskStore: new InMemoryTaskStore(),
      audit,
      registry: emptyToolRegistry,
      capabilityRegistry: gapOnlyRegistry,
    });
    const objective = makeObjective('obj-7');
    objective.rawCommand = 'Please deploy the app to production';
    const report = await commander.runObjective(objective);
    const events = await auditSink.list('org-verify');
    const planEvent = events.find((e) => e.action === 'capability_plan_inferred');

    check(
      'Inferred capability with a TOTAL gap (empty tool registry): still not blocked',
      report.status !== 'blocked',
      report.status
    );
    check('Inferred capability with a total gap: planner was still called', runtime.planCalls.length === 1);
    check(
      'Inferred capability with a total gap: audit event shows assignedCount 0, gapCount 1 — the gap is visible, just not blocking',
      (planEvent?.metadata as any)?.assignedCount === 0 && (planEvent?.metadata as any)?.gapCount === 1,
      JSON.stringify(planEvent?.metadata)
    );
    check(
      'Inferred capability with a total gap: no objective_blocked_no_capability_coverage event (that path is explicit-only)',
      !events.some((e) => e.action === 'objective_blocked_no_capability_coverage')
    );
  }

  // ---- 8. Commander + Context Engine: explicit requirement, real provider, ------
  // ---- unresolvable context -> hard block, with the reason naming the ------------
  // ---- missing context keys, not a misleading "no provider" message --------------
  // Only wired in for this one test (newCommander's helper deliberately
  // has no contextRegistry, so tests 1-7 above are unaffected and still
  // prove the pre-Context-Engine-compatible path).
  {
    const contextRegistry = new ContextRegistry();
    seedContextRegistry(contextRegistry);
    const runtime = new RecordingPlannerRuntime();
    const auditSink = new InMemoryAuditSink();
    const audit = new AuditLogger(auditSink, 'org-verify');
    const commander = new Commander({
      organizationId: 'org-verify',
      orgAutonomy: 'supervised',
      agents: new Map([['commander', commanderAgent]]),
      runtimes: new Map([['commander', runtime]]),
      taskStore: new InMemoryTaskStore(),
      audit,
      registry: toolRegistry,
      capabilityRegistry,
      contextRegistry,
    });
    // Explicit requirement (not inferred) -> eligible to hard-block.
    // engineering.deploy's provider IS available (deployProduction), but
    // its requiredContext ('deploymentTarget', 'environment') has no real
    // resolver registered anywhere (see lib/context/seed.ts) -> total gap
    // by missing_context, even with projectId set on the objective.
    const objective = makeObjective('obj-8', ['engineering.deploy']);
    objective.projectId = 'proj-123';
    const report = await commander.runObjective(objective);
    const events = await auditSink.list('org-verify');
    const planEvent = events.find((e) => e.action === 'capability_plan_created');

    check(
      'Explicit requirement with an available provider but unresolvable required context: still hard-blocked',
      report.status === 'blocked',
      report.status
    );
    check('Explicit + missing context: planner was never called', runtime.planCalls.length === 0);
    check(
      "Explicit + missing context: the gap reason is 'missing_context', not a misleading 'no provider'",
      (planEvent?.metadata as any)?.gaps?.[0]?.reason === 'missing_context',
      JSON.stringify(planEvent?.metadata)
    );
    check(
      'Explicit + missing context: block summary names the actual missing context keys',
      report.summary.includes('deploymentTarget') && report.summary.includes('environment'),
      report.summary
    );
  }

  // ---- Summary ------------------------------------------------------------------
  console.log(`\n=== ${passCount} passed, ${failCount} failed ===`);
  return { passCount, failCount, results };
}

// Run directly (`ts-node scripts/verify-X.ts`, or the matching `npm run
// verify:*` script): behaves EXACTLY as before this refactor -- same
// console output, same process exit code. Imported from a test file
// instead (see tests/*.test.ts): main() just returns the outcome, so it
// never calls process.exit and can be awaited inside `beforeAll`.
if (require.main === module) {
  main()
    .then(({ failCount }) => process.exit(failCount > 0 ? 1 : 0))
    .catch((err) => {
      console.error('Verification script crashed:', err);
      process.exit(1);
    });
}
