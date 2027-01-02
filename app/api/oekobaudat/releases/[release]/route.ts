import { createHash } from "crypto";
import {
  getPinnedOekobaudatRelease,
  oekobaudatStore,
  publicReleaseMetadata,
  type OekobaudatReleaseRecord,
} from "@/lib/oekobaudat";

export const dynamic = "force-dynamic";

const IMMUTABLE_CACHE = "public, max-age=31536000, s-maxage=31536000, immutable";
const META_CACHE = "public, max-age=300, s-maxage=600, stale-while-revalidate=86400";

type Representation = "raw" | "gzip" | "meta";

function etagFor(record: OekobaudatReleaseRecord, repr: Representation): string {
  return `"${record.sha256}-${repr}"`;
}

function provenanceHeaders(record: OekobaudatReleaseRecord, repr: "raw" | "gzip"): Record<string, string> {
  return {
    ETag: etagFor(record, repr),
    "Cache-Control": IMMUTABLE_CACHE,
    Vary: "Accept-Encoding",
    "X-Oekobaudat-Release": record.release,
    "X-Oekobaudat-Sha256": record.sha256,
    "X-Oekobaudat-Retrieved-At": record.retrievedAt,
    "X-Oekobaudat-Source": record.sourceName,
    "X-Oekobaudat-Terms": record.termsUrl,
  };
}

/**
 * Negotiate `Accept-Encoding` per RFC 9110 §12.5.3 (q-values, wildcard `*`,
 * explicit `q=0` exclusions, and `406 Not Acceptable` when neither `gzip` nor
 * `identity` is acceptable).
 */
function negotiateEncoding(header: string | null): "gzip" | "raw" | "not-acceptable" {
  if (!header || !header.trim()) return "raw";
  const qValues = new Map<string, number>();
  for (const part of header.split(",")) {
    const segments = part.trim().split(";").map((s) => s.trim());
    const coding = segments[0]?.toLowerCase();
    if (!coding) continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      const m = /^q\s*=\s*(.+)$/i.exec(param);
      if (m) {
        const rawWeight = m[1].trim();
        if (/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(rawWeight)) {
          const parsed = Number(rawWeight);
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) q = parsed;
        }
      }
    }
    const prev = qValues.get(coding);
    if (prev === undefined || q > prev) qValues.set(coding, q);
  }

  const wildcard = qValues.get("*");
  const qGzip = qValues.has("gzip") ? qValues.get("gzip")! : (wildcard ?? 0);
  const qIdentity = qValues.has("identity") ? qValues.get("identity")! : (wildcard ?? 1);

  if (qGzip <= 0 && qIdentity <= 0) return "not-acceptable";
  if (qGzip > 0 && qGzip >= qIdentity) return "gzip";
  return "raw";
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return [...header.matchAll(/(?:W\/)?("[^"]*")/g)].some(([, tag]) => tag === etag);
}

async function resolveRecord(release: string, isHead: boolean): Promise<OekobaudatReleaseRecord | Response> {
  const pin = getPinnedOekobaudatRelease(release);
  if (!pin) {
    return isHead
      ? new Response(null, { status: 404 })
      : Response.json({ success: false, error: `Unknown ÖKOBAUDAT release: ${release}` }, { status: 404 });
  }
  const record = await oekobaudatStore().getRecord(pin.release);
  if (!record) {
    return isHead
      ? new Response(null, { status: 503, headers: { "Retry-After": "3600" } })
      : Response.json(
        {
          success: false,
          error: `ÖKOBAUDAT release ${pin.release} is pinned but has not been uploaded to storage yet.`,
        },
        { status: 503, headers: { "Retry-After": "3600" } },
      );
  }
  return record;
}

async function handleRelease(request: Request, release: string, method: "GET" | "HEAD"): Promise<Response> {
  const isHead = method === "HEAD";
  const resolved = await resolveRecord(release, isHead);
  if (resolved instanceof Response) return resolved;

  const url = new URL(request.url);
  if (url.searchParams.get("meta") === "1") {
    const body = JSON.stringify(publicReleaseMetadata(resolved));
    const etag = `"${createHash("sha256").update(body, "utf8").digest("hex")}-meta"`;
    const metaHeaders = {
      ETag: etag,
      "Cache-Control": META_CACHE,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body, "utf8")),
    };
    if (etagMatches(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": META_CACHE } });
    }
    return new Response(isHead ? null : body, { status: 200, headers: metaHeaders });
  }

  const negotiated = negotiateEncoding(request.headers.get("accept-encoding"));
  if (negotiated === "not-acceptable") {
    return isHead
      ? new Response(null, { status: 406, headers: { Vary: "Accept-Encoding" } })
      : Response.json(
        { success: false, error: "Acceptable encoding must allow gzip or identity." },
        { status: 406, headers: { Vary: "Accept-Encoding" } },
      );
  }

  const headers = provenanceHeaders(resolved, negotiated);
  if (etagMatches(request.headers.get("if-none-match"), headers.ETag)) {
    return new Response(null, { status: 304, headers });
  }

  // Raw uncompressed delivery in production redirects directly to the immutable Vercel Blob URL
  // so large CSV files bypass serverless function payload limits; HEAD mirrors 307 identically.
  if (negotiated === "raw" && resolved.blobUrl.startsWith("https://")) {
    return new Response(null, {
      status: 307,
      headers: { ...headers, Location: resolved.blobUrl },
    });
  }

  const store = oekobaudatStore();
  const stream = await store.openStream(resolved, negotiated);
  if (!stream) {
    return isHead
      ? new Response(null, { status: 404 })
      : Response.json(
        { success: false, error: `Stored ${negotiated} file missing for ${resolved.release}` },
        { status: 404 },
      );
  }

  const responseHeaders: Record<string, string> = {
    ...headers,
    "Content-Type": resolved.contentType,
    ...(negotiated === "gzip" ? { "Content-Encoding": "gzip" } : {}),
    "Content-Length": String(negotiated === "gzip" ? resolved.gzipSizeBytes : resolved.sizeBytes),
  };

  if (isHead) {
    await stream.cancel().catch(() => {});
    return new Response(null, { status: 200, headers: responseHeaders });
  }
  return new Response(stream, { status: 200, headers: responseHeaders });
}

/**
 * GET /api/oekobaudat/releases/<release>:
 * Serves the official BMWSB/BBSR ÖKOBAUDAT release CSV unmodified, byte-for-byte.
 * Pass `?meta=1` for the JSON metadata record (release, SHA-256, retrieval date, source, terms).
 */
export async function GET(request: Request, { params }: { params: Promise<{ release: string }> }) {
  const { release } = await params;
  try {
    return await handleRelease(request, release, "GET");
  } catch (error) {
    console.error("[oekobaudat]", error);
    return Response.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}

export async function HEAD(request: Request, { params }: { params: Promise<{ release: string }> }) {
  const { release } = await params;
  try {
    return await handleRelease(request, release, "HEAD");
  } catch (error) {
    console.error("[oekobaudat]", error);
    return new Response(null, { status: 500 });
  }
}
