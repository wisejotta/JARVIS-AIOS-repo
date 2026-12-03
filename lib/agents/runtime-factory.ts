// ============================================================================
// Agent Runtime Factory
// ============================================================================
// The single place that decides Mock vs. real LLM reasoning per agent —
// mirrors lib/config/runtime-mode.ts's demo/real split, but scoped to just
// the reasoning layer so JARVIS_MODE=real doesn't force real reasoning (you
// may want real tools/persistence with deterministic mock agents for
// testing) and JARVIS_MODE=demo doesn't forbid it (you may want to try real
// reasoning against sandboxed demo tools).
//
// JARVIS_AGENT_REASONING=mock (default) — fixed toolPlans, zero API cost.
// JARVIS_AGENT_REASONING=llm            — real propose/execute/observe loop
//                                          via LLMAgentRuntime. Requires
//                                          ANTHROPIC_API_KEY.
// ============================================================================

import type { AgentDefinition, AgentRuntime, AutonomyLevel, ExecutionBudget } from '../types';
import type { InMemoryToolRegistry } from '../tools/registry';
import type { ApprovalEngine } from '../approvals/engine';
import type { AuditLogger } from '../audit/logger';
import { MockAgentRuntime } from './runtime';
import { LLMAgentRuntime } from './llm-runtime';
import { AnthropicModelProvider } from '../providers/anthropic-model-provider';

export type AgentReasoningMode = 'mock' | 'llm';

export function getAgentReasoningMode(): AgentReasoningMode {
  const mode = (process.env.JARVIS_AGENT_REASONING ?? 'mock').toLowerCase();
  if (mode !== 'mock' && mode !== 'llm') {
    throw new Error(`Invalid JARVIS_AGENT_REASONING "${mode}" — expected "mock" or "llm".`);
  }
  return mode;
}

export interface BuildAgentRuntimeParams {
  agent: AgentDefinition;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: AutonomyLevel;
  getOrgAutonomy?: () => Promise<AutonomyLevel>;
  /** Used only when reasoning mode is 'mock'. */
  mockToolPlan?: { slug: string; input: unknown }[];
  /** Used only when reasoning mode is 'llm' as the runtime's own default —
   * per-call budgets from task classification (see lib/economy) still
   * override this via execute()'s second argument. */
  budget?: ExecutionBudget;
}

let sharedModelProvider: AnthropicModelProvider | undefined;

export function buildAgentRuntime(params: BuildAgentRuntimeParams): AgentRuntime {
  const mode = getAgentReasoningMode();

  if (mode === 'llm') {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error(
        'JARVIS_AGENT_REASONING=llm requires ANTHROPIC_API_KEY. Set it, or leave ' +
          'JARVIS_AGENT_REASONING unset/mock to keep running without a model API key.'
      );
    }
    if (!sharedModelProvider) sharedModelProvider = new AnthropicModelProvider();

    return new LLMAgentRuntime({
      agent: params.agent,
      registry: params.registry,
      approvalEngine: params.approvalEngine,
      audit: params.audit,
      orgAutonomy: params.orgAutonomy,
      getOrgAutonomy: params.getOrgAutonomy,
      modelProvider: sharedModelProvider,
      budget: params.budget,
    });
  }

  return new MockAgentRuntime({
    agent: params.agent,
    registry: params.registry,
    approvalEngine: params.approvalEngine,
    audit: params.audit,
    orgAutonomy: params.orgAutonomy,
    getOrgAutonomy: params.getOrgAutonomy,
    toolPlan: params.mockToolPlan ?? [],
  });
}
