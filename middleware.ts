import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { validateApiKey } from "./app/middleware/apiKey";
import { rateLimiter } from "./app/middleware/rateLimit";

// Routes that authenticate themselves: the Vercel cron (CRON_SECRET) and
// Slack (request signature). The API-key check here used to answer 403 to
// both, which is why the daily KBOB check never ran.
const SELF_AUTHENTICATED = ["/api/cron/", "/api/slack/interactive"];

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const limited = rateLimiter(request);
  if (limited.status === 429) return limited;

  if (SELF_AUTHENTICATED.some((prefix) => pathname.startsWith(prefix))) return NextResponse.next();
  if (process.env.NODE_ENV === "development") return NextResponse.next();

  const keyCheck = validateApiKey(request);
  return keyCheck.status === 403 ? keyCheck : NextResponse.next();
}

export const config = { matcher: ["/api/:path*"] };
