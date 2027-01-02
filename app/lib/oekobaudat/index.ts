import { createHash } from "crypto";
import { promises as fs } from "fs";
import { gunzipSync, gzipSync } from "zlib";
import {
  ChecksumMismatchError,
  getPinnedOekobaudatRelease,
  OEKOBAUDAT_AFFILIATION_NOTICE,
  OEKOBAUDAT_SCOPE_NOTE,
  OEKOBAUDAT_SOURCE_NAME,
  OEKOBAUDAT_TERMS_URL,
  UnknownOekobaudatReleaseError,
  type OekobaudatReleasePin,
  type OekobaudatReleaseRecord,
} from "./releases";
import { oekobaudatFileStore, oekobaudatVercelStore, type OekobaudatStore } from "./store";

export * from "./releases";
export { oekobaudatFileStore, oekobaudatVercelStore, type OekobaudatStore } from "./store";

let cachedStore: OekobaudatStore | null = null;
let cachedDir: string | undefined;

/**
 * Resolve the active ÖKOBAUDAT store from the environment.
 * Uses a local directory store when `OEKOBAUDAT_STORE_DIR` or `KBOB_STORE_DIR`
 * is set; otherwise Vercel KV + Blob.
 */
export function oekobaudatStore(): OekobaudatStore {
  const dir = process.env.OEKOBAUDAT_STORE_DIR || process.env.KBOB_STORE_DIR;
  if (!cachedStore || cachedDir !== dir) {
    cachedDir = dir;
    cachedStore = dir ? oekobaudatFileStore(dir) : oekobaudatVercelStore();
  }
  return cachedStore;
}

export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface IngestOekobaudatOptions {
  /** Local CSV file to upload instead of downloading from oekobaudat.de. */
  filePath?: string;
  /** Override fetch implementation (tests). */
  fetchImpl?: typeof fetch;
  /** Override destination store (tests). */
  store?: OekobaudatStore;
  /** Override pinned release metadata (tests). */
  pin?: OekobaudatReleasePin;
  /** Override retrieval timestamp ISO string (tests). */
  retrievedAt?: string;
}

/**
 * Verify a pinned ÖKOBAUDAT release CSV byte-for-byte against its SHA-256,
 * produce a lossless gzip-compressed transfer copy verified to round-trip to
 * the exact same SHA-256, and persist both to storage.
 */
export async function ingestOekobaudatRelease(
  release: string,
  options: IngestOekobaudatOptions = {},
): Promise<OekobaudatReleaseRecord> {
  const pin = options.pin ?? getPinnedOekobaudatRelease(release);
  if (!pin) throw new UnknownOekobaudatReleaseError(release);

  const retrievedAt = options.retrievedAt ?? new Date().toISOString();
  let rawBytes: Buffer;
  if (options.filePath) {
    rawBytes = await fs.readFile(options.filePath);
  } else {
    const fetchFn = options.fetchImpl ?? fetch;
    const res = await fetchFn(pin.sourceUrl, {
      headers: { "User-Agent": "lcadata.ch-oekobaudat-mirror/1.0" },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new Error(`ÖKOBAUDAT download failed for ${pin.release}: HTTP ${res.status}`);
    }
    rawBytes = Buffer.from(await res.arrayBuffer());
  }

  const actualSha = sha256Hex(rawBytes);
  if (actualSha !== pin.sha256) {
    throw new ChecksumMismatchError(pin.release, pin.sha256, actualSha);
  }

  const gzipBytes = gzipSync(rawBytes, { level: 9 });
  const roundTripSha = sha256Hex(gunzipSync(gzipBytes));
  if (roundTripSha !== pin.sha256) {
    throw new ChecksumMismatchError(`${pin.release} (gzip round-trip)`, pin.sha256, roundTripSha);
  }

  const store = options.store ?? oekobaudatStore();
  return store.putRelease(
    {
      release: pin.release,
      uuid: pin.uuid,
      releaseDate: pin.releaseDate,
      retrievedAt,
      sha256: pin.sha256,
      sizeBytes: rawBytes.byteLength,
      gzipSizeBytes: gzipBytes.byteLength,
      contentType: pin.contentType,
      sourceName: OEKOBAUDAT_SOURCE_NAME,
      sourceUrl: pin.sourceUrl,
      termsUrl: OEKOBAUDAT_TERMS_URL,
      scopeNote: OEKOBAUDAT_SCOPE_NOTE,
    },
    rawBytes,
    gzipBytes,
  );
}

/** Public JSON metadata shape exposed alongside `/api/oekobaudat/releases/<release>`. */
export function publicReleaseMetadata(record: OekobaudatReleaseRecord) {
  return {
    release: record.release,
    uuid: record.uuid,
    releaseDate: record.releaseDate,
    retrievedAt: record.retrievedAt,
    sha256: record.sha256,
    sizeBytes: record.sizeBytes,
    gzipSizeBytes: record.gzipSizeBytes,
    contentType: record.contentType,
    sourceName: record.sourceName,
    sourceUrl: record.sourceUrl,
    termsUrl: record.termsUrl,
    scopeNote: record.scopeNote,
    affiliationNotice: OEKOBAUDAT_AFFILIATION_NOTICE,
    downloadPath: `/api/oekobaudat/releases/${encodeURIComponent(record.release)}`,
  };
}
