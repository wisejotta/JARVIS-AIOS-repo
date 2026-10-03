// ============================================================================
// LLM Agent Runtime
// ============================================================================
// This is the moment an agent stops running a fixed toolPlan (MockAgentRuntime)
// and starts actually reasoning: the model proposes a tool call, the runtime
// checks permission + risk + approval, executes (or halts for a human), and
// feeds the result back so the model can decide its next move.
//
// CRITICAL SAFETY RULE: the model never executes anything itself. It only
// ever proposes { tool, arguments }. Every proposal passes through the same
// gates a MockAgentRuntime call would — registry lookup, allowedAgents
// check, ApprovalEngine.requiresApproval — before anything actually runs.
// A tool that needs approval halts the whole turn; the model gets no
// fabricated result to reason from until a human has actually decided.
//
// EXECUTION ECONOMY: every run is governed by an ExecutionBudget (the
// Token/Cost Governor, lib/economy/execution-budget.ts) checked before each
// unit of work, a LoopDetector (lib/economy/loop-detector.ts) that reuses
// identical repeated calls instead of re-executing them and refuses to keep
// executing an alternating A-B-A-B pattern, and an error classifier
// (lib/economy/error-classifier.ts) that only retries genuinely retryable
// failures instead of blindly retrying everything. Deterministic first,
// intelligent second — this runtime is the "intelligent" half; it should
// never be reached at all for a request the fast path already resolved
// (lib/economy/fast-path.ts).
// ============================================================================

import type {
  AgentDefinition,
  AgentInput,
  AgentResult,
  AgentRuntime,
  AutonomyLevel,
  ConversationMessage,
  ExecutionBudget,
  Plan,
  PlanningInput,
  Task,
  TaskResult,
  ToolCallRecord,
  ToolCallingModelProvider,
  ToolDefinition,
  ToolSpecForModel,
  VerificationResult,
} from '../types';
import { InMemoryToolRegistry, assertAgentCanCallTool } from '../tools/registry';
import { ApprovalEngine } from '../approvals/engine';
import { AuditLogger } from '../audit/logger';
import { verifyToolCallResult } from './verify';
import { BudgetTracker, DEFAULT_BUDGETS } from '../economy/execution-budget';
import { LoopDetector } from '../economy/loop-detector';
import { classifyError } from '../economy/error-classifier';

