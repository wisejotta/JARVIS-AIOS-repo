// ============================================================================
// POST /api/objectives
// ============================================================================
// The Command Center's "What should JARVIS do?" input lands here. Body:
//   { title: string, rawCommand: string, projectId?: string,
//     requiredCapabilities?: string[] }
// `requiredCapabilities` (optional) are caller-ASSERTED capability ids from
// lib/capabilities; if every one has no available provider/context the
// Commander refuses the objective before planning. When omitted, the
// Commander infers advisory-only capabilities from rawCommand (which can
// never block) — see lib/orchestration/commander.ts.
// Runs the full pipeline synchronously (spec §23) and returns the
// OrchestrationReport. Long-running objectives should move this behind a
// queue (spec §57) — this route is the synchronous MVP version.
// ============================================================================

import { NextResponse } from 'next/server';
import type { Objective } from '../../../lib/types';
import { getJarvisContext } from '../../../lib/server/jarvis-context';
import { withRequestContext } from '../../../lib/server/request-context';
import type { RequestAuthenticator } from '../../../lib/server/request-auth';
import { hasOrganizationRole } from '../../../lib/server/request-auth';

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.trim().length > 0);
}

async function handlePost(request: Request, auth: import('../../../lib/server/request-auth').RequestAuthContext) {
  const { organizationId, userId } = auth;
  if (!hasOrganizationRole(auth)) return NextResponse.json({ error: 'Organization operator role required.' }, { status: 403 });
  const body = await request.json().catch(() => null);

  if (!body || typeof body.title !== 'string' || typeof body.rawCommand !== 'string') {
    return NextResponse.json(
      { error: 'Request body must include { title: string, rawCommand: string }' },
      { status: 400 }
    );
  }

  const requiredCapabilities: unknown = body.requiredCapabilities;
  if (requiredCapabilities !== undefined && !isNonEmptyStringArray(requiredCapabilities)) {
    return NextResponse.json(
      { error: 'requiredCapabilities, when provided, must be an array of non-empty capability id strings' },
      { status: 400 }
    );
  }

  const context = getJarvisContext(organizationId);
  const now = new Date().toISOString();

  const objective: Objective = {
    id: `obj-${Date.now()}`,
    organizationId,
    createdBy: userId,
    projectId: body.projectId,
    title: body.title,
    rawCommand: body.rawCommand,
    status: 'pending',
    actualCostUsd: 0,
    createdAt: now,
    updatedAt: now,
    ...(isNonEmptyStringArray(requiredCapabilities) ? { requiredCapabilities } : {}),
  };

  try {
    const report = await context.commander.runObjective(objective);
    return NextResponse.json({ report });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

async function handleGet(_request: Request, { organizationId }: { organizationId: string; userId: string }) {
  // Convenience: list recent objective activity via the audit trail rather
  // than requiring a separate objectives-list store for the MVP.
  const context = getJarvisContext(organizationId);
  const entries = await context.runtime.audit.recent({ limit: 50 });
  return NextResponse.json({ entries });
}

// Factories keep the real route logic testable with a deterministic identity.
export function createPostHandler(authenticate?: RequestAuthenticator) {
  return authenticate ? withRequestContext(handlePost, authenticate) : withRequestContext(handlePost);
}

export function createGetHandler(authenticate?: RequestAuthenticator) {
  return authenticate ? withRequestContext(handleGet, authenticate) : withRequestContext(handleGet);
}

export const POST = createPostHandler();
export const GET = createGetHandler();
