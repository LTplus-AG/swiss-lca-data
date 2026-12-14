import { createHash } from "crypto";
import { kbob, PARSER_REVISION, parserRevisionOf, UnknownVersionError, type KbobDataset, type LegacyMaterial } from "@/lib/kbob";
import { editionKey, kbobLabel, toLcaDataset } from "@/lib/kbob/lcadata";
import { errorResponse } from "@/api/kbob/lib/respond";

export const dynamic = "force-dynamic";

/**
 * GET /api/kbob/datasets/<key>: one KBOB edition as a `lcadata/dataset@1` document, the shape
 * @ifc-lite/lca's `parseDataset` reads. `<key>` is a KBOB label ("9.0"), the long edition key
 * ("2009-1-2022-v9.0"), or "current" / "latest". The document's `version` echoes an explicit key
 * as asked, and is the long key for current. Free to fetch and cache; see /terms.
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
    const files = await kbob().getStoredFiles(label);
    // As loadMaterials: no current version is a fault (500), never an answer clients might cache.
    if (!files) throw latest ? new Error("No approved KBOB version is current yet.") : new UnknownVersionError(key);
    // Older parser revisions stored wrong density units and footnote marks in names. Serve nothing
    // rather than that; the file needs re-ingesting and approving (README "Dataset documents").
    if (parserRevisionOf(files.record.id) < PARSER_REVISION) {
      return Response.json(
        { success: false, error: `KBOB ${files.dataset.source.version} was read by an older parser and awaits re-ingest (${files.record.id}).` },
        { status: 503, headers: { "Retry-After": "3600" } },
      );
    }
    const { body, etag } = built(files, latest ? editionKey(files.dataset.source.version) : key);
    const headers = { ETag: etag, "Cache-Control": "public, max-age=300, s-maxage=600, stale-while-revalidate=86400" };
    if (request.headers.get("if-none-match")?.split(/\s*,\s*/).includes(etag)) return new Response(null, { status: 304, headers });
    return new Response(body, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  } catch (error) {
    return errorResponse(error);
  }
}

/** A stored record never changes, so a warm function builds each (record, key) document once. */
const documents = new Map<string, { body: string; etag: string }>();

function built({ record, dataset, legacy }: { record: { id: string }; dataset: KbobDataset; legacy: LegacyMaterial[] }, version: string) {
  const id = `${record.id} ${version}`;
  let doc = documents.get(id);
  if (!doc) {
    const body = JSON.stringify(toLcaDataset(dataset, legacy, version));
    doc = { body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"` };
    documents.set(id, doc);
  }
  return doc;
}
