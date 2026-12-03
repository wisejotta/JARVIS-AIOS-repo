import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseApprovalStore } from '../lib/db/supabase-approval-store';
import { SupabaseAuditSink } from '../lib/db/supabase-audit-sink';
import { SupabaseTaskStore } from '../lib/db/supabase-task-store';
import type { ApprovalRow, AuditLogRow, TaskRow } from '../lib/db/mappers';
import type { Task } from '../lib/types';

interface SupabaseResult {
  data: unknown;
  error: { message: string } | null;
}

interface SupabaseCall {
  table?: string;
  method: string;
  args: unknown[];
}

function fakeSupabase(results: SupabaseResult[]) {
  const calls: SupabaseCall[] = [];
  const consume = () => results.shift() ?? { data: null, error: null };
  const client = {
    from(table: string) {
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'insert', 'update', 'eq', 'in', 'order', 'gte', 'limit']) {
        query[method] = (...args: unknown[]) => {
          calls.push({ table, method, args });
          return query;
        };
      }
      for (const method of ['single', 'maybeSingle']) {
        query[method] = (...args: unknown[]) => {
          calls.push({ table, method, args });
          return Promise.resolve(consume());
        };
      }
      query.then = (resolve: (value: SupabaseResult) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(consume()).then(resolve, reject);
      return query;
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ method: 'rpc', args: [name, args] });
      return Promise.resolve(consume());
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const approvalRow: ApprovalRow = {
  id: 'approval-a', organization_id: 'org-a', action: 'send email', agent_id: 'agent-a',
  task_id: 'task-a', tool_slug: 'sendEmail', risk: 'high', proposed_input: { to: 'a@example.com' },
  expected_effect: 'send one email', status: 'approved', expires_at: null,
  approved_by: 'user-a', approved_at: '2026-12-02T10:00:00.000Z',
  resolved_by: 'user-a', resolved_at: '2026-12-02T10:00:00.000Z', created_at: '2026-12-02T09:00:00.000Z',
  execution_checkpoint: null,
};

const taskRow: TaskRow = {
  id: 'task-b', organization_id: 'org-a', objective_id: 'objective-a', plan_id: null,
  parent_task_id: null, agent_id: 'agent-a', expected_outcome: 'Done',
  requires_tool_execution: true, title: 'Second task', description: null,
  status: 'pending', priority: 1, progress: 0, cost_usd: 0, started_at: null,
  completed_at: null, output: null, created_at: '2026-12-02T09:00:00.000Z',
  updated_at: '2026-12-02T09:00:00.000Z',
};

describe('Supabase persistence adapter contracts', () => {
  test('approval status updates are tenant-scoped and preserve decision metadata', async () => {
    const db = fakeSupabase([{ data: approvalRow, error: null }]);
    const store = new SupabaseApprovalStore(db.client);

    const result = await store.updateStatus('org-a', 'approval-a', 'approved', 'user-a');

    expect(result.resolvedBy).toBe('user-a');
    expect(db.calls).toContainEqual({
      table: 'approvals', method: 'eq', args: ['id', 'approval-a'],
    });
    expect(db.calls).toContainEqual({
      table: 'approvals', method: 'eq', args: ['organization_id', 'org-a'],
    });
    const update = db.calls.find((call) => call.table === 'approvals' && call.method === 'update');
    expect(update?.args[0]).toMatchObject({
      status: 'approved', approved_by: 'user-a', resolved_by: 'user-a',
    });
  });

  test('task batch inserts send dependencies in the same atomic RPC and read back the DAG', async () => {
    const db = fakeSupabase([
      { data: [taskRow], error: null },
      { data: [{ task_id: 'task-b', depends_on_task_id: 'task-a' }], error: null },
    ]);
    const store = new SupabaseTaskStore(db.client);
    const task: Task = {
      id: 'task-b', organizationId: 'org-a', objectiveId: 'objective-a', title: 'Second task',
      status: 'pending', priority: 1, progress: 0, costUsd: 0, dependsOn: ['task-a'],
      createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z',
    };

    const [result] = await store.insertMany([task]);

    expect(result.dependsOn).toEqual(['task-a']);
    expect(db.calls[0]).toEqual({
      method: 'rpc', args: ['insert_tasks_with_dependencies', {
        p_payload: {
          tasks: [expect.objectContaining({ id: 'task-b', organization_id: 'org-a' })],
          dependencies: [{ task_id: 'task-b', depends_on_task_id: 'task-a' }],
        },
      }],
    });
    expect(db.calls).toContainEqual({
      table: 'task_dependencies', method: 'in', args: ['task_id', ['task-b']],
    });
  });

  test('audit reads always scope by organization and apply requested filters', async () => {
    const row: AuditLogRow = {
      id: 'audit-a', organization_id: 'org-a', actor: 'user-a', actor_type: 'human',
      agent_id: 'agent-a', task_id: 'task-a', tool_slug: 'sendEmail', action: 'send',
      input: null, output: null, status: 'completed', risk: 'high', approval_id: 'approval-a',
      metadata: {}, created_at: '2026-12-02T10:00:00.000Z',
    };
    const db = fakeSupabase([{ data: [row], error: null }]);
    const sink = new SupabaseAuditSink(db.client);

    const entries = await sink.list('org-a', {
      agentId: 'agent-a', taskId: 'task-a', toolSlug: 'sendEmail', risk: 'high',
      since: '2026-12-01T00:00:00.000Z', limit: 25,
    });

    expect(entries[0].organizationId).toBe('org-a');
    expect(entries[0].actorType).toBe('human');
    for (const [method, args] of [
      ['eq', ['organization_id', 'org-a']], ['eq', ['agent_id', 'agent-a']],
      ['eq', ['task_id', 'task-a']], ['eq', ['tool_slug', 'sendEmail']],
      ['eq', ['risk', 'high']], ['gte', ['created_at', '2026-12-01T00:00:00.000Z']],
      ['limit', [25]],
    ] as const) {
      expect(db.calls).toContainEqual({ table: 'audit_logs', method, args });
    }
  });

  test('database errors are surfaced and failed task graph RPCs do not issue a second insert', async () => {
    const approvalDb = fakeSupabase([{ data: null, error: { message: 'connection refused' } }]);
    await expect(new SupabaseApprovalStore(approvalDb.client).get('org-a', 'approval-a'))
      .rejects.toThrow('connection refused');

    const taskDb = fakeSupabase([{ data: null, error: { message: 'dependency violates organization constraint' } }]);
    await expect(new SupabaseTaskStore(taskDb.client).insertMany([]))
      .rejects.toThrow('dependency violates organization constraint');
    expect(taskDb.calls.filter((call) => call.method === 'rpc')).toHaveLength(1);
    expect(taskDb.calls.filter((call) => call.table === 'task_dependencies')).toHaveLength(0);
  });
});
