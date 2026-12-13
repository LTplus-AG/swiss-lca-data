import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasAdminKey } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

export const maxDuration = 60;

/** Run the daily check now. */
export async function POST(request: Request) {
  if (!hasAdminKey(request)) return unauthorized();
  try {
    return NextResponse.json({ success: true, ...(await kbob().check()) });
  } catch (error) {
    return errorResponse(error);
  }
}
