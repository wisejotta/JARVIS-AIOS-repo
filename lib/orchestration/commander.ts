// ============================================================================
// Commander (Orchestrator)
// ============================================================================
// Human objective -> plan -> task graph -> agent delegation -> execution ->
// approval gate -> Controller review -> verification -> memory -> report
// (spec §23, extended with the AI Controller Layer). This module owns the
// workflow; it does not know how any individual agent reasons or which
// model backs it (AgentRuntime's job), nor how the Controller judges quality
// (AIController's job) — it only sequences them and reacts to directives.
// ============================================================================

import type {
  AgentContext,
  AgentDefinition,
  AgentCapabilityProfile,
  AgentRuntime,
  AIController,
  AutonomyLevel,
  CollaborationBus,
  Objective,
  Plan,
  Task,
  TaskStatus,
  UUID,
} from '../types';
import { AuditLogger } from '../audit/logger';
import type { OrgControlSurface } from '../admin/super-admin';
import type { InMemoryToolRegistry } from '../tools/registry';
import type { ApprovalEngine } from '../approvals/engine';
import { classifyTask } from '../economy/task-classifier';
import { tryFastPath } from '../economy/fast-path';
import type { CapabilityRegistry } from '../capabilities/registry';
import { CapabilityMatcher } from '../capabilities/matcher';
import { CapabilityGapDetector } from '../capabilities/gap-detector';
import { classifyCapabilities } from '../capabilities/classifier';
import type { ContextRegistry } from '../context/registry';

export interface TaskStore {
  insertMany(tasks: Task[]): Promise<Task[]>;
  updateStatus(taskId: UUID, status: TaskStatus, patch?: Partial<Task>): Promise<Task>;
  listByObjective(objectiveId: UUID): Promise<Task[]>;
}

export class InMemoryTaskStore implements TaskStore {
  private tasks = new Map<UUID, Task>();

  async insertMany(tasks: Task[]): Promise<Task[]> {
    for (const t of tasks) this.tasks.set(t.id, t);
    return tasks;
  }

  async updateStatus(taskId: UUID, status: TaskStatus, patch: Partial<Task> = {}): Promise<Task> {
    const existing = this.tasks.get(taskId);
    if (!existing) throw new Error(`Task not found: ${taskId}`);
    const updated: Task = { ...existing, ...patch, status, updatedAt: new Date().toISOString() };
    this.tasks.set(taskId, updated);
    return updated;
  }

  async listByObjective(objectiveId: UUID): Promise<Task[]> {
    return [...this.tasks.values()].filter((t) => t.objectiveId === objectiveId);
  }
}

export interface CommanderDeps {
  organizationId: UUID;
  orgAutonomy: AutonomyLevel;
  agents: Map<string, AgentDefinition>; // keyed by slug
  runtimes: Map<string, AgentRuntime>; // keyed by agent slug
  taskStore: TaskStore;
  audit: AuditLogger;
  /** The AI Controller Layer — reviews each agent's work before and after
   * execution. Optional so the Commander still works standalone in tests,
   * but every real deployment should wire one in. */
  controller?: AIController;
  /** Role definitions used for plan-time fit and Controller review. */
  capabilities?: Map<string, AgentCapabilityProfile>;
  /** Inter-agent handoffs / peer-review requests. */
  collaborationBus?: CollaborationBus;
  /** Lets the Commander see super-admin pause/autonomy state before acting. */
  controlSurface?: OrgControlSurface;
  /** Enables the fast path (lib/economy/fast-path.ts) for unambiguous
   * deterministic requests — bypasses planning/Controller entirely when a
   * match is found. Both must be provided for fast-pathing to run; without
   * them the Commander always uses the full pipeline. */
  registry?: InMemoryToolRegistry;
  approvalEngine?: ApprovalEngine;
  /** Enables capability pre-flight (see lib/capabilities) for objectives
   * that declare Objective.requiredCapabilities. Optional and additive —
   * without it (or without `registry`, which the matcher also needs to
   * check live tool availability), the Commander behaves exactly as it did
   * before this existed: no pre-flight, no capabilityPlan in the planner's
   * context. This does not replace or gate the existing agent/tool
   * dispatch path (ApprovalEngine/BudgetTracker/etc. downstream are
   * unchanged) — it only informs planning, and hard-blocks only the
   * unambiguous case where every declared requirement is uncoverable. */
  capabilityRegistry?: CapabilityRegistry;
  /** Enables the Context Engine step of capability pre-flight: resolving
   * each assigned capability's CapabilityDefinition.requiredContext keys
   * (see lib/context). Optional and additive on top of capabilityRegistry
   * — without it, a capability with an available provider is assigned
   * outright and requiredContext is simply not checked, exactly as before
   * this existed. With it, an available provider whose required context
   * can't be resolved becomes a 'missing_context' gap instead of a false
   * "covered." */
  contextRegistry?: ContextRegistry;
}

