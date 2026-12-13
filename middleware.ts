import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { hasAdminKey, hasApiKey, presentedKeys } from "./app/lib/auth";
import { rateLimiter } from "./app/middleware/rateLimit";

// These authenticate in the route: the Vercel cron (CRON_SECRET) and Slack
// (request signature). A blanket API-key check here used to answer 403 to
// both, which is why the daily KBOB check never ran.
const SELF_AUTHENTICATED = ["/api/cron/", "/api/slack/interactive"];
// Stateless xlsx export for the site's own pages; it reads and writes nothing.
const PUBLIC_POST = ["/api/export/excel"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type",
  "Access-Control-Max-Age": "86400",
};

/**
 * KBOB data is public: GET and HEAD need no key. Everything else needs a key
 * here, and the admin routes check for an admin key themselves.
 */
export function middleware(request: NextRequest) {
  if (request.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: CORS });

  // Only a valid key gets its own rate-limit bucket; anything else counts against the IP.
  const key = hasApiKey(request) || hasAdminKey(request) ? presentedKeys(request).join(",") : null;
  const limited = rateLimiter(request, key ?? clientIp(request));
  if (limited.status === 429) return limited;

  const { pathname } = request.nextUrl;
  if (request.method === "GET" || request.method === "HEAD") {
    for (const [name, value] of Object.entries(CORS)) limited.headers.set(name, value);
    return limited;
  }
  if (SELF_AUTHENTICATED.some((prefix) => pathname.startsWith(prefix))) return limited;
  if (PUBLIC_POST.includes(pathname)) return limited;
  if (process.env.NODE_ENV === "development" || key) return limited;
  return NextResponse.json({ error: "Invalid API key" }, { status: 403 });
}

/** Vercel sets x-forwarded-for; the first entry is the client. */
function clientIp(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

export const config = { matcher: ["/api/:path*"] };
