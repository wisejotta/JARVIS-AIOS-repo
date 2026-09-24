// ============================================================================
// Tool Registry
// ============================================================================
// New tools register here without the Commander or any agent needing code
// changes. The registry is the single place that knows "what tools exist" —
// everything else (permission checks, approval checks) is layered on top.
// ============================================================================

import type { ToolDefinition, ToolRegistry } from '../types';

export class InMemoryToolRegistry implements ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.slug)) {
      throw new Error(`Tool already registered: ${tool.slug}`);
    }
    this.tools.set(tool.slug, tool);
  }

  /** Replace an existing tool definition (e.g. swapping demo -> real provider). */
  override(tool: ToolDefinition): void {
    this.tools.set(tool.slug, tool);
  }

  /** Removes a tool entirely — used when an MCP server disconnects or is
   * disabled, so its tools stop being callable rather than just becoming
   * stale (lib/mcp/gateway.ts). No-op if the slug isn't registered. */
  unregister(slug: string): void {
    this.tools.delete(slug);
  }

  get(slug: string): ToolDefinition | undefined {
    return this.tools.get(slug);
  }

  listForAgent(agentSlug: string): ToolDefinition[] {
    return [...this.tools.values()].filter((t) => t.allowedAgents.includes(agentSlug));
  }

  listByCategory(category: string): ToolDefinition[] {
    return [...this.tools.values()].filter((t) => t.category === category);
  }

  listAll(): ToolDefinition[] {
    return [...this.tools.values()];
  }
}

/** Thrown when an agent attempts to call a tool it isn't permitted to use.
 * The orchestrator should catch this and route to audit + failure handling,
 * never let it silently pass. */
export class ToolPermissionError extends Error {
  constructor(agentSlug: string, toolSlug: string) {
    super(`Agent "${agentSlug}" is not permitted to call tool "${toolSlug}"`);
    this.name = 'ToolPermissionError';
  }
}

export function assertAgentCanCallTool(
  agentSlug: string,
  tool: ToolDefinition
): void {
  if (!tool.allowedAgents.includes(agentSlug)) {
    throw new ToolPermissionError(agentSlug, tool.slug);
  }
}
