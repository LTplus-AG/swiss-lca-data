// Credential checks for the API. No Node-only APIs, so edge middleware and node routes share them.

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function bearer(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : null;
}

/** The keys a request presents, as `Authorization: Bearer <key>` or `x-api-key`. */
function presentedKeys(request: Request): string[] {
  return [bearer(request), request.headers.get("x-api-key")?.trim()].filter((k): k is string => Boolean(k));
}

/** The first presented key that is in `envList`, or null. */
function matchedKey(request: Request, envList: string | undefined): string | null {
  const keys = (envList ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  return presentedKeys(request).find((g) => keys.some((k) => safeEqual(g, k))) ?? null;
}
const matchesAny = (request: Request, envList: string | undefined) => matchedKey(request, envList) !== null;

/** The valid read or admin key a request presents, or null. */
export const validKey = (request: Request) =>
  matchedKey(request, process.env.API_KEYS) ?? matchedKey(request, process.env.ADMIN_API_KEYS);

/** A read key from API_KEYS, as `Authorization: Bearer <key>` or `x-api-key`. */
export const hasApiKey = (request: Request) => matchesAny(request, process.env.API_KEYS);

/**
 * A key from ADMIN_API_KEYS. Separate from API_KEYS: the first API key was
 * shipped in the browser bundle until the v1 change, so read keys must never authorize writes.
 */
export const hasAdminKey = (request: Request) => matchesAny(request, process.env.ADMIN_API_KEYS);

/** Vercel cron sends `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set. */
export function isCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const token = bearer(request);
  return Boolean(secret && token && safeEqual(token, secret));
}
