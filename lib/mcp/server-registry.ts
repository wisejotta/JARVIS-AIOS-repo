// ============================================================================
// MCP Server Registry
// ============================================================================
// Server lifecycle metadata ONLY — config, connection state, transport,
// health, and which ToolDefinition slugs a server contributed (so they can
// be unregistered cleanly). Tool storage itself stays exclusively in the
// existing InMemoryToolRegistry (lib/tools/registry.ts) — this class never
// holds a ToolDefinition.
// ============================================================================

import type { McpClient, McpServerConfig, McpServerHealth } from './types';

interface ServerEntry {
  config: McpServerConfig;
  client: McpClient;
  health: McpServerHealth;
  registeredToolSlugs: string[];
}

export class McpServerRegistry {
  private servers = new Map<string, ServerEntry>();

  add(config: McpServerConfig, client: McpClient): void {
    if (this.servers.has(config.serverId)) {
      throw new Error(`MCP server already registered: ${config.serverId}`);
    }
    this.servers.set(config.serverId, {
      config,
      client,
      health: config.enabled ? 'available' : 'disabled',
      registeredToolSlugs: [],
    });
  }

  get(serverId: string): ServerEntry | undefined {
    return this.servers.get(serverId);
  }

  list(): ServerEntry[] {
    return [...this.servers.values()];
  }

  setHealth(serverId: string, health: McpServerHealth): void {
    const entry = this.servers.get(serverId);
    if (entry) entry.health = health;
  }

  setRegisteredTools(serverId: string, slugs: string[]): void {
    const entry = this.servers.get(serverId);
    if (entry) entry.registeredToolSlugs = slugs;
  }

  enable(serverId: string): void {
    const entry = this.servers.get(serverId);
    if (!entry) throw new Error(`MCP server not found: ${serverId}`);
    entry.config.enabled = true;
    if (entry.health === 'disabled') entry.health = 'available';
  }

  disable(serverId: string): void {
    const entry = this.servers.get(serverId);
    if (!entry) throw new Error(`MCP server not found: ${serverId}`);
    entry.config.enabled = false;
    entry.health = 'disabled';
  }

  remove(serverId: string): void {
    this.servers.delete(serverId);
  }
}
