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

/** The ADMIN_API_KEYS key a request presents (`Authorization: Bearer` or `x-api-key`), or null. */
export function adminKey(request: Request): string | null {
  const keys = (process.env.ADMIN_API_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const presented = [bearer(request), request.headers.get("x-api-key")?.trim()];
  return presented.find((g): g is string => Boolean(g) && keys.some((k) => safeEqual(g!, k))) ?? null;
}
export const hasAdminKey = (request: Request) => adminKey(request) !== null;

/** The kbob-update workflow and Vercel cron send `Authorization: Bearer $CRON_SECRET`. */
export function isCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const token = bearer(request);
  return Boolean(secret && token && safeEqual(token, secret));
}
