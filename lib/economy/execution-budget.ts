// ============================================================================
// Execution Budget Tracker (Token/Cost Governor)
// ============================================================================
// "Every execution has explicit limits on steps, calls, time, retries,
// tokens and cost." This sits alongside the Controller as a first-class
// runtime component, not a later feature — LLMAgentRuntime consults it
// before every model call and every tool call, not just at the end.
//
// When a budget is exceeded, the run STOPS. It does not throw and lose
// state; the caller preserves whatever was accumulated and reports why —
// see LLMAgentRuntime's handling of BudgetTracker.check().
// ============================================================================

import type { BudgetCheckResult, BudgetUsage, ExecutionBudget, ReasoningLevel } from '../types';

/** Default budgets per reasoning level. Most work should live at L0-L2 —
 * L3/L4 are deliberately expensive to make "escalate to more machinery" a
 * real cost, not a free default. */
export const DEFAULT_BUDGETS: Record<ReasoningLevel, ExecutionBudget> = {
  L0: { maxSteps: 1, maxToolCalls: 1, maxModelCalls: 0, maxWallTimeMs: 5_000, maxTokens: 0, maxCostUsd: 0, maxRetries: 0 },
  L1: { maxSteps: 3, maxToolCalls: 2, maxModelCalls: 1, maxWallTimeMs: 15_000, maxTokens: 4_000, maxCostUsd: 0.05, maxRetries: 1 },
  L2: { maxSteps: 8, maxToolCalls: 6, maxModelCalls: 4, maxWallTimeMs: 60_000, maxTokens: 20_000, maxCostUsd: 0.25, maxRetries: 2 },
  L3: { maxSteps: 20, maxToolCalls: 15, maxModelCalls: 10, maxWallTimeMs: 300_000, maxTokens: 100_000, maxCostUsd: 1.5, maxRetries: 2 },
  L4: { maxSteps: 40, maxToolCalls: 30, maxModelCalls: 20, maxWallTimeMs: 900_000, maxTokens: 300_000, maxCostUsd: 5.0, maxRetries: 3 },
};

export class BudgetTracker {
  private usage: BudgetUsage;
  private readonly wallTimeOffsetMs: number;
  private readonly startedAt = Date.now();

  constructor(private readonly budget: ExecutionBudget, initialUsage?: BudgetUsage) {
    this.wallTimeOffsetMs = initialUsage?.wallTimeMs ?? 0;
    this.usage = initialUsage
      ? { ...initialUsage, wallTimeMs: 0 }
      : { steps: 0, toolCalls: 0, modelCalls: 0, wallTimeMs: 0, tokens: 0, costUsd: 0, retries: 0 };
  }

  recordStep(): void {
    this.usage.steps += 1;
  }

  recordToolCall(): void {
    this.usage.toolCalls += 1;
  }

  recordModelCall(inputTokens = 0, outputTokens = 0, costUsd = 0): void {
    this.usage.modelCalls += 1;
    this.usage.tokens += inputTokens + outputTokens;
    this.usage.costUsd += costUsd;
  }

  recordRetry(): void {
    this.usage.retries += 1;
  }

  getUsage(): BudgetUsage {
    return { ...this.usage, wallTimeMs: this.wallTimeOffsetMs + Date.now() - this.startedAt };
  }

  /** Call before doing the next unit of work (a model call, a tool call, a
   * retry) — never after. Catching an overrun after the fact means the
   * overrun already happened.
   *
   * IMPORTANT: because every caller in lib/agents/llm-runtime.ts follows a
   * check-THEN-record pattern (check(), then only if allowed, record()),
   * this comparison must be `used >= limit`, not `used > limit`. With `>`,
   * a budget of maxToolCalls: 1 would let TWO calls through before
   * blocking the third: check(0 > 1? no) -> record -> check(1 > 1? no) ->
   * record -> check(2 > 1? yes). `>=` closes that off-by-one: check(0 >= 1?
   * no) -> record -> check(1 >= 1? yes, blocked) — exactly 1 call allowed,
   * matching the configured limit. */
  check(): BudgetCheckResult {
    const usage = this.getUsage();
    const overages: [keyof ExecutionBudget, number, number][] = [
      ['maxSteps', usage.steps, this.budget.maxSteps],
      ['maxToolCalls', usage.toolCalls, this.budget.maxToolCalls],
      ['maxModelCalls', usage.modelCalls, this.budget.maxModelCalls],
      ['maxWallTimeMs', usage.wallTimeMs, this.budget.maxWallTimeMs],
      ['maxTokens', usage.tokens, this.budget.maxTokens],
      ['maxCostUsd', usage.costUsd, this.budget.maxCostUsd],
      ['maxRetries', usage.retries, this.budget.maxRetries],
    ];
    for (const [field, used, limit] of overages) {
      if (used >= limit) {
        return {
          withinBudget: false,
          exceededField: field,
          reason: `${field} exceeded: used ${used}, budget ${limit}.`,
        };
      }
    }
    return { withinBudget: true };
  }
}
