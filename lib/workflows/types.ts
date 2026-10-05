// ============================================================================
// Workflows — Types
// ============================================================================
// `CapabilityProviderType` has included 'workflow' since
// lib/capabilities/types.ts was first written, and CapabilityMatcher has
// always reported it unavailable with "Workflow providers are not
// implemented yet." This module is what makes it real, for the first
// time — deliberately minimal, same discipline as every other "first real"
// piece in this codebase (the Context Engine's one resolver, the
// Verification layer's two postcondition checks).
//
// A WorkflowDefinition is a NAMED, REUSABLE version of something that
// already existed ad hoc: MockAgentRuntimeDeps.toolPlan (lib/agents/
// runtime.ts) — "tool slugs to call for this task, in order." A workflow
// is not a new execution engine; running one (lib/workflows/runner.ts)
// reuses MockAgentRuntime's existing, already-governed execution loop
// (ApprovalEngine, BudgetTracker via execute(), audit) directly.
//
// Honest limitation, not fixed here: a step's `input` is STATIC — fixed at
// workflow-definition or invocation time, never derived from an earlier
// step's output. A real workflow engine would need step-to-step data
// flow and control flow (halt the sequence if step N fails or needs
// approval, rather than continuing to step N+1 regardless — this is
// exactly MockAgentRuntime's existing, unchanged behavior, reused as-is
// rather than extended). Both are real, separate work beyond "a first
// workflow provider."
// ============================================================================

export interface WorkflowStep {
  /** A ToolDefinition.slug — native or MCP, exactly like a
   * MockAgentRuntime toolPlan entry. No nested/sub-workflow steps at v1. */
  toolSlug: string;
  /** Static input for this step's tool call. */
  input: unknown;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  steps: WorkflowStep[];
}
