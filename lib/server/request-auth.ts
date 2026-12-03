// ============================================================================
// Trusted API Request Identity
// ============================================================================
// This module is deliberately independent of Supabase and Next.js so the
// authentication boundary can be exercised with deterministic tests.
// ============================================================================

export interface RequestAuthContext {
  userId: string;
  organizationId: string;
  role: string;
  isSuperAdmin: boolean;
}

export type RequestAuthResult =
  | { ok: true; context: RequestAuthContext }
  | { ok: false; status: 401 | 403 | 503; error: string };

export type RequestAuthenticator = (request: Request) => Promise<RequestAuthResult>;

/** Roles allowed to create work or resolve organization approvals. Unknown
 * roles fail closed so adding a membership role cannot grant write access. */
export const ORGANIZATION_OPERATOR_ROLES = ['owner', 'administrator', 'operator', 'manager'] as const;

export function hasOrganizationRole(
  auth: Pick<RequestAuthContext, 'role'>,
  allowedRoles: readonly string[] = ORGANIZATION_OPERATOR_ROLES
): boolean {
  return allowedRoles.includes(auth.role);
}

export interface RequestAuthDependencies {
  verifyAccessToken(token: string): Promise<{ id: string } | null>;
  findMembership(userId: string): Promise<{
    organizationId: string;
    role: string;
    isSuperAdmin: boolean;
  } | null>;
}

function failure(status: 401 | 403 | 503): RequestAuthResult {
  const error = status === 401
    ? 'A valid Bearer access token is required.'
    : status === 403
      ? 'The authenticated user has no membership for this organization.'
      : 'Authentication service is unavailable.';
  return { ok: false, status, error };
}

/** Creates a fail-closed bearer-token authenticator with injectable I/O. */
export function createRequestAuthenticator(deps: RequestAuthDependencies): RequestAuthenticator {
  return async (request) => {
    const authorization = request.headers.get('authorization');
    const match = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!match) return failure(401);

    let user: { id: string } | null;
    try {
      user = await deps.verifyAccessToken(match[1]);
    } catch {
      return failure(503);
    }
    if (!user?.id) return failure(401);

    let membership: Awaited<ReturnType<RequestAuthDependencies['findMembership']>>;
    try {
      membership = await deps.findMembership(user.id);
    } catch {
      return failure(503);
    }
    if (!membership?.organizationId) return failure(403);

    // A legacy organization header may select the user's single membership,
    // but it can never establish identity or switch tenants.
    const requestedOrganizationId = request.headers.get('x-organization-id');
    if (requestedOrganizationId !== null && requestedOrganizationId !== membership.organizationId) {
      return failure(403);
    }

    return {
      ok: true,
      context: {
        userId: user.id,
        organizationId: membership.organizationId,
        role: membership.role,
        isSuperAdmin: membership.isSuperAdmin,
      },
    };
  };
}
