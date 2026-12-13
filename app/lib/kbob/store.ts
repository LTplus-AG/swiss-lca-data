import { promises as fs } from "fs";
import path from "path";
import type { KbobDataset, LegacyMaterial } from "./dataset";

export type VersionStatus = "pending" | "approved" | "rejected";

export type VersionRecord = {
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

export type StoreState = {
  current: string | null;
  pending: string | null;
  versions: VersionRecord[];
};

export type StoredFiles = { datasetUrl: string };

/**
 * Where datasets and the version pointer live. Datasets are written once and
 * never changed; only the state (which version is current or pending) moves.
 */
export interface KbobStore {
  getState(): Promise<StoreState>;
  setState(state: StoreState): Promise<void>;
  putDataset(dataset: KbobDataset, legacy: LegacyMaterial[]): Promise<StoredFiles>;
  getDataset(record: VersionRecord): Promise<KbobDataset | null>;
  getLegacy(record: VersionRecord): Promise<LegacyMaterial[] | null>;
}

export const EMPTY_STATE: StoreState = { current: null, pending: null, versions: [] };

/** Content-addressed: a re-published file under the same version label gets its own path. */
function datasetKey(dataset: KbobDataset) {
  return `kbob/v1/${dataset.source.version}-${dataset.source.sha256.slice(0, 12)}`;
}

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
  const writeJson = async (p: string, value: unknown) => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, JSON.stringify(value));
  };
  const fromUrl = (url: string) => file(url.replace(/^file:\/\//, ""));

  return {
    async getState() {
      return (await readJson<StoreState>(file("state.json"))) ?? EMPTY_STATE;
    },
    async setState(state) {
      await writeJson(file("state.json"), state);
    },
    async putDataset(dataset, legacy) {
      const key = datasetKey(dataset);
      await writeJson(file(key, "dataset.json"), dataset);
      await writeJson(file(key, "legacy.json"), legacy);
      return { datasetUrl: `file://${key}/dataset.json` };
    },
    async getDataset(record) {
      return readJson<KbobDataset>(fromUrl(record.datasetUrl));
    },
    async getLegacy(record) {
      return readJson<LegacyMaterial[]>(fromUrl(record.datasetUrl).replace(/dataset\.json$/, "legacy.json"));
    },
  };
}

const STATE_KEY = "kbob:v1:state";

/** Vercel KV holds the state, Vercel Blob the datasets (public, CDN-served). */
export function vercelStore(): KbobStore {
  // Datasets are immutable, so a warm function can keep them.
  const cache = new Map<string, unknown>();
  const fetchJson = async <T>(url: string): Promise<T | null> => {
    if (cache.has(url)) return cache.get(url) as T;
    const res = await fetch(url);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Blob fetch ${url} failed: ${res.status}`);
    const value = (await res.json()) as T;
    cache.set(url, value);
    return value;
  };

  return {
    async getState() {
      const { kv } = await import("@vercel/kv");
      return (await kv.get<StoreState>(STATE_KEY)) ?? EMPTY_STATE;
    },
    async setState(state) {
      const { kv } = await import("@vercel/kv");
      await kv.set(STATE_KEY, state);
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
    getDataset(record) {
      return fetchJson<KbobDataset>(record.datasetUrl);
    },
    getLegacy(record) {
      return fetchJson<LegacyMaterial[]>(record.datasetUrl.replace(/dataset\.json$/, "legacy.json"));
    },
  };
}
