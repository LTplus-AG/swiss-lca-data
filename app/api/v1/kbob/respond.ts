import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";

/**
 * Content behind a record id never changes, but a record can be unpublished,
 * so even id responses are cached for a day, not forever. Labels and "current" move.
 */
const BY_ID = "public, max-age=86400, s-maxage=86400";
export const MOVING = "public, max-age=0, s-maxage=300, stale-while-revalidate=3600";

/**
 * The v1 dataset for `ref` (record id, KBOB label, or "current").
 * `download` adds a Content-Disposition so browsers save it as a file.
 */
export async function datasetResponse(ref: string, { download = false } = {}) {
  try {
    const dataset = await kbob().getDataset(ref);
    if (!dataset) {
      return NextResponse.json({ error: `No published KBOB dataset "${ref}".` }, { status: 404 });
    }
    const byId = dataset.id === ref;
    // A download URL names one immutable file, so it only answers to a record id.
    if (download && !byId) return NextResponse.json({ error: `"${ref}" is not a dataset id.` }, { status: 404 });
    const headers: Record<string, string> = { "Cache-Control": byId ? BY_ID : MOVING };
    if (download) headers["Content-Disposition"] = `attachment; filename="kbob-${dataset.id}.json"`;
    return NextResponse.json(dataset, { headers });
  } catch (error) {
    return v1Error(error);
  }
}

/** v1 errors are always `{ error }`, as docs/kbob-dataset-v1.md says. */
export function v1Error(error: unknown) {
  console.error("[kbob v1]", error);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}
