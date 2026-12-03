// ============================================================================
// GET /api/approvals
// ============================================================================
// Feeds the Approval Center (spec §15): every pending approval for the org,
// newest first. JARVIS must never silently perform consequential actions —
// this is the read side of that guarantee.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext } from '../../../lib/server/jarvis-context';
import { withRequestContext } from '../../../lib/server/request-context';

export const GET = withRequestContext(async (_request, { organizationId }) => {
  const context = getJarvisContext(organizationId);
  const pending = await context.runtime.approvalEngine.listPending(organizationId);
  return NextResponse.json({ approvals: pending });
});
