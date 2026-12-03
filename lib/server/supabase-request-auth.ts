// ============================================================================
// Supabase-backed API Request Authentication
// ============================================================================
// API callers send a Supabase access token as `Authorization: Bearer ...`.
// The token is checked by Supabase Auth; organization membership is loaded
// from the server-only profiles table using the verified Auth user id.
// ============================================================================

import { createRequestAuthenticator } from './request-auth';

export const authenticateApiRequest = createRequestAuthenticator({
  verifyAccessToken: async (token) => {
    // Lazy import keeps pure authentication tests independent of external
    // Supabase packages and ensures these privileged clients are only used
    // when an API request actually carries credentials.
    const { getUserClient } = await import('../db/supabase-client');
    const { data, error } = await getUserClient(token).auth.getUser(token);
    if (error) {
      const status = (error as Error & { status?: number }).status;
      if (status === 400 || status === 401 || status === 403) return null;
      throw error;
    }
    return data.user ? { id: data.user.id } : null;
  },
  findMembership: async (userId) => {
    const { getServerClient } = await import('../db/supabase-client');
    const { data, error } = await getServerClient()
      .from('profiles')
      .select('organization_id, role, is_super_admin')
      .eq('id', userId)
      .maybeSingle();
    if (error) throw error;
    if (!data || typeof data.organization_id !== 'string' || !data.organization_id) return null;
    return {
      organizationId: data.organization_id,
      role: String(data.role ?? ''),
      isSuperAdmin: data.is_super_admin === true,
    };
  },
});
