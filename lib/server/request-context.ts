// ============================================================================
// Authenticated API Route Wrappers
// ============================================================================

import { authenticateApiRequest } from './supabase-request-auth';
import type { RequestAuthContext, RequestAuthenticator } from './request-auth';

function authError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function withRequestContext(
  handler: (request: Request, auth: RequestAuthContext) => Promise<Response>,
  authenticate: RequestAuthenticator = authenticateApiRequest
): (request: Request) => Promise<Response> {
  return async (request) => {
    const result = await authenticate(request);
    if (!result.ok) return authError(result.status, result.error);
    return handler(request, result.context);
  };
}

export function withDynamicRequestContext<RouteContext>(
  handler: (request: Request, auth: RequestAuthContext, routeContext: RouteContext) => Promise<Response>,
  authenticate: RequestAuthenticator = authenticateApiRequest
): (request: Request, routeContext: RouteContext) => Promise<Response> {
  return async (request, routeContext) => {
    const result = await authenticate(request);
    if (!result.ok) return authError(result.status, result.error);
    return handler(request, result.context, routeContext);
  };
}
