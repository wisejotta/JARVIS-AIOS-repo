// ============================================================================
// Mock Agent Runtime
// ============================================================================
// Implements AgentRuntime without calling any real model provider. This is
// what makes JARVIS work in DEMO MODE from first launch (spec §54). A real
// runtime (backed by a ModelProvider) implements the exact same interface —
// the Commander never knows which one it's talking to.
// ============================================================================

import { randomUUID } from 'node:crypto';
import type {
  AgentDefinition,
  ExecutionCheckpoint,
  AgentInput,
  AgentResult,
  AgentRuntime,
  ExecutionBudget,
  Plan,
  PlanningInput,
  Task,
  TaskResult,
  ToolCallRecord,
  ToolDefinition,
  ExecutionStepCheckpoint,
  VerificationResult,
} from '../types';
import { InMemoryToolRegistry, assertAgentCanCallTool } from '../tools/registry';
import { ApprovalEngine } from '../approvals/engine';
import { AuditLogger } from '../audit/logger';
import { verifyToolCallResult } from './verify';
import { buildDeterministicSpecialistPlan } from './planning';

export interface MockAgentRuntimeDeps {
  agent: AgentDefinition;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: Parameters<ApprovalEngine['requiresApproval']>[0]['orgAutonomy'];
  getOrgAutonomy?: () => Promise<Parameters<ApprovalEngine['requiresApproval']>[0]['orgAutonomy']>;
  /** Tool slugs to call for this task, in order — stands in for real model
   * reasoning about which tools to invoke. A real runtime would derive this
   * from the LLM's tool-use output instead of a fixed list. */
  toolPlan: { slug: string; input: unknown }[];
}

interface MockResumeState {
  pendingToolCallId: string;
  approvalId: string;
  toolSlug: string;
  input: unknown;
  remainingExecutionSteps: ExecutionStepCheckpoint[];
  stepIndex: number;
  priorToolCalls: ToolCallRecord[];
}

export class MockAgentRuntime implements AgentRuntime {
  constructor(private deps: MockAgentRuntimeDeps) {}

  async plan(input: PlanningInput): Promise<Plan> {
    return buildDeterministicSpecialistPlan(input);
  }

  async run(input: AgentInput, resume?: MockResumeState): Promise<AgentResult> {
    const start = Date.now();
    const { agent, registry, approvalEngine, audit, toolPlan } = this.deps;
    const toolCalls: ToolCallRecord[] = resume?.priorToolCalls.slice() ?? [];
    let costUsd = 0;

    await audit.logAgent('agent_run_started', agent.id, {
      taskId: input.taskId,
      metadata: { instruction: input.instruction },
    });

    const steps = resume
      ? [{ slug: resume.toolSlug, input: resume.input }, ...resume.remainingExecutionSteps.map((step) => ({ slug: step.toolSlug, input: step.input }))]
      : toolPlan;
    for (let stepOffset = 0; stepOffset < steps.length; stepOffset += 1) {
      const step = steps[stepOffset];
      const isApprovedPendingCall = Boolean(resume && stepOffset === 0);
      const tool = registry.get(step.slug);
      if (!tool) {
        const now = new Date().toISOString();
        toolCalls.push({
          id: randomUUID(), organizationId: agent.organizationId, agentId: agent.id,
          taskId: input.taskId, toolSlug: step.slug, risk: 'critical', input: step.input,
          status: 'failed', isSimulated: false, startedAt: now, completedAt: now,
          error: `Tool is not registered: ${step.slug}`,
        });
        await audit.logAgent('tool_not_found', agent.id, {
          taskId: input.taskId,
          toolSlug: step.slug,
          status: 'failed',
          input: step.input,
        });
        continue;
      }

      try {
        assertAgentCanCallTool(agent.slug, tool);
      } catch (err) {
        const now = new Date().toISOString();
        toolCalls.push({
          id: randomUUID(), organizationId: agent.organizationId, agentId: agent.id,
          taskId: input.taskId, toolSlug: tool.slug, risk: tool.risk, input: step.input,
          status: 'failed', isSimulated: false, startedAt: now, completedAt: now,
          error: (err as Error).message,
        });
        await audit.logAgent('tool_permission_denied', agent.id, {
          taskId: input.taskId,
          toolSlug: tool.slug,
          status: 'failed',
          input: step.input,
          metadata: { error: (err as Error).message },
        });
        continue;
      }

      const needsApproval = approvalEngine.requiresApproval({
        risk: tool.risk,
        agentPolicy: agent.approvalPolicy,
        orgAutonomy: this.deps.getOrgAutonomy ? await this.deps.getOrgAutonomy() : this.deps.orgAutonomy,
      });

      const record: ToolCallRecord = {
        id: isApprovedPendingCall ? resume!.pendingToolCallId : randomUUID(),
        organizationId: agent.organizationId,
        agentId: agent.id,
        taskId: input.taskId,
        toolSlug: tool.slug,
        risk: tool.risk,
        input: step.input,
        status: needsApproval ? 'approval_required' : 'running',
        isSimulated: false,
        startedAt: new Date().toISOString(),
      };
      if (isApprovedPendingCall) record.approvalId = resume!.approvalId;

      if (needsApproval && !isApprovedPendingCall) {
        const executionCheckpoint: ExecutionCheckpoint = {
          version: 1,
          objectiveId: input.objectiveId,
          taskId: input.taskId,
          agentId: agent.id,
          pendingToolCallId: record.id,
          toolSlug: tool.slug,
          originalToolInput: step.input,
          stepIndex: (resume?.stepIndex ?? 0) + stepOffset,
          remainingExecutionSteps: steps.slice(stepOffset + 1).map((remaining) => ({ toolSlug: remaining.slug, input: remaining.input })),
          taskState: 'approval_required',
          runtime: 'mock',
          executionStatus: 'awaiting_approval',
          runtimeState: { kind: 'mock', priorToolCalls: toolCalls },
        };
        const approval = await approvalEngine.createApproval({
          organizationId: agent.organizationId,
          action: `${agent.name} wants to call ${tool.name}`,
          agentId: agent.id,
          taskId: input.taskId,
          toolSlug: tool.slug,
          risk: tool.risk,
          proposedInput: step.input,
          expectedEffect: tool.description,
          executionCheckpoint,
        });
        record.approvalId = approval.id;
        record.status = 'approval_required';
        toolCalls.push(record);

        await audit.logAgent('approval_requested', agent.id, {
          taskId: input.taskId,
          toolSlug: tool.slug,
          risk: tool.risk,
          approvalId: approval.id,
          status: 'pending',
        });

        // Execution halts here for this step in a real system — the
        // orchestrator resumes it once the approval resolves.
        break;
      }

      const result = await this.executeTool(tool, step.input, agent);
      record.output = result.output;
      record.status = result.success ? 'completed' : 'failed';
      record.completedAt = new Date().toISOString();
      record.isSimulated = result.isSimulated;
      record.error = result.error;
      toolCalls.push(record);

      await audit.logAgent('tool_call_completed', agent.id, {
        taskId: input.taskId,
        toolSlug: tool.slug,
        risk: tool.risk,
        status: record.status,
        input: step.input,
        output: result.output,
      });
    }

    const durationMs = Date.now() - start;
    const status = toolCalls.some((c) => c.status === 'approval_required')
      ? 'approval_required'
      : toolCalls.some((c) => c.status === 'failed')
        ? 'failed'
        : 'completed';

    await audit.logAgent('agent_run_finished', agent.id, {
      taskId: input.taskId,
      status,
      metadata: { durationMs, toolCallCount: toolCalls.length },
    });

    return {
      taskId: input.taskId,
      status,
      output: { toolCalls: toolCalls.map((c) => ({ slug: c.toolSlug, status: c.status })) },
      toolCalls,
      costUsd,
      inputTokens: 0,
      outputTokens: 0,
      durationMs,
    };
  }

