import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import type { KbobDataset, LegacyMaterial } from "./dataset";

export type VersionStatus = "pending" | "approved" | "rejected";

export type VersionRecord = {
  /** `<version>-<first 12 hex of sha256>`. KBOB has re-uploaded files under the same label. */
  id: string;
  version: string;
  publishedAt: string | null;
  sourceUrl: string;
  sha256: string;
  ingestedAt: string;
  materialsCount: number;
  warnings: number;
  status: VersionStatus;
  /** Where the stored v1 dataset can be downloaded. */
  datasetUrl: string;
};

/** The current record, and the one current before it (served while `id` is not approved yet). */
export type CurrentPointer = { id: string; previous: string | null };

/**
 * Where datasets, version records and the current pointer live. Datasets are
 * written once and never changed. Each record and the pointer are separate
 * keys, so concurrent writers (cron, Slack, admin) never overwrite each other.
 */
export interface KbobStore {
  listRecords(): Promise<VersionRecord[]>;
  /** Store a new record. False, and nothing written, when the id already exists. */
  addRecord(record: VersionRecord): Promise<boolean>;
  putRecord(record: VersionRecord): Promise<void>;
  getCurrent(): Promise<CurrentPointer | null>;
  setCurrent(pointer: CurrentPointer): Promise<void>;
  putDataset(dataset: KbobDataset, legacy: LegacyMaterial[]): Promise<{ datasetUrl: string }>;
  getDataset(record: VersionRecord): Promise<KbobDataset | null>;
  getLegacy(record: VersionRecord): Promise<LegacyMaterial[] | null>;
  /**
   * One approve or reject at a time. Returns a token, or null when another
   * holds the lock. It expires after LOCK_TTL_S, so a crashed holder cannot
   * block decisions; unlock only releases the lock if the token still owns it.
   */
  tryLock(): Promise<string | null>;
  unlock(token: string): Promise<void>;
}

const LOCK_TTL_S = 30;

export function recordId(version: string, sha256: string) {
  return `${version}-${sha256.slice(0, 12)}`;
}

const datasetKey = (dataset: KbobDataset) => `kbob/v1/${recordId(dataset.source.version, dataset.source.sha256)}`;

/** The legacy-shape file is stored next to dataset.json. */
const legacyUrl = (record: VersionRecord) => record.datasetUrl.replace(/dataset\.json$/, "legacy.json");

export function fileStore(dir: string): KbobStore {
  const file = (...parts: string[]) => path.join(dir, ...parts);
  const readJson = async <T>(p: string): Promise<T | null> => {
    try {
      return JSON.parse(await fs.readFile(p, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  // Write a temp file and rename it over the target, so a concurrent reader
  // (local server while the CLI runs) never sees half a file.
  const writeJson = async (p: string, value: unknown) => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value));
    await fs.rename(tmp, p);
  };
  const lockFile = file("decision.lock");
  const fromUrl = (url: string) => file(url.replace(/^file:\/\//, ""));

  return {
    async listRecords() {
      const names = await fs.readdir(file("records")).catch(() => [] as string[]);
      const records = await Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => readJson<VersionRecord>(file("records", n))));
      return records.filter((r): r is VersionRecord => r !== null);
    },
    async addRecord(record) {
      // Complete temp file, then link: link never replaces an existing file.
      const p = file("records", `${record.id}.json`);
      await fs.mkdir(path.dirname(p), { recursive: true });
      const tmp = `${p}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(record));
      try {
        await fs.link(tmp, p);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      } finally {
        await fs.rm(tmp, { force: true });
      }
    },
    putRecord: (record) => writeJson(file("records", `${record.id}.json`), record),
    getCurrent: async () => {
      const pointer = await readJson<{ id: string; previous?: string | null }>(file("current.json"));
      return pointer && { id: pointer.id, previous: pointer.previous ?? null };
    },
    setCurrent: (pointer) => writeJson(file("current.json"), pointer),
    async putDataset(dataset, legacy) {
      const key = datasetKey(dataset);
      await writeJson(file(key, "dataset.json"), dataset);
      await writeJson(file(key, "legacy.json"), legacy);
      return { datasetUrl: `file://${key}/dataset.json` };
    },
    getDataset: (record) => readJson<KbobDataset>(fromUrl(record.datasetUrl)),
    getLegacy: (record) => readJson<LegacyMaterial[]>(fromUrl(legacyUrl(record))),
    async tryLock() {
      await fs.mkdir(dir, { recursive: true });
      const stat = await fs.stat(lockFile).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > LOCK_TTL_S * 1000) await fs.rm(lockFile, { force: true });
      const token = randomUUID();
      try {
        await fs.writeFile(lockFile, token, { flag: "wx" });
        return token;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
        throw error;
      }
    },
    async unlock(token) {
      if ((await fs.readFile(lockFile, "utf8").catch(() => null)) === token) await fs.rm(lockFile, { force: true });
    },
  };
}

