// ============================================================================
// Context Engine Verification
// ============================================================================
// Proves two things: (1) ContextRegistry resolves a registered key against
// real Objective data, reports missing keys with a reason rather than
// silently omitting them, and survives a throwing resolver; (2)
// CapabilityGapDetector actually consults it — a capability whose provider
// IS available can still correctly become a 'missing_context' gap when
// its requiredContext can't be resolved, and is fully backward compatible
// (falls back to pre-Context-Engine behavior) when no ContextRegistry is
// supplied at all.
// ============================================================================

import { InMemoryToolRegistry } from '../lib/tools/registry';
import { DEMO_TOOLS } from '../lib/tools/demo-tools';
import { WORKSPACE_TOOLS } from '../lib/tools/workspace-tool';
import { CapabilityRegistry } from '../lib/capabilities/registry';
import { CapabilityMatcher } from '../lib/capabilities/matcher';
import { CapabilityGapDetector } from '../lib/capabilities/gap-detector';
import { seedCapabilityRegistry } from '../lib/capabilities/seed';
import { ContextRegistry } from '../lib/context/registry';
import { seedContextRegistry } from '../lib/context/seed';
import type { Objective } from '../lib/types';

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

function makeObjective(projectId?: string): Objective {
  const now = new Date().toISOString();
  return {
    id: 'obj-context-verify',
    organizationId: 'org-verify',
    projectId,
    title: 'Test objective',
    rawCommand: 'deploy the app to production',
    status: 'pending',
    actualCostUsd: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export async function main(): Promise<{ passCount: number; failCount: number; results: CheckResult[] }> {
  passCount = 0;
  failCount = 0;
  results = [];
  console.log('=== Context Engine Verification ===\n');

  const contextRegistry = new ContextRegistry();
  seedContextRegistry(contextRegistry);

  // ---- 1. The one real resolver: 'project' from Objective.projectId -------------
  const withProject = makeObjective('proj-123');
  const projectResult = await contextRegistry.resolve('project', { organizationId: 'org-verify', objective: withProject });
  check(
    "'project' resolves to the objective's real projectId when set",
    projectResult.available === true && projectResult.value === 'proj-123',
    JSON.stringify(projectResult)
  );

  const withoutProject = makeObjective(undefined);
  const projectMissing = await contextRegistry.resolve('project', { organizationId: 'org-verify', objective: withoutProject });
  check(
    "'project' is correctly unavailable (with a reason) when the objective has no projectId",
    projectMissing.available === false && typeof projectMissing.reason === 'string' && projectMissing.reason.length > 0,
    JSON.stringify(projectMissing)
  );

  // ---- 2. Unregistered keys are unavailable with a clear reason, not silent -----
  const unregistered = await contextRegistry.resolve('deploymentTarget', { organizationId: 'org-verify', objective: withProject });
  check(
    "An unregistered key ('deploymentTarget') is unavailable with a reason naming it, not silently dropped",
    unregistered.available === false && unregistered.reason.includes('deploymentTarget'),
    JSON.stringify(unregistered)
  );

  // ---- 3. resolveMany splits resolved vs missing correctly -----------------------
  const bundle = await contextRegistry.resolveMany(['project', 'deploymentTarget', 'environment'], {
    organizationId: 'org-verify',
    objective: withProject,
  });
  check(
    'resolveMany: project resolves, deploymentTarget + environment are both reported missing',
    bundle.resolved.project === 'proj-123' && bundle.missing.length === 2 && bundle.missing.every((m) => ['deploymentTarget', 'environment'].includes(m.key)),
    JSON.stringify(bundle)
  );

  // ---- 4. A throwing resolver is caught, not propagated --------------------------
  const throwingRegistry = new ContextRegistry();
  throwingRegistry.registerResolver('flaky', () => {
    throw new Error('simulated resolver failure');
  });
  const flakyResult = await throwingRegistry.resolve('flaky', { organizationId: 'org-verify', objective: withProject });
  check(
    'A resolver that throws is caught into an unavailable outcome, not propagated as an exception',
    flakyResult.available === false && flakyResult.reason.includes('simulated resolver failure'),
    JSON.stringify(flakyResult)
  );

  // ---- 5. Gap Detector integration: available provider + unresolvable context ----
  // = 'missing_context' gap, NOT a false-positive assignment. This is the
  // core claim of the Context Engine: provider availability alone is no
  // longer sufficient once a ContextRegistry is wired in.
  const toolRegistry = new InMemoryToolRegistry();
  WORKSPACE_TOOLS.forEach((t) => toolRegistry.register(t));
  DEMO_TOOLS.forEach((t) => toolRegistry.register(t));
  const capabilityRegistry = new CapabilityRegistry();
  seedCapabilityRegistry(capabilityRegistry);
  const matcher = new CapabilityMatcher(capabilityRegistry, toolRegistry);

  const contextAwareDetector = new CapabilityGapDetector(capabilityRegistry, matcher, contextRegistry);
  const planWithContext = await contextAwareDetector.plan([{ capabilityId: 'engineering.deploy' }], {
    organizationId: 'org-verify',
    objective: withProject,
  });
  check(
    "engineering.deploy has an available provider (deployProduction / engineering specialist) yet correctly becomes a 'missing_context' gap",
    planWithContext.assignments.length === 0 &&
      planWithContext.gaps.length === 1 &&
      planWithContext.gaps[0]?.reason === 'missing_context' &&
      planWithContext.gaps[0]?.detail.includes('deploymentTarget') &&
      planWithContext.gaps[0]?.detail.includes('environment'),
    JSON.stringify(planWithContext)
  );

  // ---- 6. Backward compatible: no ContextRegistry -> requiredContext ignored -----
  const contextBlindDetector = new CapabilityGapDetector(capabilityRegistry, matcher); // no 3rd arg
  const planWithoutContext = await contextBlindDetector.plan([{ capabilityId: 'engineering.deploy' }]);
  check(
    'Without a ContextRegistry supplied at all, the same capability is assigned normally (requiredContext is simply not checked) — exact pre-Context-Engine behavior',
    planWithoutContext.assignments.length === 1 && planWithoutContext.gaps.length === 0,
    JSON.stringify(planWithoutContext)
  );
  check(
    'Without a ContextRegistry, the assignment carries no context field at all',
    planWithoutContext.assignments[0] !== undefined && !('context' in planWithoutContext.assignments[0]!)
  );

  // ---- 7. Even WITH a ContextRegistry, a capability with no requiredContext -----
  // is entirely unaffected — context checking only ever applies to
  // capabilities that actually declare requiredContext keys.
  const planNoRequiredContext = await contextAwareDetector.plan([{ capabilityId: 'research.web_search' }], {
    organizationId: 'org-verify',
    objective: withProject,
  });
  check(
    'research.web_search (no requiredContext declared) is assigned normally even with a ContextRegistry wired in',
    planNoRequiredContext.assignments.length === 1 && planNoRequiredContext.gaps.length === 0,
    JSON.stringify(planNoRequiredContext)
  );

  // ---- 8. Fully resolvable requiredContext -> real assignment WITH context ------
  // A bespoke registry/definition where every requiredContext key IS
  // registered, proving the "fully covered" path also works end to end,
  // not just the always-partial real 'engineering.deploy' case.
  const fullyResolvableContext = new ContextRegistry();
  fullyResolvableContext.registerResolver('project', () => ({ available: true, value: 'proj-123' }));
  fullyResolvableContext.registerResolver('deploymentTarget', () => ({ available: true, value: 'vercel' }));
  fullyResolvableContext.registerResolver('environment', () => ({ available: true, value: 'production' }));
  const fullyResolvableDetector = new CapabilityGapDetector(capabilityRegistry, matcher, fullyResolvableContext);
  const planFullyResolved = await fullyResolvableDetector.plan([{ capabilityId: 'engineering.deploy' }], {
    organizationId: 'org-verify',
    objective: withProject,
  });
  check(
    'When every requiredContext key genuinely resolves, engineering.deploy IS assigned, carrying the resolved context values',
    planFullyResolved.assignments.length === 1 &&
      planFullyResolved.gaps.length === 0 &&
      planFullyResolved.assignments[0]?.context?.project === 'proj-123' &&
      planFullyResolved.assignments[0]?.context?.deploymentTarget === 'vercel' &&
      planFullyResolved.assignments[0]?.context?.environment === 'production',
    JSON.stringify(planFullyResolved)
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
