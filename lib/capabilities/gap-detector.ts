// ============================================================================
// Capability Gap Detector
// ============================================================================
// Turns "JARVIS can't do this" into a typed reason JARVIS can act on or
// explain: no capability definition at all, a definition with no provider
// mapped, providers mapped but none currently callable (wrong policy/
// authority state), a specialist that exists but isn't proficient enough,
// or — as of the Context Engine — a provider that IS available but whose
// required context can't be resolved. Read-only, like the matcher —
// produces a CapabilityPlan's `gaps`, doesn't resolve availability itself
// (that's the matcher) and doesn't resolve context itself (that's
// ContextRegistry) — this module only decides what each outcome MEANS.
// ============================================================================

import { CapabilityMatcher } from './matcher';
import { CapabilityRegistry } from './registry';
import { rankCandidates } from './ranking';
import type { CapabilityAssignment, CapabilityGap, RequiredCapability } from './types';
import type { ContextRegistry } from '../context/registry';
import type { ContextResolutionParams } from '../context/types';

export interface CapabilityPlanDraft {
  assignments: CapabilityAssignment[];
  gaps: CapabilityGap[];
}

export class CapabilityGapDetector {
  constructor(
    private registry: CapabilityRegistry,
    private matcher: CapabilityMatcher,
    /** Optional — omitting it (or omitting contextParams in plan()) skips
     * context checking entirely, exactly like before the Context Engine
     * existed: a capability's requiredContext is simply not looked at, and
     * an available provider is assigned outright. Fully backward
     * compatible, same opt-in pattern as capabilityRegistry/registry being
     * optional on CommanderDeps. */
    private contextRegistry?: ContextRegistry
  ) {}

  /** For each required capability: an assignment (picking the best-ranked
   * available candidate — see lib/capabilities/ranking.ts for the policy;
   * no cross-provider-type scoring beyond that fixed preference order
   * exists yet) or a gap explaining why not.
   * `contextParams`, when supplied alongside a contextRegistry at
   * construction time, additionally resolves each assigned capability's
   * requiredContext — a provider being available is necessary but no
   * longer sufficient; unresolvable required context downgrades what would
   * have been an assignment into a 'missing_context' gap instead. */
  async plan(required: RequiredCapability[], contextParams?: ContextResolutionParams): Promise<CapabilityPlanDraft> {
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

      // Ranked, not just "first in registration order" — see
      // lib/capabilities/ranking.ts for the policy (native_tool > mcp >
      // specialist > workflow; higher proficiency wins among specialists).
      const available = rankCandidates(match.candidates).find((c) => c.available);
      if (available) {
        if (def.requiredContext?.length && this.contextRegistry && contextParams) {
          const bundle = await this.contextRegistry.resolveMany(def.requiredContext, contextParams);
          if (bundle.missing.length > 0) {
            gaps.push({
              capabilityId: req.capabilityId,
              reason: 'missing_context',
              detail: `Provider ${available.providerType}:${available.providerRef} is available, but required context could not be resolved: ${bundle.missing.map((m) => `${m.key} (${m.reason})`).join('; ')}`,
            });
            continue;
          }
          assignments.push({
            capabilityId: req.capabilityId,
            providerType: available.providerType,
            providerRef: available.providerRef,
            context: bundle.resolved,
          });
          continue;
        }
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
