// ============================================================================
// Capability Registry — Types
// ============================================================================
// This is the planning/selection layer between "what does the user need
// done" and the existing, already-frozen MCP Runtime Foundation (see
// docs/MCP_FOUNDATION_V1.md) — it does NOT replace or bypass that runtime.
// A CapabilityAssignment is a pointer to a ToolDefinition.slug or an
// AgentDefinition.slug; the actual call still goes through the existing
// InMemoryToolRegistry -> ApprovalEngine -> BudgetTracker -> LoopDetector ->
// execute -> audit path exactly as it does today. This layer only decides
// WHAT should be asked to do WHICH job, never HOW it's actually allowed to
// run — that's still entirely policy-owned downstream (lib/mcp/policy.ts,
// lib/approvals/engine.ts).
//
// Deliberately a small, grounded taxonomy at v1 (see lib/capabilities/seed.ts)
// — mapped to tools/agents that already exist in this codebase, not an
// aspirational catalog. Prove the shape works, then expand organically.
// ============================================================================

import type { RiskLevel, ToolExecutionSemantics } from '../types';

/** How proficient a provider is at a capability. Reuses the same L0-L4
 * scale as ExecutionBudget's ReasoningLevel (lib/types.ts) and
 * DEFAULT_BUDGETS (lib/economy/execution-budget.ts) — the two are related
 * concepts (both "how much machinery/trust does this deserve") but not the
 * same field; a capability's minimumLevel does not by itself pick a
 * ReasoningLevel budget. */
export type CapabilityLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

const CAPABILITY_LEVEL_ORDER: Record<CapabilityLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3, L4: 4 };

/** True when `level` is at or above `minimum`. */
export function meetsCapabilityLevel(level: CapabilityLevel, minimum: CapabilityLevel): boolean {
  return CAPABILITY_LEVEL_ORDER[level] >= CAPABILITY_LEVEL_ORDER[minimum];
}

/** What kind of thing can actually perform a capability. 'workflow' is
 * modeled here (so CapabilityGapReason can name it) but has no
 * implementation yet — registering a 'workflow' mapping is valid but the
 * matcher always reports it unavailable until a workflow engine exists. */
export type CapabilityProviderType = 'native_tool' | 'mcp' | 'specialist' | 'workflow';

/**
 * One discrete, addressable unit of "a JARVIS agent can get X done." `id`
 * is a dot-separated slug (`domain.subdomain.action`), e.g.
 * 'engineering.workspace.read' or 'communications.email.send'.
 */
export interface CapabilityDefinition {
  id: string;
  name: string;
  domain: string;
  subdomain?: string;
  description: string;
  /** Other capability ids that should typically be satisfied first — for
   * plan sequencing, informational at v1 (not yet enforced by the matcher). */
  prerequisites?: string[];
  /** Free-form context keys a real execution of this capability needs
   * (e.g. 'repository', 'deploymentTarget') — informational at v1, for a
   * future Context Engine to consume. Not enforced here. */
  requiredContext?: string[];
  /** The minimum CapabilityLevel a specialist provider must declare
   * (AgentCapability.proficiency) to be considered a match. Does not apply
   * to native_tool/mcp providers — a tool either exists and is callable or
   * it doesn't; "proficiency" is an agent concept. */
  minimumLevel: CapabilityLevel;
  /** Informational at v1 — mirrors, but is independent of, whatever
   * risk/executionSemantics an actual mapped ToolDefinition carries. The
   * ToolDefinition's own risk (set via lib/mcp/policy.ts for MCP tools, or
   * directly for native tools) remains the ONLY value ApprovalEngine and
   * BudgetTracker ever see — this field never overrides it. */
  riskLevel: RiskLevel;
  executionSemantics: ToolExecutionSemantics[];
  /** Informational hints for a future verification layer — not consumed
   * by anything yet. */
  verification?: string[];
  providerTypes: CapabilityProviderType[];
}

