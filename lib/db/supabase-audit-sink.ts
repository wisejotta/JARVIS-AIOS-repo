// ============================================================================
// Supabase Audit Sink
// ============================================================================
// Drop-in replacement for InMemoryAuditSink (lib/audit/logger.ts). audit_logs
// is append-oriented by design (spec §25) — this class exposes no update or
// delete, matching that contract at the type level, not just by convention.
// ============================================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuditLogEntry, UUID } from '../types';
import type { AuditQueryOptions, AuditSink } from '../audit/logger';
import { auditFromRow, auditToInsertRow, type AuditLogRow } from './mappers';

export class SupabaseAuditSink implements AuditSink {
  constructor(private client: SupabaseClient) {}

  async append(entry: Omit<AuditLogEntry, 'id' | 'createdAt'>): Promise<AuditLogEntry> {
    const { data, error } = await this.client
      .from('audit_logs')
      .insert(auditToInsertRow(entry))
      .select()
      .single();
    if (error) throw new Error(`append(audit_logs) failed: ${error.message}`);
    return auditFromRow(data as AuditLogRow);
  }

  async list(organizationId: UUID, opts: AuditQueryOptions = {}): Promise<AuditLogEntry[]> {
    let query = this.client
      .from('audit_logs')
      .select()
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false });

    if (opts.agentId) query = query.eq('agent_id', opts.agentId);
    if (opts.taskId) query = query.eq('task_id', opts.taskId);
    if (opts.toolSlug) query = query.eq('tool_slug', opts.toolSlug);
    if (opts.risk) query = query.eq('risk', opts.risk);
    if (opts.since) query = query.gte('created_at', opts.since);
    if (opts.limit) query = query.limit(opts.limit);

    const { data, error } = await query;
    if (error) throw new Error(`list(audit_logs) failed: ${error.message}`);
    return ((data ?? []) as AuditLogRow[]).map(auditFromRow);
  }
}
