// Response/request helpers shared by router.js and handlers (kept separate to avoid an import cycle).

export function jsonError(status, code, message, headers) {
  return Response.json({ ok: false, code, message }, { status, headers });
}

export const unauthorized = () => jsonError(401, 'unauthorized', 'Login required');

// JSON object body, or null when the body is missing/invalid/not an object.
export async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}
