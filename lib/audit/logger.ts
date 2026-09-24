// ============================================================================
// Audit Logger
// ============================================================================
// Every meaningful system event must be logged (spec §25). Append-only by
// contract: this module exposes no update/delete. The UI's Activity Center
// and Approval Center both read from this trail, not from ad hoc state.
// ============================================================================

import type { AuditLogEntry, RiskLevel, UUID } from '../types';

export interface AuditSink {
  append(entry: Omit<AuditLogEntry, 'id' | 'createdAt'>): Promise<AuditLogEntry>;
  list(organizationId: UUID, opts?: AuditQueryOptions): Promise<AuditLogEntry[]>;
}

export interface AuditQueryOptions {
  agentId?: UUID;
  taskId?: UUID;
  toolSlug?: string;
  risk?: RiskLevel;
  since?: string;
  limit?: number;
}

export class InMemoryAuditSink implements AuditSink {
  private entries: AuditLogEntry[] = [];
  private seq = 0;

  async append(input: Omit<AuditLogEntry, 'id' | 'createdAt'>): Promise<AuditLogEntry> {
    const entry: AuditLogEntry = {
      ...input,
      id: `audit-${++this.seq}`,
      createdAt: new Date().toISOString(),
    };
    this.entries.push(entry);
    return entry;
  }

  async list(organizationId: UUID, opts: AuditQueryOptions = {}): Promise<AuditLogEntry[]> {
    let results = this.entries.filter((e) => e.organizationId === organizationId);
    if (opts.agentId) results = results.filter((e) => e.agentId === opts.agentId);
    if (opts.taskId) results = results.filter((e) => e.taskId === opts.taskId);
    if (opts.toolSlug) results = results.filter((e) => e.toolSlug === opts.toolSlug);
    if (opts.risk) results = results.filter((e) => e.risk === opts.risk);
    if (opts.since) results = results.filter((e) => e.createdAt >= opts.since!);
    results = results.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return opts.limit ? results.slice(0, opts.limit) : results;
  }
}

/** Thin convenience wrapper so callers don't repeat actorType/actor plumbing. */
export class AuditLogger {
  constructor(private sink: AuditSink, private organizationId: UUID) {}

  async logHuman(action: string, actor: UUID, detail: Partial<AuditLogEntry> = {}) {
    return this.sink.append({
      organizationId: this.organizationId,
      actor,
      actorType: 'human',
      action,
      status: 'completed',
      ...detail,
    });
  }

  async logAgent(action: string, agentId: UUID, detail: Partial<AuditLogEntry> = {}) {
    return this.sink.append({
      organizationId: this.organizationId,
      actor: agentId,
      actorType: 'agent',
      agentId,
      action,
      status: 'completed',
      ...detail,
    });
  }

  async logSystem(action: string, detail: Partial<AuditLogEntry> = {}) {
    return this.sink.append({
      organizationId: this.organizationId,
      actor: 'system',
      actorType: 'system',
      action,
      status: 'completed',
      ...detail,
    });
  }

  async recent(opts?: AuditQueryOptions) {
    return this.sink.list(this.organizationId, opts);
  }
}
