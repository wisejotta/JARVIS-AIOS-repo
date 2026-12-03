// ============================================================================
// Live Capability Path Verification
// ============================================================================
// Unlike the other verify-*.ts suites (which construct their own Commander
// with hand-picked deps), this one goes through the REAL production path:
//
//   POST /api/objectives (app/api/objectives/route.ts)
//     -> getJarvisContext()        (lib/server/jarvis-context.ts)
//     -> Commander                 (the live instance, not a test double)
//     -> classifyCapabilities / explicit requiredCapabilities
//     -> CapabilityRegistry -> CapabilityMatcher (live tool registry)
//     -> ContextRegistry -> CapabilityGapDetector -> rankCandidates
//     -> AgentContext.capabilityPlan -> planner
//
// Needs `npm install` (the route imports next/server). Safe by construction:
// demo mode, in-memory stores, the deterministic MockAgentRuntime planner
// (its plan runs a single 'commander' task with NO tools), and simulated
// demo tools — nothing here can send a message, deploy, or touch a network.
// The only observation hook is that the live `commander` planner entry in
// context.agentRuntimes is wrapped by a recording passthrough (the Commander
// reads that same Map at call time); no production code path is altered.
//
// Test-only capability fixtures (ids prefixed `test.live_`) are registered
// into the LIVE registries of a per-test throwaway organization context —
// never into lib/capabilities/seed.ts, so the production taxonomy is
// untouched.
// ============================================================================

import { createGetHandler, createPostHandler } from '../app/api/objectives/route';
import type { RequestAuthenticator } from '../lib/server/request-auth';
import { getJarvisContext, type JarvisContext } from '../lib/server/jarvis-context';
import { Commander } from '../lib/orchestration/commander';
import { CapabilityRegistry } from '../lib/capabilities/registry';
import { CapabilityMatcher } from '../lib/capabilities/matcher';
import { rankCandidates } from '../lib/capabilities/ranking';
import { CAPABILITY_DEFINITIONS } from '../lib/capabilities/seed';
import { ContextRegistry } from '../lib/context/registry';
import { McpServerRegistry } from '../lib/mcp/server-registry';
import { McpGateway } from '../lib/mcp/gateway';
import { TestMcpClient } from '../lib/mcp/adapters/test-server-client';
import type {
  AgentInput,
  AgentResult,
  AgentRuntime,
  AuditLogEntry,
  Plan,
  PlanningInput,
  Task,
  TaskResult,
  VerificationResult,
} from '../lib/types';

export interface CheckResult {
  label: string;
  passed: boolean;
  detail?: string;
}

let passCount = 0;
let failCount = 0;
let results: CheckResult[] = [];

const testAuthenticator: RequestAuthenticator = async (request) => ({
  ok: true,
  context: {
    userId: 'test-user-live-path',
    organizationId: request.headers.get('x-organization-id') ?? 'org-live-default',
    role: 'owner',
    isSuperAdmin: true,
  },
});
const postObjective = createPostHandler(testAuthenticator);
const getObjective = createGetHandler(testAuthenticator);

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Passthrough that records every plan() the live Commander requests. */
class RecordingPlanner implements AgentRuntime {
  planCalls: PlanningInput[] = [];
  constructor(private inner: AgentRuntime) {}
  plan(input: PlanningInput): Promise<Plan> {
    this.planCalls.push(input);
    return this.inner.plan(input);
  }
  run(input: AgentInput): Promise<AgentResult> {
    return this.inner.run(input);
  }
  execute(task: Task): Promise<TaskResult> {
    return this.inner.execute(task);
  }
  verify(result: TaskResult): Promise<VerificationResult> {
    return this.inner.verify(result);
  }
}

let orgSeq = 0;
function freshOrg(label: string): string {
  orgSeq += 1;
  return `org-live-${label}-${Date.now()}-${orgSeq}`;
}

function instrument(ctx: JarvisContext): RecordingPlanner {
  const inner = ctx.agentRuntimes.get('commander');
  if (!inner) throw new Error("live context has no 'commander' planner runtime");
  const recorder = new RecordingPlanner(inner);
  ctx.agentRuntimes.set('commander', recorder);
  return recorder;
}

