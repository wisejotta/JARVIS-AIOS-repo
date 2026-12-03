// ============================================================================
// GET /api/activity
// ============================================================================
// Feeds the Activity Center (spec §16). Query params mirror AuditQueryOptions:
//   ?agentId=&taskId=&toolSlug=&risk=&since=&limit=
// ============================================================================

import { NextResponse } from 'next/server';
import type { RiskLevel } from '../../../lib/types';
import { getJarvisContext } from '../../../lib/server/jarvis-context';
import { withRequestContext } from '../../../lib/server/request-context';

const VALID_RISK_LEVELS: RiskLevel[] = ['read', 'low', 'medium', 'high', 'critical'];

export const GET = withRequestContext(async (request, { organizationId }) => {
  const context = getJarvisContext(organizationId);
  const url = new URL(request.url);

  const riskParam = url.searchParams.get('risk');
  const risk = riskParam && VALID_RISK_LEVELS.includes(riskParam as RiskLevel) ? (riskParam as RiskLevel) : undefined;

  const entries = await context.runtime.audit.recent({
    agentId: url.searchParams.get('agentId') ?? undefined,
    taskId: url.searchParams.get('taskId') ?? undefined,
    toolSlug: url.searchParams.get('toolSlug') ?? undefined,
    risk,
    since: url.searchParams.get('since') ?? undefined,
    limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 100,
  });

  return NextResponse.json({ entries });
});
