// ============================================================================
// Capability Candidate Ranking
// ============================================================================
// Before this existed, CapabilityGapDetector picked the FIRST available
// candidate in provider-mapping registration order — an accident of array
// order, not a real decision. This module gives it an actual policy:
//
//   1. Prefer providerType in this order: native_tool > mcp > specialist >
//      workflow. Rationale: a native tool call is direct, cheap, and
//      deterministic; an MCP tool call crosses the trust boundary
//      lib/mcp/policy.ts exists to manage (still fine once policy-resolved,
//      but a first-party tool needs no such boundary at all); delegating to
//      a specialist AGENT costs an entire additional planning/execution
//      cycle (a real LLM call) rather than one direct tool invocation.
//      workflow ranks last because it can never actually be available yet
//      (see lib/capabilities/matcher.ts) — the order is asserted for when
//      a workflow engine eventually exists, not exercised today.
//   2. Among specialists specifically, prefer higher declared proficiency
//      (CapabilityProviderCandidate.proficiency) — a real, meaningful
//      signal the matcher already exposes.
//   3. Everything else ties on original registration order (stable sort).
//      Native-tool-vs-native-tool and mcp-vs-mcp have no ranking signal at
//      v1 — there is nothing analogous to "proficiency" for a tool, so
//      this is an honest tie-break, not a hidden second ranking policy.
//
// This module only orders candidates; it never changes `available`, never
// touches ApprovalEngine/BudgetTracker, and is not itself the matcher —
// see lib/capabilities/matcher.ts for how `available`/`proficiency` are
// decided in the first place.
// ============================================================================

import type { CapabilityLevel, CapabilityProviderCandidate } from './types';

const PROVIDER_TYPE_RANK: Record<CapabilityProviderCandidate['providerType'], number> = {
  native_tool: 0,
  mcp: 1,
  specialist: 2,
  workflow: 3,
};

const CAPABILITY_LEVEL_RANK: Record<CapabilityLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3, L4: 4 };

/** Returns a NEW array, best candidate first. Stable: candidates that tie
 * on every ranking criterion keep their original relative order. */
export function rankCandidates(candidates: CapabilityProviderCandidate[]): CapabilityProviderCandidate[] {
  return candidates
    .map((candidate, originalIndex) => ({ candidate, originalIndex }))
    .sort((a, b) => {
      const typeDelta = PROVIDER_TYPE_RANK[a.candidate.providerType] - PROVIDER_TYPE_RANK[b.candidate.providerType];
      if (typeDelta !== 0) return typeDelta;

      if (a.candidate.providerType === 'specialist') {
        const aLevel = a.candidate.proficiency ? CAPABILITY_LEVEL_RANK[a.candidate.proficiency] : -1;
        const bLevel = b.candidate.proficiency ? CAPABILITY_LEVEL_RANK[b.candidate.proficiency] : -1;
        if (aLevel !== bLevel) return bLevel - aLevel; // higher proficiency first
      }

      return a.originalIndex - b.originalIndex; // stable tie-break
    })
    .map(({ candidate }) => candidate);
}
