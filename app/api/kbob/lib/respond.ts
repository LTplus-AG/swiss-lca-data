import { NextResponse } from "next/server";
import { ConflictError, KbobUnreachableError, UnknownVersionError } from "@/lib/kbob";

export const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/**
 * Unknown version -> 404, state conflict -> 409, KBOB unreachable -> 502 (logged), anything else -> 500,
 * logged, with no internals in the body.
 */
export function errorResponse(error: unknown) {
  const status =
    error instanceof UnknownVersionError ? 404
    : error instanceof ConflictError ? 409
    : error instanceof KbobUnreachableError ? 502
    : 500;
  if (status >= 500) console.error("[kbob]", error);
  const message = status === 500 ? "Internal error" : (error as Error).message;
  return NextResponse.json({ success: false, error: message }, { status });
}
