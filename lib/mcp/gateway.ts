// ============================================================================
// MCP Gateway
// ============================================================================
// connect / discover / normalize / register / health-check / disconnect.
// That's the whole job. This class does not execute business logic, does
// not check budgets, does not check approvals, does not detect loops — all
// of that already happens wherever a ToolDefinition gets executed (see
// LLMAgentRuntime / MockAgentRuntime), which this Gateway feeds by
// registering into the SAME InMemoryToolRegistry every native tool uses.
//
//   MCP Server -> MCP Client -> MCP Adapter -> ToolDefinition ->
//   existing InMemoryToolRegistry -> existing LLM runtime -> existing governance
//
// If you find yourself adding a permission check, a cache, a retry loop, or
// an audit call inside this file, stop — that logic already exists
// upstream of wherever the resulting ToolDefinition gets called, and
// putting it here too would be exactly the parallel execution path the
// governing directive prohibits.
// ============================================================================

import type { InMemoryToolRegistry } from '../tools/registry';
import type { McpClient, McpServerConfig, McpServerHealth } from './types';
import { McpServerRegistry } from './server-registry';
import { toToolDefinition } from './tool-adapter';
import { isUsingFailClosedDefault, resolveToolPolicy } from './policy';

export class McpGateway {
  constructor(
    private serverRegistry: McpServerRegistry,
    private toolRegistry: InMemoryToolRegistry
  ) {}

  async connect(config: McpServerConfig, client: McpClient): Promise<void> {
    this.serverRegistry.add(config, client);
    if (!config.enabled) return;
    try {
      await client.connect();
      this.serverRegistry.setHealth(config.serverId, await client.health());
    } catch (err) {
      this.serverRegistry.setHealth(config.serverId, 'unavailable');
      throw err;
    }
  }

  async disconnect(serverId: string): Promise<void> {
    await this.unregisterTools(serverId);
    const entry = this.serverRegistry.get(serverId);
    if (entry) {
      await entry.client.disconnect().catch(() => undefined); // best-effort — don't let a disconnect failure block cleanup
    }
    this.serverRegistry.remove(serverId);
  }

  async health(serverId: string): Promise<McpServerHealth> {
    const entry = this.serverRegistry.get(serverId);
    if (!entry) throw new Error(`MCP server not found: ${serverId}`);
    if (!entry.config.enabled) return 'disabled';
    try {
      const health = await entry.client.health();
      this.serverRegistry.setHealth(serverId, health);
      return health;
    } catch {
      this.serverRegistry.setHealth(serverId, 'unavailable');
      return 'unavailable';
    }
  }

  listServers() {
    return this.serverRegistry.list().map((e) => ({
      serverId: e.config.serverId,
      name: e.config.name,
      transport: e.config.transport,
      enabled: e.config.enabled,
      health: e.health,
      isFree: e.config.isFree,
      requiresPaidApi: e.config.requiresPaidApi,
      registeredToolSlugs: e.registeredToolSlugs,
    }));
  }

  /** Discovers what a connected server offers, without registering
   * anything — useful for inspection/approval-before-activation flows
   * (directive §22: discovery must produce metadata first). */
  async discoverTools(serverId: string) {
    const entry = this.serverRegistry.get(serverId);
    if (!entry) throw new Error(`MCP server not found: ${serverId}`);
    return entry.client.discoverTools();
  }

  /**
   * Normalizes a connected, enabled server's tools into ToolDefinitions and
   * registers them into the EXISTING tool registry. A tool whose slug is
   * already registered (native or from another server) is skipped, not
   * overwritten — call ToolRegistry.override() directly and deliberately
   * if replacing a native tool is genuinely intended.
   *
   * Every registered tool's risk/executionSemantics/cacheable/
   * allowedAgents comes from resolveToolPolicy (JARVIS's manifest for this
   * server, McpServerConfig.toolPolicies) — never from the tool's own
   * discoverTools() metadata. A tool with no manifest entry still
   * registers (so it's visible/inspectable), but with the fail-closed
   * default: critical risk (which alone forces approval on every call, see
   * ApprovalEngine's hard floor), not cacheable, no allowed agents. Its
   * slug is reported in `usingFailClosedDefault` so a caller can warn that
   * it's registered-but-inert until configured.
   */
  async registerTools(
    serverId: string
  ): Promise<{ registered: string[]; skipped: string[]; usingFailClosedDefault: string[] }> {
    const entry = this.serverRegistry.get(serverId);
    if (!entry) throw new Error(`MCP server not found: ${serverId}`);
    if (!entry.config.enabled) throw new Error(`MCP server is disabled: ${serverId}`);

    const allTools = await entry.client.discoverTools();
    const allowlist = entry.config.allowedTools;
    const denylist = entry.config.deniedTools ?? [];

    const registered: string[] = [];
    const skipped: string[] = [];
    const usingFailClosedDefault: string[] = [];

    for (const meta of allTools) {
      if (denylist.includes(meta.toolId)) {
        skipped.push(meta.toolId);
        continue;
      }
      if (allowlist && !allowlist.includes(meta.toolId)) {
        skipped.push(meta.toolId);
        continue;
      }

      const policy = resolveToolPolicy(entry.config, meta);
      const toolDef = toToolDefinition(serverId, meta, policy, entry.client);
      if (this.toolRegistry.get(toolDef.slug)) {
        skipped.push(meta.toolId);
        continue;
      }
      this.toolRegistry.register(toolDef);
      registered.push(toolDef.slug);
      if (isUsingFailClosedDefault(entry.config, meta.toolId)) {
        usingFailClosedDefault.push(toolDef.slug);
      }
    }

    this.serverRegistry.setRegisteredTools(serverId, [...entry.registeredToolSlugs, ...registered]);
    return { registered, skipped, usingFailClosedDefault };
  }

  /** Removes every tool this server previously registered. A disabled or
   * disconnected server's tools must not remain callable. */
  async unregisterTools(serverId: string): Promise<string[]> {
    const entry = this.serverRegistry.get(serverId);
    if (!entry) return [];
    for (const slug of entry.registeredToolSlugs) {
      this.toolRegistry.unregister(slug);
    }
    const removed = entry.registeredToolSlugs;
    this.serverRegistry.setRegisteredTools(serverId, []);
    return removed;
  }
}
