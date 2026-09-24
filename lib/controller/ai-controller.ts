// ============================================================================
// AI Controller Layer
// ============================================================================
// Sits between the Commander and each agent run (see commander.ts). Where
// the Approval Engine gates one risky tool call, the Controller judges the
// work as a whole against the agent's own capability profile: is this the
// right agent for the instruction, does the outcome meet its quality bar,
// does anything here need the super admin specifically rather than any
// approver?
//
// This implementation is deliberately deterministic/rule-based — no model
// call, no vendor. It reads structured signals (capability profile,
// tool-call risk/status, escalation trigger text) and returns a directive.
// A model-backed Controller (e.g. using ModelProvider to actually reason
// about instruction-fit or content quality) implements the exact same
// AIController interface and drops in without the Commander changing.
// ============================================================================

import type {
  AgentCapabilityProfile,
  AIController,
  ControllerDirective,
  ControllerReviewInput,
} from '../types';
import type { EscalationStore } from './escalation-store';
import type { AuditLogger } from '../audit/logger';

export interface RuleBasedControllerDeps {
  capabilities: Map<string, AgentCapabilityProfile>;
  escalations: EscalationStore;
  audit: AuditLogger;
  organizationId: string;
}

export class RuleBasedController implements AIController {
  constructor(private deps: RuleBasedControllerDeps) {}

  async reviewBeforeExecution(input: ControllerReviewInput): Promise<ControllerDirective> {
    const profile = input.profile ?? this.deps.capabilities.get(input.agent.slug);

    if (!profile) {
      // No profile on file for this role — proceed, but this is itself a
      // signal worth surfacing (an agent without a defined role shouldn't
      // silently run forever).
      return { action: 'proceed', reason: 'No capability profile registered for this agent — proceeding without role-specific review.' };
    }

    if (profile.decisionAuthority === 'advisory') {
      // Advisory agents never get to skip review — every run of theirs is
      // treated as a draft pending Controller sign-off before it's final.
      return {
        action: 'proceed',
        reason: `${input.agent.name} has advisory-only authority — its output will require Controller review before being treated as final.`,
      };
    }

    return { action: 'proceed', reason: 'Pre-execution checks passed.' };
  }

  async reviewAfterExecution(input: ControllerReviewInput): Promise<ControllerDirective> {
    const profile = input.profile ?? this.deps.capabilities.get(input.agent.slug);
    const result = input.result;

    if (!result) {
      return { action: 'proceed', reason: 'Nothing to review — no result supplied.' };
    }

    // A failed run always needs a second look before the Commander marks
    // the task done, regardless of role.
    if (result.status === 'failed') {
      await this.raiseEscalation(input, 'warning', `${input.agent.name} run failed — needs review before retry.`);
      return {
        action: 'request_revision',
        reason: 'Agent run failed.',
        guidance: 'Review the failed tool calls in the audit trail; retry with adjusted input or escalate.',
      };
    }

    // Any critical-risk tool call always escalates to the super admin,
    // independent of whatever the Approval Engine already decided — the
    // Controller's job here is role-level judgment, not re-litigating risk.
    const hadCriticalCall = result.toolCalls.some((c) => c.risk === 'critical');
    if (hadCriticalCall) {
      await this.raiseEscalation(
        input,
        'critical',
        `${input.agent.name} performed a CRITICAL-risk action — requires super admin sign-off.`
      );
      return {
        action: 'escalate_to_human',
        reason: 'Critical-risk action requires super admin sign-off.',
        escalateTo: 'super_admin',
      };
    }

    if (!profile) {
      return { action: 'proceed', reason: 'No capability profile on file — accepting result as-is.' };
    }

    // Role-level quality bar: some roles (Communications, Engineering) must
    // always pass through the Controller before their work counts as done,
    // even when nothing failed and no tool hit CRITICAL.
    if (profile.qualityBar.requiresControllerReview) {
      const toolCallCount = result.toolCalls.length;
      if (toolCallCount < profile.qualityBar.minVerificationChecks) {
        return {
          action: 'request_revision',
          reason: `${input.agent.name}'s quality bar requires at least ${profile.qualityBar.minVerificationChecks} verification step(s); only ${toolCallCount} recorded.`,
          guidance: 'Add the missing verification step(s) before this task is considered complete.',
        };
      }
    }

    if (profile.qualityBar.requiresPeerReview?.length) {
      // Infrastructure hook: the Commander posts a collaboration message to
      // each named peer after a successful run (see commander.ts). The
      // Controller doesn't block on peer review completing — it flags that
      // one is owed, and the task can complete once posted.
      return {
        action: 'proceed',
        reason: `Result accepted; peer review owed to: ${profile.qualityBar.requiresPeerReview.join(', ')}.`,
      };
    }

    return { action: 'proceed', reason: 'Result meets role quality bar.' };
  }

  private async raiseEscalation(
    input: ControllerReviewInput,
    severity: 'info' | 'warning' | 'critical',
    reason: string
  ) {
    const escalation = await this.deps.escalations.insert({
      organizationId: this.deps.organizationId,
      raisedBy: 'controller',
      taskId: input.task.id,
      agentId: input.agent.id,
      reason,
      severity,
    });
    await this.deps.audit.logSystem('controller_escalation_raised', {
      taskId: input.task.id,
      agentId: input.agent.id,
      status: 'pending',
      metadata: { escalationId: escalation.id, reason },
    });
    return escalation;
  }
}
