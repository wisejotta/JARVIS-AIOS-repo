// ============================================================================
// Super Admin Gateway
// ============================================================================
// A super admin is not just an org `owner` (schema.sql org_role) — it's a
// narrow, explicit authority that can force-resolve approvals and
// escalations, override a Controller directive, pause an individual agent
// or the whole organization, and move the org's autonomy dial in real time.
// Every action here is logged to the audit trail AND to a dedicated
// super_admin_actions history, because this is the layer with no gate above
// it — the audit trail is the only check on it.
//
// Membership (who counts as a super admin) is intentionally kept outside
// this class: callers provide a predicate backed by verified profile data.
// ============================================================================

import type {
  AgentDefinition,
  AutonomyLevel,
  SuperAdminAction,
  SuperAdminActionType,
  SuperAdminGateway,
  UUID,
} from '../types';
import type { ApprovalEngine } from '../approvals/engine';
import type { EscalationStore } from '../controller/escalation-store';
import type { AuditLogger } from '../audit/logger';

export interface SuperAdminActionStore {
  insert(action: Omit<SuperAdminAction, 'id' | 'createdAt'>): Promise<SuperAdminAction>;
  list(organizationId: UUID): Promise<SuperAdminAction[]>;
}

export class InMemorySuperAdminActionStore implements SuperAdminActionStore {
  private actions: SuperAdminAction[] = [];
  private seq = 0;

  async insert(action: Omit<SuperAdminAction, 'id' | 'createdAt'>): Promise<SuperAdminAction> {
    const record: SuperAdminAction = {
      ...action,
      id: `superadmin-${++this.seq}`,
      createdAt: new Date().toISOString(),
    };
    this.actions.push(record);
    return record;
  }

  async list(organizationId: UUID): Promise<SuperAdminAction[]> {
    return this.actions
      .filter((a) => a.organizationId === organizationId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }
}

/** Minimal mutable org/agent state a super admin can flip — pause/resume and
 * autonomy level. Kept as its own small interface so a real deployment can
 * back it with the `agents.status` / `organizations.autonomy_level` columns
 * in schema.sql instead of the in-memory maps used here. */
export interface OrgControlSurface {
  setAgentStatus(agentId: UUID, status: AgentDefinition['status']): Promise<void>;
  getAgentStatus(agentId: UUID): Promise<AgentDefinition['status'] | undefined>;
  setOrganizationAutonomy(organizationId: UUID, level: AutonomyLevel): Promise<void>;
  getOrganizationAutonomy(organizationId: UUID): Promise<AutonomyLevel | undefined>;
  isOrganizationPaused(organizationId: UUID): Promise<boolean>;
  setOrganizationPaused(organizationId: UUID, paused: boolean): Promise<void>;
}

export class InMemoryOrgControlSurface implements OrgControlSurface {
  private agentStatus = new Map<UUID, AgentDefinition['status']>();
  private autonomy = new Map<UUID, AutonomyLevel>();
  private paused = new Set<UUID>();

  async setAgentStatus(agentId: UUID, status: AgentDefinition['status']): Promise<void> {
    this.agentStatus.set(agentId, status);
  }

  async getAgentStatus(agentId: UUID): Promise<AgentDefinition['status'] | undefined> {
    return this.agentStatus.get(agentId);
  }

  async setOrganizationAutonomy(organizationId: UUID, level: AutonomyLevel): Promise<void> {
    this.autonomy.set(organizationId, level);
  }

  async getOrganizationAutonomy(organizationId: UUID): Promise<AutonomyLevel | undefined> {
    return this.autonomy.get(organizationId);
  }

  async isOrganizationPaused(organizationId: UUID): Promise<boolean> {
    return this.paused.has(organizationId);
  }

  async setOrganizationPaused(organizationId: UUID, paused: boolean): Promise<void> {
    if (paused) this.paused.add(organizationId);
    else this.paused.delete(organizationId);
  }
}

export interface SuperAdminGatewayDeps {
  isSuperAdmin: (userId: UUID) => Promise<boolean>;
  validateTarget: (organizationId: UUID, targetType: SuperAdminAction['targetType'], targetId?: UUID) => Promise<boolean>;
  approvalEngine: ApprovalEngine;
  escalations: EscalationStore;
  controlSurface: OrgControlSurface;
  actionStore: SuperAdminActionStore;
  audit: AuditLogger;
}

export class DefaultSuperAdminGateway implements SuperAdminGateway {
  constructor(private deps: SuperAdminGatewayDeps) {}

  async isSuperAdmin(userId: UUID): Promise<boolean> {
    return this.deps.isSuperAdmin(userId);
  }

