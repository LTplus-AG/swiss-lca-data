// Credential checks for the API. Plain JS so middleware (edge) and routes (node) share them.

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

/** A key from API_KEYS as `Authorization: Bearer <key>` or `x-api-key`. */
export function hasApiKey(request: Request): boolean {
  const keys = (process.env.API_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const given = [bearer(request), request.headers.get("x-api-key")?.trim()].filter((k): k is string => Boolean(k));
  return given.some((g) => keys.some((k) => safeEqual(g, k)));
}

/** Vercel cron sends `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set. */
export function isCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const token = bearer(request);
  return Boolean(secret && token && safeEqual(token, secret));
}
