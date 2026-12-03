// ============================================================================
// GET /api/collaboration?agent=<slug>
// ============================================================================
// Reads the collaboration bus inbox for a given agent slug (or 'controller').
// This is inter-agent traffic — handoffs, peer-review requests, shared
// findings — surfaced for the UI's Agent Detail page, not part of the
// Commander's own task graph.
// ============================================================================

import { NextResponse } from 'next/server';
import { getJarvisContext } from '../../../lib/server/jarvis-context';
import { withRequestContext } from '../../../lib/server/request-context';

export const GET = withRequestContext(async (request, { organizationId }) => {
  const url = new URL(request.url);
  const agentSlug = url.searchParams.get('agent');

  if (!agentSlug) {
    return NextResponse.json({ error: 'Query param "agent" (agent slug or "controller") is required' }, { status: 400 });
  }

  const context = getJarvisContext(organizationId);
  const inbox = await context.collaboration.inbox(agentSlug, organizationId);
  return NextResponse.json({ inbox });
});