  async act(action: Omit<SuperAdminAction, 'id' | 'createdAt'>): Promise<SuperAdminAction> {
    if (!(await this.isSuperAdmin(action.actorId))) {
      throw new Error(`User ${action.actorId} is not authorized to perform super admin actions.`);
    }

    const expectedTargets: Record<SuperAdminActionType, SuperAdminAction['targetType'][]> = {
      force_approve: ['approval'], force_reject: ['approval'], resolve_escalation: ['escalation'],
      pause_agent: ['agent'], resume_agent: ['agent'], pause_organization: ['organization'],
      resume_organization: ['organization'], set_autonomy_level: ['organization'],
      issue_directive: ['task', 'controller'], override_controller_directive: ['task', 'controller'],
    };
    if (!expectedTargets[action.type].includes(action.targetType)) throw new Error('Target type does not match the requested action.');
    if (action.targetType === 'organization' && action.targetId && action.targetId !== action.organizationId) {
      throw new Error('Organization target does not match the authenticated organization.');
    }
    if (!(await this.deps.validateTarget(action.organizationId, action.targetType, action.targetId))) {
      throw new Error('Target was not found in the authenticated organization.');
    }
    if (!action.reason?.trim()) throw new Error('A non-empty reason is required for super admin actions.');
    if (action.type === 'set_autonomy_level' && !['manual', 'assisted', 'supervised', 'autonomous'].includes(String(action.payload))) {
      throw new Error('set_autonomy_level requires a valid autonomy level.');
    }

    await this.dispatch(action.type, action);

    const record = await this.deps.actionStore.insert(action);

    await this.deps.audit.logHuman(`super_admin:${action.type}`, action.actorId, {
      metadata: { targetType: action.targetType, targetId: action.targetId, reason: action.reason },
    });

    return record;
  }

  async history(organizationId: UUID): Promise<SuperAdminAction[]> {
    return this.deps.actionStore.list(organizationId);
  }

  private async dispatch(type: SuperAdminActionType, action: Omit<SuperAdminAction, 'id' | 'createdAt'>) {
    switch (type) {
      case 'force_approve':
        if (!action.targetId) throw new Error('force_approve requires targetId (approval id).');
        await this.forceResolveApproval(action.organizationId, action.targetId, 'approved', action.actorId);
        return;

      case 'force_reject':
        if (!action.targetId) throw new Error('force_reject requires targetId (approval id).');
        await this.forceResolveApproval(action.organizationId, action.targetId, 'rejected', action.actorId);
        return;

      case 'resolve_escalation':
        if (!action.targetId) throw new Error('resolve_escalation requires targetId (escalation id).');
        await this.deps.escalations.updateStatus(
          action.organizationId,
          action.targetId,
          'resolved',
          action.actorId,
          typeof action.payload === 'string' ? action.payload : action.reason
        );
        return;

      case 'pause_agent':
        if (!action.targetId) throw new Error('pause_agent requires targetId (agent id).');
        await this.deps.controlSurface.setAgentStatus(action.targetId, 'disabled');
        return;

      case 'resume_agent':
        if (!action.targetId) throw new Error('resume_agent requires targetId (agent id).');
        await this.deps.controlSurface.setAgentStatus(action.targetId, 'online');
        return;

      case 'pause_organization':
        await this.deps.controlSurface.setOrganizationPaused(action.organizationId, true);
        return;

      case 'resume_organization':
        await this.deps.controlSurface.setOrganizationPaused(action.organizationId, false);
        return;

      case 'set_autonomy_level': {
        const level = action.payload as AutonomyLevel;
        await this.deps.controlSurface.setOrganizationAutonomy(action.organizationId, level);
        return;
      }

      case 'override_controller_directive':
      case 'issue_directive':
        // No state mutation of its own — these are recorded for audit and
        // read by the Commander/Controller as an out-of-band instruction on
        // the next pass. See commander.ts for how an issued directive is
        // consulted before dispatching a task.
        return;

      default: {
        const exhaustiveCheck: never = type;
        throw new Error(`Unhandled super admin action type: ${exhaustiveCheck}`);
      }
    }
  }

  private async forceResolveApproval(
    organizationId: UUID,
    approvalId: UUID,
    decision: 'approved' | 'rejected',
    actorId: UUID
  ): Promise<void> {
    // A normal ApprovalEngine.resolve() only accepts a still-pending
    // approval. forceResolve bypasses that — including flipping a decision
    // an ordinary approver already made — which is exactly the "authority
    // above the Controller" property this gateway exists for.
    await this.deps.approvalEngine.forceResolve(organizationId, approvalId, decision, actorId);
  }
}
