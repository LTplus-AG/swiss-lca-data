import { createHash } from "crypto";
import { kbob, PARSER_REVISION, parserRevisionOf, UnknownVersionError, type VersionRecord } from "@/lib/kbob";
import { kbobLabel, toLcaDataset } from "@/lib/kbob/lcadata";
import { errorResponse } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";

/**
 * GET /api/kbob/datasets/<key>: one KBOB edition as a `lcadata/dataset@1` document, the shape
 * @ifc-lite/lca's `parseDataset` reads. `<key>` is a KBOB label ("9.0"), the long edition key
 * ("2009-1-2022-v9.0"), or "current" / "latest". The document's `version` is always the long key,
 * which @ifc-lite/lca pins on. Free to fetch and cache; see /terms.
 *
 * A label can be re-published (a KBOB re-upload, or a parser fix), so a pinned key is cached for
 * minutes, not forever. Clients revalidate with the ETag.
 */
export async function GET(request: Request, { params }: { params: Promise<{ version: string }> }) {
  const { version: key } = await params;
  try {
    const latest = key === "current" || key === "latest";
    const label = latest ? "current" : kbobLabel(key);
    if (!label) throw new UnknownVersionError(key);
    const record = await kbob().getRecord(label);
    // As loadMaterials: no current version is a fault (500), never an answer clients might cache.
    if (!record) throw latest ? new Error("No approved KBOB version is current yet.") : new UnknownVersionError(key);
    // Older parser revisions stored wrong density units and footnote marks in names. Serve nothing
    // rather than that; the file needs re-ingesting and approving (README "Dataset documents").
    // The legacy materials routes keep serving such records unchanged: their clients predate this fix.
    if (parserRevisionOf(record.id) < PARSER_REVISION) {
      return Response.json(
        {
          success: false,
          error: `KBOB ${record.version} is served from ${record.id}, read by an older parser. Re-ingest the file and approve the new record (as current, if this one is current).`,
        },
        { status: 503, headers: { "Retry-After": "3600" } },
      );
    }
    const { body, etag } = await built(record);
    const headers = { ETag: etag, "Cache-Control": "public, max-age=300, s-maxage=600, stale-while-revalidate=86400" };
    if (matches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
    return new Response(body, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  } catch (error) {
    return errorResponse(error);
  }
}

/** If-None-Match uses weak comparison (RFC 9110 13.1.2): `*`, or any listed tag with or without `W/`. */
function matches(header: string | null, etag: string) {
  if (!header) return false;
  if (header.trim() === "*") return true;
  // Quoted tags may contain commas, so read the tags themselves rather than splitting on commas.
  return [...header.matchAll(/(?:W\/)?("[^"]*")/g)].some(([, tag]) => tag === etag);
}

/** A stored record never changes, so a warm function builds each record's document once. */
const documents = new Map<string, { body: string; etag: string }>();

async function built(record: VersionRecord) {
  let doc = documents.get(record.id);
  if (!doc) {
    const { dataset, legacy } = await kbob().getStoredFiles(record);
    const body = JSON.stringify(toLcaDataset(dataset, legacy));
    doc = { body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"` };
    documents.set(record.id, doc);
  }
  return doc;
}
