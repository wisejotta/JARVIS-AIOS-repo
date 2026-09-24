// ============================================================================
// POST /api/objectives
// ============================================================================
// The Command Center's "What should JARVIS do?" input lands here. Body:
//   { title: string, rawCommand: string, projectId?: string }
// Runs the full pipeline synchronously (spec §23) and returns the
// OrchestrationReport. Long-running objectives should move this behind a
// queue (spec §57) — this route is the synchronous MVP version.
// ============================================================================

import { NextResponse } from 'next/server';
import type { Objective } from '../../../lib/types';
import { getJarvisContext, resolveOrganizationId } from '../../../lib/server/jarvis-context';

export async function POST(request: Request) {
  const organizationId = resolveOrganizationId(request);
  const body = await request.json().catch(() => null);

  if (!body || typeof body.title !== 'string' || typeof body.rawCommand !== 'string') {
    return NextResponse.json(
      { error: 'Request body must include { title: string, rawCommand: string }' },
      { status: 400 }
    );
  }

  const context = getJarvisContext(organizationId);
  const now = new Date().toISOString();

  const objective: Objective = {
    id: `obj-${Date.now()}`,
    organizationId,
    projectId: body.projectId,
    title: body.title,
    rawCommand: body.rawCommand,
    status: 'pending',
    actualCostUsd: 0,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const report = await context.commander.runObjective(objective);
    return NextResponse.json({ report });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  // Convenience: list recent objective activity via the audit trail rather
  // than requiring a separate objectives-list store for the MVP.
  const organizationId = resolveOrganizationId(request);
  const context = getJarvisContext(organizationId);
  const entries = await context.runtime.audit.recent({ limit: 50 });
  return NextResponse.json({ entries });
}
