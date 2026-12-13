import { timingSafeEqual } from "crypto";

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function bearer(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : null;
}

/** Admin routes: a key from API_KEYS as Bearer token or x-api-key. */
export function isAdmin(request: Request) {
  const keys = (process.env.API_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  const given = [bearer(request), request.headers.get("x-api-key")?.trim()].filter(Boolean) as string[];
  return given.some((g) => keys.some((k) => safeEqual(g, k)));
}

/** Vercel cron sends `Authorization: Bearer $CRON_SECRET` when CRON_SECRET is set. */
export function isCron(request: Request) {
  const secret = process.env.CRON_SECRET;
  const token = bearer(request);
  return Boolean(secret && token && safeEqual(token, secret));
}
