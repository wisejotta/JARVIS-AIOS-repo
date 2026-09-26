// ============================================================================
// Context Registry Seed — v1
// ============================================================================
// Exactly ONE real resolver: 'project', read straight off
// Objective.projectId. Every other requiredContext key used in
// lib/capabilities/seed.ts ('deploymentTarget', 'environment') is
// deliberately left UNREGISTERED — there is no real backing data for them
// anywhere in this codebase yet (no per-project deployment settings store
// exists), and inventing fake data to make coverage look complete would
// hide exactly the gap this engine exists to surface. An objective that
// requires 'engineering.deploy' will therefore genuinely, correctly show a
// 'missing_context' gap for those two keys even though a provider (the
// native deployProduction tool, or the engineering specialist) IS
// available — see scripts/verify-context.ts.
// ============================================================================

import type { ContextRegistry } from './registry';

export function seedContextRegistry(registry: ContextRegistry): void {
  registry.registerResolver('project', (params) => {
    if (params.objective.projectId) {
      return { available: true, value: params.objective.projectId };
    }
    return { available: false, reason: 'Objective has no projectId set.' };
  });
}