const LOCK_KEY = "kbob:v1:decision-lock";
const RECORDS_KEY = "kbob:v1:records"; // hash: record id -> record
const CURRENT_KEY = "kbob:v1:current";

/** Vercel KV holds records and the pointer, Vercel Blob the datasets (public, CDN-served). */
export function vercelStore(): KbobStore {
  const kv = async () => (await import("@vercel/kv")).kv;
  // Datasets are immutable, so a warm function can keep them. Promises, so
  // concurrent cold requests share one fetch; misses and failures are not kept.
  const cache = new Map<string, Promise<unknown>>();
  const fetchJson = <T>(url: string): Promise<T | null> => {
    if (!cache.has(url)) {
      const pending = fetch(url, { signal: AbortSignal.timeout(15_000) }).then(async (res) => {
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`Blob fetch ${url} failed: ${res.status}`);
        return res.json();
      });
      pending.then(
        (value) => value === null && cache.delete(url),
        () => cache.delete(url),
      );
      cache.set(url, pending);
    }
    return cache.get(url) as Promise<T | null>;
  };

  return {
    async listRecords() {
      return Object.values((await (await kv()).hgetall<Record<string, VersionRecord>>(RECORDS_KEY)) ?? {});
    },
    async addRecord(record) {
      return (await (await kv()).hsetnx(RECORDS_KEY, record.id, record)) === 1;
    },
    async putRecord(record) {
      await (await kv()).hset(RECORDS_KEY, { [record.id]: record });
    },
    async getCurrent() {
      const pointer = await (await kv()).get<CurrentPointer | string>(CURRENT_KEY);
      return typeof pointer === "string" ? { id: pointer, previous: null } : pointer;
    },
    async setCurrent(pointer) {
      await (await kv()).set(CURRENT_KEY, pointer);
    },
    async putDataset(dataset, legacy) {
      const { put } = await import("@vercel/blob");
      const key = datasetKey(dataset);
      const options = {
        access: "public" as const,
        contentType: "application/json",
        addRandomSuffix: false,
        cacheControlMaxAge: 31536000,
      };
      const [stored] = await Promise.all([
        put(`${key}/dataset.json`, JSON.stringify(dataset), options),
        put(`${key}/legacy.json`, JSON.stringify(legacy), options),
      ]);
      return { datasetUrl: stored.url };
    },
    getDataset: (record) => fetchJson<KbobDataset>(record.datasetUrl),
    getLegacy: (record) => fetchJson<LegacyMaterial[]>(legacyUrl(record)),
    async tryLock() {
      const token = randomUUID();
      return (await (await kv()).set(LOCK_KEY, token, { nx: true, ex: LOCK_TTL_S })) === "OK" ? token : null;
    },
    async unlock(token) {
      // Get then del is not atomic, but a holder only gets here well inside the TTL.
      const store = await kv();
      if ((await store.get<string>(LOCK_KEY)) === token) await store.del(LOCK_KEY);
    },
  };
}
