import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasAdminKey } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

// LOCK_TTL_S (store.ts) is sized to this bound.
export const maxDuration = 60;
/**
 * POST { action: "approve" | "reject", version, current?: boolean | "unless-older", onlyPending?: boolean }
 * Approving an older stored version is a rollback; `current: false` publishes it without making it
 * current. The GitHub approval job sends `current: "unless-older", onlyPending: true`: it acts only on
 * a pending record and never moves current to an older label (rules in pipeline.ts `approve`).
 * An approve answer's `superseded` says another file answers for the label; `replaced` says KBOB
 * serves another file under it (only with "unless-older", the only mode that asks KBOB).
 */
export async function POST(request: Request) {
  if (!hasAdminKey(request)) return unauthorized();
  const { action, version, current, onlyPending } = ((await request.json().catch(() => null)) ?? {}) as {
    action?: string;
    version?: string;
    current?: unknown;
    onlyPending?: unknown;
  };
  if (
    (action !== "approve" && action !== "reject") ||
    typeof version !== "string" ||
    (current !== undefined && typeof current !== "boolean" && current !== "unless-older") ||
    (onlyPending !== undefined && typeof onlyPending !== "boolean")
  ) {
    return NextResponse.json(
      {
        error:
          'Body must be { action: "approve" | "reject", version: string, current?: boolean | "unless-older", onlyPending?: boolean }',
      },
      { status: 400 },
    );
  }
  try {
    const result =
      action === "approve"
        ? await kbob().approve(version, { current, onlyPending })
        : { record: await kbob().reject(version, { onlyPending }), current: false };
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
