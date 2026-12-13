import { createHash } from "crypto";
import { INDICATORS, MODULES, SCHEMA_VERSION, type KbobDataset, type LegacyMaterial } from "./dataset";
import { findPublications, KBOB_PAGE_URL, normalizeVersion, type Publication } from "./publications";
import type { KbobStore, StoreState, VersionRecord } from "./store";
import { parseKbobWorkbook } from "./workbook";

export type KbobEvent =
  | { kind: "pending"; record: VersionRecord; warnings: string[]; previous: string | null }
  | { kind: "approved"; record: VersionRecord; previous: string | null; current: boolean }
  | { kind: "rejected"; record: VersionRecord }
  | { kind: "failed"; step: string; error: string };

export type CheckResult = {
  status:
    | "new-version"
    | "up-to-date"
    | "awaiting-approval"
    | "rejected-before"
    | "approved-not-current"
    | "source-changed";
  record: VersionRecord;
};

export type KbobPipelineDeps = {
  store: KbobStore;
  fetch?: typeof fetch;
  notify?: (event: KbobEvent) => Promise<void>;
  now?: () => Date;
  pageUrl?: string;
};

/** Below this many materials a file is treated as broken, not as a new release. */
const MIN_MATERIALS = 200;
const USER_AGENT = "lcadata.ch KBOB sync (+https://www.lcadata.ch)";

export type KbobPipeline = ReturnType<typeof createKbobPipeline>;

/**
 * KBOB ingestion and reads. Every route goes through this:
 * check (cron) -> pending -> approve or reject (Slack or admin) -> current.
 */
