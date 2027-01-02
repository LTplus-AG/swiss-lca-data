import {
  getPinnedOekobaudatRelease,
  oekobaudatStore,
  publicReleaseMetadata,
  type OekobaudatReleaseRecord,
} from "@/lib/oekobaudat";

export const dynamic = "force-dynamic";

const IMMUTABLE_CACHE = "public, max-age=31536000, s-maxage=31536000, immutable";

function provenanceHeaders(record: OekobaudatReleaseRecord): Record<string, string> {
  return {
    ETag: `"${record.sha256}"`,
    "Cache-Control": IMMUTABLE_CACHE,
    Vary: "Accept-Encoding",
    "X-Oekobaudat-Release": record.release,
    "X-Oekobaudat-Sha256": record.sha256,
    "X-Oekobaudat-Retrieved-At": record.retrievedAt,
    "X-Oekobaudat-Source": record.sourceName,
    "X-Oekobaudat-Terms": record.termsUrl,
  };
}

function acceptsGzip(request: Request): boolean {
  const header = request.headers.get("accept-encoding") ?? "";
  return /(?:^|,)\s*gzip\b/i.test(header);
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return [...header.matchAll(/(?:W\/)?("[^"]*")/g)].some(([, tag]) => tag === etag);
}

async function resolveRecord(release: string): Promise<OekobaudatReleaseRecord | Response> {
  const pin = getPinnedOekobaudatRelease(release);
  if (!pin) {
    return Response.json({ success: false, error: `Unknown ÖKOBAUDAT release: ${release}` }, { status: 404 });
  }
  const record = await oekobaudatStore().getRecord(pin.release);
  if (!record) {
    return Response.json(
      {
        success: false,
        error: `ÖKOBAUDAT release ${pin.release} is pinned but has not been uploaded to storage yet.`,
      },
      { status: 503, headers: { "Retry-After": "3600" } },
    );
  }
  return record;
}

/**
 * GET /api/oekobaudat/releases/<release>:
 * Serves the official BMWSB/BBSR ÖKOBAUDAT release CSV unmodified, byte-for-byte.
 * Pass `?meta=1` for the JSON metadata record (release, SHA-256, retrieval date, source, terms).
 *
 * Clients accepting gzip receive the pre-compressed lossless copy (`Content-Encoding: gzip`),
 * which decompresses byte-for-byte to the pinned SHA-256 (~7.1 MB vs 52.3 MB for OBD_2024_III).
 * Non-gzip clients on Vercel redirect directly to the immutable public Blob URL.
 */
export async function GET(request: Request, { params }: { params: Promise<{ release: string }> }) {
  const { release } = await params;
  try {
    const resolved = await resolveRecord(release);
    if (resolved instanceof Response) return resolved;

    const url = new URL(request.url);
    if (url.searchParams.get("meta") === "1") {
      return Response.json(publicReleaseMetadata(resolved), {
        headers: {
          ETag: `"${resolved.sha256}"`,
          "Cache-Control": IMMUTABLE_CACHE,
        },
      });
    }

    const headers = provenanceHeaders(resolved);
    if (etagMatches(request.headers.get("if-none-match"), headers.ETag)) {
      return new Response(null, { status: 304, headers });
    }

    const store = oekobaudatStore();
    if (acceptsGzip(request)) {
      const stream = await store.openStream(resolved, "gzip");
      if (!stream) {
        return Response.json({ success: false, error: `Stored gzip blob missing for ${resolved.release}` }, { status: 503 });
      }
      return new Response(stream, {
        status: 200,
        headers: {
          ...headers,
          "Content-Type": resolved.contentType,
          "Content-Encoding": "gzip",
          "Content-Length": String(resolved.gzipSizeBytes),
        },
      });
    }

    // Raw uncompressed delivery: redirect directly to Vercel Blob CDN in production so the 52 MB
    // CSV bypasses serverless function payload limits; stream directly from disk in local fileStore.
    if (resolved.blobUrl.startsWith("https://")) {
      return new Response(null, {
        status: 307,
        headers: { ...headers, Location: resolved.blobUrl },
      });
    }

    const stream = await store.openStream(resolved, "raw");
    if (!stream) {
      return Response.json({ success: false, error: `Stored CSV missing for ${resolved.release}` }, { status: 503 });
    }
    return new Response(stream, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": resolved.contentType,
        "Content-Length": String(resolved.sizeBytes),
      },
    });
  } catch (error) {
    console.error("[oekobaudat]", error);
    return Response.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}

export async function HEAD(request: Request, { params }: { params: Promise<{ release: string }> }) {
  const { release } = await params;
  try {
    const resolved = await resolveRecord(release);
    if (resolved instanceof Response) return resolved;

    const headers = provenanceHeaders(resolved);
    if (etagMatches(request.headers.get("if-none-match"), headers.ETag)) {
      return new Response(null, { status: 304, headers });
    }

    const gz = acceptsGzip(request);
    return new Response(null, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": resolved.contentType,
        ...(gz ? { "Content-Encoding": "gzip" } : {}),
        "Content-Length": String(gz ? resolved.gzipSizeBytes : resolved.sizeBytes),
      },
    });
  } catch (error) {
    console.error("[oekobaudat]", error);
    return new Response(null, { status: 500 });
  }
}
