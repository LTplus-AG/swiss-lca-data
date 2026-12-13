import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { validKey } from "./app/lib/auth";
import { rateLimiter } from "./app/middleware/rateLimit";

// Non-GET routes that skip the key check here and decide in the route.
const NO_KEY_CHECK = [
  "/api/slack/interactive", // Slack request signature
  "/api/export/excel", // stateless xlsx export for the site's own pages; stores nothing
];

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
  const key = validKey(request);
  const limited = rateLimiter(key ?? clientIp(request));
  if (limited.status === 429) return limited;

  const { pathname } = request.nextUrl;
  if (request.method === "GET" || request.method === "HEAD") {
    for (const [name, value] of Object.entries(CORS)) limited.headers.set(name, value);
    return limited;
  }
  if (NO_KEY_CHECK.includes(pathname) || process.env.NODE_ENV === "development" || key) return limited;
  return NextResponse.json({ error: "Invalid API key" }, { status: 403 });
}

/** Vercel sets x-forwarded-for; the first entry is the client. */
function clientIp(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

export const config = { matcher: ["/api/:path*"] };
