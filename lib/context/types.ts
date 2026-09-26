// ============================================================================
// Context Engine — Types
// ============================================================================
// Fills in a gap that has existed since lib/capabilities/types.ts was
// written: CapabilityDefinition.requiredContext and CapabilityGapReason's
// 'missing_context' were both defined but NEVER checked by anything — the
// gap detector only ever looked at provider availability. This module is
// what actually resolves those context keys, and lib/capabilities/
// gap-detector.ts now consults it (optionally — see there) so a capability
// with an available provider but unresolvable required context correctly
// becomes a 'missing_context' gap instead of a false "covered."
//
// Deliberately small and honest at v1: real resolution logic for exactly
// one context key ('project', from Objective.projectId — see
// lib/context/seed.ts), covering the general mechanism end to end rather
// than faking coverage for keys (like 'deploymentTarget', 'environment')
// that have no real backing data anywhere in this codebase yet. Those
// stay genuinely unresolvable, which is the honest state of things, not a
// bug to paper over.
// ============================================================================

import type { Objective, UUID } from '../types';

export interface ContextResolutionParams {
  organizationId: UUID;
  objective: Objective;
}

export type ContextResolutionOutcome = { available: true; value: unknown } | { available: false; reason: string };

/** A resolver for exactly one context key. May be sync or async (real
 * resolvers will eventually hit a DB/API; the one seeded resolver at v1 is
 * synchronous since it only reads a field off the objective already in
 * hand). */
export type ContextResolver = (params: ContextResolutionParams) => ContextResolutionOutcome | Promise<ContextResolutionOutcome>;

export interface MissingContextKey {
  key: string;
  reason: string;
}

export interface ContextBundle {
  resolved: Record<string, unknown>;
  missing: MissingContextKey[];
}
