import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasAdminKey, isCron } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Daily KBOB check, called by the GitHub workflow `kbob-update` and the backup Vercel cron. Stores a new release as pending. */
export async function GET(request: Request) {
  if (!isCron(request) && !hasAdminKey(request)) return unauthorized();
  try {
    return NextResponse.json({ success: true, ...(await kbob().check()) });
  } catch (error) {
    return errorResponse(error);
  }
}
