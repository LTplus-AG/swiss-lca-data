import { createHash, randomUUID } from "crypto";
import { createReadStream, promises as fs } from "fs";
import path from "path";
import { Readable } from "stream";
import { gunzipSync } from "zlib";
import { ChecksumMismatchError, type OekobaudatReleaseRecord } from "./releases";

/**
 * Storage for immutable, unmodified ÖKOBAUDAT release CSVs and their metadata records.
 * Follows the same dual-backend architecture as KBOB: local directory for development/CI
 * (`OEKOBAUDAT_STORE_DIR` or `KBOB_STORE_DIR`), and Vercel KV + Vercel Blob in production.
 */
export interface OekobaudatStore {
  listRecords(): Promise<OekobaudatReleaseRecord[]>;
  getRecord(release: string): Promise<OekobaudatReleaseRecord | null>;
  putRelease(
    record: Omit<OekobaudatReleaseRecord, "blobUrl" | "gzipBlobUrl">,
    rawBytes: Buffer,
    gzipBytes: Buffer,
  ): Promise<OekobaudatReleaseRecord>;
  openStream(record: OekobaudatReleaseRecord, encoding: "raw" | "gzip"): Promise<ReadableStream<Uint8Array> | null>;
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Fresh attempt directory per upload so retries after a half-finished upload never collide. */
const attemptPrefix = (release: string, sha256Hex: string) =>
  `oekobaudat/v1/${release}-${sha256Hex.slice(0, 12)}/${randomUUID()}`;

function verifyReadback(release: string, expectedSha: string, rawBytes: Buffer, gzipBytes: Buffer): void {
  const actualRaw = sha256(rawBytes);
  if (actualRaw !== expectedSha) {
    throw new ChecksumMismatchError(`${release} (uploaded raw read-back)`, expectedSha, actualRaw);
  }
  const actualUnpacked = sha256(gunzipSync(gzipBytes));
  if (actualUnpacked !== expectedSha) {
    throw new ChecksumMismatchError(`${release} (uploaded gzip read-back)`, expectedSha, actualUnpacked);
  }
}

export function oekobaudatFileStore(dir: string): OekobaudatStore {
  const file = (...parts: string[]) => path.join(dir, ...parts);
  const readJson = async <T>(p: string): Promise<T | null> => {
    try {
      return JSON.parse(await fs.readFile(p, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const writeAtomic = async (p: string, data: Buffer | string) => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, p);
  };
  const fromUrl = (url: string) => file(url.replace(/^file:\/\//, ""));

  return {
    async listRecords() {
      const names = await fs.readdir(file("oekobaudat", "records")).catch(() => [] as string[]);
      const items = await Promise.all(
        names
          .filter((n) => n.endsWith(".json"))
          .map((n) => readJson<OekobaudatReleaseRecord>(file("oekobaudat", "records", n))),
      );
      return items
        .filter((r): r is OekobaudatReleaseRecord => r !== null)
        .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
    },

    getRecord: (release) => readJson<OekobaudatReleaseRecord>(file("oekobaudat", "records", `${release}.json`)),

    async putRelease(meta, rawBytes, gzipBytes) {
      const prefix = attemptPrefix(meta.release, meta.sha256);
      const rawRel = `${prefix}/${meta.release}.csv`;
      const gzRel = `${prefix}/${meta.release}.csv.gz`;
      const written: string[] = [];
      try {
        await writeAtomic(file(rawRel), rawBytes);
        written.push(`file://${rawRel}`);
        await writeAtomic(file(gzRel), gzipBytes);
        written.push(`file://${gzRel}`);
        const readRaw = await fs.readFile(file(rawRel));
        const readGz = await fs.readFile(file(gzRel));
        verifyReadback(meta.release, meta.sha256, readRaw, readGz);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${msg}${written.length > 0 ? ` (leftover uploaded files: ${written.join(", ")})` : ""}`,
        );
      }
      const record: OekobaudatReleaseRecord = {
        ...meta,
        blobUrl: `file://${rawRel}`,
        gzipBlobUrl: `file://${gzRel}`,
      };
      await writeAtomic(file("oekobaudat", "records", `${meta.release}.json`), JSON.stringify(record, null, 2));
      return record;
    },

    async openStream(record, encoding) {
      const target = fromUrl(encoding === "gzip" ? record.gzipBlobUrl : record.blobUrl);
      try {
        await fs.access(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      return Readable.toWeb(createReadStream(target)) as ReadableStream<Uint8Array>;
    },
  };
}

const RELEASES_KEY = "oekobaudat:v1:releases";

export interface VercelStoreDeps {
  put?: (
    pathname: string,
    body: Buffer,
    options: { access: "public"; contentType: string; addRandomSuffix: boolean; cacheControlMaxAge: number },
  ) => Promise<{ url: string }>;
  fetch?: typeof fetch;
  kv?: {
    hgetall(key: string): Promise<Record<string, OekobaudatReleaseRecord> | null>;
    hget(key: string, field: string): Promise<OekobaudatReleaseRecord | null>;
    hset(key: string, entries: Record<string, OekobaudatReleaseRecord>): Promise<number>;
  };
}

/**
 * Vercel KV holds release records; Vercel Blob holds the immutable CSV and gzip blobs.
 * Uploads sequentially into a fresh attempt prefix, downloads and SHA-256 verifies both
 * blobs (raw and unpacked gzip), and writes KV only after both checks pass.
 */
export function oekobaudatVercelStore(deps: VercelStoreDeps = {}): OekobaudatStore {
  const getKv = async () => {
    if (deps.kv) return deps.kv;
    const { kv } = await import("@vercel/kv");
    return {
      hgetall: (key: string) => kv.hgetall<Record<string, OekobaudatReleaseRecord>>(key),
      hget: (key: string, field: string) => kv.hget<OekobaudatReleaseRecord>(key, field),
      hset: (key: string, entries: Record<string, OekobaudatReleaseRecord>) => kv.hset(key, entries),
    };
  };
  const getPut = async () => deps.put ?? (await import("@vercel/blob")).put;
  const fetchFn = deps.fetch ?? globalThis.fetch;

  const downloadBuffer = async (url: string): Promise<Buffer> => {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Blob read-back ${url} failed: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };

  return {
    async listRecords() {
      const map = await (await getKv()).hgetall(RELEASES_KEY);
      return Object.values(map ?? {}).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
    },

    async getRecord(release) {
      return (await (await getKv()).hget(RELEASES_KEY, release)) ?? null;
    },

    async putRelease(meta, rawBytes, gzipBytes) {
      const put = await getPut();
      const prefix = attemptPrefix(meta.release, meta.sha256);
      const uploadedUrls: string[] = [];
      let rawUrl: string;
      let gzUrl: string;

      try {
        const rawBlob = await put(`${prefix}/${meta.release}.csv`, rawBytes, {
          access: "public",
          contentType: meta.contentType,
          addRandomSuffix: false,
          cacheControlMaxAge: 31536000,
        });
        rawUrl = rawBlob.url;
        uploadedUrls.push(rawUrl);

        const gzBlob = await put(`${prefix}/${meta.release}.csv.gz`, gzipBytes, {
          access: "public",
          contentType: "application/octet-stream",
          addRandomSuffix: false,
          cacheControlMaxAge: 31536000,
        });
        gzUrl = gzBlob.url;
        uploadedUrls.push(gzUrl);

        const readRaw = await downloadBuffer(rawUrl);
        const readGz = await downloadBuffer(gzUrl);
        verifyReadback(meta.release, meta.sha256, readRaw, readGz);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const leftover = uploadedUrls.length > 0 ? ` (leftover uploaded blobs: ${uploadedUrls.join(", ")})` : "";
        throw new Error(`${msg}${leftover}`);
      }

      const record: OekobaudatReleaseRecord = {
        ...meta,
        blobUrl: rawUrl,
        gzipBlobUrl: gzUrl,
      };
      await (await getKv()).hset(RELEASES_KEY, { [meta.release]: record });
      return record;
    },

    async openStream(record, encoding) {
      const url = encoding === "gzip" ? record.gzipBlobUrl : record.blobUrl;
      const res = await fetchFn(url, { signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Blob fetch ${url} failed: ${res.status}`);
      return res.body;
    },
  };
}
