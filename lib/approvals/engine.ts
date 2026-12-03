// ============================================================================
// Approval Engine
// ============================================================================
// Implements the risk model (spec §5) and human approval model (spec §6).
// JARVIS must never silently perform consequential actions — this module
// is the single gate every tool call with non-trivial risk passes through.
// ============================================================================

import type {
  Approval,
  ApprovalExecutionStatus,
  ApprovalPolicy,
  ApprovalStatus,
  AutonomyLevel,
  ExecutionCheckpoint,
  RiskLevel,
  UUID,
} from '../types';

const RISK_ORDER: RiskLevel[] = ['read', 'low', 'medium', 'high', 'critical'];

function riskIndex(risk: RiskLevel): number {
  return RISK_ORDER.indexOf(risk);
}

/** Autonomy levels gate how much risk can be auto-approved, independent of
 * the agent's own policy — the org-wide dial always wins when it's stricter. */
const AUTONOMY_CEILING: Record<AutonomyLevel, RiskLevel> = {
  manual: 'read',       // everything above READ requires approval
  assisted: 'low',      // routine low-risk tasks automatic
  supervised: 'medium', // most routine tasks automatic; risky actions gated
  autonomous: 'high',   // only CRITICAL always gated (see hard floor below)
};

/** CRITICAL actions always require approval, no matter the autonomy level.
 * This is a hard safety floor, not a configurable policy. */
const HARD_APPROVAL_FLOOR: RiskLevel = 'critical';

export interface ApprovalStore {
  insert(approval: Omit<Approval, 'id' | 'createdAt'>): Promise<Approval>;
  updateStatus(
    organizationId: UUID,
    id: UUID,
    status: ApprovalStatus,
    resolvedBy?: UUID
  ): Promise<Approval>;
  get(organizationId: UUID, id: UUID): Promise<Approval | undefined>;
  listPending(organizationId: UUID): Promise<Approval[]>;
  claimExecution(organizationId: UUID, id: UUID): Promise<Approval | undefined>;
  finishExecution(
    organizationId: UUID,
    id: UUID,
    status: Extract<ApprovalExecutionStatus, 'completed' | 'failed'>,
    result?: unknown
  ): Promise<Approval>;
}

export class InMemoryApprovalStore implements ApprovalStore {
  private approvals = new Map<UUID, Approval>();
  private seq = 0;

  async insert(input: Omit<Approval, 'id' | 'createdAt'>): Promise<Approval> {
    const approval: Approval = {
      ...input,
      id: `approval-${++this.seq}`,
      createdAt: new Date().toISOString(),
      executionCheckpoint: input.executionCheckpoint
        ? { ...input.executionCheckpoint, approvalId: `approval-${this.seq}`, executionStatus: 'awaiting_approval' }
        : undefined,
    };
    this.approvals.set(approval.id, approval);
    return approval;
  }

  async updateStatus(organizationId: UUID, id: UUID, status: ApprovalStatus, resolvedBy?: UUID): Promise<Approval> {
    const existing = this.approvals.get(id);
    if (!existing || existing.organizationId !== organizationId) throw new Error(`Approval not found: ${id}`);
    const resolvedAt = ['approved', 'rejected', 'expired', 'cancelled'].includes(status)
      ? new Date().toISOString()
      : undefined;
    const updated: Approval = {
      ...existing,
      status,
      approvedBy: status === 'approved' ? resolvedBy : undefined,
      approvedAt: status === 'approved' ? resolvedAt : undefined,
      resolvedBy: status === 'approved' || status === 'rejected' ? resolvedBy : undefined,
      resolvedAt,
      executionCheckpoint: existing.executionCheckpoint
        ? {
            ...existing.executionCheckpoint,
            executionStatus: status === 'approved' ? 'approved'
              : status === 'rejected' ? 'rejected'
                : status === 'cancelled' ? 'rejected'
                : status === 'expired' ? 'expired'
                  : existing.executionCheckpoint.executionStatus,
          }
        : undefined,
    };
    this.approvals.set(id, updated);
    return updated;
  }

  async get(organizationId: UUID, id: UUID): Promise<Approval | undefined> {
    const approval = this.approvals.get(id);
    return approval?.organizationId === organizationId ? approval : undefined;
  }

  async listPending(organizationId: UUID): Promise<Approval[]> {
    return [...this.approvals.values()].filter(
      (a) => a.organizationId === organizationId && a.status === 'pending'
    );
  }

  async claimExecution(organizationId: UUID, id: UUID): Promise<Approval | undefined> {
    const existing = this.approvals.get(id);
    if (!existing || existing.organizationId !== organizationId || existing.status !== 'approved'
      || existing.executionCheckpoint?.executionStatus !== 'approved') return undefined;
    const claimed: Approval = {
      ...existing,
      executionCheckpoint: { ...existing.executionCheckpoint, executionStatus: 'executing' },
    };
    this.approvals.set(id, claimed);
    return claimed;
  }

