// ============================================================================
// Capability Registry
// ============================================================================
// Pure bookkeeping: capability definitions, which providers can perform
// each one, and which agents are proficient at which capabilities. Holds
// no execution logic and calls nothing in lib/mcp or lib/agents — that
// separation is deliberate, same reasoning as InMemoryToolRegistry holding
// no approval/budget logic. See lib/capabilities/matcher.ts for the layer
// that actually cross-references this against the live ToolRegistry.
// ============================================================================

import type { AgentCapability, CapabilityDefinition, CapabilityProviderMapping } from './types';

export class CapabilityRegistry {
  private definitions = new Map<string, CapabilityDefinition>();
  private providerMappings = new Map<string, CapabilityProviderMapping[]>(); // capabilityId -> mappings
  private agentCapabilities = new Map<string, AgentCapability[]>(); // capabilityId -> agent proficiencies

  registerDefinition(def: CapabilityDefinition): void {
    if (this.definitions.has(def.id)) {
      throw new Error(`Capability already registered: ${def.id}`);
    }
    this.definitions.set(def.id, def);
  }

  getDefinition(id: string): CapabilityDefinition | undefined {
    return this.definitions.get(id);
  }

  listDefinitions(): CapabilityDefinition[] {
    return [...this.definitions.values()];
  }

  listByDomain(domain: string): CapabilityDefinition[] {
    return [...this.definitions.values()].filter((d) => d.domain === domain);
  }

  /** A capability can have several equally-valid providers (e.g. multiple
   * native tools that all satisfy 'engineering.workspace.read') — mappings
   * accumulate per capabilityId rather than overwrite. */
  registerProviderMapping(mapping: CapabilityProviderMapping): void {
    const existing = this.providerMappings.get(mapping.capabilityId) ?? [];
    existing.push(mapping);
    this.providerMappings.set(mapping.capabilityId, existing);
  }

  getProviderMappings(capabilityId: string): CapabilityProviderMapping[] {
    return this.providerMappings.get(capabilityId) ?? [];
  }

  registerAgentCapability(cap: AgentCapability): void {
    const existing = this.agentCapabilities.get(cap.capabilityId) ?? [];
    existing.push(cap);
    this.agentCapabilities.set(cap.capabilityId, existing);
  }

  /** Every agent with a declared proficiency at this capability — the
   * matcher filters these by minimumLevel; this method returns all of them
   * un-filtered, so a caller can also inspect proficiencies below the bar. */
  getAgentCapabilities(capabilityId: string): AgentCapability[] {
    return this.agentCapabilities.get(capabilityId) ?? [];
  }
}
