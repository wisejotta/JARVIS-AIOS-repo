// ============================================================================
// POST /api/escalations/:id/resolve
// ============================================================================
// Body: { resolutionNote?: string }; actor identity comes from the verified token.
// Unlike /api/approvals/:id/resolve (any approver, per the org's approval
// policy), escalations only resolve through the Super Admin Gateway — that
// asymmetry is intentional (types.ts: Escalation vs Approval).
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext } from '../../../../../lib/server/jarvis-context';
import { withDynamicRequestContext } from '../../../../../lib/server/request-context';

export const POST = withDynamicRequestContext(async (request, auth, { params }: { params: { id: string } }) => {
  const { organizationId, userId } = auth;
  if (!auth.isSuperAdmin) return NextResponse.json({ error: 'Not authorized — super admin only.' }, { status: 403 });
  const body = await request.json().catch(() => null);

  if (!body) return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 });

  const context = getJarvisContext(organizationId);

  try {
    const action = await context.superAdmin.act({
      organizationId,
      actorId: userId,
      type: 'resolve_escalation',
      targetType: 'escalation',
      targetId: params.id,
      payload: body.resolutionNote,
      reason: body.resolutionNote,
    });
    const escalation = await context.escalations.get(organizationId, params.id);
    if (escalation?.taskId && escalation.agentId) {
      const agent = [...context.agents.values()].find((candidate) => candidate.id === escalation.agentId);
      if (agent) await context.commander.resumeTask(escalation.taskId, agent.slug);
    }
    return NextResponse.json({ action, escalation });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
});
