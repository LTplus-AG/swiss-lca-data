import { NextResponse } from "next/server";
import { kbob, UnknownVersionError } from "@/lib/kbob";
import { isAdmin } from "@/api/kbob/lib/auth";

/**
 * POST { action: "approve" | "reject", version, current?: boolean }
 * Same effect as the Slack buttons. Approving an older stored version is a rollback;
 * `current: false` publishes it without making it current.
 */
export async function POST(request: Request) {
  if (!isAdmin(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const { action, version, current } = body as { action?: string; version?: string; current?: boolean };
  if ((action !== "approve" && action !== "reject") || typeof version !== "string") {
    return NextResponse.json({ error: 'Body must be { action: "approve" | "reject", version: string }' }, { status: 400 });
  }
  try {
    const record =
      action === "approve" ? await kbob().approve(version, { current: current !== false }) : await kbob().reject(version);
    return NextResponse.json({ success: true, record, state: await kbob().getState() });
  } catch (error) {
    const status = error instanceof UnknownVersionError ? 404 : 409;
    return NextResponse.json({ success: false, error: (error as Error).message }, { status });
  }
}
