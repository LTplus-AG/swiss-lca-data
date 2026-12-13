import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasAdminKey } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

// LOCK_TTL_S (store.ts) and the Slack busy retry are sized to this bound.
export const maxDuration = 60;
/**
 * POST { action: "approve" | "reject", version, current?: boolean }
 * Same effect as the Slack buttons. Approving an older stored version is a rollback;
 * `current: false` publishes it without making it current.
 */
export async function POST(request: Request) {
  if (!hasAdminKey(request)) return unauthorized();
  const { action, version, current } = ((await request.json().catch(() => null)) ?? {}) as {
    action?: string;
    version?: string;
    current?: unknown;
  };
  if ((action !== "approve" && action !== "reject") || typeof version !== "string" || (current !== undefined && typeof current !== "boolean")) {
    return NextResponse.json(
      { error: 'Body must be { action: "approve" | "reject", version: string, current?: boolean }' },
      { status: 400 },
    );
  }
  try {
    const result =
      action === "approve"
        ? await kbob().approve(version, { current: current !== false })
        : { record: await kbob().reject(version), current: false };
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
