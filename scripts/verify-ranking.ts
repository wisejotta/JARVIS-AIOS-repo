// ============================================================================
// Candidate Ranking Verification
// ============================================================================
// The whole point of ranking is that it is NOT just "first registered
// wins" — so every proof here deliberately registers the WORSE candidate
// first and the BETTER one second, and confirms the better one still gets
// picked. If ranking were accidentally still array-order-dependent, these
// specific orderings would catch it (unlike tests that happen to register
// things in the "right" order already, which could pass by luck).
// ============================================================================

import { InMemoryToolRegistry } from '../lib/tools/registry';
import { DEMO_TOOLS } from '../lib/tools/demo-tools';
import { CapabilityRegistry } from '../lib/capabilities/registry';
import { CapabilityMatcher } from '../lib/capabilities/matcher';
import { CapabilityGapDetector } from '../lib/capabilities/gap-detector';
import { rankCandidates } from '../lib/capabilities/ranking';
import type { CapabilityProviderCandidate } from '../lib/capabilities/types';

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
  console.log('=== Candidate Ranking Verification ===\n');

  // ---- 1. Unit-level: rankCandidates() on hand-built candidate lists -------------

  // specialist registered FIRST, native_tool SECOND — native_tool must
  // still rank first (provider-type preference, not array order).
  const specialistFirst: CapabilityProviderCandidate[] = [
    { providerType: 'specialist', providerRef: 'engineering', available: true, proficiency: 'L4' },
    { providerType: 'native_tool', providerRef: 'deployProduction', available: true },
  ];
  check(
    'native_tool outranks specialist even when specialist was registered first',
    rankCandidates(specialistFirst)[0]?.providerRef === 'deployProduction',
    JSON.stringify(rankCandidates(specialistFirst))
  );

  // mcp registered FIRST, native_tool SECOND — native_tool must still win.
  const mcpFirst: CapabilityProviderCandidate[] = [
    { providerType: 'mcp', providerRef: 'mcp.vercel.deploy', available: true },
    { providerType: 'native_tool', providerRef: 'deployProduction', available: true },
  ];
  check(
    'native_tool outranks mcp even when mcp was registered first',
    rankCandidates(mcpFirst)[0]?.providerRef === 'deployProduction',
    JSON.stringify(rankCandidates(mcpFirst))
  );

  // mcp registered FIRST, specialist SECOND — mcp must still outrank specialist.
  const specialistSecond: CapabilityProviderCandidate[] = [
    { providerType: 'mcp', providerRef: 'mcp.vercel.deploy', available: true },
    { providerType: 'specialist', providerRef: 'engineering', available: true, proficiency: 'L4' },
  ];
  check(
    'mcp outranks specialist even when specialist was registered second (mcp still beats it from first position)',
    rankCandidates(specialistSecond)[0]?.providerRef === 'mcp.vercel.deploy',
    JSON.stringify(rankCandidates(specialistSecond))
  );

  // Two specialists: LOWER proficiency registered FIRST, HIGHER SECOND —
  // the higher-proficiency one must still win.
  const lowProficiencyFirst: CapabilityProviderCandidate[] = [
    { providerType: 'specialist', providerRef: 'business', available: true, proficiency: 'L1' },
    { providerType: 'specialist', providerRef: 'research', available: true, proficiency: 'L2' },
  ];
  check(
    'Among specialists, higher proficiency (L2) outranks lower (L1) even when the lower one was registered first',
    rankCandidates(lowProficiencyFirst)[0]?.providerRef === 'research',
    JSON.stringify(rankCandidates(lowProficiencyFirst))
  );

  // Two specialists at the SAME proficiency — stable tie-break: whichever
  // was registered (appeared in the input array) first stays first.
  const tiedProficiency: CapabilityProviderCandidate[] = [
    { providerType: 'specialist', providerRef: 'agent-a', available: true, proficiency: 'L3' },
    { providerType: 'specialist', providerRef: 'agent-b', available: true, proficiency: 'L3' },
  ];
  check(
    'Tied specialist proficiency breaks stably toward original order (agent-a first)',
    rankCandidates(tiedProficiency)[0]?.providerRef === 'agent-a',
    JSON.stringify(rankCandidates(tiedProficiency))
  );
  check(
    'Reversing the tied input reverses the stable winner too (proves it is order-preserving, not name-based)',
    rankCandidates([tiedProficiency[1]!, tiedProficiency[0]!])[0]?.providerRef === 'agent-b'
  );

  // Two native tools — no ranking signal exists between them at v1; must
  // stay a stable, honest tie-break (original order), not a silent
  // arbitrary reordering.
  const twoNativeTools: CapabilityProviderCandidate[] = [
    { providerType: 'native_tool', providerRef: 'toolA', available: true },
    { providerType: 'native_tool', providerRef: 'toolB', available: true },
  ];
  check(
    'Two native tools with no ranking signal keep stable original order',
    rankCandidates(twoNativeTools)[0]?.providerRef === 'toolA'
  );

  // Unavailable candidates still get ranked (order matters for whoever
  // inspects the full list), but the gap detector only ever picks the
  // first AVAILABLE one after ranking — an unavailable native_tool must
  // not shadow an available specialist.
  const unavailableNativeBeatable: CapabilityProviderCandidate[] = [
    { providerType: 'native_tool', providerRef: 'brokenTool', available: false, reason: 'not registered' },
    { providerType: 'specialist', providerRef: 'engineering', available: true, proficiency: 'L4' },
  ];
  const ranked = rankCandidates(unavailableNativeBeatable);
  check(
    'Ranking still puts native_tool first by type preference even when unavailable — but the first AVAILABLE one (specialist) is what a caller must pick',
    ranked[0]?.providerRef === 'brokenTool' && ranked.find((c) => c.available)?.providerRef === 'engineering',
    JSON.stringify(ranked)
  );

  // ---- 2. Purity: rankCandidates does not mutate its input ------------------------
  const original: CapabilityProviderCandidate[] = [
    { providerType: 'specialist', providerRef: 'x', available: true, proficiency: 'L1' },
    { providerType: 'native_tool', providerRef: 'y', available: true },
  ];
  const originalCopy = [...original];
  rankCandidates(original);
  check(
    'rankCandidates does not mutate the array it was given',
    original[0] === originalCopy[0] && original[1] === originalCopy[1]
  );

  // ---- 3. Full integration: CapabilityGapDetector actually uses ranking ----------
  // Bespoke registry where the specialist mapping is registered BEFORE the
  // native_tool mapping (opposite of lib/capabilities/seed.ts's real
  // order) — if the gap detector were still just picking "first
  // registered," it would wrongly assign the specialist. It must not.
  const toolRegistry = new InMemoryToolRegistry();
  DEMO_TOOLS.forEach((t) => toolRegistry.register(t));
  const registry = new CapabilityRegistry();
  registry.registerDefinition({
    id: 'test.ranking_integration',
    name: 'Test: ranking integration',
    domain: 'test',
    description: 'Specialist mapped before native_tool, on purpose, to prove real ranking.',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool', 'specialist'],
  });
  registry.registerAgentCapability({ agentSlug: 'engineering', capabilityId: 'test.ranking_integration', proficiency: 'L4' });
  registry.registerProviderMapping({ capabilityId: 'test.ranking_integration', providerType: 'specialist', providerRef: 'engineering' });
  registry.registerProviderMapping({ capabilityId: 'test.ranking_integration', providerType: 'native_tool', providerRef: 'deployProduction' });

  const matcher = new CapabilityMatcher(registry, toolRegistry);
  const gapDetector = new CapabilityGapDetector(registry, matcher);
  const plan = await gapDetector.plan([{ capabilityId: 'test.ranking_integration' }]);
  check(
    'CapabilityGapDetector assigns the native tool over the specialist even though the specialist mapping was registered first',
    plan.assignments[0]?.providerType === 'native_tool' && plan.assignments[0]?.providerRef === 'deployProduction',
    JSON.stringify(plan)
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
