import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { hasAdminKey } from "@/lib/auth";
import { errorResponse, unauthorized } from "@/api/kbob/lib/respond";

export const maxDuration = 60;

/** POST { version: "8.02" } stores that KBOB release as pending. Approve it separately. */
export async function POST(request: Request) {
  if (!hasAdminKey(request)) return unauthorized();
  const { version } = ((await request.json().catch(() => null)) ?? {}) as { version?: string };
  try {
    if (typeof version !== "string") {
      const available = await kbob()
        .listPublications()
        .then((list) => list.map((p) => p.version))
        .catch(() => undefined); // the 400 must not depend on kbob.admin.ch being up
      return NextResponse.json({ error: "Body must be { version: string }", available }, { status: 400 });
    }
    return NextResponse.json({ success: true, ...(await kbob().ingestVersion(version)) });
  } catch (error) {
    return errorResponse(error);
  }
}
