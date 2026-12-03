import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { SupabaseApprovalStore } from '../lib/db/supabase-approval-store';
import { SupabaseAuditSink } from '../lib/db/supabase-audit-sink';
import { SupabaseTaskStore } from '../lib/db/supabase-task-store';

const integrationEnabled = process.env.RUN_SUPABASE_INTEGRATION === '1';
const describeDatabase = integrationEnabled ? describe : describe.skip;

describeDatabase('Supabase persistence integration', () => {
  let client: SupabaseClient;
  let organizationId: string;
  let agentId: string;
  let objectiveId: string;

  beforeAll(async () => {
    const url = process.env.JARVIS_TEST_SUPABASE_URL;
    const serviceRoleKey = process.env.JARVIS_TEST_SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceRoleKey) {
      throw new Error('Set JARVIS_TEST_SUPABASE_URL and JARVIS_TEST_SUPABASE_SERVICE_ROLE_KEY to run DB integration tests.');
    }
    client = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const suffix = randomUUID();
    const { data: organization, error: organizationError } = await client
      .from('organizations')
      .insert({ name: `Persistence test ${suffix}`, slug: `persistence-${suffix}` })
      .select('id')
      .single();
    if (organizationError) throw organizationError;
    organizationId = organization.id;

    const { data: agent, error: agentError } = await client
      .from('agents')
      .insert({ organization_id: organizationId, slug: 'integration-test', name: 'Integration Test', purpose: 'Persistence test fixture' })
      .select('id')
      .single();
    if (agentError) throw agentError;
    agentId = agent.id;

    const { data: objective, error: objectiveError } = await client
      .from('objectives')
      .insert({ organization_id: organizationId, title: 'Persistence test', raw_command: 'Exercise Supabase stores' })
      .select('id')
      .single();
    if (objectiveError) throw objectiveError;
    objectiveId = objective.id;
  });

  afterAll(async () => {
    if (client && organizationId) {
      const { error } = await client.from('organizations').delete().eq('id', organizationId);
      if (error) throw error;
    }
  });

  test('task dependencies, approvals, and audit entries survive a database round trip', async () => {
    const taskStore = new SupabaseTaskStore(client);
    const firstTaskId = randomUUID();
    const secondTaskId = randomUUID();
    const now = new Date().toISOString();
    const tasks = await taskStore.insertMany([
      {
        id: firstTaskId, organizationId, objectiveId, agentId, title: 'Prerequisite',
        status: 'pending', priority: 1, progress: 0, costUsd: 0, dependsOn: [],
        createdAt: now, updatedAt: now,
      },
      {
        id: secondTaskId, organizationId, objectiveId, agentId, title: 'Dependent',
        status: 'pending', priority: 1, progress: 0, costUsd: 0, dependsOn: [firstTaskId],
        createdAt: now, updatedAt: now,
      },
    ]);
    expect(tasks.find((task) => task.id === secondTaskId)?.dependsOn).toEqual([firstTaskId]);
    expect((await taskStore.get(organizationId, secondTaskId))?.dependsOn).toEqual([firstTaskId]);

    const approvalStore = new SupabaseApprovalStore(client);
    const approval = await approvalStore.insert({
      organizationId, action: 'integration test', agentId, taskId: secondTaskId,
      risk: 'high', proposedInput: { fixture: true }, status: 'pending',
    });
    expect((await approvalStore.get(organizationId, approval.id))?.taskId).toBe(secondTaskId);
    expect((await approvalStore.listPending(organizationId)).some((item) => item.id === approval.id)).toBe(true);

    const audit = new SupabaseAuditSink(client);
    const entry = await audit.append({
      organizationId, actor: 'system', actorType: 'system', action: 'persistence_integration_test',
      status: 'completed', taskId: secondTaskId, metadata: { fixture: true },
    });
    expect((await audit.list(organizationId, { taskId: secondTaskId })).some((item) => item.id === entry.id)).toBe(true);
  });
});