export type OrchestrationStatus =
  | 'completed'
  | 'partial'
  | 'failed'
  | 'waiting_on_approval'
  | 'waiting_on_controller'
  | 'blocked';

export interface OrchestrationReport {
  objective: Objective;
  plan: Plan;
  tasks: Task[];
  status: OrchestrationStatus;
  summary: string;
}

export class Commander {
  constructor(private deps: CommanderDeps) {}

  /**
   * Runs the full pipeline for a single objective: plan -> materialize task
   * graph -> delegate each task to its agent -> Controller review -> verify
   * -> report. Tasks with unmet dependencies are skipped this pass; a real
   * scheduler would resume them once dependencies complete (task_dependencies).
   */
  async runObjective(objective: Objective): Promise<OrchestrationReport> {
    if (this.deps.controlSurface && (await this.deps.controlSurface.isOrganizationPaused(this.deps.organizationId))) {
      await this.deps.audit.logSystem('objective_blocked_org_paused', {
        status: 'blocked',
        metadata: { objectiveId: objective.id },
      });
      return {
        objective,
        plan: { id: 'none', objectiveId: objective.id, version: 0, summary: 'Not run — organization is paused.', agentSlugs: [], tasks: [] },
        tasks: [],
        status: 'blocked',
        summary: `Objective "${objective.title}" was not run — the organization is currently paused by a super admin.`,
      };
    }

    await this.deps.audit.logSystem('objective_received', {
      metadata: { objectiveId: objective.id, title: objective.title },
    });

    // ---- Deterministic first, intelligent second ---------------------------
    // Classify before any reasoning happens. This never blocks the normal
    // pipeline — it only ever short-circuits it when a genuinely
    // unambiguous deterministic match exists (see fast-path.ts).
    const classification = classifyTask(objective.rawCommand);
    await this.deps.audit.logSystem('task_classified', {
      metadata: {
        objectiveId: objective.id,
        complexity: classification.complexity,
        reasoningLevel: classification.reasoningLevel,
        rationale: classification.rationale,
      },
    });

    // ---- Capability pre-flight (lib/capabilities) ---------------------------
    // Purely additive: only runs when the objective actually declares
    // requiredCapabilities AND both capability deps are wired in. Never
    // replaces or bypasses ApprovalEngine/BudgetTracker/the tool registry
    // downstream — a CapabilityAssignment is only ever a pointer to a real
    // ToolDefinition.slug or AgentDefinition.slug, resolved through the
    // exact same InMemoryToolRegistry the rest of the pipeline uses.
    let capabilityPlanForContext: AgentContext['capabilityPlan'];
    if (this.deps.capabilityRegistry && this.deps.registry) {
      // Two very different sources for "what capabilities does this need,"
      // and they are NOT treated the same:
      //   - explicit: the caller (a UI, an upstream system) ASSERTED these
      //     are required. Trusted enough to hard-block the objective if
      //     none of them are coverable.
      //   - inferred: classifyCapabilities' regex heuristic GUESSED these
      //     from rawCommand. Never trusted enough to block anything — a
      //     misfiring pattern must never be able to silently refuse real
      //     work. Purely informational context for the planner.
      // See lib/capabilities/classifier.ts's header comment for the full
      // reasoning behind this asymmetry.
      const isExplicit = !!objective.requiredCapabilities?.length;
      const requiredIds = isExplicit ? objective.requiredCapabilities! : classifyCapabilities(objective.rawCommand);

      if (requiredIds.length > 0) {
        const matcher = new CapabilityMatcher(this.deps.capabilityRegistry, this.deps.registry);
        const gapDetector = new CapabilityGapDetector(this.deps.capabilityRegistry, matcher, this.deps.contextRegistry);
        const required = requiredIds.map((capabilityId) => ({ capabilityId }));
        const contextParams = this.deps.contextRegistry ? { organizationId: this.deps.organizationId, objective } : undefined;
        const draft = await gapDetector.plan(required, contextParams);

        capabilityPlanForContext = { required, assignments: draft.assignments, gaps: draft.gaps };

        await this.deps.audit.logSystem(isExplicit ? 'capability_plan_created' : 'capability_plan_inferred', {
          metadata: {
            objectiveId: objective.id,
            source: isExplicit ? 'explicit' : 'inferred',
            required: requiredIds,
            assignedCount: draft.assignments.length,
            gapCount: draft.gaps.length,
            gaps: draft.gaps,
          },
        });

        // Hard-block only the unambiguous case (every declared requirement
        // gaps) AND only when the requirement was explicit. Same
        // conservative philosophy as fast-path only ever firing on an
        // unambiguous match — a partial gap is informative context for the
        // planner, not grounds to refuse the whole objective, since the
        // v1 taxonomy is deliberately small (see
        // docs/CAPABILITY_REGISTRY_V1.md) and a capable planner/agent may
        // still have a path the taxonomy doesn't know about yet. An
        // INFERRED total gap never blocks, full stop — it's a guess, not
        // an assertion, and treating it as grounds to refuse work would
        // let a misfiring regex silently break real objectives.
        if (isExplicit && draft.assignments.length === 0) {
          const gapSummary = draft.gaps.map((g) => `${g.capabilityId} (${g.reason}: ${g.detail})`).join('; ');
          await this.deps.audit.logSystem('objective_blocked_no_capability_coverage', {
            status: 'blocked',
            metadata: { objectiveId: objective.id, gaps: draft.gaps },
          });
          return {
            objective,
            plan: { id: 'none', objectiveId: objective.id, version: 0, summary: 'Not run — no declared required capability has an available provider.', agentSlugs: [], tasks: [] },
            tasks: [],
            status: 'blocked',
            summary: `Objective "${objective.title}" was not run — none of its declared required capabilities currently have an available provider: ${gapSummary}`,
          };
        }
      }
    }

    if (
      (classification.complexity === 'trivial' || classification.complexity === 'lookup') &&
      this.deps.registry &&
      this.deps.approvalEngine
    ) {
      const fastPathReport = await tryFastPath({
        objective,
        organizationId: this.deps.organizationId,
        orgAutonomy: this.deps.orgAutonomy,
        registry: this.deps.registry,
        approvalEngine: this.deps.approvalEngine,
        agents: this.deps.agents,
        audit: this.deps.audit,
      });
      if (fastPathReport) return fastPathReport;
      // No match, tool unavailable, or the call needs approval — fall
      // through to the normal pipeline below.
    }

    const plannerAgent = this.deps.agents.get('commander');
    const plannerRuntime = plannerAgent && this.deps.runtimes.get('commander');
    if (!plannerAgent || !plannerRuntime) {
      throw new Error('No "commander" agent/runtime registered — cannot plan.');
    }

    const plan = await plannerRuntime.plan({
      objective,
      context: capabilityPlanForContext ? { capabilityPlan: capabilityPlanForContext } : {},
      availableAgents: [...this.deps.agents.values()],
    });

    await this.deps.audit.logAgent('plan_created', plannerAgent.id, {
      metadata: { objectiveId: objective.id, taskCount: plan.tasks.length },
    });

    const now = new Date().toISOString();
    const materializedTasks: Task[] = plan.tasks.map((draft, i) => ({
      id: `task-${objective.id}-${i}`,
      organizationId: this.deps.organizationId,
      objectiveId: objective.id,
      planId: plan.id,
      agentId: this.deps.agents.get(draft.agentSlug)?.id,
      title: draft.title,
      description: draft.description,
      status: 'pending',
      priority: draft.priority ?? 0,
      progress: 0,
      costUsd: 0,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    }));

    await this.deps.taskStore.insertMany(materializedTasks);

    let anyFailed = false;
    let anyWaitingOnApproval = false;
    let anyWaitingOnController = false;

    for (const task of materializedTasks) {
      const agentSlug = plan.tasks.find((_, i) => `task-${objective.id}-${i}` === task.id)?.agentSlug;
      const agent = agentSlug ? this.deps.agents.get(agentSlug) : undefined;
      const runtime = agentSlug ? this.deps.runtimes.get(agentSlug) : undefined;

      if (!agent || !runtime) {
        await this.deps.taskStore.updateStatus(task.id, 'failed');
        anyFailed = true;
        continue;
      }

      // A paused agent (super admin pause_agent action) never runs, even if
      // its AgentDefinition.status still says 'online' in the static roster.
      const liveStatus = await this.deps.controlSurface?.getAgentStatus(agent.id);
      if (liveStatus === 'disabled' || agent.status === 'disabled') {
        await this.deps.taskStore.updateStatus(task.id, 'cancelled');
        await this.deps.audit.logSystem('task_skipped_agent_paused', {
          taskId: task.id,
          agentId: agent.id,
          status: 'cancelled',
        });
        anyFailed = true;
        continue;
      }

      const profile = this.deps.capabilities?.get(agentSlug!);

      // ---- AI Controller Layer: pre-execution review -----------------------
      if (this.deps.controller) {
        const preDirective = await this.deps.controller.reviewBeforeExecution({
          agent,
          profile,
          task,
          proposedInstruction: task.description ?? task.title,
        });
        await this.deps.audit.logSystem('controller_pre_review', {
          taskId: task.id,
          agentId: agent.id,
          status: preDirective.action,
          metadata: { reason: preDirective.reason },
        });
        if (preDirective.action === 'block') {
          await this.deps.taskStore.updateStatus(task.id, 'cancelled', { output: { blockedReason: preDirective.reason } });
          anyFailed = true;
          continue;
        }
      }

      await this.deps.taskStore.updateStatus(task.id, 'running', {
        startedAt: new Date().toISOString(),
      });

      // Objective-level classification drives every task's budget for now —
      // a per-task classification (re-classifying each task's own
      // instruction) is a reasonable follow-up but not required for the
      // budget/loop-detection machinery to already pay for itself.
      const result = await runtime.execute({ ...task, status: 'running' }, classification.suggestedBudget);

      if (result.status === 'approval_required') {
        anyWaitingOnApproval = true;
        await this.deps.taskStore.updateStatus(task.id, 'approval_required', { output: result.output });
        continue;
      }

      // ---- AI Controller Layer: post-execution review -----------------------
      if (this.deps.controller) {
        const postDirective = await this.deps.controller.reviewAfterExecution({
          agent,
          profile,
          task,
          result,
        });
        await this.deps.audit.logSystem('controller_post_review', {
          taskId: task.id,
          agentId: agent.id,
          status: postDirective.action,
          metadata: { reason: postDirective.reason, guidance: postDirective.guidance },
        });

        if (postDirective.action === 'escalate_to_human') {
          anyWaitingOnController = true;
          await this.deps.taskStore.updateStatus(task.id, 'waiting', { output: result.output });
          continue;
        }
        if (postDirective.action === 'block') {
          anyFailed = true;
          await this.deps.taskStore.updateStatus(task.id, 'cancelled', { output: { blockedReason: postDirective.reason } });
          continue;
        }
        if (postDirective.action === 'request_revision') {
          anyFailed = true;
          await this.deps.taskStore.updateStatus(task.id, 'failed', {
            output: { ...(typeof result.output === 'object' && result.output ? result.output : {}), controllerGuidance: postDirective.guidance },
          });
          continue;
        }
        // 'proceed' or 'redirect' fall through to normal failure handling + verification below.
      }

      if (result.status === 'failed') {
        anyFailed = true;
        await this.deps.taskStore.updateStatus(task.id, 'failed', { output: result.output });
        continue;
      }

      const verification = await runtime.verify(result);
      await this.deps.taskStore.updateStatus(task.id, verification.passed ? 'completed' : 'failed', {
        progress: 100,
        output: result.output,
        completedAt: new Date().toISOString(),
      });
      if (!verification.passed) anyFailed = true;

      // ---- Collaboration: flag owed peer review, don't block on it ---------
      if (verification.passed && profile?.qualityBar.requiresPeerReview?.length && this.deps.collaborationBus) {
        for (const peerSlug of profile.qualityBar.requiresPeerReview) {
          await this.deps.collaborationBus.post({
            organizationId: this.deps.organizationId,
            taskId: task.id,
            fromAgentSlug: agentSlug!,
            toAgentSlug: peerSlug,
            type: 'request_assistance',
            content: `Please sanity-check the result of "${task.title}".`,
          });
        }
      }
    }

    const finalTasks = await this.deps.taskStore.listByObjective(objective.id);

    const status: OrchestrationStatus = anyWaitingOnController
      ? 'waiting_on_controller'
      : anyWaitingOnApproval
        ? 'waiting_on_approval'
        : anyFailed
          ? 'partial'
          : 'completed';

    await this.deps.audit.logSystem('objective_report', {
      status,
      metadata: { objectiveId: objective.id },
    });

    return {
      objective,
      plan,
      tasks: finalTasks,
      status,
      summary: this.buildSummary(objective, finalTasks, status),
    };
  }

