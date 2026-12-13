import { NextResponse } from "next/server";
import { ConflictError, UnknownVersionError } from "@/lib/kbob";

export const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/** Unknown version -> 404, state conflict -> 409, anything else -> 500 (and logged). */
export function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const status = error instanceof UnknownVersionError ? 404 : error instanceof ConflictError ? 409 : 500;
  if (status === 500) console.error("[kbob]", error);
  return NextResponse.json({ success: false, error: message }, { status });
}

/** For a version loadMaterials did not find. Not an empty success: clients would cache it as valid. */
export const unknownVersion = (version: string | null) => errorResponse(new UnknownVersionError(version ?? ""));
