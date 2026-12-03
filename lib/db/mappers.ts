// ============================================================================
// Row Mappers
// ============================================================================
// schema.sql uses snake_case (Postgres convention); types.ts uses camelCase
// (TS convention). These mappers are the only place that translation logic
// lives — stores below call these instead of touching raw rows inline, so
// a schema column rename only needs a change here.
// ============================================================================

import type { Approval, AuditLogEntry, ExecutionCheckpoint, Task } from '../types';

// ----------------------------------------------------------------------------
// tasks
// ----------------------------------------------------------------------------

export interface TaskRow {
  id: string;
  organization_id: string;
  objective_id: string | null;
  plan_id: string | null;
  parent_task_id: string | null;
  agent_id: string | null;
  expected_outcome: string | null;
  requires_tool_execution: boolean;
  title: string;
  description: string | null;
  status: Task['status'];
  priority: number;
  progress: string | number; // numeric(5,2) comes back as string from pg
  cost_usd: string | number;
  started_at: string | null;
  completed_at: string | null;
  output: unknown;
  created_at: string;
  updated_at: string;
}

export function taskFromRow(row: TaskRow, dependsOn: string[] = []): Task {
  return {
    id: row.id,
    organizationId: row.organization_id,
    objectiveId: row.objective_id ?? undefined,
    planId: row.plan_id ?? undefined,
    parentTaskId: row.parent_task_id ?? undefined,
    agentId: row.agent_id ?? undefined,
    expectedOutcome: row.expected_outcome ?? undefined,
    requiresToolExecution: row.requires_tool_execution,
    title: row.title,
    description: row.description ?? undefined,
    status: row.status,
    priority: row.priority,
    progress: Number(row.progress),
    costUsd: Number(row.cost_usd),
    dependsOn,
    startedAt: row.started_at ?? undefined,
    completedAt: row.completed_at ?? undefined,
    output: row.output ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function taskToRow(task: Task): Omit<TaskRow, 'created_at' | 'updated_at'> {
  return {
    id: task.id,
    organization_id: task.organizationId,
    objective_id: task.objectiveId ?? null,
    plan_id: task.planId ?? null,
    parent_task_id: task.parentTaskId ?? null,
    agent_id: task.agentId ?? null,
    expected_outcome: task.expectedOutcome ?? null,
    requires_tool_execution: task.requiresToolExecution ?? false,
    title: task.title,
    description: task.description ?? null,
    status: task.status,
    priority: task.priority,
    progress: task.progress,
    cost_usd: task.costUsd,
    started_at: task.startedAt ?? null,
    completed_at: task.completedAt ?? null,
    output: task.output ?? null,
  };
}

// ----------------------------------------------------------------------------
// approvals
// ----------------------------------------------------------------------------

export interface ApprovalRow {
  id: string;
  organization_id: string;
  action: string;
  agent_id: string;
  task_id: string | null;
  tool_slug: string | null;
  risk: Approval['risk'];
  proposed_input: unknown;
  expected_effect: string | null;
  status: Approval['status'];
  expires_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  execution_checkpoint: ExecutionCheckpoint | null;
  created_at: string;
}

export function approvalFromRow(row: ApprovalRow): Approval {
  return {
    id: row.id,
    organizationId: row.organization_id,
    action: row.action,
    agentId: row.agent_id,
    taskId: row.task_id ?? undefined,
    toolSlug: row.tool_slug ?? undefined,
    risk: row.risk,
    proposedInput: row.proposed_input,
    expectedEffect: row.expected_effect ?? undefined,
    status: row.status,
    expiresAt: row.expires_at ?? undefined,
    approvedBy: row.approved_by ?? undefined,
    approvedAt: row.approved_at ?? undefined,
    resolvedBy: row.resolved_by ?? undefined,
    resolvedAt: row.resolved_at ?? undefined,
    executionCheckpoint: row.execution_checkpoint ?? undefined,
    createdAt: row.created_at,
  };
}

export function approvalToInsertRow(
  approval: Omit<Approval, 'id' | 'createdAt'>
): Omit<ApprovalRow, 'id' | 'created_at'> {
  return {
    organization_id: approval.organizationId,
    action: approval.action,
    agent_id: approval.agentId,
    task_id: approval.taskId ?? null,
    tool_slug: approval.toolSlug ?? null,
    risk: approval.risk,
    proposed_input: approval.proposedInput,
    expected_effect: approval.expectedEffect ?? null,
    status: approval.status,
    expires_at: approval.expiresAt ?? null,
    approved_by: approval.approvedBy ?? null,
    approved_at: approval.approvedAt ?? null,
    resolved_by: approval.resolvedBy ?? null,
    resolved_at: approval.resolvedAt ?? null,
    execution_checkpoint: approval.executionCheckpoint ?? null,
  };
}

// ----------------------------------------------------------------------------
// audit_logs
// ----------------------------------------------------------------------------

export interface AuditLogRow {
  id: string;
  organization_id: string;
  actor: string;
  actor_type: AuditLogEntry['actorType'];
  agent_id: string | null;
  task_id: string | null;
  tool_slug: string | null;
  action: string;
  input: unknown;
  output: unknown;
  status: string;
  risk: AuditLogEntry['risk'] | null;
  approval_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export function auditFromRow(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    organizationId: row.organization_id,
    actor: row.actor,
    actorType: row.actor_type,
    agentId: row.agent_id ?? undefined,
    taskId: row.task_id ?? undefined,
    toolSlug: row.tool_slug ?? undefined,
    action: row.action,
    input: row.input ?? undefined,
    output: row.output ?? undefined,
    status: row.status,
    risk: row.risk ?? undefined,
    approvalId: row.approval_id ?? undefined,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
  };
}

export function auditToInsertRow(
  entry: Omit<AuditLogEntry, 'id' | 'createdAt'>
): Omit<AuditLogRow, 'id' | 'created_at'> {
  return {
    organization_id: entry.organizationId,
    actor: entry.actor,
    actor_type: entry.actorType,
    agent_id: entry.agentId ?? null,
    task_id: entry.taskId ?? null,
    tool_slug: entry.toolSlug ?? null,
    action: entry.action,
    input: entry.input ?? null,
    output: entry.output ?? null,
    status: entry.status,
    risk: entry.risk ?? null,
    approval_id: entry.approvalId ?? null,
    metadata: entry.metadata ?? {},
  };
}
