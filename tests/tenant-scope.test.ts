import { ApprovalEngine, InMemoryApprovalStore } from '../lib/approvals/engine';
import { InMemoryEscalationStore } from '../lib/controller/escalation-store';
import { InMemoryTaskStore } from '../lib/orchestration/commander';
import type { Task } from '../lib/types';

describe('organization-scoped entity stores', () => {
  test('approval reads and status changes reject another organization', async () => {
    const store = new InMemoryApprovalStore();
    const approval = await store.insert({
      organizationId: 'org-a', action: 'send', agentId: 'agent-a', risk: 'high',
      proposedInput: {}, status: 'pending',
    });

    expect(await store.get('org-b', approval.id)).toBeUndefined();
    await expect(store.updateStatus('org-b', approval.id, 'approved', 'user-b')).rejects.toThrow('not found');
    expect((await store.get('org-a', approval.id))?.status).toBe('pending');

    const engine = new ApprovalEngine(store);
    await expect(engine.resolve('org-b', approval.id, 'approved', 'user-b')).rejects.toThrow('not found');
    expect((await store.get('org-a', approval.id))?.status).toBe('pending');
  });

  test('escalation reads and status changes reject another organization', async () => {
    const store = new InMemoryEscalationStore();
    const escalation = await store.insert({
      organizationId: 'org-a', raisedBy: 'controller', reason: 'review', severity: 'warning',
    });

    expect(await store.get('org-b', escalation.id)).toBeUndefined();
    await expect(store.updateStatus('org-b', escalation.id, 'resolved', 'user-b')).rejects.toThrow('not found');
    expect((await store.get('org-a', escalation.id))?.status).toBe('open');
  });

  test('task reads, lists, and status changes stay within organization', async () => {
    const store = new InMemoryTaskStore();
    const task = (id: string, organizationId: string): Task => ({
      id, organizationId, objectiveId: 'objective-a', title: id, status: 'pending', priority: 1,
      progress: 0, costUsd: 0, dependsOn: [], createdAt: '', updatedAt: '',
    });
    await store.insertMany([task('task-a', 'org-a'), task('task-b', 'org-b')]);

    expect(await store.get('org-b', 'task-a')).toBeUndefined();
    expect(await store.listByObjective('org-a', 'objective-a')).toHaveLength(1);
    await expect(store.updateStatus('org-b', 'task-a', 'cancelled')).rejects.toThrow('not found');
    expect((await store.get('org-a', 'task-a'))?.status).toBe('pending');
  });
});