/**
 * Links a capability to one concrete thing that can provide it.
 * providerRef is a ToolDefinition.slug for 'native_tool'/'mcp', or an
 * AgentDefinition.slug for 'specialist'. A capability can have several
 * mappings (e.g. multiple workspace read tools all satisfy
 * 'engineering.workspace.read') — the matcher returns every candidate, not
 * just the first.
 */
export interface CapabilityProviderMapping {
  capabilityId: string;
  providerType: CapabilityProviderType;
  providerRef: string;
}

/** An agent's declared proficiency at one capability. This is a SEPARATE,
 * more granular concept from AgentCapabilityProfile (lib/types.ts) — that
 * profile is the role's overall design (domains, decision authority,
 * quality bar); this is "how good is this specific agent at this specific
 * discrete capability," used only for specialist-type matching. */
export interface AgentCapability {
  agentSlug: string;
  capabilityId: string;
  proficiency: CapabilityLevel;
}

export type CapabilityGapReason =
  | 'no_provider' // no CapabilityDefinition, or no mapping at all
  | 'no_tool' // native_tool mapping(s) exist but the tool isn't registered
  | 'no_mcp' // mcp mapping(s) exist but the tool isn't registered/connected
  | 'no_specialist' // specialist mapping(s) exist but no agent qualifies
  | 'missing_context' // reserved for the future Context Engine
  | 'missing_authority' // provider(s) exist but none are currently callable (e.g. fail-closed MCP policy, empty allowedAgents)
  | 'missing_knowledge' // reserved
  | 'missing_workflow' // only 'workflow' mappings exist, and workflows aren't implemented yet
  | 'missing_verification_method'; // reserved

export interface CapabilityGap {
  capabilityId: string;
  reason: CapabilityGapReason;
  detail: string;
}

export interface CapabilityProviderCandidate {
  providerType: CapabilityProviderType;
  providerRef: string;
  /** Whether this candidate is actually usable right now. A native_tool/mcp
   * candidate is available iff its ToolDefinition is registered AND has at
   * least one allowed agent (a fail-closed MCP tool — see
   * lib/mcp/policy.ts — is registered but has allowedAgents: [], so it's
   * listed as a candidate but NOT available). A specialist candidate is
   * available iff the named agent has a matching AgentCapability at or
   * above the definition's minimumLevel. */
  available: boolean;
  reason?: string;
  /** Only populated for providerType 'specialist' — the agent's declared
   * proficiency at this capability (regardless of whether it clears
   * minimumLevel; see `available`). Used by lib/capabilities/ranking.ts to
   * prefer a more proficient specialist over a less proficient one when
   * more than one qualifies. Native tool/MCP candidates have no comparable
   * signal at v1 — see ranking.ts's header comment for why. */
  proficiency?: CapabilityLevel;
}

export interface CapabilityMatch {
  capabilityId: string;
  candidates: CapabilityProviderCandidate[];
  covered: boolean;
}

export interface RequiredCapability {
  capabilityId: string;
  reason?: string;
}

export interface CapabilityAssignment {
  capabilityId: string;
  providerType: CapabilityProviderType;
  providerRef: string;
  /** Resolved values for this capability's requiredContext keys — only
   * present when a ContextRegistry + resolution params were supplied to
   * CapabilityGapDetector.plan() AND every key resolved successfully. A
   * capability whose context only partially resolves does not get a
   * partial assignment; it becomes a 'missing_context' gap instead — see
   * lib/capabilities/gap-detector.ts. */
  context?: Record<string, unknown>;
}

/** The output of the capability layer, handed to the existing runtime. Note
 * what this does NOT contain: no approval decision, no budget, no cache
 * policy — those stay exactly where they are (ApprovalEngine, BudgetTracker,
 * lib/mcp/policy.ts). A CapabilityPlan only says what should be asked to do
 * which job; the existing governance decides whether/how it's allowed to. */
export interface CapabilityPlan {
  taskId: string;
  required: RequiredCapability[];
  assignments: CapabilityAssignment[];
  gaps: CapabilityGap[];
}
