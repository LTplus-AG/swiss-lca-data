import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { hasAdminKey, hasApiKey } from "./app/lib/auth";
import { rateLimiter } from "./app/middleware/rateLimit";

// These authenticate in the route: the Vercel cron (CRON_SECRET) and Slack
// (request signature). A blanket API-key check here used to answer 403 to
// both, which is why the daily KBOB check never ran.
const SELF_AUTHENTICATED = ["/api/cron/", "/api/slack/interactive"];

export function middleware(request: NextRequest) {
  const limited = rateLimiter(request);
  if (limited.status === 429) return limited;

  const { pathname } = request.nextUrl;
  if (SELF_AUTHENTICATED.some((prefix) => pathname.startsWith(prefix))) return NextResponse.next();
  if (process.env.NODE_ENV === "development" || hasApiKey(request) || hasAdminKey(request)) return NextResponse.next();
  return NextResponse.json({ error: "Invalid API key" }, { status: 403 });
}

export const config = { matcher: ["/api/:path*"] };
