// ============================================================================
// Collaboration Bus
// ============================================================================
// Lightweight message passing between agents that doesn't need to go through
// the Commander's task graph — a handoff, a peer-review request, a shared
// finding, or an objection. 'controller' and 'broadcast' are reserved
// toAgentSlug values: the former routes into the Controller's own inbox,
// the latter is open for any agent to pick up.
// ============================================================================

import type { CollaborationBus, CollaborationMessage, UUID } from '../types';

export class InMemoryCollaborationBus implements CollaborationBus {
  private messages = new Map<UUID, CollaborationMessage>();
  private seq = 0;

  async post(
    message: Omit<CollaborationMessage, 'id' | 'createdAt' | 'status'>
  ): Promise<CollaborationMessage> {
    const record: CollaborationMessage = {
      ...message,
      id: `collab-${++this.seq}`,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    this.messages.set(record.id, record);
    return record;
  }

  async inbox(agentSlug: string, organizationId: UUID): Promise<CollaborationMessage[]> {
    return [...this.messages.values()]
      .filter(
        (m) =>
          m.organizationId === organizationId &&
          m.status !== 'resolved' &&
          (m.toAgentSlug === agentSlug || m.toAgentSlug === 'broadcast')
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async acknowledge(messageId: UUID): Promise<CollaborationMessage> {
    return this.updateStatus(messageId, 'acknowledged');
  }

  async resolve(messageId: UUID, resolutionNote?: string): Promise<CollaborationMessage> {
    return this.updateStatus(messageId, 'resolved', resolutionNote);
  }

  private updateStatus(
    messageId: UUID,
    status: CollaborationMessage['status'],
    resolutionNote?: string
  ): CollaborationMessage {
    const existing = this.messages.get(messageId);
    if (!existing) throw new Error(`Collaboration message not found: ${messageId}`);
    const updated: CollaborationMessage = {
      ...existing,
      status,
      resolutionNote: resolutionNote ?? existing.resolutionNote,
      resolvedAt: status === 'resolved' ? new Date().toISOString() : existing.resolvedAt,
    };
    this.messages.set(messageId, updated);
    return updated;
  }
}
