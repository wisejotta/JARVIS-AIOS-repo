// ============================================================================
// Fast Path
// ============================================================================
// "request -> permission check -> filesystem tool -> result." For an
// unambiguous deterministic request (list a directory, read a file), the
// full Commander -> Controller -> Agent -> peer-review pipeline is pure
// overhead. This matcher only ever fires on a genuinely unambiguous pattern
// match against a tool that's actually registered — anything it doesn't
// recognize falls straight through to the normal pipeline, so a wrong or
// missing match never blocks a request, it just costs the machinery this
// module exists to avoid.
//
// The permission check still happens (approval gating is a safety property,
// not "AI overhead") — a call that needs human approval is NOT fast-pathed;
// it falls through to the normal pipeline, which already knows how to
// create and track an Approval end-to-end.
// ============================================================================

import type {
  AgentDefinition,
  AutonomyLevel,
  Objective,
  Plan,
  Task,
  UUID,
} from '../types';
import type { InMemoryToolRegistry } from '../tools/registry';
import type { ApprovalEngine } from '../approvals/engine';
import type { AuditLogger } from '../audit/logger';
import type { OrchestrationReport } from '../orchestration/commander';

export interface DeterministicMatch {
  toolSlug: string;
  input: unknown;
}

const MATCHERS: { pattern: RegExp; build: (m: RegExpMatchArray) => DeterministicMatch }[] = [
  {
    pattern: /^(?:list|show)\s+(?:the\s+)?files?\s+(?:in|inside|under)\s+(.+?)\s*\??$/i,
    build: (m) => ({ toolSlug: 'workspace.list_directory', input: { path: m[1].trim() } }),
  },
  {
    pattern: /^what(?:'s| is)\s+in\s+(.+?)\s*\??$/i,
    build: (m) => ({ toolSlug: 'workspace.list_directory', input: { path: m[1].trim() } }),
  },
  {
    pattern: /^read\s+(.+?)\s*$/i,
    build: (m) => ({ toolSlug: 'workspace.read_file', input: { path: m[1].trim() } }),
  },
  {
    pattern: /^(?:show|display)\s+(?:the\s+)?contents?\s+of\s+(.+?)\s*$/i,
    build: (m) => ({ toolSlug: 'workspace.read_file', input: { path: m[1].trim() } }),
  },
];

/** Returns a deterministic tool call for an unambiguous instruction, or
 * undefined if nothing matches confidently. Deliberately conservative —
 * grows by adding new entries to MATCHERS, never by loosening an existing
 * pattern to "probably match more."
 */
export function matchDeterministicTool(instruction: string): DeterministicMatch | undefined {
  const text = instruction.trim();
  for (const { pattern, build } of MATCHERS) {
    const m = text.match(pattern);
    if (m) return build(m);
  }
  return undefined;
}

export interface FastPathParams {
  objective: Objective;
  organizationId: UUID;
  orgAutonomy: AutonomyLevel;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  agents: Map<string, AgentDefinition>;
  audit: AuditLogger;
}

/**
 * Attempts to resolve an objective entirely outside the normal pipeline.
 * Returns undefined (never throws) when fast-pathing isn't applicable —
 * no match, tool not registered, no agent permitted to run it, or the call
 * would need human approval — so the caller can fall through cleanly.
 */
export async function tryFastPath(params: FastPathParams): Promise<OrchestrationReport | undefined> {
  const { objective, organizationId, orgAutonomy, registry, approvalEngine, agents, audit } = params;

  const match = matchDeterministicTool(objective.rawCommand);
  if (!match) return undefined;

  const tool = registry.get(match.toolSlug);
  if (!tool) return undefined;

  const actorSlug = tool.allowedAgents[0];
  const agent = actorSlug ? agents.get(actorSlug) : undefined;
  if (!agent) return undefined;

  const needsApproval = approvalEngine.requiresApproval({
    risk: tool.risk,
    agentPolicy: agent.approvalPolicy,
    orgAutonomy,
  });
  // Approval-required calls fall through to the normal pipeline, which
  // already has a correct end-to-end story for creating and resolving one.
  if (needsApproval) return undefined;

  const now = new Date().toISOString();
  const syntheticTask: Task = {
    id: `task-${objective.id}-fastpath`,
    organizationId,
    objectiveId: objective.id,
    agentId: agent.id,
    title: `Fast path: ${tool.name}`,
    description: objective.rawCommand,
    status: 'running',
    priority: 0,
    progress: 0,
    costUsd: 0,
    dependsOn: [],
    startedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  let outputResult: unknown;
  let errorMessage: string | undefined;
  let succeeded = true;

  try {
    const result = await tool.execute(match.input, {
      organizationId,
      agentId: agent.id,
      isDemoMode: false,
    });
    succeeded = result.success;
    outputResult = result.output;
    errorMessage = result.error;
  } catch (err) {
    succeeded = false;
    errorMessage = (err as Error).message;
  }

  await audit.logSystem('fast_path_execution', {
    taskId: syntheticTask.id,
    agentId: agent.id,
    toolSlug: tool.slug,
    risk: tool.risk,
    status: succeeded ? 'completed' : 'failed',
    input: match.input,
    output: outputResult,
    metadata: { rawCommand: objective.rawCommand, bypassedCommander: true },
  });

  const finalTask: Task = {
    ...syntheticTask,
    status: succeeded ? 'completed' : 'failed',
    progress: succeeded ? 100 : 0,
    output: outputResult,
    completedAt: new Date().toISOString(),
  };

  const plan: Plan = {
    id: `plan-${objective.id}-fastpath`,
    objectiveId: objective.id,
    version: 1,
    summary: 'Resolved via fast path — no plan needed.',
    agentSlugs: [agent.slug],
    tasks: [],
  };

  return {
    objective,
    plan,
    tasks: [finalTask],
    status: succeeded ? 'completed' : 'failed',
    summary: succeeded
      ? `Resolved "${objective.title}" via fast path (${tool.name}) — no Commander/Controller pipeline needed.`
      : `Fast path attempt failed: ${errorMessage}`,
  };
}
