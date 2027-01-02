import { randomUUID } from "crypto";
import { createReadStream, promises as fs } from "fs";
import path from "path";
import { Readable } from "stream";
import type { OekobaudatReleaseRecord } from "./releases";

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

const releasePrefix = (release: string, sha256: string) =>
  `oekobaudat/v1/${release}-${sha256.slice(0, 12)}`;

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
      const prefix = releasePrefix(meta.release, meta.sha256);
      const rawRel = `${prefix}/${meta.release}.csv`;
      const gzRel = `${prefix}/${meta.release}.csv.gz`;
      await writeAtomic(file(rawRel), rawBytes);
      await writeAtomic(file(gzRel), gzipBytes);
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

/** Vercel KV holds release records; Vercel Blob holds the immutable CSV and gzip blobs. */
export function oekobaudatVercelStore(): OekobaudatStore {
  const kv = async () => (await import("@vercel/kv")).kv;

  return {
    async listRecords() {
      const map = await (await kv()).hgetall<Record<string, OekobaudatReleaseRecord>>(RELEASES_KEY);
      return Object.values(map ?? {}).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
    },

    async getRecord(release) {
      return (await (await kv()).hget<OekobaudatReleaseRecord>(RELEASES_KEY, release)) ?? null;
    },

    async putRelease(meta, rawBytes, gzipBytes) {
      const { put } = await import("@vercel/blob");
      const prefix = releasePrefix(meta.release, meta.sha256);
      const [rawBlob, gzBlob] = await Promise.all([
        put(`${prefix}/${meta.release}.csv`, rawBytes, {
          access: "public",
          contentType: meta.contentType,
          addRandomSuffix: false,
          cacheControlMaxAge: 31536000,
        }),
        put(`${prefix}/${meta.release}.csv.gz`, gzipBytes, {
          access: "public",
          contentType: "application/octet-stream",
          addRandomSuffix: false,
          cacheControlMaxAge: 31536000,
        }),
      ]);
      const record: OekobaudatReleaseRecord = {
        ...meta,
        blobUrl: rawBlob.url,
        gzipBlobUrl: gzBlob.url,
      };
      await (await kv()).hset(RELEASES_KEY, { [meta.release]: record });
      return record;
    },

    async openStream(record, encoding) {
      const url = encoding === "gzip" ? record.gzipBlobUrl : record.blobUrl;
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Blob fetch ${url} failed: ${res.status}`);
      return res.body;
    },
  };
}
