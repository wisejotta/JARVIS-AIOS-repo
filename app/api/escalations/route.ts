// ============================================================================
// GET /api/escalations
// ============================================================================
// Everything the AI Controller Layer (or an agent directly) has flagged as
// needing the super admin specifically — distinct from /api/approvals,
// which is routine tool-risk gating any approver can act on.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext, resolveOrganizationId } from '../../../lib/server/jarvis-context';

export async function GET(request: Request) {
  const organizationId = resolveOrganizationId(request);
  const context = getJarvisContext(organizationId);
  const open = await context.escalations.listOpen(organizationId);
  return NextResponse.json({ escalations: open });
}
