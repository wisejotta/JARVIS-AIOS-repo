import { randomUUID } from 'node:crypto';
import type { AgentDefinition, Plan, PlanningInput, TaskDraft } from '../types';

interface SpecialistStage {
  slug: string;
  label: string;
  expectedOutcome: (objective: string) => string;
}

const STAGES: SpecialistStage[] = [
  {
    slug: 'research',
    label: 'Research',
    expectedOutcome: (objective) => `Evidence-backed findings relevant to: ${objective}`,
  },
  {
    slug: 'engineering',
    label: 'Engineering',
    expectedOutcome: (objective) => `The requested software or workspace change is implemented and checked: ${objective}`,
  },
  {
    slug: 'business',
    label: 'Business',
    expectedOutcome: (objective) => `The requested business record or sales analysis is completed and reported: ${objective}`,
  },
  {
    slug: 'creative',
    label: 'Creative',
    expectedOutcome: (objective) => `The requested creative asset or content is produced and described: ${objective}`,
  },
  {
    slug: 'communications',
    label: 'Communications',
    expectedOutcome: (objective) => `The requested communication is prepared or sent, with its outcome reported: ${objective}`,
  },
];

const INTENT_PATTERNS: Record<string, RegExp> = {
  research: /\b(research|search|investigate|analy[sz]e|compare|find|look\s+up|source|prospect)\b/i,
  engineering: /\b(code|develop|implement|fix|bug|test|repository|repo|file|deploy|build|software)\b/i,
  business: /\b(lead|customer|sales|crm|deal|qualif|pipeline|business\s+record)\b/i,
  creative: /\b(design|brand|marketing|campaign|content|copy|image|visual|creative)\b/i,
  communications: /\b(email|message|contact|follow.?up|communicat|schedule|invite|notify|send)\b/i,
};

function availableSpecialists(agents: AgentDefinition[]): Map<string, AgentDefinition> {
  return new Map(
    agents
      .filter((agent) => agent.slug !== 'commander' && agent.status !== 'offline' && agent.status !== 'disabled')
      .map((agent) => [agent.slug, agent])
  );
}

/**
 * Deterministic first-pass planning shared by mock and LLM-backed runtimes.
 * Specialist assignment is roster-validated again by the Commander before
 * any plan is persisted. This is deliberately a heuristic, not a claim of
 * model-driven task decomposition.
 */
export function buildDeterministicSpecialistPlan(input: PlanningInput): Plan {
  const specialists = availableSpecialists(input.availableAgents);
  const objectiveText = `${input.objective.title} ${input.objective.rawCommand}`.trim();
  const selected = new Set<string>();

  for (const stage of STAGES) {
    if (specialists.has(stage.slug) && INTENT_PATTERNS[stage.slug].test(objectiveText)) {
      selected.add(stage.slug);
    }
  }

  // A successful capability pre-flight can contribute a concrete specialist
  // assignment even when the intent classifier has no matching phrase.
  for (const assignment of input.context.capabilityPlan?.assignments ?? []) {
    if (assignment.providerType === 'specialist' && specialists.has(assignment.providerRef)) {
      selected.add(assignment.providerRef);
    }
  }

  // A generic request still needs a specialist. Prefer Research as the
  // deterministic general-purpose route, then the first registered specialist.
  if (selected.size === 0) {
    const fallback = specialists.has('research') ? 'research' : specialists.keys().next().value;
    if (!fallback) throw new Error('No available specialist agent can plan this objective.');
    selected.add(fallback);
  }

  const orderedSlugs = STAGES.map((stage) => stage.slug).filter((slug) => selected.has(slug));
  // Nonstandard specialists can be assigned by a capability mapping; retain
  // their roster order after the standard roles.
  for (const slug of selected) if (!orderedSlugs.includes(slug)) orderedSlugs.push(slug);

  const tasks: TaskDraft[] = orderedSlugs.map((slug, index) => {
    const agent = specialists.get(slug)!;
    const stage = STAGES.find((candidate) => candidate.slug === slug);
    const label = stage?.label ?? agent.name;
    const expectedOutcome = stage?.expectedOutcome(input.objective.title)
      ?? `${agent.name} completes the assigned capability and reports the result: ${input.objective.title}`;
    return {
      title: `${label}: ${input.objective.title}`,
      description: input.objective.rawCommand,
      agentSlug: slug,
      priority: tasksPriority(index),
      dependsOnDraftIndexes: index > 0 ? [index - 1] : [],
      expectedOutcome,
      requiresToolExecution: Boolean(INTENT_PATTERNS[slug]?.test(objectiveText)
        || (input.context.capabilityPlan?.assignments ?? []).some(
          (assignment) => assignment.providerType === 'specialist' && assignment.providerRef === slug
        )),
    };
  });

  return {
    id: randomUUID(),
    objectiveId: input.objective.id,
    version: 1,
    summary: `Deterministic specialist plan for: ${input.objective.title}`,
    agentSlugs: orderedSlugs,
    tasks,
  };
}

