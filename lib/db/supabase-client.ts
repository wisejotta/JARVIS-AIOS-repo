// ============================================================================
// Supabase Client Factory
// ============================================================================
// Two clients, two trust levels:
//   - getServerClient(): service-role key, full table access, bypasses RLS.
//     Server-side ONLY (API routes, server actions, background jobs). Never
//     import this into anything that ships to the browser.
//   - getUserClient(accessToken): anon key + the user's JWT, RLS-enforced.
//     Safe to use anywhere the request is scoped to one authenticated user.
//
// Both read config from process.env — never hard-code URLs or keys.
// ============================================================================

import { createClient, SupabaseClient } from '@supabase/supabase-js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing required env var: ${name}. Copy .env.example to .env.local and fill it in.`
    );
  }
  return value;
}

let serverClient: SupabaseClient | undefined;

/** Service-role client — full access, bypasses RLS. Server-side only. */
export function getServerClient(): SupabaseClient {
  if (!serverClient) {
    serverClient = createClient(
      requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
      requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
  }
  return serverClient;
}

/** Anon-key client scoped to one user's session — RLS-enforced. */
export function getUserClient(accessToken: string): SupabaseClient {
  return createClient(
    requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
    requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    }
  );
}