  async finishExecution(
    organizationId: UUID,
    id: UUID,
    status: Extract<ApprovalExecutionStatus, 'completed' | 'failed'>,
    result?: unknown
  ): Promise<Approval> {
    const existing = this.approvals.get(id);
    if (!existing || existing.organizationId !== organizationId || existing.executionCheckpoint?.executionStatus !== 'executing') {
      throw new Error(`Approval execution claim not found: ${id}`);
    }
    const finished: Approval = {
      ...existing,
      executionCheckpoint: {
        ...existing.executionCheckpoint,
        executionStatus: status,
        runtimeState: { ...(existing.executionCheckpoint.runtimeState ?? {}), result },
      },
    };
    this.approvals.set(id, finished);
    return finished;
  }
}

export class ApprovalEngine {
  constructor(private store: ApprovalStore) {}

  /** Pure decision function — no side effects, easy to unit test. */
  requiresApproval(params: {
    risk: RiskLevel;
    agentPolicy: ApprovalPolicy;
    orgAutonomy: AutonomyLevel;
  }): boolean {
    const { risk, agentPolicy, orgAutonomy } = params;

    if (risk === HARD_APPROVAL_FLOOR) return true;
    if (agentPolicy.alwaysRequireApprovalFor.includes(risk)) return true;

    const orgCeiling = AUTONOMY_CEILING[orgAutonomy];
    const agentCeiling = agentPolicy.autoApproveUpTo;

    // The stricter of the two ceilings governs.
    const effectiveCeiling =
      riskIndex(orgCeiling) < riskIndex(agentCeiling) ? orgCeiling : agentCeiling;

    return riskIndex(risk) > riskIndex(effectiveCeiling);
  }

  async createApproval(
    input: Omit<Approval, 'id' | 'status' | 'createdAt'>
  ): Promise<Approval> {
    return this.store.insert({ ...input, status: 'pending' });
  }

  async resolve(
    organizationId: UUID,
    approvalId: UUID,
    decision: 'approved' | 'rejected',
    resolvedBy: UUID
  ): Promise<Approval> {
    const approval = await this.store.get(organizationId, approvalId);
    if (!approval) throw new Error(`Approval not found: ${approvalId}`);
    if (approval.status !== 'pending') {
      throw new Error(`Approval ${approvalId} is not pending (status: ${approval.status})`);
    }
    return this.store.updateStatus(organizationId, approvalId, decision, resolvedBy);
  }

  /**
   * Bypasses the "must be pending" rule that `resolve` enforces — reserved
   * for the Super Admin Gateway (lib/admin/super-admin.ts). This is the one
   * legitimate path to flip a decision an ordinary approver already made;
   * everything else should go through `resolve`.
   */
  async forceResolve(
    organizationId: UUID,
    approvalId: UUID,
    decision: 'approved' | 'rejected',
    resolvedBy: UUID
  ): Promise<Approval> {
    const approval = await this.store.get(organizationId, approvalId);
    if (!approval) throw new Error(`Approval not found: ${approvalId}`);
    if (approval.executionCheckpoint && ['executing', 'completed', 'failed', 'rejected', 'expired'].includes(approval.executionCheckpoint.executionStatus)) {
      throw new Error(`Approval ${approvalId} checkpoint is ${approval.executionCheckpoint.executionStatus}; it cannot be reopened or replayed.`);
    }
    return this.store.updateStatus(organizationId, approvalId, decision, resolvedBy);
  }

  async expireStale(organizationId: UUID): Promise<Approval[]> {
    const pending = await this.store.listPending(organizationId);
    const now = Date.now();
    const expired: Approval[] = [];
    for (const approval of pending) {
      if (approval.expiresAt && new Date(approval.expiresAt).getTime() < now) {
        expired.push(await this.store.updateStatus(organizationId, approval.id, 'expired'));
      }
    }
    return expired;
  }

  async listPending(organizationId: UUID): Promise<Approval[]> {
    return this.store.listPending(organizationId);
  }

  async get(organizationId: UUID, approvalId: UUID): Promise<Approval | undefined> {
    return this.store.get(organizationId, approvalId);
  }

  async claimExecution(organizationId: UUID, approvalId: UUID): Promise<Approval | undefined> {
    return this.store.claimExecution(organizationId, approvalId);
  }

  async finishExecution(
    organizationId: UUID,
    approvalId: UUID,
    status: Extract<ApprovalExecutionStatus, 'completed' | 'failed'>,
    result?: unknown
  ): Promise<Approval> {
    return this.store.finishExecution(organizationId, approvalId, status, result);
  }
}
