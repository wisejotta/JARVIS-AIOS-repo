// ============================================================================
// Workflow Runner
// ============================================================================
// Deliberately NOT a new execution engine. A WorkflowDefinition's steps are
// exactly the shape MockAgentRuntimeDeps.toolPlan already expects, so
// running a workflow is: build a MockAgentRuntime with that toolPlan, call
// .run(). Every step still goes through the real, unchanged
// ApprovalEngine/tool registry/audit path — nothing here bypasses
// governance or duplicates it.
//
// This is a deliberately separate, explicit action — nothing calls this
// automatically. A CapabilityAssignment with providerType: 'workflow' is
// still only a planning-time pointer (same as any other assignment); the
// Commander does not execute it, and neither does CapabilityMatcher or
// CapabilityGapDetector. Running a workflow is something a caller chooses
// to do, same relationship Commander already has with every other
// assignment type.
// ============================================================================

import type { InMemoryToolRegistry } from '../tools/registry';
import { ApprovalEngine } from '../approvals/engine';
import { AuditLogger } from '../audit/logger';
import { MockAgentRuntime } from '../agents/runtime';
import type { AgentDefinition, AgentResult, AutonomyLevel } from '../types';
import type { WorkflowDefinition } from './types';

export interface RunWorkflowDeps {
  agent: AgentDefinition;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: AutonomyLevel;
}

export async function runWorkflow(
  workflow: WorkflowDefinition,
  deps: RunWorkflowDeps,
  input: { taskId: string; objectiveId: string }
): Promise<AgentResult> {
  const runtime = new MockAgentRuntime({
    agent: deps.agent,
    registry: deps.registry,
    approvalEngine: deps.approvalEngine,
    audit: deps.audit,
    orgAutonomy: deps.orgAutonomy,
    toolPlan: workflow.steps.map((s) => ({ slug: s.toolSlug, input: s.input })),
  });
  return runtime.run({
    taskId: input.taskId,
    objectiveId: input.objectiveId,
    instruction: `workflow:${workflow.id}`,
    context: {},
  });
}
