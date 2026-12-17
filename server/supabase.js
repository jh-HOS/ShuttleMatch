import { createClient } from '@supabase/supabase-js';

// Env is read per call so importing this module never needs secrets (unit tests, build).
function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const serverAuth = { persistSession: false, autoRefreshToken: false };

// Per-request client that forwards the caller's JWT, so PostgREST/RPC apply RLS as that user.
export function userClient(jwt) {
  if (!jwt) throw new Error('userClient requires a user JWT');
  return createClient(env('SUPABASE_URL'), env('SUPABASE_PUBLISHABLE_KEY'), {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: serverAuth,
  });
}

// Service-role client (bypasses RLS). PRD 4.1.3/4.6: only the merge discard and club withdrawal handlers may import this.
export function adminClient() {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SECRET_KEY'), { auth: serverAuth });
}

// "Authorization: Bearer <jwt>" -> jwt, or null.
export function bearerToken(request) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '');
  return match ? match[1] : null;
}

// Client with no user JWT (role anon). Only for the public read-only share view.
export function anonClient() {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_PUBLISHABLE_KEY'), { auth: serverAuth });
}