function tasksPriority(index: number): number {
  return Math.max(0, 100 - index);
}

export function validateSpecialistPlan(plan: Plan, input: PlanningInput): Plan {
  if (!plan || plan.objectiveId !== input.objective.id) {
    throw new Error('Planner returned a plan for a different objective.');
  }
  if (typeof plan.id !== 'string' || !plan.id.trim() || !Number.isInteger(plan.version)
    || plan.version < 1 || typeof plan.summary !== 'string' || !plan.summary.trim()) {
    throw new Error('Planner returned invalid plan metadata.');
  }
  if (!Array.isArray(plan.tasks) || plan.tasks.length === 0) {
    throw new Error('Planner returned an empty plan; no task may be reported complete without planned work.');
  }
  if (plan.tasks.length > 100) throw new Error('Planner returned more than the 100-task plan limit.');

  const roster = new Map(input.availableAgents.map((agent) => [agent.slug, agent]));
  const assigned = new Set<string>();
  for (let index = 0; index < plan.tasks.length; index += 1) {
    const draft = plan.tasks[index];
    if (!draft || typeof draft !== 'object') {
      throw new Error(`Planner task ${index} is missing or malformed.`);
    }
    if (typeof draft.title !== 'string' || typeof draft.expectedOutcome !== 'string'
      || !draft.title.trim() || !draft.expectedOutcome.trim() || typeof draft.agentSlug !== 'string') {
      throw new Error(`Planner task ${index} must include an agent, title, and expected outcome.`);
    }
    const agent = roster.get(draft.agentSlug);
    if (!agent || agent.organizationId !== input.objective.organizationId || agent.status === 'offline' || agent.status === 'disabled') {
      throw new Error(`Planner task ${index} assigns an unavailable or unregistered agent: ${draft.agentSlug}.`);
    }
    if (agent.slug === 'commander') {
      throw new Error(`Planner task ${index} must be delegated to a specialist, not the Commander.`);
    }
    if (typeof draft.requiresToolExecution !== 'boolean') {
      throw new Error(`Planner task ${index} must declare whether tool execution is required.`);
    }
    if (draft.priority !== undefined && (!Number.isFinite(draft.priority) || draft.priority < 0)) {
      throw new Error(`Planner task ${index} has an invalid priority.`);
    }

    const dependencies = draft.dependsOnDraftIndexes ?? [];
    if (!Array.isArray(dependencies) || new Set(dependencies).size !== dependencies.length) {
      throw new Error(`Planner task ${index} has invalid or duplicate dependencies.`);
    }
    for (const dependencyIndex of dependencies) {
      if (!Number.isInteger(dependencyIndex) || dependencyIndex < 0 || dependencyIndex >= plan.tasks.length || dependencyIndex === index) {
        throw new Error(`Planner task ${index} has an invalid dependency index.`);
      }
    }
    assigned.add(agent.slug);
  }

  if (!Array.isArray(plan.agentSlugs) || new Set(plan.agentSlugs).size !== plan.agentSlugs.length
    || plan.agentSlugs.length !== assigned.size
    || plan.agentSlugs.some((slug) => typeof slug !== 'string' || !assigned.has(slug))) {
    throw new Error('Plan agentSlugs must exactly match the specialists assigned to tasks.');
  }
  topologicalTaskOrder(plan.tasks);
  return plan;
}

/** Stable Kahn ordering; throws when the declared task graph contains a cycle. */
export function topologicalTaskOrder(tasks: TaskDraft[]): number[] {
  const indegree = tasks.map((task) => (task.dependsOnDraftIndexes ?? []).length);
  const dependents = tasks.map(() => [] as number[]);
  for (let taskIndex = 0; taskIndex < tasks.length; taskIndex += 1) {
    for (const dependencyIndex of tasks[taskIndex].dependsOnDraftIndexes ?? []) {
      if (!Number.isInteger(dependencyIndex) || dependencyIndex < 0 || dependencyIndex >= tasks.length || dependencyIndex === taskIndex) {
        throw new Error(`Planner task ${taskIndex} has an invalid dependency index.`);
      }
      dependents[dependencyIndex].push(taskIndex);
    }
  }
  const ready = indegree.flatMap((degree, index) => degree === 0 ? [index] : []);
  const order: number[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    order.push(current);
    for (const dependent of dependents[current]) {
      indegree[dependent] -= 1;
      if (indegree[dependent] === 0) ready.push(dependent);
    }
  }
  if (order.length !== tasks.length) throw new Error('Planner returned a cyclic task dependency graph.');
  return order;
}
