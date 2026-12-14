import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import type { KbobDataset, LegacyMaterial } from "./dataset";

export type VersionStatus = "pending" | "approved" | "rejected";

export type VersionRecord = {
  /**
   * `<version>-<first 12 hex of sha256>[-r<parser revision>]`. KBOB has re-uploaded files under the
   * same label, and a parser fix re-reads a known file into a new record.
   */
  id: string;
  version: string;
  publishedAt: string | null;
  sourceUrl: string;
  sha256: string;
  /** When the download started, i.e. when KBOB served this file. Orders records within a label. */
  ingestedAt: string;
  materialsCount: number;
  warnings: number;
  status: VersionStatus;
  /** Where the stored v1 dataset can be downloaded. */
  datasetUrl: string;
  /**
   * Set on approval when KBOB serves another file under this label. A label then resolves to
   * another approved record first; the record id still reaches this one.
   */
  superseded?: true;
};

/**
 * Where datasets, version records and the current pointer live. Datasets are
 * written once and never changed. Each record and the pointer are separate
 * keys, so concurrent writers (cron, approval job, admin) never overwrite each other.
 */
export interface KbobStore {
  /** All records and the current record id. One atomic read in KV; fileStore reads the files separately. */
  snapshot(): Promise<{ records: VersionRecord[]; currentId: string | null }>;
  /** Store a new record. False, and nothing written, when the id already exists. */
  addRecord(record: VersionRecord): Promise<boolean>;
  /**
   * Write a record and the `alongside` records; with `makeCurrent`, also point current at it.
   * One transaction in KV; fileStore writes them one by one.
   */
  putRecord(record: VersionRecord, makeCurrent?: boolean, alongside?: VersionRecord[]): Promise<void>;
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

/**
 * Longer than the 60 s maxDuration of the routes that decide, so a live holder never outlasts
 * it. The CLI has no such bound; a CLI decision slower than this can overlap another.
 */
const LOCK_TTL_S = 90;

const fileStem = (version: string, sha256: string) => `${version}-${sha256.slice(0, 12)}`;

/** The parser revision a record id names: 1 for ids without a `-r<n>` suffix. */
export function parserRevisionOf(id: string): number {
  return Number(/-r(\d+)$/.exec(id)?.[1] ?? 1);
}

/** Revision 1 records keep their original ids; later parser revisions add `-r<n>` (see PARSER_REVISION). */
export function recordId(version: string, sha256: string, parserRevision: number) {
  return `${fileStem(version, sha256)}${parserRevision > 1 ? `-r${parserRevision}` : ""}`;
}

/**
 * A fresh path per ingest. Two checks can ingest the same file at once; each writes its own
 * files, and the record addRecord lets in names the winner's, so nothing approved is rewritten.
 * A losing or failed ingest leaves its files unreferenced.
 */
const datasetKey = (dataset: KbobDataset) =>
  `kbob/v1/${fileStem(dataset.source.version, dataset.source.sha256)}/${randomUUID()}`;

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
  // Files are written to a temp name first, so a concurrent reader (local server
  // while the CLI runs) never sees half a file.
  const writeTemp = async (p: string, value: unknown) => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value));
    return tmp;
  };
  const writeJson = async (p: string, value: unknown) => fs.rename(await writeTemp(p, value), p);
  const lockFile = file("decision.lock");
  const fromUrl = (url: string) => file(url.replace(/^file:\/\//, ""));

  return {
    async snapshot() {
      const names = await fs.readdir(file("records")).catch(() => [] as string[]);
      const [records, current] = await Promise.all([
        Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => readJson<VersionRecord>(file("records", n)))),
        readJson<{ id: string }>(file("current.json")),
      ]);
      return { records: records.filter((r): r is VersionRecord => r !== null), currentId: current?.id ?? null };
    },
    async addRecord(record) {
      // link, unlike rename, never replaces an existing file.
      const p = file("records", `${record.id}.json`);
      const tmp = await writeTemp(p, record);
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
    // Not atomic (see the interface). Local use only (CLI, dev server): after a failure,
    // approve it again by id from the CLI.
    async putRecord(record, makeCurrent, alongside = []) {
      // The record first: if a write fails after it, the label has two holders, never none.
      await writeJson(file("records", `${record.id}.json`), record);
      for (const other of alongside) await writeJson(file("records", `${other.id}.json`), other);
      if (makeCurrent) await writeJson(file("current.json"), { id: record.id });
    },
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
      const pending = fetch(url, { signal: AbortSignal.timeout(10_000) }).then(async (res) => {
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
    async snapshot() {
      const [records, currentId] = await (await kv())
        .multi()
        .hgetall<Record<string, VersionRecord>>(RECORDS_KEY)
        .get<string>(CURRENT_KEY)
        .exec();
      return { records: Object.values(records ?? {}), currentId };
    },
    async addRecord(record) {
      return (await (await kv()).hsetnx(RECORDS_KEY, record.id, record)) === 1;
    },
    async putRecord(record, makeCurrent, alongside = []) {
      const records = Object.fromEntries([...alongside, record].map((r) => [r.id, r]));
      const tx = (await kv()).multi().hset(RECORDS_KEY, records);
      if (makeCurrent) tx.set(CURRENT_KEY, record.id);
      await tx.exec(); // MULTI/EXEC: no reader sees one write without the other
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
      // Compare and delete in one step, so an expired holder cannot release the next one's lock.
      await (await kv()).eval(
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0',
        [LOCK_KEY],
        [token],
      );
    },
  };
}
