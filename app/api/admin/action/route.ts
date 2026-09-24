// ============================================================================
// POST /api/admin/action
// ============================================================================
// The one endpoint behind every super-admin-only capability: force-approve
// or force-reject an approval, pause/resume an agent or the whole
// organization, change the autonomy level, or override/issue a direct
// Controller instruction. Body:
//
//   {
//     actorId: string,          // must pass superAdmin.isSuperAdmin()
//     type: SuperAdminActionType,
//     targetType: "agent" | "task" | "approval" | "escalation" | "organization" | "controller",
//     targetId?: string,
//     payload?: unknown,        // e.g. the AutonomyLevel for "set_autonomy_level"
//     reason?: string
//   }
//
// This is deliberately a single route rather than one per action — there is
// exactly one authority level here, and mirroring that in the API surface
// keeps "which actions need super admin" impossible to get wrong at the
// routing layer.
// ============================================================================

import { NextResponse } from 'next/server';
import type { SuperAdminActionType } from '../../../../lib/types';
import { getJarvisContext, resolveOrganizationId } from '../../../../lib/server/jarvis-context';

const VALID_ACTION_TYPES: SuperAdminActionType[] = [
  'force_approve',
  'force_reject',
  'override_controller_directive',
  'resolve_escalation',
  'pause_agent',
  'resume_agent',
  'pause_organization',
  'resume_organization',
  'set_autonomy_level',
  'issue_directive',
];

export async function POST(request: Request) {
  const organizationId = resolveOrganizationId(request);
  const body = await request.json().catch(() => null);

  if (!body || typeof body.actorId !== 'string' || !body.actorId) {
    return NextResponse.json({ error: '"actorId" is required' }, { status: 400 });
  }
  if (!VALID_ACTION_TYPES.includes(body.type)) {
    return NextResponse.json({ error: `"type" must be one of: ${VALID_ACTION_TYPES.join(', ')}` }, { status: 400 });
  }

  const context = getJarvisContext(organizationId);

  if (!(await context.superAdmin.isSuperAdmin(body.actorId))) {
    return NextResponse.json({ error: 'Not authorized — super admin only.' }, { status: 403 });
  }

  try {
    const action = await context.superAdmin.act({
      organizationId,
      actorId: body.actorId,
      type: body.type,
      targetType: body.targetType,
      targetId: body.targetId,
      payload: body.payload,
      reason: body.reason,
    });
    return NextResponse.json({ action });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function GET(request: Request) {
  // Super admin action history — an audit trail specifically for this
  // authority level, separate from the general activity feed.
  const organizationId = resolveOrganizationId(request);
  const context = getJarvisContext(organizationId);
  const history = await context.superAdmin.history(organizationId);
  return NextResponse.json({ history });
}
