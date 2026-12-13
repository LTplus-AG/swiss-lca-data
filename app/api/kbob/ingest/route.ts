import { NextResponse } from "next/server";
import { kbob, UnknownVersionError } from "@/lib/kbob";
import { isAdmin } from "@/api/kbob/lib/auth";

export const maxDuration = 60;

/** POST { version: "8.02" } stores that KBOB release as pending. Approve it separately. */
export async function POST(request: Request) {
  if (!isAdmin(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { version } = (await request.json().catch(() => ({}))) as { version?: string };
  if (typeof version !== "string") {
    const publications = await kbob().listPublications();
    return NextResponse.json(
      { error: "Body must be { version: string }", available: publications.map((p) => p.version) },
      { status: 400 },
    );
  }
  try {
    const { record, warnings } = await kbob().ingestVersion(version);
    return NextResponse.json({ success: true, record, warnings });
  } catch (error) {
    const status = error instanceof UnknownVersionError ? 404 : 500;
    return NextResponse.json({ success: false, error: (error as Error).message }, { status });
  }
}
