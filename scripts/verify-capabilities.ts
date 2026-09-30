// ============================================================================
// Capability Layer Verification
// ============================================================================
// Same spirit as scripts/verify-mcp.ts: runs against the REAL compiled
// code, not a mock. Registers the actual default runtime graph's tool set
// (DEMO_TOOLS + WORKSPACE_TOOLS, exactly what lib/config/runtime-mode.ts
// registers in demo mode), seeds the real v1 capability taxonomy
// (lib/capabilities/seed.ts), and — critically — connects the REAL MCP
// foundation (McpGateway + TestMcpClient, frozen as mcp-foundation-v1) to
// prove an MCP tool is genuinely just another capability provider, matched
// through the exact same CapabilityMatcher as a native tool, with no
// special-casing.
// ============================================================================

import { InMemoryToolRegistry } from '../lib/tools/registry';
import { DEMO_TOOLS } from '../lib/tools/demo-tools';
import { WORKSPACE_TOOLS } from '../lib/tools/workspace-tool';
import { McpServerRegistry } from '../lib/mcp/server-registry';
import { McpGateway } from '../lib/mcp/gateway';
import { TestMcpClient } from '../lib/mcp/adapters/test-server-client';
import { CapabilityRegistry } from '../lib/capabilities/registry';
import { CapabilityMatcher } from '../lib/capabilities/matcher';
import { CapabilityGapDetector } from '../lib/capabilities/gap-detector';
import { seedCapabilityRegistry, CAPABILITY_DEFINITIONS } from '../lib/capabilities/seed';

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
  console.log('=== Capability Layer Verification ===\n');

  // ---- Setup: the REAL default tool graph, exactly as runtime-mode.ts builds it
  const toolRegistry = new InMemoryToolRegistry();
  WORKSPACE_TOOLS.forEach((t) => toolRegistry.register(t));
  DEMO_TOOLS.forEach((t) => toolRegistry.register(t));

  const capabilityRegistry = new CapabilityRegistry();
  seedCapabilityRegistry(capabilityRegistry);
  const matcher = new CapabilityMatcher(capabilityRegistry, toolRegistry);
  const gapDetector = new CapabilityGapDetector(capabilityRegistry, matcher);

  // ---- 1. Seeding ---------------------------------------------------------------
  check('All v1 capability definitions registered', capabilityRegistry.listDefinitions().length === CAPABILITY_DEFINITIONS.length, `got ${capabilityRegistry.listDefinitions().length}`);
  check('Capability definitions are queryable by domain', capabilityRegistry.listByDomain('coding').length >= 5, `got ${capabilityRegistry.listByDomain('coding').length}`);

  // ---- 2. Native-tool-backed capability, multiple candidates ---------------------
  const webSearchMatch = matcher.match('research.web_search');
  check(
    'research.web_search resolves through the REAL tool registry to searchWeb, plus specialist candidates',
    webSearchMatch.covered === true && webSearchMatch.candidates.some((c) => c.providerType === 'native_tool' && c.providerRef === 'searchWeb' && c.available),
    JSON.stringify(webSearchMatch.candidates)
  );

  const workspaceReadMatch = matcher.match('engineering.workspace.read');
  check(
    'engineering.workspace.read has multiple equally-valid native tool candidates, all available',
    workspaceReadMatch.candidates.filter((c) => c.providerType === 'native_tool').length === 7 &&
      workspaceReadMatch.candidates.filter((c) => c.providerType === 'native_tool').every((c) => c.available),
    `got ${workspaceReadMatch.candidates.length} candidates`
  );

  // ---- 3. Specialist (agent-as-provider) matching, including a level failure -----
  const deployMatch = matcher.match('engineering.deploy');
  const deploySpecialist = deployMatch.candidates.find((c) => c.providerType === 'specialist');
  check(
    'The engineering agent qualifies as a specialist provider for engineering.deploy (L3 proficiency >= L3 minimum)',
    deploySpecialist?.providerRef === 'engineering' && deploySpecialist?.available === true,
    JSON.stringify(deploySpecialist)
  );
  const deployMcpCandidate = deployMatch.candidates.find((c) => c.providerType === 'mcp');
  check(
    'engineering.deploy\u2019s MCP mapping (mcp.vercel.deploy) is a candidate but correctly unavailable \u2014 nothing has registered that tool',
    deployMcpCandidate?.available === false,
    JSON.stringify(deployMcpCandidate)
  );
  check(
    'engineering.deploy is still covered overall (native tool + specialist both available, even though the MCP candidate is not)',
    deployMatch.covered === true
  );

  // ---- 4. An MCP tool is genuinely just another provider \u2014 not a special case --
  // Connects the REAL, frozen MCP foundation (mcp-foundation-v1) and maps a
  // brand new capability directly onto a live MCP tool slug. If this
  // matches exactly like the native-tool case above, with no special
  // handling anywhere in matcher.ts beyond the providerType branch, the
  // document's central claim \u2014 "an MCP tool becomes another capability
  // provider" \u2014 is proven against real code, not asserted.
  const serverRegistry = new McpServerRegistry();
  const mcpGateway = new McpGateway(serverRegistry, toolRegistry);
  const mcpClient = new TestMcpClient();
  await mcpGateway.connect(
    {
      serverId: 'test',
      name: 'Test MCP Server',
      transport: 'local',
      enabled: true,
      isFree: true,
      requiresPaidApi: false,
      toolPolicies: {
        echo: { riskLevel: 'read', executionSemantics: 'read_only', cacheable: true, allowedAgents: ['research'] },
        // get_status deliberately left unconfigured \u2014 registers under the
        // fail-closed default (see docs/MCP_FOUNDATION_V1.md \u00a710), used
        // below to prove the capability layer surfaces that correctly too.
      },
    },
    mcpClient
  );
  await mcpGateway.registerTools('test');

  capabilityRegistry.registerDefinition({
    id: 'system.echo_test',
    name: 'Echo (connectivity test)',
    domain: 'system',
    description: 'Round-trips a message through a connected MCP server \u2014 used here only to prove MCP-as-capability-provider.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['mcp'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'system.echo_test', providerType: 'mcp', providerRef: 'mcp.test.echo' });

  const echoCapabilityMatch = matcher.match('system.echo_test');
  check(
    'A capability mapped directly onto a live MCP tool slug (mcp.test.echo) resolves as an available candidate, same as any native tool',
    echoCapabilityMatch.covered === true && echoCapabilityMatch.candidates[0]?.providerType === 'mcp' && echoCapabilityMatch.candidates[0]?.available === true,
    JSON.stringify(echoCapabilityMatch.candidates)
  );

  // A capability mapped onto an MCP tool that's still on the fail-closed
  // default (no manifest entry -> allowedAgents: []) must show up as
  // unavailable \u2014 the capability layer must not paper over that.
  capabilityRegistry.registerDefinition({
    id: 'system.status_test',
    name: 'Get Status (connectivity test)',
    domain: 'system',
    description: 'Maps onto an intentionally unconfigured MCP tool to prove the capability layer surfaces the fail-closed default as unavailable.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['mcp'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'system.status_test', providerType: 'mcp', providerRef: 'mcp.test.get_status' });
  const statusCapabilityMatch = matcher.match('system.status_test');
  check(
    'A capability mapped onto a fail-closed MCP tool (no policy manifest entry) is correctly reported unavailable, not silently trusted',
    statusCapabilityMatch.covered === false && statusCapabilityMatch.candidates[0]?.available === false,
    JSON.stringify(statusCapabilityMatch.candidates)
  );

  // ---- 5. Gap Detector: full plan across covered, unmapped, and unavailable ------
  // Three throwaway test-only capabilities, each engineered to exercise one
  // specific gap reason \u2014 kept out of lib/capabilities/seed.ts since
  // they're not real taxonomy, just reason-code coverage.
  capabilityRegistry.registerDefinition({
    id: 'test.tool_mapped_but_unregistered',
    name: 'Test: tool mapped but not registered',
    domain: 'test',
    description: 'Exercises the missing_authority gap reason.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['native_tool'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.tool_mapped_but_unregistered', providerType: 'native_tool', providerRef: 'tool.that.does.not.exist' });

  capabilityRegistry.registerDefinition({
    id: 'test.specialist_mapped_but_unqualified',
    name: 'Test: specialist mapped but not proficient',
    domain: 'test',
    description: 'Exercises the no_specialist gap reason.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['specialist'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.specialist_mapped_but_unqualified', providerType: 'specialist', providerRef: 'creative' });

  capabilityRegistry.registerDefinition({
    id: 'test.workflow_only',
    name: 'Test: workflow-only capability',
    domain: 'test',
    description: 'Exercises the missing_workflow gap reason.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['workflow'],
  });
  capabilityRegistry.registerProviderMapping({ capabilityId: 'test.workflow_only', providerType: 'workflow', providerRef: 'wf.not.implemented' });

  const plan = await gapDetector.plan([
    { capabilityId: 'research.web_search' },
    { capabilityId: 'engineering.deploy' },
    { capabilityId: 'this.capability.does.not.exist' },
    { capabilityId: 'test.tool_mapped_but_unregistered' },
    { capabilityId: 'test.specialist_mapped_but_unqualified' },
    { capabilityId: 'test.workflow_only' },
  ]);

  check('Gap detector assigns covered capabilities (2 of 6 required)', plan.assignments.length === 2, `got ${plan.assignments.length}`);
  check(
    'research.web_search is assigned to the actually-available native tool (first-available candidate order)',
    plan.assignments.find((a) => a.capabilityId === 'research.web_search')?.providerRef === 'searchWeb'
  );
  check('Gap detector reports 4 gaps for the 4 uncovered/unmapped requirements', plan.gaps.length === 4, `got ${plan.gaps.length}`);
  check(
    'Unknown capability id -> no_provider',
    plan.gaps.find((g) => g.capabilityId === 'this.capability.does.not.exist')?.reason === 'no_provider'
  );
  check(
    'Tool mapped but not registered -> missing_authority',
    plan.gaps.find((g) => g.capabilityId === 'test.tool_mapped_but_unregistered')?.reason === 'missing_authority'
  );
  check(
    'Specialist mapped but not proficient -> no_specialist',
    plan.gaps.find((g) => g.capabilityId === 'test.specialist_mapped_but_unqualified')?.reason === 'no_specialist'
  );
  check(
    'Workflow-only mapping (no workflow engine exists yet) -> missing_workflow',
    plan.gaps.find((g) => g.capabilityId === 'test.workflow_only')?.reason === 'missing_workflow'
  );

  // ---- 6. This layer never bypasses the existing runtime/governance --------------
  // A CapabilityAssignment is only ever a pointer (providerType +
  // providerRef) \u2014 confirm it carries nothing resembling an approval
  // decision, a budget, or a cache policy, which must stay exclusively
  // owned by ApprovalEngine / BudgetTracker / lib/mcp/policy.ts.
  const assignmentKeys = plan.assignments.length > 0 ? Object.keys(plan.assignments[0]) : [];
  check(
    'A CapabilityAssignment carries only capabilityId/providerType/providerRef \u2014 no embedded approval/budget/cache decision',
    assignmentKeys.sort().join(',') === 'capabilityId,providerRef,providerType',
    `got keys: ${assignmentKeys.join(',')}`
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