export function createKbobPipeline(deps: KbobPipelineDeps) {
  const { store } = deps;
  const http = deps.fetch ?? fetch;
  const notify = deps.notify ?? (async () => {});
  const now = deps.now ?? (() => new Date());
  const pageUrl = deps.pageUrl ?? KBOB_PAGE_URL;

  async function get(url: string) {
    const res = await http(url, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) throw new Error(`GET ${url} returned ${res.status}`);
    return res;
  }

  async function listPublications(): Promise<Publication[]> {
    const publications = findPublications(await (await get(pageUrl)).text(), pageUrl);
    if (publications.length === 0) throw new Error(`No KBOB xlsx links found on ${pageUrl}. Has the page changed?`);
    return publications;
  }

  async function download(publication: Publication) {
    const bytes = new Uint8Array(await (await get(publication.url)).arrayBuffer());
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  /** Parse, validate and store one file as a pending version. Never touches `current`. */
  async function store_(publication: Publication, bytes: Uint8Array, sha256: string) {
    const { materials, legacy, warnings } = parseKbobWorkbook(bytes);
    if (materials.length < MIN_MATERIALS) {
      throw new Error(`Version ${publication.version} has ${materials.length} materials, expected at least ${MIN_MATERIALS}.`);
    }
    const ingestedAt = now().toISOString();
    const dataset: KbobDataset = {
      schemaVersion: SCHEMA_VERSION,
      source: {
        publisher: "KBOB / ecobau / IPB",
        title: publication.title,
        version: publication.version,
        publishedAt: publication.publishedAt,
        url: publication.url,
        sha256,
      },
      ingestedAt,
      indicators: INDICATORS,
      modules: MODULES,
      warnings,
      materials,
    };
    const { datasetUrl } = await store.putDataset(dataset, legacy);
    const record: VersionRecord = {
      version: publication.version,
      publishedAt: publication.publishedAt,
      sourceUrl: publication.url,
      sha256,
      ingestedAt,
      materialsCount: materials.length,
      warnings: warnings.length,
      status: "pending",
      datasetUrl,
    };
    // Read the state again: download and parse took a while.
    const state = await store.getState();
    if (state.current === record.version) {
      throw new Error(`Version ${record.version} is current and cannot be replaced. Approve another version first.`);
    }
    await store.setState({
      ...state,
      pending: record.version,
      versions: [...state.versions.filter((v) => v.version !== record.version), record],
    });
    return { record, warnings };
  }

  async function reportFailure<T>(step: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      await notify({ kind: "failed", step, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async function setStatus(version: string, status: "approved" | "rejected", makeCurrent: boolean) {
    const state = await store.getState();
    const found = state.versions.find((v) => v.version === normalizeVersion(version));
    if (!found) throw new UnknownVersionError(version);
    if (status === "rejected" && state.current === found.version) {
      throw new Error(`Version ${found.version} is current. Approve another version first.`);
    }
    const record = { ...found, status };
    await store.setState({
      current: makeCurrent ? record.version : state.current,
      pending: state.pending === record.version ? null : state.pending,
      versions: state.versions.map((v) => (v.version === record.version ? record : v)),
    });
    return { record, previous: state.current };
  }

  async function resolve(version: string): Promise<VersionRecord | null> {
    const state: StoreState = await store.getState();
    const wanted = version === "current" ? state.current : normalizeVersion(version);
    // Pending and rejected datasets are never served.
    return state.versions.find((v) => v.version === wanted && v.status === "approved") ?? null;
  }

  return {
    listPublications,
    getState: () => store.getState(),

    /** Daily cron: store a new KBOB release as pending and ask for approval. */
    check: () =>
      reportFailure("check", async (): Promise<CheckResult> => {
        const [latest] = await listPublications();
        const { bytes, sha256 } = await download(latest);
        const state = await store.getState();
        const known = state.versions.find((v) => v.version === latest.version);

        if (known && known.sha256 !== sha256) {
          await notify({
            kind: "failed",
            step: "check",
            error:
              `KBOB replaced the file for version ${known.version} without a new version label ` +
              `(sha256 ${known.sha256.slice(0, 12)} -> ${sha256.slice(0, 12)}). Nothing changed here. ` +
              `Review the new file, then re-ingest it by hand.`,
          });
          return { status: "source-changed", record: known };
        }
        if (known) {
          const status =
            state.current === known.version
              ? "up-to-date"
              : known.status === "pending"
                ? "awaiting-approval"
                : known.status === "rejected"
                  ? "rejected-before"
                  : "approved-not-current";
          return { status, record: known };
        }

        const { record, warnings } = await store_(latest, bytes, sha256);
        await notify({ kind: "pending", record, warnings, previous: state.current });
        return { status: "new-version", record };
      }),

    /**
     * Store a listed KBOB version as pending, e.g. to backfill old releases or
     * to take over a file KBOB replaced. Re-ingesting an unchanged file is a no-op.
     */
    ingestVersion: (version: string) =>
      reportFailure(`ingest ${version}`, async () => {
        const publication = (await listPublications()).find((p) => p.version === normalizeVersion(version));
        if (!publication) throw new UnknownVersionError(version);
        const { bytes, sha256 } = await download(publication);
        const known = (await store.getState()).versions.find((v) => v.version === publication.version);
        if (known?.sha256 === sha256) return { record: known, warnings: [] as string[] };
        return store_(publication, bytes, sha256);
      }),

    /**
     * Publish a stored version. By default it also becomes current, which is
     * the rollback path too. `{ current: false }` publishes an old version
     * (backfill) without changing what consumers get by default.
     */
    async approve(version: string, options: { current?: boolean } = {}) {
      const makeCurrent = options.current ?? true;
      const { record, previous } = await setStatus(version, "approved", makeCurrent);
      await notify({ kind: "approved", record, previous, current: makeCurrent });
      return record;
    },

    async reject(version: string) {
      const { record } = await setStatus(version, "rejected", false);
      await notify({ kind: "rejected", record });
      return record;
    },

    /** The v1 dataset for an approved version, or the current one. Null when there is none. */
    async getDataset(version: string = "current"): Promise<KbobDataset | null> {
      const record = await resolve(version);
      return record ? store.getDataset(record) : null;
    },

    /** Materials in the pre-v1 shape, for /api/kbob/materials and the data explorer. */
    async getLegacyMaterials(version: string = "current"): Promise<{ version: string; materials: LegacyMaterial[] } | null> {
      const record = await resolve(version);
      if (!record) return null;
      const materials = await store.getLegacy(record);
      return materials ? { version: record.version, materials } : null;
    },
  };
}

export class UnknownVersionError extends Error {
  name = "UnknownVersionError";
  constructor(version: string) {
    super(`Unknown KBOB version "${version}".`);
  }
}
