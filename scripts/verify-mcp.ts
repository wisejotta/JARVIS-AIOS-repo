// ============================================================================
// MCP Pipeline Verification
// ============================================================================
// Runs against the REAL compiled code (see package.json "verify:mcp" script)
// — not a mock of the pipeline, the actual InMemoryToolRegistry,
// ApprovalEngine, LoopDetector, BudgetTracker, and error-classifier this
// project ships. This is a manual verification harness, not a test-runner
// suite (no jest/vitest is installed) — migrating this into real automated
// tests is the next recommended step once a test runner is added.
//
// Checks every line of the directive's "Definition of Done" that can be
// verified without a live model call or real network access.
// ============================================================================

import { InMemoryToolRegistry } from '../lib/tools/registry';
import { InMemoryApprovalStore, ApprovalEngine } from '../lib/approvals/engine';
import { InMemoryAuditSink, AuditLogger } from '../lib/audit/logger';
import { LoopDetector } from '../lib/economy/loop-detector';
import { classifyError } from '../lib/economy/error-classifier';
import { McpServerRegistry } from '../lib/mcp/server-registry';
import { McpGateway } from '../lib/mcp/gateway';
import { TestMcpClient } from '../lib/mcp/adapters/test-server-client';
import { LLMAgentRuntime } from '../lib/agents/llm-runtime';
import { WORKSPACE_TOOLS } from '../lib/tools/workspace-tool';
import type { AgentDefinition, ExecutionBudget, ModelTurnOutput, ToolCallingModelProvider } from '../lib/types';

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
  console.log('=== MCP Pipeline Verification ===\n');

  // ---- Setup: exactly the same infra a real request would use -------------
  const registry = new InMemoryToolRegistry();
  const approvalStore = new InMemoryApprovalStore();
  const approvalEngine = new ApprovalEngine(approvalStore);
  const auditSink = new InMemoryAuditSink();
  const audit = new AuditLogger(auditSink, 'org-verify');
  const serverRegistry = new McpServerRegistry();
  const gateway = new McpGateway(serverRegistry, registry);
  const client = new TestMcpClient();

  const agentPolicy = { alwaysRequireApprovalFor: ['critical' as const], autoApproveUpTo: 'medium' as const };
  const orgAutonomy = 'supervised' as const;

  // ---- 1. Connect ------------------------------------------------------------
  // toolPolicies is JARVIS's own manifest — the trust boundary from
  // lib/mcp/policy.ts. Two things are deliberately exercised here:
  //   - 'echo' is registered with a policy that DIFFERS from what
  //     TestMcpClient.discoverTools() suggests for it (suggested: read /
  //     no approval; actual: medium / requires approval), to prove the
  //     server's suggestion is never used.
  //   - 'get_status' has NO entry at all, to prove an unconfigured tool
  //     still registers but with the fail-closed default rather than the
  //     server's suggestion.
  await gateway.connect(
    {
      serverId: 'test',
      name: 'Test MCP Server',
      transport: 'local',
      enabled: true,
      isFree: true,
      requiresPaidApi: false,
      toolPolicies: {
        echo: {
          riskLevel: 'medium',
          executionSemantics: 'read_only',
          cacheable: true,
          allowedAgents: ['research'],
        },
        // get_status: intentionally omitted — see comment above.
        getValue: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: true,
          allowedAgents: ['research'],
        },
        sendMessage: {
          riskLevel: 'high',
          executionSemantics: 'side_effect',
          cacheable: false,
          allowedAgents: ['research'],
        },
        simulateTimeout: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        simulatePermissionError: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        simulateInvalidArgs: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        simulateServerError: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
      },
    },
    client
  );
  const serverList = gateway.listServers();
  check('MCP gateway exists and can connect a server', serverList.length === 1);
  check('Connected server reports healthy', serverList[0]?.health === 'available');
  check('No paid API required (server declares isFree, no paid dependency)', serverList[0]?.isFree === true && serverList[0]?.requiresPaidApi === false);

  // ---- 2. Discovery ------------------------------------------------------------
  const discovered = await gateway.discoverTools('test');
  check('MCP tools can be discovered', discovered.length === 8, `found ${discovered.length}`);
  const echoMeta = discovered.find((t) => t.toolId === 'echo');
  check(
    'Discovered metadata carries the server\u2019s opinion only as an advisory suggestion, not a policy field',
    echoMeta?.serverSuggested?.riskLevel === 'read' && !('riskLevel' in echoMeta!),
    'expected serverSuggested.riskLevel to be set and no top-level riskLevel field on the discovery object'
  );

  // ---- 3. Registration into the EXISTING registry -----------------------------
  const { registered, skipped, usingFailClosedDefault } = await gateway.registerTools('test');
  check('MCP tools become ordinary ToolDefinitions and register into the existing InMemoryToolRegistry', registered.length === 8 && skipped.length === 0, `registered=${registered.length} skipped=${skipped.length}`);

  const echoTool = registry.get('mcp.test.echo');
  const getStatusTool = registry.get('mcp.test.get_status');
  const getValueTool = registry.get('mcp.test.getValue');
  const sendMessageTool = registry.get('mcp.test.sendMessage');
  check('Registered tool is retrievable from the existing registry by slug', !!echoTool && !!getValueTool && !!sendMessageTool);
  check('MCP tool risk uses the existing RiskLevel type, not a parallel one', sendMessageTool?.risk === 'high');
  check('MCP tool executionSemantics/cacheable set explicitly, not inferred', getValueTool?.executionSemantics === 'read_only' && getValueTool?.cacheable === true && sendMessageTool?.executionSemantics === 'side_effect' && sendMessageTool?.cacheable === false);

  // ---- 3a. Trust boundary: JARVIS manifest wins over server suggestion --------
  // echo's suggestion was risk='read'; the manifest configured above says
  // risk='medium'. If the resolved tool matches the manifest (not the
  // suggestion), the server's opinion was never consulted when building
  // the ToolDefinition.
  check(
    'MCP policy manifest overrides the server\u2019s own suggested risk, proving the suggestion is never trusted directly',
    echoTool?.risk === 'medium',
    `got risk=${echoTool?.risk}, expected medium (server suggested risk=read)`
  );

  // ---- 3b. Trust boundary: unconfigured tool is fail-closed, not server-trusted
  // get_status has no toolPolicies entry at all. Its server suggestion was
  // risk='read'/cacheable=true (an easy tool to silently trust) — the
  // resolved tool must NOT reflect that; it must be registered inert
  // instead. (No requiresApproval field to check here — see the note on
  // ToolDefinition in lib/types.ts: 'critical' risk alone is what forces
  // approval, via ApprovalEngine's hard floor, checked in step 8 below.)
  check(
    'A tool with no manifest entry registers fail-closed (critical/side_effect/not cacheable/no agents), not the server\u2019s easy suggestion',
    getStatusTool?.risk === 'critical' &&
      getStatusTool?.executionSemantics === 'side_effect' &&
      getStatusTool?.cacheable === false &&
      Array.isArray(getStatusTool?.allowedAgents) &&
      getStatusTool!.allowedAgents.length === 0,
    `got risk=${getStatusTool?.risk} cacheable=${getStatusTool?.cacheable} allowedAgents=${JSON.stringify(getStatusTool?.allowedAgents)}`
  );
  check(
    'Gateway reports which registered tools are running on the fail-closed default',
    usingFailClosedDefault.length === 1 && usingFailClosedDefault[0] === 'mcp.test.get_status',
    `got ${JSON.stringify(usingFailClosedDefault)}`
  );
  check(
    'Fail-closed tool has no allowed agents, so no agent can be handed it even though it is registered',
    registry.listForAgent('research').every((t) => t.slug !== 'mcp.test.get_status')
  );

  // ---- 4. Basic invocation (echo) — proves the adapter's execute() path -------
  const echoResult = echoTool ? await echoTool.execute({ message: 'hello' }, { organizationId: 'org-verify', agentId: 'agent-research', isDemoMode: false }) : undefined;
  check('LLM-callable tool can be invoked end to end (MCP client -> adapter -> result)', echoResult?.success === true && (echoResult.output as any)?.echoed === 'hello');

  // ---- 5. Read cache test (directive §16) — cacheable tool, repeat = cache hit
  const readLoopDetector = new LoopDetector();
  const isGetValueCacheable = getValueTool!.cacheable === true && getValueTool!.executionSemantics !== 'side_effect' && getValueTool!.executionSemantics !== 'destructive';
  const check1 = readLoopDetector.checkAndRecord('mcp.test.getValue', { key: 'x' }, isGetValueCacheable);
  check('First getValue call is not a cache hit', check1.isDuplicate === false);
  const out1 = await getValueTool!.execute({ key: 'x' }, { organizationId: 'org-verify', agentId: 'agent-research', isDemoMode: false });
  readLoopDetector.recordResult('mcp.test.getValue', { key: 'x' }, out1.output);
  const check2 = readLoopDetector.checkAndRecord('mcp.test.getValue', { key: 'x' }, isGetValueCacheable);
  check('Identical repeat of a cacheable call is served from cache', check2.isDuplicate === true);
  const realCallsAfterCacheHit = client.getRealCallCounts().getValueCallCount;
  check('Cache hit means the MCP server was NOT invoked a second time', realCallsAfterCacheHit === 1, `server saw ${realCallsAfterCacheHit} real call(s), expected 1`);

  // ---- 6. Side-effect test (directive §15) — NOT cacheable, repeat still executes
  const sideEffectLoopDetector = new LoopDetector();
  const isSendMessageCacheable = sendMessageTool!.cacheable === true && sendMessageTool!.executionSemantics !== 'side_effect' && sendMessageTool!.executionSemantics !== 'destructive';
  check('sendMessage is correctly NOT cacheable (side_effect clamp)', isSendMessageCacheable === false);
  const sc1 = sideEffectLoopDetector.checkAndRecord('mcp.test.sendMessage', { to: 'a@example.com' }, isSendMessageCacheable);
  await sendMessageTool!.execute({ to: 'a@example.com' }, { organizationId: 'org-verify', agentId: 'agent-research', isDemoMode: false });
  const sc2 = sideEffectLoopDetector.checkAndRecord('mcp.test.sendMessage', { to: 'a@example.com' }, isSendMessageCacheable);
  await sendMessageTool!.execute({ to: 'a@example.com' }, { organizationId: 'org-verify', agentId: 'agent-research', isDemoMode: false });
  check('Identical repeated side_effect call is NEVER treated as a cache duplicate', sc1.isDuplicate === false && sc2.isDuplicate === false);
  check('Both side_effect calls actually executed against the server (no dedup)', client.getRealCallCounts().sendMessageCallCount === 2, `server saw ${client.getRealCallCounts().sendMessageCallCount} real call(s), expected 2`);

  // ---- 7. Approval test (directive §19) — high-risk MCP tool must gate -------
  const needsApproval = approvalEngine.requiresApproval({ risk: sendMessageTool!.risk, agentPolicy, orgAutonomy });
  check('High-risk MCP tool requires approval under the existing ApprovalEngine (same as any native tool)', needsApproval === true);
  const approval = await approvalEngine.createApproval({
    organizationId: 'org-verify',
    action: 'Send a test message via MCP',
    agentId: 'agent-research',
    toolSlug: sendMessageTool!.slug,
    risk: sendMessageTool!.risk,
    proposedInput: { to: 'b@example.com' },
  });
  const pending = await approvalEngine.listPending('org-verify');
  check('Approval created through the existing approval store, MCP tool not auto-invoked', pending.some((a) => a.id === approval.id));

  // ---- 8. Error classification test (directive §17) — existing classifier only
  async function expectClassified(toolId: string, expectedCategory: string) {
    const tool = registry.get(`mcp.test.${toolId}`)!;
    try {
      await tool.execute({}, { organizationId: 'org-verify', agentId: 'agent-research', isDemoMode: false });
      check(`${toolId} throws and is classified as ${expectedCategory}`, false, 'did not throw');
    } catch (err) {
      const classified = classifyError(err);
      check(`${toolId} throws and is classified as ${expectedCategory}`, classified.category === expectedCategory, `got ${classified.category}`);
    }
  }
  await expectClassified('simulateTimeout', 'transient');
  await expectClassified('simulatePermissionError', 'permission');
  await expectClassified('simulateInvalidArgs', 'invalid_input');
  await expectClassified('simulateServerError', 'transient');

  // ---- 9. Budget test (directive §18) — the RUNTIME blocks the second MCP call
  // Previously this only exercised BudgetTracker directly, which proves the
  // tracker's own bookkeeping is correct but not that the actual agent
  // runtime honors it before touching an MCP server. Strengthened version:
  // drives the real LLMAgentRuntime end to end. A stub model proposes TWO
  // getValue calls with DIFFERENT keys in a single turn (different inputs
  // so the loop detector's cache can't be what blocks the second one —
  // this has to be the budget, and only the budget, doing the blocking),
  // under a budget capped at maxToolCalls: 1.
  const budgetModelProvider: ToolCallingModelProvider = {
    async generate() {
      throw new Error('generate() not used in this verification');
    },
    async *stream() {
      throw new Error('stream() not used in this verification');
    },
    async structuredOutput() {
      throw new Error('structuredOutput() not used in this verification');
    },
    async embed() {
      return [];
    },
    async generateWithTools(): Promise<ModelTurnOutput> {
      return {
        textContent: '',
        toolCalls: [
          { providerCallId: 'call-1', toolSlug: 'mcp.test.getValue', input: { key: 'budget-verify-a' } },
          { providerCallId: 'call-2', toolSlug: 'mcp.test.getValue', input: { key: 'budget-verify-b' } },
        ],
        stopReason: 'tool_use',
        inputTokens: 10,
        outputTokens: 10,
        model: 'test-model',
      };
    },
  };

  const budgetAgent: AgentDefinition = {
    id: 'agent-budget-verify',
    organizationId: 'org-verify',
    slug: 'research',
    name: 'Research (verify)',
    purpose: 'Verification harness agent for the budget-blocks-the-runtime test',
    status: 'online',
    capabilities: [],
    modelPolicy: { primaryModel: 'test-model' },
    approvalPolicy: agentPolicy,
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const tinyBudget: ExecutionBudget = { maxSteps: 5, maxToolCalls: 1, maxModelCalls: 5, maxWallTimeMs: 10_000, maxTokens: 1_000, maxCostUsd: 1, maxRetries: 1 };
  const budgetRuntime = new LLMAgentRuntime({
    agent: budgetAgent,
    registry,
    approvalEngine,
    audit,
    orgAutonomy,
    modelProvider: budgetModelProvider,
    budget: tinyBudget,
  });

  const getValueCallsBeforeRuntime = client.getRealCallCounts().getValueCallCount;
  const budgetRunResult = await budgetRuntime.run({
    taskId: 'task-budget-verify',
    objectiveId: 'obj-budget-verify',
    instruction: 'call getValue twice',
    context: {},
  });
  const getValueCallsAfterRuntime = client.getRealCallCounts().getValueCallCount;

  check(
    'Runtime halts the whole run with budget_exceeded once maxToolCalls is spent',
    budgetRunResult.status === 'failed' && (budgetRunResult.error ?? '').toLowerCase().includes('budget')
  );
  check(
    'Runtime actually executed only the first proposed call, not both',
    budgetRunResult.toolCalls.length === 1 && budgetRunResult.toolCalls[0]?.status === 'completed',
    `got ${budgetRunResult.toolCalls.length} recorded call(s)`
  );
  check(
    'Second proposed call never reached the MCP server — blocked before tool.execute(), not just before BudgetTracker.check() in isolation',
    getValueCallsAfterRuntime === getValueCallsBeforeRuntime + 1,
    `server call count went from ${getValueCallsBeforeRuntime} to ${getValueCallsAfterRuntime}, expected exactly +1`
  );

  // ---- 10. Disabled server test (directive §20 / DoD) — no call after disable
  serverRegistry.disable('test');
  const disabledHealth = await gateway.health('test');
  check('Disabled server reports health = disabled', disabledHealth === 'disabled');
  const removedSlugs = await gateway.unregisterTools('test');
  check('Disabling + unregistering removes all of this server\u2019s tools', removedSlugs.length === 8);
  check('Disabled server\u2019s tools are no longer callable via the existing registry', registry.get('mcp.test.echo') === undefined);

  // ---- 11. Filesystem MCP was NOT duplicated ------------------------------------
  // Previously this only checked that this isolated verification registry
  // never registered workspace.* tools — trivially true since the script
  // never imported them, so it proved nothing about actual duplication.
  // Strengthened version: import and register the REAL native workspace
  // tools (the exact array lib/config/runtime-mode.ts registers into the
  // production graph, see lib/tools/workspace-tool.ts) into this SAME
  // registry that MCP tools already live in, then prove by object
  // identity — not just by slug — that the filesystem capability is still
  // exactly and only that native set.
  WORKSPACE_TOOLS.forEach((t) => registry.register(t));
  const filesystemTools = registry.listByCategory('workspace');
  check(
    'Native workspace tools register cleanly alongside MCP tools, no slug collisions',
    filesystemTools.length === WORKSPACE_TOOLS.length,
    `got ${filesystemTools.length}, expected ${WORKSPACE_TOOLS.length}`
  );
  check(
    'The workspace category contains only native workspace.* tools \u2014 no mcp.* tool claims filesystem capability',
    filesystemTools.every((t) => t.slug.startsWith('workspace.')),
    `non-workspace slug(s) found: ${filesystemTools.filter((t) => !t.slug.startsWith('workspace.')).map((t) => t.slug).join(', ') || 'none'}`
  );
  check(
    'workspace.list_directory resolves to the actual native ToolDefinition object, not an MCP-derived stand-in',
    registry.get('workspace.list_directory') === WORKSPACE_TOOLS.find((t) => t.slug === 'workspace.list_directory'),
    'expected reference equality with the WORKSPACE_TOOLS array entry'
  );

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
