// Browser auth (PRD 4.1). Requires vendor/supabase.js (UMD, exposes window.supabase) loaded first.
// Uses only the publishable key; all privileged work happens on the server.

let client = null;
let accessToken = null; // kept in memory for apiFetch; refreshed via onAuthStateChange

const TOKEN_EVENTS = new Set(['INITIAL_SESSION', 'SIGNED_IN', 'TOKEN_REFRESHED', 'SIGNED_OUT']);

export function createBrowserClient(url, publishableKey) {
  client = window.supabase.createClient(url, publishableKey);
  // Keep this callback synchronous: awaiting other auth calls inside it can deadlock auth-js.
  client.auth.onAuthStateChange((event, session) => {
    if (!TOKEN_EVENTS.has(event)) return;
    accessToken = event === 'SIGNED_OUT' ? null : session?.access_token ?? null;
  });
  return client;
}

export function getClient() {
  if (!client) throw new Error('createBrowserClient() must be called first');
  return client;
}

// Return to the page that started the flow (app.html), not the v1 page at "/".
export function redirectUrl() {
  return window.location.origin + window.location.pathname;
}

export function signIn(provider) {
  return getClient().auth.signInWithOAuth({ provider, options: { redirectTo: redirectUrl() } });
}

export function linkIdentity(provider) {
  return getClient().auth.linkIdentity({ provider, options: { redirectTo: redirectUrl() } });
}

export async function signOut() {
  await getClient().auth.signOut();
  accessToken = null;
}

// Resolves the current session once (initialize() also consumes OAuth redirect params).
export async function loadSession() {
  const { data, error } = await getClient().auth.getSession();
  accessToken = data?.session?.access_token ?? null;
  return { session: data?.session ?? null, error };
}

export function hasToken() {
  return accessToken !== null;
}

// fetch for /api/* with the in-memory bearer token; returns the raw Response (e.g. CSV download).
export function authorizedFetch(path, options = {}) {
  const headers = new Headers(options.headers);
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  if (options.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return fetch(path, { ...options, headers });
}

// fetch wrapper for /api/*: adds the in-memory bearer token, returns { status, body }.
export async function apiFetch(path, options = {}) {
  const response = await authorizedFetch(path, options);
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}