/** A fresh, isolated live context (its own org => its own in-memory audit
 * log, registries, and stores) with the planner observed. */
function scenario(label: string) {
  const org = freshOrg(label);
  const ctx = getJarvisContext(org);
  const planner = instrument(ctx);
  return { org, ctx, planner };
}

async function post(org: string, body: Record<string, unknown>) {
  const response = await postObjective(
    new Request('http://localhost/api/objectives', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-organization-id': org },
      body: JSON.stringify(body),
    })
  );
  const json: unknown = await response.json();
  const report = isRecord(json) && isRecord(json.report) ? json.report : undefined;
  return {
    status: response.status,
    json,
    reportStatus: typeof report?.status === 'string' ? report.status : undefined,
    reportSummary: typeof report?.summary === 'string' ? report.summary : '',
  };
}

async function audit(ctx: JarvisContext): Promise<AuditLogEntry[]> {
  return ctx.runtime.audit.recent({ limit: 500 });
}

function eventsNamed(entries: AuditLogEntry[], action: string): AuditLogEntry[] {
  return entries.filter((e) => e.action === action);
}

function planOf(planner: RecordingPlanner) {
  return planner.planCalls[0]?.context.capabilityPlan;
}

export async function main(): Promise<{ passCount: number; failCount: number; results: CheckResult[] }> {
  passCount = 0;
  failCount = 0;
  results = [];
  console.log('=== Live Capability Path Verification ===\n');

  // ---- Test 1 — Real construction ---------------------------------------------
  console.log('[Test 1] Real getJarvisContext() construction');
  {
    const { org, ctx, planner } = scenario('construct');
    check(
      'getJarvisContext() exposes a live CapabilityRegistry seeded with the full v1 taxonomy',
      ctx.capabilityRegistry instanceof CapabilityRegistry &&
        ctx.capabilityRegistry.listDefinitions().length === CAPABILITY_DEFINITIONS.length,
      `got ${ctx.capabilityRegistry.listDefinitions().length} definitions`
    );
    check(
      "getJarvisContext() exposes a live ContextRegistry with the real 'project' resolver (and none for unbacked keys)",
      ctx.contextRegistry instanceof ContextRegistry &&
        ctx.contextRegistry.hasResolver('project') &&
        !ctx.contextRegistry.hasResolver('deploymentTarget') &&
        !ctx.contextRegistry.hasResolver('environment'),
      JSON.stringify(ctx.contextRegistry.listKeys())
    );
    check(
      'The context is cached per org, so the registries are one shared instance, not rebuilt per call',
      getJarvisContext(org) === ctx && getJarvisContext(org).capabilityRegistry === ctx.capabilityRegistry
    );

    // Prove the Commander holds THE SAME registry instance (not a private
    // copy): register a fixture in the context's registry AFTER construction
    // and require it explicitly through the API. A Commander with its own
    // copy would report an unknown capability instead of assigning it.
    ctx.capabilityRegistry.registerDefinition({
      id: 'test.live_shared_instance',
      name: 'Test: shared registry instance',
      domain: 'test',
      description: 'Fixture proving Commander shares the context registry instance.',
      minimumLevel: 'L1',
      riskLevel: 'read',
      executionSemantics: ['read_only'],
      providerTypes: ['native_tool'],
    });
    ctx.capabilityRegistry.registerProviderMapping({
      capabilityId: 'test.live_shared_instance',
      providerType: 'native_tool',
      providerRef: 'searchWeb',
    });
    const res = await post(org, {
      title: 'shared instance',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['test.live_shared_instance'],
    });
    check(
      'The live Commander sees a capability registered on the context registry after construction (one coherent registry, no copy)',
      res.status === 200 && planOf(planner)?.assignments[0]?.providerRef === 'searchWeb',
      JSON.stringify(planOf(planner))
    );
  }

  // ---- Test 2 — Explicit requirement via the real API --------------------------
  console.log('\n[Test 2] Explicit requiredCapabilities through POST /api/objectives');
  {
    const { org, ctx, planner } = scenario('explicit');
    const res = await post(org, {
      title: 'Explicit research',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['research.web_search'],
    });
    const events = await audit(ctx);
    const created = eventsNamed(events, 'capability_plan_created')[0];
    check('API accepts requiredCapabilities and the objective is not blocked', res.status === 200 && res.reportStatus !== 'blocked', `${res.status} ${res.reportStatus}`);
    check('The planner is invoked exactly once', planner.planCalls.length === 1, `${planner.planCalls.length}`);
    check(
      'The planner receives AgentContext.capabilityPlan with the assignment (native tool searchWeb)',
      planOf(planner)?.assignments.length === 1 && planOf(planner)?.assignments[0]?.providerRef === 'searchWeb',
      JSON.stringify(planOf(planner))
    );
    check(
      'Audit: capability_plan_created with source "explicit" (and no capability_plan_inferred)',
      created?.metadata?.source === 'explicit' && eventsNamed(events, 'capability_plan_inferred').length === 0,
      JSON.stringify(created?.metadata)
    );
    check(
      'Audit metadata carries required capabilities, assignedCount and gaps',
      Array.isArray(created?.metadata?.required) && created?.metadata?.assignedCount === 1 && Array.isArray(created?.metadata?.gaps)
    );

    const viaGet = await getObjective(new Request('http://localhost/api/objectives', { headers: { 'x-organization-id': org } }));
    const getJson: unknown = await viaGet.json();
    const entries = isRecord(getJson) && Array.isArray(getJson.entries) ? getJson.entries : [];
    check(
      'The capability audit event is visible through the real GET /api/objectives audit read',
      entries.some((e) => isRecord(e) && e.action === 'capability_plan_created')
    );

    const bad1 = await post(freshOrg('bad1'), { title: 't', rawCommand: 'r', requiredCapabilities: 'research.web_search' });
    const bad2 = await post(freshOrg('bad2'), { title: 't', rawCommand: 'r', requiredCapabilities: [''] });
    const bad3 = await post(freshOrg('bad3'), { title: 't', rawCommand: 'r', requiredCapabilities: [1] });
    check(
      'Malformed requiredCapabilities (string / empty id / non-string) is rejected with 400',
      bad1.status === 400 && bad2.status === 400 && bad3.status === 400,
      `${bad1.status} ${bad2.status} ${bad3.status}`
    );
  }

  // ---- Tests 3 + 4 — Inferred requirement; inferred total gap cannot block -----
  console.log('\n[Test 3/4] Inferred requirement via classifyCapabilities; a 100% inferred gap never blocks');
  {
    const { org, ctx, planner } = scenario('inferred');
    const res = await post(org, {
      title: 'Deploy',
      rawCommand: 'Please deploy the app to production',
      projectId: 'proj-live-3',
    });
    const events = await audit(ctx);
    const inferred = eventsNamed(events, 'capability_plan_inferred')[0];
    const plan = planOf(planner);
    check(
      'No requiredCapabilities: classifyCapabilities runs on rawCommand and is audited as capability_plan_inferred, source "inferred"',
      inferred?.metadata?.source === 'inferred' &&
        Array.isArray(inferred?.metadata?.required) &&
        inferred.metadata.required.includes('engineering.deploy') &&
        eventsNamed(events, 'capability_plan_created').length === 0,
      JSON.stringify(inferred?.metadata)
    );
    check(
      'The inferred requirement reaches the planner as AgentContext.capabilityPlan.required',
      plan?.required.some((r) => r.capabilityId === 'engineering.deploy') === true,
      JSON.stringify(plan)
    );
    check(
      'The inferred plan is a TOTAL gap in the live config (provider available, deploymentTarget/environment unresolvable): 0 assignments, 1 missing_context gap',
      plan?.assignments.length === 0 && plan?.gaps.length === 1 && plan?.gaps[0]?.reason === 'missing_context',
      JSON.stringify(plan)
    );
    check(
      'Inferred total gap does NOT block: report is not blocked and the planner IS called',
      res.status === 200 && res.reportStatus !== 'blocked' && planner.planCalls.length === 1,
      `${res.status} ${res.reportStatus} planCalls=${planner.planCalls.length}`
    );
    check(
      'Inferred total gap emits no objective_blocked_no_capability_coverage event (that path is explicit-only)',
      eventsNamed(events, 'objective_blocked_no_capability_coverage').length === 0
    );
  }

  // ---- Test 5 — Explicit total gap blocks; partial explicit gaps do not -------
  console.log('\n[Test 5/7] Explicit total gap hard-blocks; partial gaps do not; missing_context is reported');
  {
    const { org, ctx, planner } = scenario('explicit-total');
    const res = await post(org, {
      title: 'Explicit deploy',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['engineering.deploy'],
      projectId: 'proj-live-5',
    });
    const events = await audit(ctx);
    const created = eventsNamed(events, 'capability_plan_created')[0];
    const gaps = Array.isArray(created?.metadata?.gaps) ? created.metadata.gaps : [];
    const firstGap = isRecord(gaps[0]) ? gaps[0] : undefined;
    check('Explicit requirement with no available provider/context: report status is "blocked"', res.reportStatus === 'blocked', `${res.reportStatus}`);
    check('Explicit total gap: the planner is NEVER invoked', planner.planCalls.length === 0, `${planner.planCalls.length}`);
    check(
      'Explicit total gap: objective_blocked_no_capability_coverage is audited',
      eventsNamed(events, 'objective_blocked_no_capability_coverage').length === 1
    );
    check(
      'Test 7 — the gap reason is missing_context (a provider IS available, but its context is not)',
      firstGap?.reason === 'missing_context',
      JSON.stringify(firstGap)
    );
    check(
      'The block summary names the unresolved context keys deploymentTarget and environment',
      res.reportSummary.includes('deploymentTarget') && res.reportSummary.includes('environment'),
      res.reportSummary
    );
    check(
      'The resolved project context is NOT reported missing (projectId was supplied)',
      typeof firstGap?.detail === 'string' && !firstGap.detail.includes('project ('),
      JSON.stringify(firstGap)
    );
  }
  {
    const { org, planner } = scenario('explicit-unknown');
    const res = await post(org, { title: 'Unknown', rawCommand: 'x', requiredCapabilities: ['this.capability.does.not.exist'] });
    check(
      'Explicit requirement for an unknown capability is blocked before planning',
      res.reportStatus === 'blocked' && planner.planCalls.length === 0,
      `${res.reportStatus} planCalls=${planner.planCalls.length}`
    );
  }
  {
    const { org, planner } = scenario('explicit-partial');
    const res = await post(org, {
      title: 'Partial',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['research.web_search', 'engineering.deploy'],
      projectId: 'proj-live-5c',
    });
    const plan = planOf(planner);
    check(
      'Partial explicit gap (one covered, one gap) is NOT blocked and the planner runs',
      res.reportStatus !== 'blocked' && planner.planCalls.length === 1,
      `${res.reportStatus} planCalls=${planner.planCalls.length}`
    );
    check(
      'Partial explicit plan: 1 assignment (research.web_search) + 1 missing_context gap (engineering.deploy)',
      plan?.assignments.length === 1 &&
        plan?.assignments[0]?.capabilityId === 'research.web_search' &&
        plan?.gaps.length === 1 &&
        plan?.gaps[0]?.capabilityId === 'engineering.deploy' &&
        plan?.gaps[0]?.reason === 'missing_context',
      JSON.stringify(plan)
    );
  }

  // ---- Test 6 — Context resolution (real project resolver) ---------------------
  console.log('\n[Test 6] Context resolution through the real project resolver');
  {
    const fixture = (ctx: JarvisContext) => {
      ctx.capabilityRegistry.registerDefinition({
        id: 'test.live_project_context',
        name: 'Test: needs only project context',
        domain: 'test',
        description: 'Fixture whose only requiredContext is the genuinely resolvable project key.',
        requiredContext: ['project'],
        minimumLevel: 'L1',
        riskLevel: 'read',
        executionSemantics: ['read_only'],
        providerTypes: ['native_tool'],
      });
      ctx.capabilityRegistry.registerProviderMapping({
        capabilityId: 'test.live_project_context',
        providerType: 'native_tool',
        providerRef: 'searchWeb',
      });
    };

    const withProject = scenario('ctx-resolved');
    fixture(withProject.ctx);
    const resolved = await post(withProject.org, {
      title: 'ctx',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['test.live_project_context'],
      projectId: 'proj-live-6',
    });
    check(
      'With projectId, the assignment carries the resolved project context and it propagates to the planner',
      resolved.reportStatus !== 'blocked' && planOf(withProject.planner)?.assignments[0]?.context?.project === 'proj-live-6',
      JSON.stringify(planOf(withProject.planner))
    );

    const withoutProject = scenario('ctx-missing');
    fixture(withoutProject.ctx);
    const missing = await post(withoutProject.org, {
      title: 'ctx',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['test.live_project_context'],
    });
    const missingEvents = await audit(withoutProject.ctx);
    const missingGaps = eventsNamed(missingEvents, 'capability_plan_created')[0]?.metadata?.gaps;
    const missingGap = Array.isArray(missingGaps) && isRecord(missingGaps[0]) ? missingGaps[0] : undefined;
    check(
      'Without projectId the same capability is a missing_context gap (never silently treated as success) and the explicit total gap blocks',
      missing.reportStatus === 'blocked' &&
        missingGap?.reason === 'missing_context' &&
        typeof missingGap?.detail === 'string' &&
        missingGap.detail.includes('Objective has no projectId set.') &&
        withoutProject.planner.planCalls.length === 0,
      JSON.stringify(missingGap)
    );
  }

  // ---- Test 8 — Ranking is authoritative --------------------------------------
  console.log('\n[Test 8] Candidate ranking decides the assignment');
  {
    const { org, ctx, planner } = scenario('ranking');
    await post(org, {
      title: 'rank',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['engineering.workspace.read'],
    });
    const assigned = planOf(planner)?.assignments[0];
    const matcher = new CapabilityMatcher(ctx.capabilityRegistry, ctx.runtime.toolRegistry);
    const expected = rankCandidates(matcher.match('engineering.workspace.read').candidates).find((c) => c.available);
    check(
      'The live assignment equals rankCandidates(matcher candidates)[first available], computed independently from the same live registries',
      assigned !== undefined &&
        expected !== undefined &&
        assigned.providerType === expected.providerType &&
        assigned.providerRef === expected.providerRef &&
        assigned.providerType === 'native_tool',
      `assigned=${JSON.stringify(assigned)} expected=${JSON.stringify(expected)}`
    );

    // Order-reversal fixture: specialist mapped BEFORE the native tool; a
    // first-registered picker would choose the specialist.
    const reversed = scenario('ranking-reversed');
    reversed.ctx.capabilityRegistry.registerDefinition({
      id: 'test.live_ranking',
      name: 'Test: ranking order reversal',
      domain: 'test',
      description: 'Specialist registered before native tool, on purpose.',
      minimumLevel: 'L1',
      riskLevel: 'read',
      executionSemantics: ['read_only'],
      providerTypes: ['native_tool', 'specialist'],
    });
    reversed.ctx.capabilityRegistry.registerAgentCapability({ agentSlug: 'engineering', capabilityId: 'test.live_ranking', proficiency: 'L4' });
    reversed.ctx.capabilityRegistry.registerProviderMapping({ capabilityId: 'test.live_ranking', providerType: 'specialist', providerRef: 'engineering' });
    reversed.ctx.capabilityRegistry.registerProviderMapping({ capabilityId: 'test.live_ranking', providerType: 'native_tool', providerRef: 'searchWeb' });
    await post(reversed.org, { title: 'rank2', rawCommand: 'Handle this request', requiredCapabilities: ['test.live_ranking'] });
    const reversedAssigned = planOf(reversed.planner)?.assignments[0];
    check(
      'Through the live path, a native tool still outranks a specialist that was registered first',
      reversedAssigned?.providerType === 'native_tool' && reversedAssigned?.providerRef === 'searchWeb',
      JSON.stringify(reversedAssigned)
    );
  }

  // ---- Tests 9 + 10 — MCP through the same path; fail-closed stays unavailable --
  console.log('\n[Test 9/10] MCP tools through the same live matcher path; fail-closed MCP stays unavailable');
  {
    const { org, ctx, planner } = scenario('mcp');
    const mcpClient = new TestMcpClient();
    const gateway = new McpGateway(new McpServerRegistry(), ctx.runtime.toolRegistry); // the LIVE tool registry
    await gateway.connect(
      {
        serverId: 'test',
        name: 'Test MCP Server',
        transport: 'local',
        enabled: true,
        isFree: true,
        requiresPaidApi: false,
        // Only getValue has a JARVIS-owned manifest entry; sendMessage (a
        // side-effect tool) is deliberately left unconfigured => fail-closed.
        toolPolicies: {
          getValue: { riskLevel: 'read', executionSemantics: 'read_only', cacheable: true, allowedAgents: ['research'] },
        },
      },
      mcpClient
    );
    const registered = await gateway.registerTools('test');
    check(
      'MCP tools register into the SAME live tool registry the Commander/matcher use; unconfigured ones are fail-closed',
      ctx.runtime.toolRegistry.get('mcp.test.getValue') !== undefined &&
        registered.usingFailClosedDefault.includes('mcp.test.sendMessage') &&
        !registered.usingFailClosedDefault.includes('mcp.test.getValue'),
      JSON.stringify(registered.usingFailClosedDefault)
    );

    for (const [id, ref] of [
      ['test.live_mcp_getvalue', 'mcp.test.getValue'],
      ['test.live_mcp_sendmessage', 'mcp.test.sendMessage'],
    ] as const) {
      ctx.capabilityRegistry.registerDefinition({
        id,
        name: `Test: ${ref}`,
        domain: 'test',
        description: 'Fixture mapping a capability directly onto a live MCP tool.',
        minimumLevel: 'L1',
        riskLevel: 'read',
        executionSemantics: ['read_only'],
        providerTypes: ['mcp'],
      });
      ctx.capabilityRegistry.registerProviderMapping({ capabilityId: id, providerType: 'mcp', providerRef: ref });
    }

    const ok = await post(org, {
      title: 'mcp',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['test.live_mcp_getvalue'],
    });
    const mcpAssignment = planOf(planner)?.assignments[0];
    check(
      'Test 9 — an available MCP tool appears as an assignment through the same path as native tools (providerType "mcp")',
      ok.reportStatus !== 'blocked' && mcpAssignment?.providerType === 'mcp' && mcpAssignment?.providerRef === 'mcp.test.getValue',
      JSON.stringify(mcpAssignment)
    );

    const closedScenario = scenario('mcp-closed');
    // Same live wiring, separate org: register the fail-closed tool there too.
    const closedClient = new TestMcpClient();
    const closedGateway = new McpGateway(new McpServerRegistry(), closedScenario.ctx.runtime.toolRegistry);
    await closedGateway.connect(
      { serverId: 'test', name: 'Test MCP Server', transport: 'local', enabled: true, isFree: true, requiresPaidApi: false },
      closedClient
    );
    await closedGateway.registerTools('test');
    closedScenario.ctx.capabilityRegistry.registerDefinition({
      id: 'test.live_mcp_sendmessage',
      name: 'Test: mcp.test.sendMessage',
      domain: 'test',
      description: 'Fixture mapping a capability onto a fail-closed (unconfigured) MCP tool.',
      minimumLevel: 'L1',
      riskLevel: 'high',
      executionSemantics: ['side_effect'],
      providerTypes: ['mcp'],
    });
    closedScenario.ctx.capabilityRegistry.registerProviderMapping({
      capabilityId: 'test.live_mcp_sendmessage',
      providerType: 'mcp',
      providerRef: 'mcp.test.sendMessage',
    });
    const closed = await post(closedScenario.org, {
      title: 'mcp closed',
      rawCommand: 'Handle this request',
      requiredCapabilities: ['test.live_mcp_sendmessage'],
    });
    const closedEvents = await audit(closedScenario.ctx);
    const closedGaps = eventsNamed(closedEvents, 'capability_plan_created')[0]?.metadata?.gaps;
    const closedGap = Array.isArray(closedGaps) && isRecord(closedGaps[0]) ? closedGaps[0] : undefined;
    check(
      'Test 10 — a fail-closed MCP tool stays unavailable through live planning: missing_authority gap, explicit total gap blocks, planner not called',
      closed.reportStatus === 'blocked' && closedGap?.reason === 'missing_authority' && closedScenario.planner.planCalls.length === 0,
      JSON.stringify(closedGap)
    );
    check(
      'Capability planning is not execution: no MCP server call happened in either scenario',
      mcpClient.getRealCallCounts().getValueCallCount === 0 &&
        mcpClient.getRealCallCounts().sendMessageCallCount === 0 &&
        closedClient.getRealCallCounts().sendMessageCallCount === 0
    );
  }

  // ---- Test 11 — Legacy behavior unchanged ------------------------------------
  console.log('\n[Test 11] Objectives with no capability signal behave exactly as before');
  {
    const { org, ctx, planner } = scenario('legacy');
    const res = await post(org, { title: 'Summarize', rawCommand: 'Summarize this document' });
    const events = await audit(ctx);
    check('Plain objective through the live route is not blocked and reaches the planner once', res.status === 200 && res.reportStatus !== 'blocked' && planner.planCalls.length === 1, `${res.status} ${res.reportStatus} ${planner.planCalls.length}`);
    check(
      'The planner context is exactly {} — no capabilityPlan injected when nothing was required or inferred',
      JSON.stringify(planner.planCalls[0]?.context) === '{}',
      JSON.stringify(planner.planCalls[0]?.context)
    );
    check(
      'No capability_plan_* or objective_blocked_* audit events for a plain objective',
      !events.some((e) => e.action.startsWith('capability_plan_') || e.action === 'objective_blocked_no_capability_coverage')
    );
  }
  {
    // A Commander built the OLD way (no capabilityRegistry / contextRegistry)
    // from the same live parts: even an explicit unknown requirement is inert.
    const { ctx } = scenario('legacy-commander');
    const inner = ctx.agentRuntimes.get('commander');
    if (!inner) throw new Error("no 'commander' runtime");
    const recorder = new RecordingPlanner(inner);
    const runtimes = new Map(ctx.agentRuntimes);
    runtimes.set('commander', recorder);
    const legacy = new Commander({
      organizationId: ctx.organizationId,
      orgAutonomy: ctx.orgAutonomy,
      agents: ctx.agents,
      runtimes,
      taskStore: ctx.runtime.taskStore,
      audit: ctx.runtime.audit,
      registry: ctx.runtime.toolRegistry,
      approvalEngine: ctx.runtime.approvalEngine,
    });
    const now = new Date().toISOString();
    const report = await legacy.runObjective({
      id: 'obj-legacy-commander',
      organizationId: ctx.organizationId,
      title: 'legacy',
      rawCommand: 'Handle this request',
      status: 'pending',
      actualCostUsd: 0,
      createdAt: now,
      updatedAt: now,
      requiredCapabilities: ['this.capability.does.not.exist'],
    });
    const events = await audit(ctx);
    check(
      'Commander without capability/context registries ignores requiredCapabilities entirely (no block, planner reached, context {}, no capability events)',
      report.status !== 'blocked' &&
        recorder.planCalls.length === 1 &&
        JSON.stringify(recorder.planCalls[0]?.context) === '{}' &&
        !events.some((e) => e.action.startsWith('capability_plan_')),
      `${report.status} ${recorder.planCalls.length}`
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
