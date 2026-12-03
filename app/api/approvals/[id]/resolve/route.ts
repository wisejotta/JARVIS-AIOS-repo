// ============================================================================
// POST /api/approvals/:id/resolve
// ============================================================================
// Body: { decision: "approved" | "rejected" }
// This is the human-in-the-loop control surface (spec §6). Resolving an
// approval does not, by itself, replay the gated tool call — see the note
// on Commander.resumeTask for what a full implementation adds.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext } from '../../../../../lib/server/jarvis-context';
import { withDynamicRequestContext } from '../../../../../lib/server/request-context';
import { hasOrganizationRole } from '../../../../../lib/server/request-auth';

export const POST = withDynamicRequestContext(async (request, auth, { params }: { params: { id: string } }) => {
  const { organizationId, userId } = auth;
  if (!hasOrganizationRole(auth)) return NextResponse.json({ error: 'Organization approver role required.' }, { status: 403 });
  const body = await request.json().catch(() => null);

  if (!body || (body.decision !== 'approved' && body.decision !== 'rejected')) {
    return NextResponse.json(
      { error: 'Request body must include { decision: "approved" | "rejected" }' },
      { status: 400 }
    );
  }
  const context = getJarvisContext(organizationId);

  try {
    const approval = await context.runtime.approvalEngine.resolve(organizationId, params.id, body.decision, userId);

    await context.runtime.audit.logHuman(
      body.decision === 'approved' ? 'approval_granted' : 'approval_rejected',
      userId,
      { approvalId: approval.id, agentId: approval.agentId, taskId: approval.taskId, risk: approval.risk }
    );

    if (approval.taskId) await context.commander.resumeApproval(approval);

    return NextResponse.json({ approval });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
