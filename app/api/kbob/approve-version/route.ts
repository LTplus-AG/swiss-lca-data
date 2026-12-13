import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasAdminKey } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

// LOCK_TTL_S (store.ts) is sized to this bound.
export const maxDuration = 60;
/**
 * POST { action: "approve" | "reject", version, current?: boolean | "unless-older", onlyPending?: boolean,
 *        expectCurrent?: string | null }
 * Options and answer (`superseded`, `replaced`) as in `kbob().approve`. The GitHub approval job sends
 * `current: "unless-older", onlyPending: true` and the check's `baseline` as `expectCurrent`.
 */
export async function POST(request: Request) {
  if (!hasAdminKey(request)) return unauthorized();
  const { action, version, current, onlyPending, expectCurrent } = ((await request.json().catch(() => null)) ?? {}) as {
    action?: string;
    version?: string;
    current?: unknown;
    onlyPending?: unknown;
    expectCurrent?: unknown;
  };
  if (
    (action !== "approve" && action !== "reject") ||
    typeof version !== "string" ||
    (current !== undefined && typeof current !== "boolean" && current !== "unless-older") ||
    (onlyPending !== undefined && typeof onlyPending !== "boolean") ||
    (expectCurrent !== undefined && expectCurrent !== null && typeof expectCurrent !== "string")
  ) {
    return NextResponse.json(
      {
        error:
          'Body must be { action: "approve" | "reject", version: string, current?: boolean | "unless-older", onlyPending?: boolean, expectCurrent?: string | null }',
      },
      { status: 400 },
    );
  }
  try {
    const result =
      action === "approve"
        ? await kbob().approve(version, { current, onlyPending, expectCurrent })
        : { record: await kbob().reject(version, { onlyPending }), current: false };
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
