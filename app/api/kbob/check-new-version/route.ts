import { GET as check } from "@/api/cron/kbob/route";

export const maxDuration = 60;

/** Manual trigger of the daily check, with an admin key. */
export function POST(request: Request) {
  return check(request);
}
