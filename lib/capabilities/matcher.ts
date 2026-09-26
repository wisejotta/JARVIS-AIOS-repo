// ============================================================================
// Capability Matcher
// ============================================================================
// Cross-references CapabilityRegistry's mappings against the REAL, live
// InMemoryToolRegistry — the same registry MCP tools and native tools
// already share (see docs/MCP_FOUNDATION_V1.md). This is deliberately a
// read-only lookup: it never registers, never executes, never touches
// ApprovalEngine or BudgetTracker. It answers exactly one question per
// capability: "what could provide this, and is it actually usable right
// now" — nothing about whether it SHOULD run for a given task; that's the
// gap detector's and, ultimately, the existing runtime's job.
// ============================================================================

import type { InMemoryToolRegistry } from '../tools/registry';
import { CapabilityRegistry } from './registry';
import { meetsCapabilityLevel, type CapabilityMatch, type CapabilityProviderCandidate } from './types';

export class CapabilityMatcher {
  constructor(
    private registry: CapabilityRegistry,
    private toolRegistry: InMemoryToolRegistry
  ) {}

  match(capabilityId: string): CapabilityMatch {
    const def = this.registry.getDefinition(capabilityId);
    const mappings = this.registry.getProviderMappings(capabilityId);

    const candidates: CapabilityProviderCandidate[] = mappings.map((mapping) => {
      if (mapping.providerType === 'native_tool' || mapping.providerType === 'mcp') {
        const tool = this.toolRegistry.get(mapping.providerRef);
        if (!tool) {
          return {
            providerType: mapping.providerType,
            providerRef: mapping.providerRef,
            available: false,
            reason: `Tool "${mapping.providerRef}" is not registered in the tool registry.`,
          };
        }
        if (tool.allowedAgents.length === 0) {
          // Exactly the state an MCP tool is in under the fail-closed
          // default (lib/mcp/policy.ts) — registered, but nobody may call
          // it. A native tool with an empty allowedAgents would mean the
          // same thing: visible, not usable by anyone yet.
          return {
            providerType: mapping.providerType,
            providerRef: mapping.providerRef,
            available: false,
            reason: `Tool "${mapping.providerRef}" is registered but has no allowed agents (e.g. an MCP tool still on the fail-closed default policy).`,
          };
        }
        return { providerType: mapping.providerType, providerRef: mapping.providerRef, available: true };
      }

      if (mapping.providerType === 'specialist') {
        const proficiencies = this.registry.getAgentCapabilities(capabilityId);
        const agentProficiency = proficiencies.find((p) => p.agentSlug === mapping.providerRef);
        if (!agentProficiency) {
          return {
            providerType: 'specialist',
            providerRef: mapping.providerRef,
            available: false,
            reason: `Agent "${mapping.providerRef}" has no declared proficiency for "${capabilityId}".`,
          };
        }
        if (!def) {
          // No definition to check minimumLevel against — treat presence
          // of a declared proficiency as sufficient rather than silently
          // failing closed on missing metadata.
          return { providerType: 'specialist', providerRef: mapping.providerRef, available: true, proficiency: agentProficiency.proficiency };
        }
        if (!meetsCapabilityLevel(agentProficiency.proficiency, def.minimumLevel)) {
          return {
            providerType: 'specialist',
            providerRef: mapping.providerRef,
            available: false,
            reason: `Agent "${mapping.providerRef}" is proficient at ${agentProficiency.proficiency}, below the required minimum ${def.minimumLevel}.`,
            proficiency: agentProficiency.proficiency,
          };
        }
        return { providerType: 'specialist', providerRef: mapping.providerRef, available: true, proficiency: agentProficiency.proficiency };
      }

      // 'workflow' — modeled in the type system, not implemented yet.
      return {
        providerType: 'workflow',
        providerRef: mapping.providerRef,
        available: false,
        reason: 'Workflow providers are not implemented yet.',
      };
    });

    return { capabilityId, candidates, covered: candidates.some((c) => c.available) };
  }

  matchAll(capabilityIds: string[]): CapabilityMatch[] {
    return capabilityIds.map((id) => this.match(id));
  }
}
