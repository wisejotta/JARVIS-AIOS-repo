// ============================================================================
// GET /api/escalations
// ============================================================================
// Everything the AI Controller Layer (or an agent directly) has flagged as
// needing the super admin specifically — distinct from /api/approvals,
// which is routine tool-risk gating any approver can act on.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext } from '../../../lib/server/jarvis-context';
import { withRequestContext } from '../../../lib/server/request-context';

export const GET = withRequestContext(async (_request, auth) => {
  const { organizationId } = auth;
  if (!auth.isSuperAdmin) return NextResponse.json({ error: 'Not authorized — super admin only.' }, { status: 403 });
  const context = getJarvisContext(organizationId);
  const open = await context.escalations.listOpen(organizationId);
  return NextResponse.json({ escalations: open });
});
