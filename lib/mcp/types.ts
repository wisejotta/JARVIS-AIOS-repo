// ============================================================================
// MCP Types
// ============================================================================
// MCP is an adapter layer, not a second JARVIS. Nothing in this file
// duplicates an existing concept: risk uses the existing RiskLevel,
// approval uses the existing ApprovalPolicy/ApprovalEngine, and
// cacheability uses the existing ToolExecutionSemantics/cacheable fields on
// ToolDefinition (types.ts). This file only adds what's genuinely new:
// MCP server lifecycle/transport metadata and the shape of one MCP tool's
// description before it's normalized into an ordinary ToolDefinition.
// ============================================================================

import type { RiskLevel, ToolExecutionSemantics } from '../types';

/** Phase 1 only implements 'local' — an in-process adapter with no separate
 * server process. 'stdio'/'sse'/'http' are named here so the McpClient
 * interface doesn't need to change shape when a real out-of-process MCP
 * transport is added later. */
export type McpTransport = 'local' | 'stdio' | 'sse' | 'http';

export type McpServerHealth = 'available' | 'degraded' | 'unavailable' | 'disabled' | 'misconfigured';

export type McpToolCategory =
  | 'memory'
  | 'filesystem'
  | 'database'
  | 'web'
  | 'browser'
  | 'developer'
  | 'container'
  | 'compute'
  | 'documents'
  | 'automation'
  | 'communication'
  | 'social'
  | 'finance'
  | 'security'
  | 'creative'
  | 'system';

export interface McpServerConfig {
  serverId: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  /** For future non-local transports — never a literal secret, always an
   * env var NAME to look up at connect time. */
  command?: string;
  args?: string[];
  envRefs?: string[];
  timeoutMs?: number;
  allowedTools?: string[];
  deniedTools?: string[];
  /** The non-negotiable constraint from the MCP directive: a server must
   * declare this explicitly. isFree=false or requiresPaidApi=true servers
   * are still representable here, but the Phase 1 registry only connects
   * to ones that are free/local by default. */
  isFree: boolean;
  requiresPaidApi: boolean;
  license?: string;
  /**
   * JARVIS's own policy manifest for this server's tools, keyed by toolId
   * — the trust boundary. Written by whoever decides to connect this
   * server, informed by (but never copied from) McpToolMetadata.serverSuggested.
   * A toolId with no entry here is registered with the fail-closed default
   * from lib/mcp/policy.ts (critical/side_effect/not cacheable/no agents)
   * rather than whatever the server itself claims.
   */
  toolPolicies?: Record<string, McpToolPolicy>;
}

/**
 * A server's OWN claim about what risk/semantics/cacheability/access its
 * tool should get. This is exactly the self-report the directive prohibits
 * trusting ("must not automatically become safe simply because the MCP
 * server reports it as a normal tool") — every field here is advisory
 * only. It exists so a policy author has something to look at while
 * writing the real manifest entry (McpToolPolicy, below), NOT so the
 * gateway can use it directly. Nothing in lib/mcp reads these fields when
 * building a ToolDefinition — see lib/mcp/policy.ts.
 *
 * No `requiresApproval` field here (or on McpToolPolicy below) — whether a
 * call needs approval isn't a property of the tool at all, it depends on
 * the calling agent's ApprovalPolicy and the org's AutonomyLevel too, so
 * only ApprovalEngine.requiresApproval(...) can compute it, at call time.
 * See the note on ToolDefinition in lib/types.ts.
 */
export interface McpServerSuggestedPolicy {
  riskLevel?: RiskLevel;
  executionSemantics?: ToolExecutionSemantics;
  cacheable?: boolean;
  allowedAgents?: string[];
}

/**
 * One MCP tool's description, as reported by discoverTools(). Deliberately
 * NOT the same shape as ToolDefinition, and deliberately contains no
 * risk/executionSemantics/cacheable/allowedAgents fields of its own — a
 * server describes what a tool DOES, never how dangerous JARVIS should
 * treat it. Any opinion the server has about that belongs only in
 * `serverSuggested`, which is advisory and never trusted directly (see
 * McpServerSuggestedPolicy above and lib/mcp/policy.ts).
 */
export interface McpToolMetadata {
  toolId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  category: McpToolCategory;

  isLocal: boolean;
  isExternal: boolean;

  /** Advisory only — see McpServerSuggestedPolicy. Never read when
   * constructing a ToolDefinition; present purely so a human/policy author
   * has a starting point when writing this server's toolPolicies manifest. */
  serverSuggested?: McpServerSuggestedPolicy;
}

/**
 * JARVIS's own policy for one MCP tool — risk, execution semantics,
 * cacheability, and agent access. This is the ONLY source these values may
 * come from; it is never derived from McpToolMetadata/
 * McpServerSuggestedPolicy. Supplied by whoever registers the server, as
 * McpServerConfig.toolPolicies, keyed by toolId. A tool with no entry here
 * gets the fail-closed default in lib/mcp/policy.ts, not the server's
 * suggestion.
 */
export interface McpToolPolicy {
  riskLevel: RiskLevel;
  executionSemantics: ToolExecutionSemantics;
  cacheable: boolean;
  allowedAgents: string[];
}

/**
 * The MCP Client: talks to exactly one server. Called ONLY from inside a
 * ToolDefinition.execute (built by lib/mcp/tool-adapter.ts) — never called
 * directly by an agent, the Commander, or anything else that would bypass
 * the existing registry/budget/approval/loop-detector/audit path.
 */
export interface McpClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  health(): Promise<McpServerHealth>;
  discoverTools(): Promise<McpToolMetadata[]>;
  callTool(toolId: string, input: unknown): Promise<{ success: boolean; output?: unknown; error?: string }>;
}
