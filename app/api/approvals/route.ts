// ============================================================================
// GET /api/approvals
// ============================================================================
// Feeds the Approval Center (spec §15): every pending approval for the org,
// newest first. JARVIS must never silently perform consequential actions —
// this is the read side of that guarantee.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext, resolveOrganizationId } from '../../../lib/server/jarvis-context';

export async function GET(request: Request) {
  const organizationId = resolveOrganizationId(request);
  const context = getJarvisContext(organizationId);
  const pending = await context.runtime.approvalEngine.listPending(organizationId);
  return NextResponse.json({ approvals: pending });
}
