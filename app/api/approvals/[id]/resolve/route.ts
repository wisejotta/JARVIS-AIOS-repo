// ============================================================================
// POST /api/approvals/:id/resolve
// ============================================================================
// Body: { decision: "approved" | "rejected", resolvedBy: string }
// This is the human-in-the-loop control surface (spec §6). Resolving an
// approval does not, by itself, replay the gated tool call — see the note
// on Commander.resumeTask for what a full implementation adds.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext, resolveOrganizationId } from '../../../../../lib/server/jarvis-context';

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const organizationId = resolveOrganizationId(request);
  const body = await request.json().catch(() => null);

  if (!body || (body.decision !== 'approved' && body.decision !== 'rejected')) {
    return NextResponse.json(
      { error: 'Request body must include { decision: "approved" | "rejected", resolvedBy: string }' },
      { status: 400 }
    );
  }
  if (typeof body.resolvedBy !== 'string' || !body.resolvedBy) {
    return NextResponse.json({ error: '"resolvedBy" (the approving user id) is required' }, { status: 400 });
  }

  const context = getJarvisContext(organizationId);

  try {
    const approval = await context.runtime.approvalEngine.resolve(params.id, body.decision, body.resolvedBy);

    await context.runtime.audit.logHuman(
      body.decision === 'approved' ? 'approval_granted' : 'approval_rejected',
      body.resolvedBy,
      { approvalId: approval.id, agentId: approval.agentId, taskId: approval.taskId, risk: approval.risk }
    );

    if (approval.status === 'approved' && approval.taskId) {
      const agentEntry = [...context.agents.values()].find((a) => a.id === approval.agentId);
      if (agentEntry) {
        await context.commander.resumeTask(approval.taskId, agentEntry.slug);
      }
    }

    return NextResponse.json({ approval });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
