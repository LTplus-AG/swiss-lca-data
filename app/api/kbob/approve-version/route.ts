import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasApiKey } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

/**
 * POST { action: "approve" | "reject", version, current?: boolean }
 * Same effect as the Slack buttons. Approving an older stored version is a rollback;
 * `current: false` publishes it without making it current.
 */
export async function POST(request: Request) {
  if (!hasApiKey(request)) return unauthorized();
  const { action, version, current } = (await request.json().catch(() => ({}))) as {
    action?: string;
    version?: string;
    current?: boolean;
  };
  if ((action !== "approve" && action !== "reject") || typeof version !== "string") {
    return NextResponse.json({ error: 'Body must be { action: "approve" | "reject", version: string }' }, { status: 400 });
  }
  try {
    const record =
      action === "approve" ? await kbob().approve(version, { current: current !== false }) : await kbob().reject(version);
    return NextResponse.json({ success: true, record });
  } catch (error) {
    return errorResponse(error, 409);
  }
}
