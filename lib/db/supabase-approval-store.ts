// ============================================================================
// Supabase Approval Store
// ============================================================================
// Drop-in replacement for InMemoryApprovalStore (lib/approvals/engine.ts).
// ApprovalEngine's decision logic (requiresApproval) is pure and untouched —
// only persistence changes.
// ============================================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Approval, ApprovalExecutionStatus, ApprovalStatus, UUID } from '../types';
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

  async updateStatus(organizationId: UUID, id: UUID, status: ApprovalStatus, resolvedBy?: UUID): Promise<Approval> {
    const patch: Record<string, unknown> = { status };
    if (['approved', 'rejected', 'expired', 'cancelled'].includes(status)) {
      patch.resolved_at = new Date().toISOString();
      patch.resolved_by = status === 'approved' || status === 'rejected' ? resolvedBy ?? null : null;
    } else {
      patch.resolved_at = null;
      patch.resolved_by = null;
    }
    if (status === 'approved') {
      patch.approved_by = resolvedBy ?? null;
      patch.approved_at = patch.resolved_at;
    } else {
      patch.approved_by = null;
      patch.approved_at = null;
    }
    const { data, error } = await this.client
      .from('approvals')
      .update(patch)
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) throw new Error(`updateStatus(approval ${id}) failed: ${error.message}`);
    return approvalFromRow(data as ApprovalRow);
  }

  async get(organizationId: UUID, id: UUID): Promise<Approval | undefined> {
    const { data, error } = await this.client.from('approvals').select().eq('organization_id', organizationId).eq('id', id).maybeSingle();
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
    return ((data ?? []) as ApprovalRow[]).map(approvalFromRow);
  }

  async claimExecution(organizationId: UUID, id: UUID): Promise<Approval | undefined> {
    const { data, error } = await this.client.rpc('claim_approval_execution', {
      p_organization_id: organizationId,
      p_approval_id: id,
    });
    if (error) throw new Error(`claimExecution(approval ${id}) failed: ${error.message}`);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? approvalFromRow(row as ApprovalRow) : undefined;
  }

  async finishExecution(
    organizationId: UUID,
    id: UUID,
    status: Extract<ApprovalExecutionStatus, 'completed' | 'failed'>,
    result?: unknown
  ): Promise<Approval> {
    const { data, error } = await this.client.rpc('finish_approval_execution', {
      p_organization_id: organizationId,
      p_approval_id: id,
      p_execution_status: status,
      p_result: result ?? null,
    });
    if (error) throw new Error(`finishExecution(approval ${id}) failed: ${error.message}`);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error(`Approval execution claim not found: ${id}`);
    return approvalFromRow(row as ApprovalRow);
  }
}