  async execute(task: Task, budget?: ExecutionBudget): Promise<TaskResult> {
    // MockAgentRuntime has no reasoning loop to run away on — its toolPlan
    // is fixed — but it still respects a budget's maxToolCalls as a hard
    // cap, so a classification-derived budget means the same thing
    // regardless of which runtime an agent happens to be using.
    const effectivePlan = budget ? this.deps.toolPlan.slice(0, budget.maxToolCalls) : this.deps.toolPlan;
    const runtimeForThisCall = effectivePlan === this.deps.toolPlan ? this : this.withToolPlan(effectivePlan);

    const result = await runtimeForThisCall.run({
      taskId: task.id,
      objectiveId: task.objectiveId ?? '',
      instruction: task.description ?? task.title,
      context: {},
    });
    return {
      taskId: task.id,
      status: result.status,
      output: result.output,
      error: result.error,
      toolCalls: result.toolCalls,
    };
  }

  /** Returns a lightweight copy of this runtime with a different toolPlan —
   * used by execute() to apply a budget cap without mutating shared state. */
  async resumeApproved(checkpoint: ExecutionCheckpoint): Promise<AgentResult> {
    if (checkpoint.runtime !== 'mock' || !checkpoint.approvalId) {
      throw new Error('This checkpoint cannot be resumed by the mock runtime.');
    }
    const pendingTool = this.deps.registry.get(checkpoint.toolSlug);
    if (!pendingTool) throw new Error(`Approved tool is no longer registered: ${checkpoint.toolSlug}`);
    assertAgentCanCallTool(this.deps.agent.slug, pendingTool);
    const runtimeState = checkpoint.runtimeState ?? {};
    const priorToolCalls = Array.isArray(runtimeState.priorToolCalls)
      ? runtimeState.priorToolCalls as ToolCallRecord[]
      : [];
    return this.run({
      taskId: checkpoint.taskId,
      objectiveId: checkpoint.objectiveId,
      instruction: `Resume approved ${checkpoint.toolSlug} operation.`,
      context: {},
    }, {
      pendingToolCallId: checkpoint.pendingToolCallId,
      approvalId: checkpoint.approvalId,
      toolSlug: checkpoint.toolSlug,
      input: checkpoint.originalToolInput,
      remainingExecutionSteps: checkpoint.remainingExecutionSteps,
      stepIndex: checkpoint.stepIndex,
      priorToolCalls,
    });
  }

  private withToolPlan(toolPlan: { slug: string; input: unknown }[]): MockAgentRuntime {
    return new MockAgentRuntime({ ...this.deps, toolPlan });
  }

  async verify(result: TaskResult): Promise<VerificationResult> {
    // Baseline: did every tool call either complete or is it legitimately
    // waiting on a human? Plus real, read-only postcondition checks for
    // any tool slug POSTCONDITION_CHECKS (lib/agents/verify.ts) covers —
    // e.g. a workspace.create_file call is also confirmed to have actually
    // produced a file, not just returned success.
    return verifyToolCallResult(result, this.deps.registry);
  }

  private async executeTool(
    tool: ToolDefinition,
    input: unknown,
    agent: AgentDefinition
  ) {
    try {
      return await tool.execute(input, {
        organizationId: agent.organizationId,
        agentId: agent.id,
        isDemoMode: true,
      });
    } catch (err) {
      return {
        success: false,
        error: (err as Error).message,
        isSimulated: true,
      };
    }
  }
}
