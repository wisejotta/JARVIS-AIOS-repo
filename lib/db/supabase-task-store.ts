// ============================================================================
// Supabase Task Store
// ============================================================================
// Drop-in replacement for InMemoryTaskStore (lib/orchestration/commander.ts).
// The Commander only depends on the TaskStore interface, so this file is
// the entire diff between "demo mode" and "real persistence" for tasks.
// ============================================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Task, TaskStatus, UUID } from '../types';
import type { TaskStore } from '../orchestration/commander';
import { taskFromRow, taskToRow, type TaskRow } from './mappers';

export class SupabaseTaskStore implements TaskStore {
  constructor(private client: SupabaseClient) {}

  async insertMany(tasks: Task[]): Promise<Task[]> {
    const rows = tasks.map(taskToRow);
    const dependencies = tasks.flatMap((task) =>
      task.dependsOn.map((dependsOnTaskId) => ({ task_id: task.id, depends_on_task_id: dependsOnTaskId }))
    );
    // A single PostgreSQL function call keeps the task batch and its DAG
    // edges in one transaction. Separate PostgREST inserts can leave orphaned
    // task rows if the dependency insert fails halfway through.
    const { data, error } = await this.client.rpc('insert_tasks_with_dependencies', {
      p_payload: { tasks: rows, dependencies },
    });
    if (error) throw new Error(`insertMany(tasks) failed: ${error.message}`);
    return this.attachDependencies((data ?? []) as TaskRow[]);
  }

  async updateStatus(organizationId: UUID, taskId: UUID, status: TaskStatus, patch: Partial<Task> = {}): Promise<Task> {
    const patchRow: Record<string, unknown> = { status };
    if (patch.progress !== undefined) patchRow.progress = patch.progress;
    if (patch.output !== undefined) patchRow.output = patch.output;
    if (patch.startedAt !== undefined) patchRow.started_at = patch.startedAt;
    if (patch.completedAt !== undefined) patchRow.completed_at = patch.completedAt;
    if (patch.costUsd !== undefined) patchRow.cost_usd = patch.costUsd;

    const { data, error } = await this.client
      .from('tasks')
      .update(patchRow)
      .eq('id', taskId)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) throw new Error(`updateStatus(task ${taskId}) failed: ${error.message}`);

    const [task] = await this.attachDependencies([data as TaskRow]);
    return task;
  }

  async listByObjective(organizationId: UUID, objectiveId: UUID): Promise<Task[]> {
    const { data, error } = await this.client
      .from('tasks')
      .select()
      .eq('organization_id', organizationId)
      .eq('objective_id', objectiveId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(`listByObjective(${objectiveId}) failed: ${error.message}`);
    return this.attachDependencies((data ?? []) as TaskRow[]);
  }

  async listWaitingByOrganization(organizationId: UUID): Promise<Task[]> {
    const { data, error } = await this.client.from('tasks').select()
      .eq('organization_id', organizationId).eq('status', 'waiting')
      .order('created_at', { ascending: true });
    if (error) throw new Error(`listWaitingByOrganization(${organizationId}) failed: ${error.message}`);
    return this.attachDependencies((data ?? []) as TaskRow[]);
  }

  async get(organizationId: UUID, taskId: UUID): Promise<Task | undefined> {
    const { data, error } = await this.client.from('tasks').select().eq('organization_id', organizationId).eq('id', taskId).maybeSingle();
    if (error) throw new Error(`get(task ${taskId}) failed: ${error.message}`);
    if (!data) return undefined;
    const [task] = await this.attachDependencies([data as TaskRow]);
    return task;
  }

  /** Fetches task_dependencies for a batch of tasks and merges them in —
   * kept as a second query rather than a join so the mapper stays simple. */
  private async attachDependencies(rows: TaskRow[]): Promise<Task[]> {
    if (rows.length === 0) return [];
    const taskIds = rows.map((r) => r.id);
    const { data: deps, error } = await this.client
      .from('task_dependencies')
      .select('task_id, depends_on_task_id')
      .in('task_id', taskIds);
    if (error) throw new Error(`fetch task_dependencies failed: ${error.message}`);

    const depsByTask = new Map<string, string[]>();
    for (const d of deps ?? []) {
      const list = depsByTask.get(d.task_id) ?? [];
      list.push(d.depends_on_task_id);
      depsByTask.set(d.task_id, list);
    }

    return rows.map((row) => taskFromRow(row, depsByTask.get(row.id) ?? []));
  }
}
