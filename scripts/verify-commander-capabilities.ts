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
import { seedCapabilityRegistry } from '../lib/capabilities/seed';
import { Commander, InMemoryTaskStore } from '../lib/orchestration/commander';
import type { AgentDefinition, AgentInput, AgentResult, AgentRuntime, Objective, Plan, PlanningInput, Task, TaskResult, VerificationResult } from '../lib/types';

let passCount = 0;
let failCount = 0;

function check(label: string, condition: boolean, detail?: string): void {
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

async function main() {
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

  // ---- Summary ------------------------------------------------------------------
  console.log(`\n=== ${passCount} passed, ${failCount} failed ===`);
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Verification script crashed:', err);
  process.exit(1);
});
