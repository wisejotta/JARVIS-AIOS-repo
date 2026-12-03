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

import { randomUUID } from 'node:crypto';
import type {
  AgentDefinition,
  AgentInput,
  AgentResult,
  AgentRuntime,
  AutonomyLevel,
  ConversationBlock,
  ConversationMessage,
  ExecutionBudget,
  ExecutionCheckpoint,
  ExecutionStepCheckpoint,
  BudgetUsage,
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
import { buildDeterministicSpecialistPlan } from './planning';

export interface LLMAgentRuntimeDeps {
  agent: AgentDefinition;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: AutonomyLevel;
  getOrgAutonomy?: () => Promise<AutonomyLevel>;
  modelProvider: ToolCallingModelProvider;
  /** Default budget when a run isn't given one explicitly (see
   * lib/economy/execution-budget.ts). Falls back to DEFAULT_BUDGETS.L2. */
  budget?: ExecutionBudget;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface LLMResumeState {
  messages: ConversationMessage[];
  usage: BudgetUsage;
  totalInputTokens: number;
  totalOutputTokens: number;
  finalText: string;
  completedToolCalls: ToolCallRecord[];
}

export class LLMAgentRuntime implements AgentRuntime {
  constructor(private deps: LLMAgentRuntimeDeps) {}

  async plan(input: PlanningInput): Promise<Plan> {
    // Planning stays deterministic until the model provider supports a
    // structured plan contract; the Commander validates the result either way.
    return buildDeterministicSpecialistPlan(input);
  }

  async run(input: AgentInput, budgetOverride?: ExecutionBudget, resume?: LLMResumeState): Promise<AgentResult> {
    const start = Date.now();
    const { agent, registry, approvalEngine, audit, modelProvider } = this.deps;
    const budget = budgetOverride ?? this.deps.budget ?? DEFAULT_BUDGETS.L2;
    const tracker = new BudgetTracker(budget, resume?.usage);
    const loopDetector = new LoopDetector();

    const tools = registry.listForAgent(agent.slug);
    const toolSpecs: ToolSpecForModel[] = tools.map((t) => ({
      name: t.slug,
      description: t.description,
      inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
    }));

    const messages: ConversationMessage[] = resume?.messages.slice() ?? [
      { role: 'user', content: [{ type: 'text', text: input.instruction }] },
    ];

    const toolCalls: ToolCallRecord[] = resume?.completedToolCalls.slice() ?? [];
    let finalText = resume?.finalText ?? '';
    let totalInputTokens = resume?.totalInputTokens ?? 0;
    let totalOutputTokens = resume?.totalOutputTokens ?? 0;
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

      for (let callIndex = 0; callIndex < turn.toolCalls.length; callIndex += 1) {
        const proposedCall = turn.toolCalls[callIndex];
        const tool = registry.get(proposedCall.toolSlug);

        if (!tool) {
          const now = new Date().toISOString();
          toolCalls.push({
            id: randomUUID(), organizationId: agent.organizationId, agentId: agent.id,
            taskId: input.taskId, toolSlug: proposedCall.toolSlug, risk: 'critical',
            input: proposedCall.input, status: 'failed', isSimulated: false,
            startedAt: now, completedAt: now, error: `Tool is not registered: ${proposedCall.toolSlug}`,
          });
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
            input: proposedCall.input,
          });
          continue;
        }

        try {
          assertAgentCanCallTool(agent.slug, tool);
        } catch (err) {
          const now = new Date().toISOString();
          toolCalls.push({
            id: randomUUID(), organizationId: agent.organizationId, agentId: agent.id,
            taskId: input.taskId, toolSlug: tool.slug, risk: tool.risk,
            input: proposedCall.input, status: 'failed', isSimulated: false,
            startedAt: now, completedAt: now, error: (err as Error).message,
          });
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
            input: proposedCall.input,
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
          orgAutonomy: this.deps.getOrgAutonomy ? await this.deps.getOrgAutonomy() : this.deps.orgAutonomy,
        });

        const record: ToolCallRecord = {
          id: randomUUID(),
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
          const executionCheckpoint: ExecutionCheckpoint = {
            version: 1,
            objectiveId: input.objectiveId,
            taskId: input.taskId,
            agentId: agent.id,
            pendingToolCallId: record.id,
            toolSlug: tool.slug,
            originalToolInput: proposedCall.input,
            stepIndex: tracker.getUsage().steps,
            remainingExecutionSteps: turn.toolCalls.slice(callIndex + 1).map((remaining): ExecutionStepCheckpoint => ({
              toolSlug: remaining.toolSlug,
              input: remaining.input,
              providerCallId: remaining.providerCallId,
            })),
            taskState: 'approval_required',
            runtime: 'llm',
            executionStatus: 'awaiting_approval',
            runtimeState: {
              kind: 'llm',
              messages,
              pendingResults: resultBlocks,
              budget,
              usage: tracker.getUsage(),
              totalInputTokens,
              totalOutputTokens,
              finalText,
              completedToolCalls: toolCalls,
              pendingProviderCallId: proposedCall.providerCallId,
            },
          };
          const approval = await approvalEngine.createApproval({
            organizationId: agent.organizationId,
            action: `${agent.name} wants to call ${tool.name}`,
            agentId: agent.id,
            taskId: input.taskId,
            toolSlug: tool.slug,
            risk: tool.risk,
            proposedInput: proposedCall.input,
            expectedEffect: tool.description,
            executionCheckpoint,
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
          break;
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

  async resumeApproved(checkpoint: ExecutionCheckpoint): Promise<AgentResult> {
    if (checkpoint.runtime !== 'llm' || !checkpoint.approvalId) {
      throw new Error('This checkpoint cannot be resumed by the LLM runtime.');
    }
    const state = checkpoint.runtimeState ?? {};
    if (!Array.isArray(state.messages) || !state.budget || !state.usage) {
      throw new Error('The LLM approval checkpoint is incomplete.');
    }

    const messages = state.messages as ConversationMessage[];
    const budget = state.budget as ExecutionBudget;
    const tracker = new BudgetTracker(budget, state.usage as BudgetUsage);
    const resultBlocks = Array.isArray(state.pendingResults)
      ? [...state.pendingResults] as ConversationBlock[]
      : [];
    const completedToolCalls = Array.isArray(state.completedToolCalls)
      ? [...state.completedToolCalls] as ToolCallRecord[]
      : [];
    const resumedToolCalls: ToolCallRecord[] = [];
    const totalInputTokens = Number(state.totalInputTokens ?? 0);
    const totalOutputTokens = Number(state.totalOutputTokens ?? 0);
    const finalText = typeof state.finalText === 'string' ? state.finalText : '';
    const pendingProviderCallId = String(state.pendingProviderCallId ?? '');
    if (!pendingProviderCallId) throw new Error('The LLM checkpoint has no provider tool-call id.');

    const pendingTool = this.deps.registry.get(checkpoint.toolSlug);
    if (!pendingTool) throw new Error(`Approved tool is no longer registered: ${checkpoint.toolSlug}`);
    assertAgentCanCallTool(this.deps.agent.slug, pendingTool);

    const pendingBudgetCheck = tracker.check();
    if (!pendingBudgetCheck.withinBudget) {
      throw new Error(pendingBudgetCheck.reason ?? 'The execution budget no longer permits the approved operation.');
    }
    tracker.recordToolCall();
    const pendingRecord: ToolCallRecord = {
      id: checkpoint.pendingToolCallId,
      organizationId: this.deps.agent.organizationId,
      agentId: this.deps.agent.id,
      taskId: checkpoint.taskId,
      toolSlug: checkpoint.toolSlug,
      risk: pendingTool.risk,
      approvalId: checkpoint.approvalId,
      input: checkpoint.originalToolInput,
      status: 'running',
      isSimulated: false,
      startedAt: new Date().toISOString(),
    };
    const pendingResult = await this.executeToolWithRetry(pendingTool, checkpoint.originalToolInput, this.deps.agent, tracker, budget);
    pendingRecord.output = pendingResult.output;
    pendingRecord.status = pendingResult.success ? 'completed' : 'failed';
    pendingRecord.completedAt = new Date().toISOString();
    pendingRecord.error = pendingResult.error;
    resumedToolCalls.push(pendingRecord);
    resultBlocks.push({
      type: 'tool_result',
      toolUseId: pendingProviderCallId,
      content: pendingResult.success ? JSON.stringify(pendingResult.output ?? {}) : `Error: ${pendingResult.error}`,
      isError: !pendingResult.success,
    });
    await this.deps.audit.logAgent('tool_call_completed', this.deps.agent.id, {
      taskId: checkpoint.taskId,
      toolSlug: pendingTool.slug,
      risk: pendingTool.risk,
      approvalId: checkpoint.approvalId,
      status: pendingRecord.status,
      input: checkpoint.originalToolInput,
      output: pendingResult.output,
    });

    let haltedOnApproval = false;
    for (let index = 0; index < checkpoint.remainingExecutionSteps.length; index += 1) {
      const step = checkpoint.remainingExecutionSteps[index];
      const tool = this.deps.registry.get(step.toolSlug);
      if (!tool) {
        resultBlocks.push({ type: 'tool_result', toolUseId: step.providerCallId ?? '', content: `Tool not found: ${step.toolSlug}`, isError: true });
        continue;
      }
      try {
        assertAgentCanCallTool(this.deps.agent.slug, tool);
      } catch (err) {
        resultBlocks.push({ type: 'tool_result', toolUseId: step.providerCallId ?? '', content: (err as Error).message, isError: true });
        continue;
      }

      const needsApproval = this.deps.approvalEngine.requiresApproval({
        risk: tool.risk,
        agentPolicy: this.deps.agent.approvalPolicy,
        orgAutonomy: this.deps.getOrgAutonomy ? await this.deps.getOrgAutonomy() : this.deps.orgAutonomy,
      });
      if (needsApproval) {
        const record: ToolCallRecord = {
          id: randomUUID(), organizationId: this.deps.agent.organizationId,
          agentId: this.deps.agent.id, taskId: checkpoint.taskId, toolSlug: tool.slug,
          risk: tool.risk, input: step.input, status: 'approval_required',
          isSimulated: false, startedAt: new Date().toISOString(),
        };
        const nextCheckpoint: ExecutionCheckpoint = {
          version: 1, objectiveId: checkpoint.objectiveId, taskId: checkpoint.taskId,
          agentId: this.deps.agent.id, pendingToolCallId: record.id, toolSlug: tool.slug,
          originalToolInput: step.input, stepIndex: checkpoint.stepIndex + index + 1,
          remainingExecutionSteps: checkpoint.remainingExecutionSteps.slice(index + 1),
          taskState: 'approval_required', runtime: 'llm', executionStatus: 'awaiting_approval',
          runtimeState: {
            kind: 'llm', messages, pendingResults: resultBlocks, budget,
            usage: tracker.getUsage(), totalInputTokens, totalOutputTokens, finalText,
            completedToolCalls: [...completedToolCalls, ...resumedToolCalls],
            pendingProviderCallId: step.providerCallId,
          },
        };
        const approval = await this.deps.approvalEngine.createApproval({
          organizationId: this.deps.agent.organizationId,
          action: `${this.deps.agent.name} wants to call ${tool.name}`,
          agentId: this.deps.agent.id, taskId: checkpoint.taskId, toolSlug: tool.slug,
          risk: tool.risk, proposedInput: step.input, expectedEffect: tool.description,
          executionCheckpoint: nextCheckpoint,
        });
        record.approvalId = approval.id;
        resumedToolCalls.push(record);
        haltedOnApproval = true;
        await this.deps.audit.logAgent('approval_requested', this.deps.agent.id, {
          taskId: checkpoint.taskId, toolSlug: tool.slug, risk: tool.risk,
          approvalId: approval.id, status: 'pending',
        });
        break;
      }

      const toolBudgetCheck = tracker.check();
      if (!toolBudgetCheck.withinBudget) {
        resultBlocks.push({ type: 'tool_result', toolUseId: step.providerCallId ?? '', content: toolBudgetCheck.reason ?? 'Execution budget exceeded.', isError: true });
        continue;
      }
      tracker.recordToolCall();
      const result = await this.executeToolWithRetry(tool, step.input, this.deps.agent, tracker, budget);
      const record: ToolCallRecord = {
        id: randomUUID(), organizationId: this.deps.agent.organizationId,
        agentId: this.deps.agent.id, taskId: checkpoint.taskId, toolSlug: tool.slug,
        risk: tool.risk, input: step.input, output: result.output,
        status: result.success ? 'completed' : 'failed', isSimulated: result.isSimulated,
        startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), error: result.error,
      };
      resumedToolCalls.push(record);
      resultBlocks.push({
        type: 'tool_result', toolUseId: step.providerCallId ?? '',
        content: result.success ? JSON.stringify(result.output ?? {}) : `Error: ${result.error}`,
        isError: !result.success,
      });
      await this.deps.audit.logAgent('tool_call_completed', this.deps.agent.id, {
        taskId: checkpoint.taskId, toolSlug: tool.slug, risk: tool.risk,
        status: record.status, input: step.input, output: result.output,
      });
    }

    const allCalls = [...completedToolCalls, ...resumedToolCalls];
    if (haltedOnApproval) {
      await this.deps.audit.logAgent('agent_run_finished', this.deps.agent.id, {
        taskId: checkpoint.taskId, status: 'approval_required',
        metadata: { toolCallCount: allCalls.length, resumed: true },
      });
      return {
        taskId: checkpoint.taskId, status: 'approval_required',
        output: { text: finalText, toolCalls: allCalls.map((call) => ({ slug: call.toolSlug, status: call.status })) },
        toolCalls: allCalls, costUsd: tracker.getUsage().costUsd,
        inputTokens: totalInputTokens, outputTokens: totalOutputTokens, durationMs: 0,
      };
    }

    messages.push({ role: 'user', content: resultBlocks });
    return this.run({
      taskId: checkpoint.taskId, objectiveId: checkpoint.objectiveId,
      instruction: `Continue approved operation ${checkpoint.toolSlug}.`, context: {},
    }, budget, {
      messages, usage: tracker.getUsage(), totalInputTokens, totalOutputTokens,
      finalText, completedToolCalls: allCalls,
    });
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