export interface LLMAgentRuntimeDeps {
  agent: AgentDefinition;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: AutonomyLevel;
  modelProvider: ToolCallingModelProvider;
  /** Default budget when a run isn't given one explicitly (see
   * lib/economy/execution-budget.ts). Falls back to DEFAULT_BUDGETS.L2. */
  budget?: ExecutionBudget;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class LLMAgentRuntime implements AgentRuntime {
  constructor(private deps: LLMAgentRuntimeDeps) {}

  async plan(input: PlanningInput): Promise<Plan> {
    // Real planning intelligence (the model proposing its own task
    // breakdown via structuredOutput) is a follow-up — kept deterministic
    // here, same shape as MockAgentRuntime.plan, so the Commander's
    // materialization logic doesn't need to know which runtime planned.
    return {
      id: `plan-${Date.now()}`,
      objectiveId: input.objective.id,
      version: 1,
      summary: `Plan for: ${input.objective.title}`,
      agentSlugs: input.availableAgents.map((a) => a.slug),
      tasks: [{ title: input.objective.title, agentSlug: this.deps.agent.slug }],
    };
  }

  async run(input: AgentInput, budgetOverride?: ExecutionBudget): Promise<AgentResult> {
    const start = Date.now();
    const { agent, registry, approvalEngine, audit, orgAutonomy, modelProvider } = this.deps;
    const budget = budgetOverride ?? this.deps.budget ?? DEFAULT_BUDGETS.L2;
    const tracker = new BudgetTracker(budget);
    const loopDetector = new LoopDetector();

    const tools = registry.listForAgent(agent.slug);
    const toolSpecs: ToolSpecForModel[] = tools.map((t) => ({
      name: t.slug,
      description: t.description,
      inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
    }));

    const messages: ConversationMessage[] = [
      { role: 'user', content: [{ type: 'text', text: input.instruction }] },
    ];

    const toolCalls: ToolCallRecord[] = [];
    let finalText = '';
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let haltedOnApproval = false;
    let stopReason: 'done' | 'budget_exceeded' | 'loop_detected' = 'done';
    let stopDetail = '';
    let loopWarningsGiven = 0;
    const MAX_LOOP_WARNINGS = 2;

    await audit.logAgent('agent_run_started', agent.id, {
      taskId: input.taskId,
      metadata: { instruction: input.instruction, mode: 'llm', budget },
    });

    runLoop: while (true) {
      const stepCheck = tracker.check();
      if (!stepCheck.withinBudget) {
        stopReason = 'budget_exceeded';
        stopDetail = stepCheck.reason ?? 'Budget exceeded.';
        break;
      }
      tracker.recordStep();

      const modelCallCheck = tracker.check();
      if (!modelCallCheck.withinBudget) {
        stopReason = 'budget_exceeded';
        stopDetail = modelCallCheck.reason ?? 'Budget exceeded before model call.';
        break;
      }

      const turn = await modelProvider.generateWithTools({
        systemPrompt: agent.systemPrompt ?? `You are ${agent.name}: ${agent.purpose}`,
        messages,
        model: agent.modelPolicy.primaryModel,
        maxTokens: agent.modelPolicy.maxTokensPerRequest,
        temperature: agent.modelPolicy.temperature,
        tools: toolSpecs,
      });

      // Token -> dollar conversion depends on per-model pricing (spec §37);
      // recorded as 0 cost here until a cost calculator exists, but tokens
      // still count against the budget.
      tracker.recordModelCall(turn.inputTokens, turn.outputTokens, 0);
      totalInputTokens += turn.inputTokens;
      totalOutputTokens += turn.outputTokens;
      if (turn.textContent) finalText = turn.textContent;

      if (turn.stopReason !== 'tool_use' || turn.toolCalls.length === 0) {
        break; // model is done reasoning — no further tools requested
      }

      messages.push({
        role: 'assistant',
        content: [
          ...(turn.textContent ? [{ type: 'text' as const, text: turn.textContent }] : []),
          ...turn.toolCalls.map((tc) => ({
            type: 'tool_use' as const,
            id: tc.providerCallId,
            name: tc.toolSlug,
            input: tc.input,
          })),
        ],
      });

      const resultBlocks: ConversationMessage['content'] = [];

      for (const proposedCall of turn.toolCalls) {
        const tool = registry.get(proposedCall.toolSlug);

        if (!tool) {
          resultBlocks.push({
            type: 'tool_result',
            toolUseId: proposedCall.providerCallId,
            content: `Tool not found: ${proposedCall.toolSlug}`,
            isError: true,
          });
          await audit.logAgent('tool_not_found', agent.id, {
            taskId: input.taskId,
            toolSlug: proposedCall.toolSlug,
            status: 'failed',
          });
          continue;
        }

        try {
          assertAgentCanCallTool(agent.slug, tool);
        } catch (err) {
          resultBlocks.push({
            type: 'tool_result',
            toolUseId: proposedCall.providerCallId,
            content: (err as Error).message,
            isError: true,
          });
          await audit.logAgent('tool_permission_denied', agent.id, {
            taskId: input.taskId,
            toolSlug: tool.slug,
            status: 'failed',
          });
          continue;
        }

        // ---- Loop detection / call cache ------------------------------------
        // Idempotency does NOT imply cacheability. A tool is only ever
        // treated as cacheable when it explicitly says so AND its own
        // executionSemantics isn't side_effect/destructive — this second
        // clamp exists specifically so a misconfigured tool (cacheable:
        // true set on something that mutates external state) can never
        // cause a real action like sendEmail to be silently skipped on
        // repeat. Cyclic-pattern detection still applies to every tool
        // regardless of this flag.
        const isCacheable =
          tool.cacheable === true &&
          tool.executionSemantics !== 'side_effect' &&
          tool.executionSemantics !== 'destructive';
        const loopCheck = loopDetector.checkAndRecord(tool.slug, proposedCall.input, isCacheable);

        if (loopCheck.isCyclicLoop) {
          loopWarningsGiven += 1;
          await audit.logAgent('loop_detected', agent.id, {
            taskId: input.taskId,
            toolSlug: tool.slug,
            status: 'blocked',
            metadata: { loopWarningsGiven },
          });
          if (loopWarningsGiven > MAX_LOOP_WARNINGS) {
            stopReason = 'loop_detected';
            stopDetail = `Repeated an alternating call pattern on "${tool.slug}" ${loopWarningsGiven} times without new information.`;
            break runLoop;
          }
          resultBlocks.push({
            type: 'tool_result',
            toolUseId: proposedCall.providerCallId,
            content:
              'Loop detected: this call (or an alternating pattern with a prior call) has already been tried without producing new information. Change your approach, or state what information you need instead of repeating this call.',
            isError: true,
          });
          continue;
        }

        if (loopCheck.isDuplicate) {
          // Same tool + same arguments already ran this turn — reuse the
          // result instead of paying for a repeat call (doc rule 4/8).
          resultBlocks.push({
            type: 'tool_result',
            toolUseId: proposedCall.providerCallId,
            content: `[cached — identical to a previous call this run] ${JSON.stringify(loopCheck.cachedOutput ?? {})}`,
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
          input: proposedCall.input,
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
            proposedInput: proposedCall.input,
            expectedEffect: tool.description,
          });
          record.approvalId = approval.id;
          record.status = 'approval_required';
          toolCalls.push(record);
          haltedOnApproval = true;

          await audit.logAgent('approval_requested', agent.id, {
            taskId: input.taskId,
            toolSlug: tool.slug,
            risk: tool.risk,
            approvalId: approval.id,
            status: 'pending',
          });

          // No tool_result can be produced for this call until a human
          // decides — halting rather than fabricating an outcome for the
          // model to reason from. Commander.resumeTask picks this back up
          // once the approval resolves.
          continue;
        }

        // ---- Budget check before spending an actual tool call --------------
        const toolCallCheck = tracker.check();
        if (!toolCallCheck.withinBudget) {
          stopReason = 'budget_exceeded';
          stopDetail = toolCallCheck.reason ?? 'Budget exceeded before tool execution.';
          break runLoop;
        }
        tracker.recordToolCall();

        const execResult = await this.executeToolWithRetry(tool, proposedCall.input, agent, tracker, budget);
        record.output = execResult.output;
        record.status = execResult.success ? 'completed' : 'failed';
        record.completedAt = new Date().toISOString();
        record.error = execResult.error;
        toolCalls.push(record);

        if (execResult.success && isCacheable) {
          loopDetector.recordResult(tool.slug, proposedCall.input, execResult.output);
        }

        resultBlocks.push({
          type: 'tool_result',
          toolUseId: proposedCall.providerCallId,
          content: execResult.success ? JSON.stringify(execResult.output ?? {}) : `Error: ${execResult.error}`,
          isError: !execResult.success,
        });

        await audit.logAgent('tool_call_completed', agent.id, {
          taskId: input.taskId,
          toolSlug: tool.slug,
          risk: tool.risk,
          status: record.status,
          input: proposedCall.input,
          output: execResult.output,
        });
      }

      if (haltedOnApproval) break;

      messages.push({ role: 'user', content: resultBlocks });
    }

    const durationMs = Date.now() - start;
    const status = haltedOnApproval
      ? 'approval_required'
      : stopReason !== 'done'
        ? 'failed'
        : toolCalls.some((c) => c.status === 'failed')
          ? 'failed'
          : 'completed';

    await audit.logAgent('agent_run_finished', agent.id, {
      taskId: input.taskId,
      status,
      metadata: {
        durationMs,
        toolCallCount: toolCalls.length,
        usage: tracker.getUsage(),
        stopReason,
      },
    });

    return {
      taskId: input.taskId,
      status,
      output: { text: finalText, toolCalls: toolCalls.map((c) => ({ slug: c.toolSlug, status: c.status })) },
      toolCalls,
      costUsd: tracker.getUsage().costUsd,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      durationMs,
      error: stopReason !== 'done' ? stopDetail : undefined,
    };
  }

  async execute(task: Task, budget?: ExecutionBudget): Promise<TaskResult> {
    const result = await this.run(
      {
        taskId: task.id,
        objectiveId: task.objectiveId ?? '',
        instruction: task.description ?? task.title,
        context: {},
      },
      budget
    );
    return {
      taskId: task.id,
      status: result.status,
      output: result.output,
      error: result.error,
      toolCalls: result.toolCalls,
    };
  }

  async verify(result: TaskResult): Promise<VerificationResult> {
    // Baseline completed/approval_required check, plus real read-only
    // postcondition checks for any tool slug POSTCONDITION_CHECKS
    // (lib/agents/verify.ts) covers.
    return verifyToolCallResult(result, this.deps.registry);
  }

  /** Executes a tool, retrying only when the failure is classified as
   * retryable (transient / rate_limit), up to the run's budget.maxRetries.
   * Never retries auth/permission/logic errors — those need a different
   * approach, not another attempt. */
  private async executeToolWithRetry(
    tool: ToolDefinition,
    input: unknown,
    agent: AgentDefinition,
    tracker: BudgetTracker,
    budget: ExecutionBudget
  ) {
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= budget.maxRetries; attempt++) {
      try {
        return await tool.execute(input, {
          organizationId: agent.organizationId,
          agentId: agent.id,
          isDemoMode: false,
        });
      } catch (err) {
        const classified = classifyError(err);
        lastError = classified.message;

        if (!classified.retryable || attempt === budget.maxRetries) {
          return { success: false, error: `[${classified.category}] ${classified.message}`, isSimulated: false };
        }

        tracker.recordRetry();
        if (classified.backoffMs) await sleep(classified.backoffMs);
      }
    }

    return { success: false, error: lastError ?? 'Unknown error', isSimulated: false };
  }
}
