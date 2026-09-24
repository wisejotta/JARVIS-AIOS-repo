// ============================================================================
// POST /api/escalations/:id/resolve
// ============================================================================
// Body: { resolvedBy: string, resolutionNote?: string }
// Unlike /api/approvals/:id/resolve (any approver, per the org's approval
// policy), escalations only resolve through the Super Admin Gateway — that
// asymmetry is intentional (types.ts: Escalation vs Approval).
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext, resolveOrganizationId } from '../../../../../lib/server/jarvis-context';

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const organizationId = resolveOrganizationId(request);
  const body = await request.json().catch(() => null);

  if (!body || typeof body.resolvedBy !== 'string' || !body.resolvedBy) {
    return NextResponse.json({ error: '"resolvedBy" (the super admin\u2019s user id) is required' }, { status: 400 });
  }

  const context = getJarvisContext(organizationId);

  try {
    const action = await context.superAdmin.act({
      organizationId,
      actorId: body.resolvedBy,
      type: 'resolve_escalation',
      targetType: 'escalation',
      targetId: params.id,
      payload: body.resolutionNote,
      reason: body.resolutionNote,
    });
    const escalation = await context.escalations.get(params.id);
    return NextResponse.json({ action, escalation });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
}
