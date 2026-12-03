import { DefaultSuperAdminGateway, InMemoryOrgControlSurface, InMemorySuperAdminActionStore } from '../lib/admin/super-admin';
import { InMemoryAuditSink, AuditLogger } from '../lib/audit/logger';
import { ApprovalEngine, InMemoryApprovalStore } from '../lib/approvals/engine';
import { InMemoryEscalationStore } from '../lib/controller/escalation-store';

describe('super-admin authorization and audit', () => {
  test('validates a same-organization target and records verified actor, organization, action, and reason', async () => {
    const store = new InMemoryApprovalStore();
    const approvals = new ApprovalEngine(store);
    const approval = await approvals.createApproval({
      organizationId: 'org-a', action: 'send', agentId: 'agent-a', risk: 'high', proposedInput: {},
    });
    const auditSink = new InMemoryAuditSink();
    const gateway = new DefaultSuperAdminGateway({
      isSuperAdmin: async (userId) => userId === 'verified-admin',
      validateTarget: async (organizationId, type, targetId) =>
        organizationId === 'org-a' && type === 'approval' && targetId === approval.id,
      approvalEngine: approvals,
      escalations: new InMemoryEscalationStore(),
      controlSurface: new InMemoryOrgControlSurface(),
      actionStore: new InMemorySuperAdminActionStore(),
      audit: new AuditLogger(auditSink, 'org-a'),
    });

    const action = await gateway.act({
      organizationId: 'org-a', actorId: 'verified-admin', type: 'force_approve',
      targetType: 'approval', targetId: approval.id, reason: 'Reviewed evidence',
    });

    expect(action.actorId).toBe('verified-admin');
    expect(action.organizationId).toBe('org-a');
    expect(action.reason).toBe('Reviewed evidence');
    expect((await approvals.get('org-a', approval.id))?.approvedBy).toBe('verified-admin');
    expect((await auditSink.list('org-a'))[0]).toMatchObject({
      actor: 'verified-admin', organizationId: 'org-a', action: 'super_admin:force_approve',
      metadata: { targetType: 'approval', targetId: approval.id, reason: 'Reviewed evidence' },
    });
  });

  test('rejects a target outside the authenticated organization before dispatch', async () => {
    const gateway = new DefaultSuperAdminGateway({
      isSuperAdmin: async () => true,
      validateTarget: async () => false,
      approvalEngine: new ApprovalEngine(new InMemoryApprovalStore()),
      escalations: new InMemoryEscalationStore(),
      controlSurface: new InMemoryOrgControlSurface(),
      actionStore: new InMemorySuperAdminActionStore(),
      audit: new AuditLogger(new InMemoryAuditSink(), 'org-a'),
    });

    await expect(gateway.act({
      organizationId: 'org-a', actorId: 'verified-admin', type: 'pause_agent',
      targetType: 'agent', targetId: 'agent-from-org-b', reason: 'Emergency response',
    })).rejects.toThrow('Target was not found');
  });

  test('rejects an ordinary member before checking or dispatching a target', async () => {
    const validateTarget = jest.fn(async () => true);
    const gateway = new DefaultSuperAdminGateway({
      isSuperAdmin: async () => false,
      validateTarget,
      approvalEngine: new ApprovalEngine(new InMemoryApprovalStore()),
      escalations: new InMemoryEscalationStore(),
      controlSurface: new InMemoryOrgControlSurface(),
      actionStore: new InMemorySuperAdminActionStore(),
      audit: new AuditLogger(new InMemoryAuditSink(), 'org-a'),
    });

    await expect(gateway.act({
      organizationId: 'org-a', actorId: 'ordinary-member', type: 'pause_organization',
      targetType: 'organization', reason: 'Attempted unauthorized pause',
    })).rejects.toThrow('not authorized');
    expect(validateTarget).not.toHaveBeenCalled();
  });
});
