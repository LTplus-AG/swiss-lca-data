import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { adminKey } from "./app/lib/auth";
import { rateLimiter } from "./app/middleware/rateLimit";

// Non-GET routes that skip the key check here and decide in the route.
const NO_KEY_CHECK = [
  "/api/export/excel", // stateless xlsx export for the site's own pages; stores nothing
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type, If-None-Match",
  "Access-Control-Expose-Headers":
    "ETag, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Oekobaudat-Release, X-Oekobaudat-Sha256, X-Oekobaudat-Retrieved-At, X-Oekobaudat-Source, X-Oekobaudat-Terms",
  "Access-Control-Max-Age": "86400",
};

/**
 * KBOB data is public: GET and HEAD need no key. Everything else needs an admin
 * key here (except NO_KEY_CHECK), and the admin routes check it again themselves.
 */
export function middleware(request: NextRequest) {
  // Preflights are answered here and not counted: they carry no data and do no work.
  if (request.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: CORS });

  if (request.method === "GET" || request.method === "HEAD") {
    // Reads count against the client IP even with a key: reads need none, and the old
    // bundled key must not give anyone a shared bucket to exhaust. ÖKOBAUDAT gets its
    // own counter so large CSV fetches do not exhaust the KBOB quota for the same IP.
    const ip = clientIp(request);
    const bucket = request.nextUrl.pathname.startsWith("/api/oekobaudat/") ? `oekobaudat:${ip}` : ip;
    const limited = rateLimiter(bucket);
    // CORS on a 429 too, so browser clients can read the status and Retry-After.
    for (const [name, value] of Object.entries(CORS)) limited.headers.set(name, value);
    return limited;
  }

  const key = adminKey(request);
  const limited = rateLimiter(key ?? clientIp(request));
  if (limited.status === 429) return limited;

  const { pathname } = request.nextUrl;
  if (NO_KEY_CHECK.includes(pathname) || process.env.NODE_ENV === "development" || key) return limited;
  return NextResponse.json({ error: "Invalid API key" }, { status: 403 });
}

/**
 * Vercel sets x-real-ip (and overwrites x-forwarded-for) to the client address.
 * Off Vercel these headers come from the client, so the limit is only as good as the proxy.
 */
function clientIp(request: NextRequest) {
  return request.headers.get("x-real-ip") || request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

export const config = { matcher: ["/api/:path*"] };
