// ============================================================================
// Mock Agent Runtime
// ============================================================================
// Implements AgentRuntime without calling any real model provider. This is
// what makes JARVIS work in DEMO MODE from first launch (spec §54). A real
// runtime (backed by a ModelProvider) implements the exact same interface —
// the Commander never knows which one it's talking to.
// ============================================================================

import type {
  AgentDefinition,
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
  VerificationResult,
} from '../types';
import { InMemoryToolRegistry, assertAgentCanCallTool } from '../tools/registry';
import { ApprovalEngine } from '../approvals/engine';
import { AuditLogger } from '../audit/logger';
import { verifyToolCallResult } from './verify';

export interface MockAgentRuntimeDeps {
  agent: AgentDefinition;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: Parameters<ApprovalEngine['requiresApproval']>[0]['orgAutonomy'];
  /** Tool slugs to call for this task, in order — stands in for real model
   * reasoning about which tools to invoke. A real runtime would derive this
   * from the LLM's tool-use output instead of a fixed list. */
  toolPlan: { slug: string; input: unknown }[];
}

export class MockAgentRuntime implements AgentRuntime {
  constructor(private deps: MockAgentRuntimeDeps) {}

  async plan(input: PlanningInput): Promise<Plan> {
    // A real runtime would prompt the model with the objective + available
    // agents and get back a task graph. Here we produce a minimal, valid
    // single-task plan so the orchestration layer has something real to run.
    return {
      id: `plan-${Date.now()}`,
      objectiveId: input.objective.id,
      version: 1,
      summary: `Mock plan for: ${input.objective.title}`,
      agentSlugs: input.availableAgents.map((a) => a.slug),
      tasks: [
        {
          title: input.objective.title,
          agentSlug: this.deps.agent.slug,
        },
      ],
    };
  }

  async run(input: AgentInput): Promise<AgentResult> {
    const start = Date.now();
    const { agent, registry, approvalEngine, audit, orgAutonomy, toolPlan } = this.deps;
    const toolCalls: ToolCallRecord[] = [];
    let costUsd = 0;

    await audit.logAgent('agent_run_started', agent.id, {
      taskId: input.taskId,
      metadata: { instruction: input.instruction },
    });

    for (const step of toolPlan) {
      const tool = registry.get(step.slug);
      if (!tool) {
        await audit.logAgent('tool_not_found', agent.id, {
          taskId: input.taskId,
          toolSlug: step.slug,
          status: 'failed',
        });
        continue;
      }

      try {
        assertAgentCanCallTool(agent.slug, tool);
      } catch (err) {
        await audit.logAgent('tool_permission_denied', agent.id, {
          taskId: input.taskId,
          toolSlug: tool.slug,
          status: 'failed',
          metadata: { error: (err as Error).message },
        });
        continue;
      }

      const needsApproval = approvalEngine.requiresApproval({
        risk: tool.risk,
        agentPolicy: agent.approvalPolicy,
        orgAutonomy,
      });

      const record: ToolCallRecord = {
        id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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

      if (needsApproval) {
        const approval = await approvalEngine.createApproval({
          organizationId: agent.organizationId,
          action: `${agent.name} wants to call ${tool.name}`,
          agentId: agent.id,
          taskId: input.taskId,
          toolSlug: tool.slug,
          risk: tool.risk,
          proposedInput: step.input,
          expectedEffect: tool.description,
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
        continue;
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
