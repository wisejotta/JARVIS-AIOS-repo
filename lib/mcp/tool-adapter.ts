// ============================================================================
// MCP Tool Adapter
// ============================================================================
// MCP Tool -> normalize metadata -> ToolDefinition -> registry.register().
// This is the entire job. The returned ToolDefinition's `execute` calls
// client.callTool() — that call happens from INSIDE the tool the existing
// LLMAgentRuntime/MockAgentRuntime already knows how to run, so budget
// checks, the loop detector, the approval engine, and the audit logger all
// already apply before this code ever runs. There is no separate MCP
// execution path to keep in sync with the native one, because there isn't
// a second one.
// ============================================================================

import type { ToolDefinition, ToolExecutionResult } from '../types';
import type { McpClient, McpToolMetadata, McpToolPolicy } from './types';

/**
 * meta supplies description-only fields (name, description, category,
 * inputSchema). Every policy-bearing field on the returned ToolDefinition
 * (risk, allowedAgents, executionSemantics, cacheable) comes exclusively
 * from `policy` — resolved beforehand by
 * lib/mcp/policy.ts#resolveToolPolicy, never read off `meta` here. This
 * function has no access to whatever the server itself suggested, by
 * construction: that keeps "policy came from JARVIS, not the server" true
 * at the type level, not just by convention.
 */
export function toToolDefinition(
  serverId: string,
  meta: McpToolMetadata,
  policy: McpToolPolicy,
  client: McpClient
): ToolDefinition {
  return {
    id: `tool-mcp-${serverId}-${meta.toolId}`,
    slug: `mcp.${serverId}.${meta.toolId}`,
    name: meta.name,
    description: `[MCP:${serverId}] ${meta.description}`,
    category: `mcp:${meta.category}`,
    risk: policy.riskLevel,
    allowedAgents: policy.allowedAgents,
    inputSchema: meta.inputSchema,
    executionSemantics: policy.executionSemantics,
    cacheable: policy.cacheable,
    execute: async (input): Promise<ToolExecutionResult> => {
      const result = await client.callTool(meta.toolId, input);
      return {
        success: result.success,
        output: result.output,
        error: result.error,
        isSimulated: false,
      };
    },
  };
}
