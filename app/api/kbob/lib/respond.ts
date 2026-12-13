import { NextResponse } from "next/server";
import { UnknownVersionError } from "@/lib/kbob";

export const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/** Unknown version -> 404, anything else -> `status`. */
export function errorResponse(error: unknown, status = 500) {
  const message = error instanceof Error ? error.message : String(error);
  if (status >= 500) console.error("[kbob]", error);
  return NextResponse.json({ success: false, error: message }, { status: error instanceof UnknownVersionError ? 404 : status });
}
