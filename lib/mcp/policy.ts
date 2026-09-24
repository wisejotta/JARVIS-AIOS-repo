// ============================================================================
// MCP Tool Policy Resolution
// ============================================================================
// The trust boundary. Everything upstream of this file (McpClient,
// McpToolMetadata, McpServerSuggestedPolicy) is untrusted server input.
// Everything downstream of this file (ToolDefinition) is treated by the
// rest of JARVIS as an ordinary, policy-governed tool. This module is the
// only place a server-reported opinion is allowed to be *looked at*, and
// even here it is never returned — only JARVIS's own manifest
// (McpServerConfig.toolPolicies) or the fail-closed default is.
//
// If you find yourself passing `meta.serverSuggested` (or anything derived
// from it) out of resolveToolPolicy, stop — that is precisely the bypass
// this file exists to prevent.
// ============================================================================

import type { McpServerConfig, McpToolMetadata, McpToolPolicy } from './types';

/**
 * The policy a tool gets when its server's manifest (toolPolicies) has no
 * explicit entry for it. Deliberately unusable rather than merely
 * cautious: 'critical' risk means it always hits ApprovalEngine's hard
 * floor regardless of any agent's policy or the org's autonomy level (see
 * lib/approvals/engine.ts), 'side_effect'/not-cacheable means no dedup
 * ever masks a repeat call, and allowedAgents: [] means no agent can
 * invoke it at all until an operator explicitly configures it. An
 * unconfigured tool should be inert, not "safe-ish by default."
 */
export const FAIL_CLOSED_MCP_TOOL_POLICY: McpToolPolicy = {
  riskLevel: 'critical',
  executionSemantics: 'side_effect',
  cacheable: false,
  allowedAgents: [],
};

/**
 * Resolves the ONE policy a tool is built with. `meta` is accepted only so
 * callers can log/surface the server's suggestion for operators writing
 * the manifest — this function never reads meta.serverSuggested to produce
 * its return value. The manifest entry, or the fail-closed default: those
 * are the only two possible sources.
 */
export function resolveToolPolicy(config: McpServerConfig, meta: McpToolMetadata): McpToolPolicy {
  const configured = config.toolPolicies?.[meta.toolId];
  if (configured) return configured;
  return FAIL_CLOSED_MCP_TOOL_POLICY;
}

/** True when a tool has no explicit manifest entry and is therefore
 * running on the fail-closed default — useful for a connect-time warning
 * or an admin UI badge ("this tool is registered but unusable until
 * configured"), without duplicating the resolution logic above. */
export function isUsingFailClosedDefault(config: McpServerConfig, toolId: string): boolean {
  return !config.toolPolicies?.[toolId];
}
