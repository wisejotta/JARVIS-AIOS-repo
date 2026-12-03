// ============================================================================
// Escalation Store
// ============================================================================
// An Escalation is broader than an Approval: it's "a human needs to look at
// this," not "may this one tool call run?" Escalations always route to the
// super admin (types.ts: SuperAdminGateway), never to a generic approver.
// ============================================================================

import type { Escalation, EscalationSeverity, EscalationStatus, UUID } from '../types';

export interface EscalationStore {
  insert(input: Omit<Escalation, 'id' | 'createdAt' | 'status'>): Promise<Escalation>;
  updateStatus(
    organizationId: UUID,
    id: UUID,
    status: EscalationStatus,
    resolvedBy?: UUID,
    resolutionNote?: string
  ): Promise<Escalation>;
  listOpen(organizationId: UUID): Promise<Escalation[]>;
  get(organizationId: UUID, id: UUID): Promise<Escalation | undefined>;
}

export class InMemoryEscalationStore implements EscalationStore {
  private escalations = new Map<UUID, Escalation>();
  private seq = 0;

  async insert(input: Omit<Escalation, 'id' | 'createdAt' | 'status'>): Promise<Escalation> {
    const escalation: Escalation = {
      ...input,
      id: `escalation-${++this.seq}`,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    this.escalations.set(escalation.id, escalation);
    return escalation;
  }

  async updateStatus(
    organizationId: UUID,
    id: UUID,
    status: EscalationStatus,
    resolvedBy?: UUID,
    resolutionNote?: string
  ): Promise<Escalation> {
    const existing = this.escalations.get(id);
    if (!existing || existing.organizationId !== organizationId) throw new Error(`Escalation not found: ${id}`);
    const updated: Escalation = {
      ...existing,
      status,
      resolvedBy: status === 'resolved' ? resolvedBy ?? existing.resolvedBy : existing.resolvedBy,
      resolvedAt: status === 'resolved' ? new Date().toISOString() : existing.resolvedAt,
      resolutionNote: resolutionNote ?? existing.resolutionNote,
    };
    this.escalations.set(id, updated);
    return updated;
  }

  async listOpen(organizationId: UUID): Promise<Escalation[]> {
    return [...this.escalations.values()]
      .filter((e) => e.organizationId === organizationId && e.status !== 'resolved')
      .sort((a, b) => severityWeight(b.severity) - severityWeight(a.severity));
  }

  async get(organizationId: UUID, id: UUID): Promise<Escalation | undefined> {
    const escalation = this.escalations.get(id);
    return escalation?.organizationId === organizationId ? escalation : undefined;
  }
}

function severityWeight(severity: EscalationSeverity): number {
  return { critical: 3, warning: 2, info: 1 }[severity];
}
