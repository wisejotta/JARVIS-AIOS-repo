// ============================================================================
// Capability Gap Detector
// ============================================================================
// Turns "JARVIS can't do this" into a typed reason JARVIS can act on or
// explain: no capability definition at all, a definition with no provider
// mapped, providers mapped but none currently callable (wrong policy/
// authority state), or a specialist that exists but isn't proficient
// enough. Read-only, like the matcher — produces a CapabilityPlan's
// `gaps`, doesn't resolve them.
// ============================================================================

import { CapabilityMatcher } from './matcher';
import { CapabilityRegistry } from './registry';
import type { CapabilityAssignment, CapabilityGap, RequiredCapability } from './types';

export interface CapabilityPlanDraft {
  assignments: CapabilityAssignment[];
  gaps: CapabilityGap[];
}

export class CapabilityGapDetector {
  constructor(
    private registry: CapabilityRegistry,
    private matcher: CapabilityMatcher
  ) {}

  /** For each required capability: an assignment (picking the first
   * available candidate — first-available, not best-fit; ranking multiple
   * available candidates is future work) or a gap explaining why not. */
  plan(required: RequiredCapability[]): CapabilityPlanDraft {
    const assignments: CapabilityAssignment[] = [];
    const gaps: CapabilityGap[] = [];

    for (const req of required) {
      const def = this.registry.getDefinition(req.capabilityId);
      if (!def) {
        gaps.push({
          capabilityId: req.capabilityId,
          reason: 'no_provider',
          detail: `No capability definition exists for "${req.capabilityId}".`,
        });
        continue;
      }

      const match = this.matcher.match(req.capabilityId);

      if (match.candidates.length === 0) {
        gaps.push({
          capabilityId: req.capabilityId,
          reason: 'no_provider',
          detail: `"${req.capabilityId}" has a definition but no provider (native tool, MCP tool, specialist, or workflow) is mapped to it.`,
        });
        continue;
      }

      const available = match.candidates.find((c) => c.available);
      if (available) {
        assignments.push({
          capabilityId: req.capabilityId,
          providerType: available.providerType,
          providerRef: available.providerRef,
        });
        continue;
      }

      // Nothing available — classify WHY from what kinds of candidates
      // exist, so the gap is actionable rather than a bare "no".
      const types = new Set(match.candidates.map((c) => c.providerType));
      const detail = match.candidates.map((c) => `${c.providerType}:${c.providerRef} (${c.reason})`).join('; ');

      if (types.size === 1 && types.has('workflow')) {
        gaps.push({ capabilityId: req.capabilityId, reason: 'missing_workflow', detail });
      } else if (types.has('native_tool') || types.has('mcp')) {
        // Tool-backed candidates exist but none are callable right now —
        // almost always a policy/authority state (fail-closed MCP tool,
        // empty allowedAgents), not a missing capability at all.
        gaps.push({ capabilityId: req.capabilityId, reason: 'missing_authority', detail });
      } else if (types.has('specialist')) {
        gaps.push({ capabilityId: req.capabilityId, reason: 'no_specialist', detail });
      } else {
        gaps.push({ capabilityId: req.capabilityId, reason: 'no_provider', detail });
      }
    }

    return { assignments, gaps };
  }
}