  /**
   * Resume a task that was previously halted on approval_required (tool-risk
   * gate) or waiting (Controller escalation), once a human — an approver or
   * the super admin — has resolved the gate.
   */
  async resumeTask(taskId: UUID, agentSlug: string): Promise<Task> {
    const runtime = this.deps.runtimes.get(agentSlug);
    if (!runtime) throw new Error(`No runtime for agent: ${agentSlug}`);
    // A full implementation re-invokes the runtime from the halted step,
    // using the approval's/escalation's resolved outcome to decide whether
    // to proceed, redirect, or mark the task cancelled.
    return this.deps.taskStore.updateStatus(taskId, 'running');
  }

  private buildSummary(objective: Objective, tasks: Task[], status: OrchestrationStatus): string {
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const failed = tasks.filter((t) => t.status === 'failed' || t.status === 'cancelled').length;
    const waitingApproval = tasks.filter((t) => t.status === 'approval_required').length;
    const waitingController = tasks.filter((t) => t.status === 'waiting').length;
    return `Objective "${objective.title}": ${completed}/${tasks.length} tasks completed` +
      (failed ? `, ${failed} failed/cancelled` : '') +
      (waitingApproval ? `, ${waitingApproval} waiting on approval` : '') +
      (waitingController ? `, ${waitingController} waiting on Controller/super admin` : '') +
      ` (${status}).`;
  }
}
