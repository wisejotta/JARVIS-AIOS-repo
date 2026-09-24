// ============================================================================
// Supabase Approval Store
// ============================================================================
// Drop-in replacement for InMemoryApprovalStore (lib/approvals/engine.ts).
// ApprovalEngine's decision logic (requiresApproval) is pure and untouched —
// only persistence changes.
// ============================================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Approval, ApprovalStatus, UUID } from '../types';
import type { ApprovalStore } from '../approvals/engine';
import { approvalFromRow, approvalToInsertRow, type ApprovalRow } from './mappers';

export class SupabaseApprovalStore implements ApprovalStore {
  constructor(private client: SupabaseClient) {}

  async insert(input: Omit<Approval, 'id' | 'createdAt'>): Promise<Approval> {
    const { data, error } = await this.client
      .from('approvals')
      .insert(approvalToInsertRow(input))
      .select()
      .single();
    if (error) throw new Error(`insert(approval) failed: ${error.message}`);
    return approvalFromRow(data as ApprovalRow);
  }

  async updateStatus(id: UUID, status: ApprovalStatus, resolvedBy?: UUID): Promise<Approval> {
    const patch: Record<string, unknown> = { status };
    if (status === 'approved') {
      patch.approved_by = resolvedBy ?? null;
      patch.approved_at = new Date().toISOString();
    }
    const { data, error } = await this.client
      .from('approvals')
      .update(patch)
      .eq('id', id)
      .select()
      .single();
    if (error) throw new Error(`updateStatus(approval ${id}) failed: ${error.message}`);
    return approvalFromRow(data as ApprovalRow);
  }

  async get(id: UUID): Promise<Approval | undefined> {
    const { data, error } = await this.client.from('approvals').select().eq('id', id).maybeSingle();
    if (error) throw new Error(`get(approval ${id}) failed: ${error.message}`);
    return data ? approvalFromRow(data as ApprovalRow) : undefined;
  }

  async listPending(organizationId: UUID): Promise<Approval[]> {
    const { data, error } = await this.client
      .from('approvals')
      .select()
      .eq('organization_id', organizationId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false });
    if (error) throw new Error(`listPending(${organizationId}) failed: ${error.message}`);
    return (data as ApprovalRow[]).map(approvalFromRow);
  }
}
