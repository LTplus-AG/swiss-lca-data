import { createHash } from "crypto";
import { compareMaterials, type DatasetChanges } from "./changes";
import { INDICATORS, MODULES, SCHEMA_VERSION, type KbobDataset, type LegacyMaterial } from "./dataset";
import { compareVersions, findPublications, KBOB_PAGE_URL, normalizeVersion, type Publication } from "./publications";
import { parserRevisionOf, recordId, type KbobStore, type VersionRecord, type VersionStatus } from "./store";
import { PARSER_REVISION, parseKbobWorkbook } from "./workbook";

export type KbobEvent =
  | {
      kind: "pending";
      record: VersionRecord;
      warnings: string[];
      previous: VersionRecord | null;
      replacesSameLabel: boolean;
    }
  | { kind: "approved"; record: VersionRecord; previous: VersionRecord | null; current: boolean }
  | { kind: "rejected"; record: VersionRecord }
  | { kind: "failed"; step: string; error: string };

export type CheckResult = {
  status:
    | "new-version"
    /** KBOB published a different file under a label we already have. Stored as pending. */
    | "source-changed"
    | "up-to-date"
    | "awaiting-approval"
    | "rejected-before"
    | "approved-not-current";
  record: VersionRecord;
  /** The parse warnings of a pending record; empty for a decided one. */
  warnings: string[];
  /** For a pending record, when a version is current to compare against. */
  changes?: DatasetChanges;
  /** The current record id when this result was made: what a reviewer compares against. */
  baseline: string | null;
};

export type KbobState = { current: VersionRecord | null; versions: VersionRecord[] };

export type KbobPipelineDeps = {
  store: KbobStore;
  fetch?: typeof fetch;
  /** Must not throw. Defaults to a log line; approval itself runs in GitHub Actions (see README). */
  notify?: (event: KbobEvent) => Promise<void>;
  now?: () => Date;
};

const STATUS_WHEN_KNOWN: Record<VersionStatus, CheckResult["status"]> = {
  pending: "awaiting-approval",
  rejected: "rejected-before",
  approved: "approved-not-current",
};

/** Below this many materials a file is treated as broken, not as a new release. */
const MIN_MATERIALS = 200;
const USER_AGENT = "lcadata.ch KBOB sync (+https://www.lcadata.ch)";
/** The page and every file and redirect must stay on KBOB's own site, over HTTPS. */
const KBOB_ORIGIN = new URL(KBOB_PAGE_URL).origin;
const MAX_REDIRECTS = 5;
/** Statuses worth retrying later: 408, 429 and any 5xx but the permanent 501 and 505. */
const transient = (status: number) => status === 408 || status === 429 || (status >= 500 && status !== 501 && status !== 505);

export type KbobPipeline = ReturnType<typeof createKbobPipeline>;

/**
 * KBOB ingestion and reads. Every route goes through this:
 * check (cron) -> pending -> approve or reject (GitHub approval job or admin) -> current.
 *
 * A version is referred to by its KBOB label ("9.0") or by record id
 * ("9.0-9ae2dfecbbc1"). For reads a label picks the current record, else the
 * newest approved one. Approve and reject by label act on a pending record
 * first, so a re-published file under a known label can be approved by label.
 */
export function createKbobPipeline(deps: KbobPipelineDeps) {
  const { store } = deps;
  // Logs the event with a warning count; the check's answer carries the warnings themselves.
  const notify =
    deps.notify ??
    (async (event: KbobEvent) =>
      (event.kind === "failed" ? console.error : console.info)("[kbob]", JSON.stringify("warnings" in event ? { ...event, warnings: event.warnings.length } : event)));
  const http = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());

  /**
   * The body of a KBOB URL. A network failure, timeout or `transient` status is a KbobUnreachableError;
   * any other status, a URL off KBOB's site or a redirect loop is a plain Error. The 20 s default makes a stalled
   * download fail before the 60 s function limit.
   */
  async function get(url: string, signal = AbortSignal.timeout(20_000)): Promise<Uint8Array> {
    // Redirects are followed by hand, so each hop is checked before it is requested.
    for (let hops = 0, target = url; ; hops++) {
      const parsed = new URL(target);
      if (parsed.origin !== KBOB_ORIGIN || parsed.username || parsed.password) {
        throw new Error(`Refusing ${withoutCredentials(parsed)}: KBOB files must come from ${KBOB_ORIGIN}, without credentials.`);
      }
      const res = await reach(target, () => http(target, { headers: { "User-Agent": USER_AGENT }, redirect: "manual", signal }));
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location && res.ok) return new Uint8Array(await reach(target, () => res.arrayBuffer()));
      await res.body?.cancel().catch(() => {}); // frees the connection
      if (!location) {
        const message = `GET ${target} returned ${res.status}`;
        throw transient(res.status) ? new KbobUnreachableError(message) : new Error(message);
      }
      if (hops === MAX_REDIRECTS) throw new Error(`GET ${url} took more than ${MAX_REDIRECTS} redirects.`);
      target = new URL(location, target).toString();
    }
  }

  async function download(url: string, signal?: AbortSignal) {
    const bytes = await get(url, signal);
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  async function publicationFor(version: string, signal?: AbortSignal) {
    return (await listPublications(signal)).find((p) => p.version === normalizeVersion(version)) ?? null;
  }

  /** The hash of the file KBOB lists under a label right now, or null if it lists none. */
  async function servedSha256(version: string): Promise<string | null> {
    // One deadline for page and file: this runs inside the decision lock.
    const signal = AbortSignal.timeout(20_000);
    try {
      const publication = await publicationFor(version, signal);
      return publication && (await download(publication.url, signal)).sha256;
    } catch (error) {
      if (!(error instanceof KbobUnreachableError)) throw error;
      throw new KbobUnreachableError(`could not check which file KBOB serves under ${version} (${error.message}). Try again.`, {
        cause: error,
      });
    }
  }

  async function listPublications(signal?: AbortSignal): Promise<Publication[]> {
    const publications = findPublications(new TextDecoder().decode(await get(KBOB_PAGE_URL, signal)));
    if (publications.length === 0) throw new Error(`No KBOB xlsx links found on ${KBOB_PAGE_URL}. Has the page changed?`);
    return publications;
  }

  async function getState(): Promise<KbobState> {
    const { records: versions, currentId } = await store.snapshot();
    if (!currentId) return { current: null, versions };
    const pointed = versions.find((v) => v.id === currentId);
    if (pointed?.status === "approved") return { current: pointed, versions };
    // Only an approved record is ever served. The pointer names another kind only when a record
    // was lost or a store edited by hand (or, in fileStore, a read overlapping an approve).
    console.error(`[kbob] current points at ${pointed?.status ?? "missing"} record ${currentId}; serving the newest approved one`);
    return { current: newest(versions, "approved"), versions };
  }

  /** Record for a label or id. A label prefers the current record, then the newest ingest. */
  function pick(state: KbobState, ref: string, accept: (r: VersionRecord) => boolean) {
    const byId = state.versions.find((v) => v.id === ref);
    if (byId) return accept(byId) ? byId : null;
    const label = normalizeVersion(ref);
    const candidates = state.versions.filter((v) => v.version === label && accept(v));
    return candidates.find((v) => v.id === state.current?.id) ?? candidates.sort(compareRecords).at(-1) ?? null;
  }

  function knownResult(state: KbobState, known: VersionRecord): CheckResult {
    return { status: known.id === state.current?.id ? "up-to-date" : STATUS_WHEN_KNOWN[known.status], record: known, warnings: [], baseline: state.current?.id ?? null };
  }

  /** Download, then parse, validate and store as pending, unless this exact file is known. */
  async function ingest(publication: Publication): Promise<CheckResult> {
    // Stamped before the download: the moment KBOB served these bytes. A slow download of a file
    // KBOB has since replaced then still sorts before the replacement.
    const ingestedAt = now().toISOString();
    const { bytes, sha256 } = await download(publication.url);
    const id = recordId(publication.version, sha256, PARSER_REVISION);
    const state = await getState();
    const known = state.versions.find((v) => v.id === id);
    if (known) return offer(state, known);

    const { version, materials, legacy, warnings } = parseKbobWorkbook(bytes);
    // The link text names the label; the file must agree, or the wrong release goes out under it.
    if (version !== publication.version) {
      throw new Error(`${publication.url} declares version ${version} but KBOB has it listed as ${publication.version}.`);
    }
    if (materials.length < MIN_MATERIALS) {
      throw new Error(`Version ${publication.version} has ${materials.length} materials, expected at least ${MIN_MATERIALS}.`);
    }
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
      id,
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
    if (!(await store.addRecord(record))) {
      // A concurrent check stored this file first and may already have a decision. Keep it.
      const latest = await getState();
      return offer(latest, latest.versions.find((v) => v.id === id)!);
    }
    // Read again: a concurrent check may have stored another file under this label meanwhile.
    const latest = await getState();
    const replacesSameLabel = latest.versions.some((v) => v.version === record.version && v.id !== record.id);
    await notify({ kind: "pending", record, warnings, previous: latest.current, replacesSameLabel });
    const before = latest.current && (await load(latest.current));
    return {
      status: replacesSameLabel ? "source-changed" : "new-version",
      record,
      baseline: latest.current?.id ?? null,
      ...review(latest.current, before, materials, warnings),
    };
  }

  /** A known record. A pending one reloads its warnings and changes, so every approve run shows them. */
  async function offer(state: KbobState, record: VersionRecord): Promise<CheckResult> {
    if (record.status !== "pending") return knownResult(state, record);
    const [dataset, before] = await Promise.all([load(record), state.current && load(state.current)]);
    if (!dataset) return { ...knownResult(state, record), warnings: [`Could not reload ${record.id}; its warnings and changes are missing here.`] };
    return { ...knownResult(state, record), ...review(state.current, before, dataset.materials, dataset.warnings) };
  }

  /** The reviewer's summary is best-effort: a failed read must not fail a check whose record is stored. */
  async function load(record: VersionRecord) {
    try {
      const dataset = await store.getDataset(record);
      if (Array.isArray(dataset?.materials) && Array.isArray(dataset.warnings)) return dataset;
      console.error(`[kbob] no usable stored dataset for ${record.id}`);
      return null;
    } catch (error) {
      console.error(`[kbob] could not read ${record.id}`, error);
      return null;
    }
  }

  /** Warnings and changes against current. A current dataset that could not be read is named, not hidden. */
  function review(current: VersionRecord | null, before: KbobDataset | null, materials: KbobDataset["materials"], warnings: string[]) {
    if (!current) return { warnings };
    if (!before) return { warnings: [`Could not read ${current.id} to compare against; changes are missing here.`, ...warnings] };
    try {
      return { warnings, changes: compareMaterials(current.id, before.materials, materials) };
    } catch (error) {
      console.error(`[kbob] could not compare against ${current.id}`, error);
      return { warnings: [`Could not compare against ${current.id}; changes are missing here.`, ...warnings] };
    }
  }

  async function reportFailure<T>(step: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      // A caller asking for a version KBOB does not list is not a pipeline failure.
      if (error instanceof UnknownVersionError) throw error;
      await notify({ kind: "failed", step, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  /**
   * The record an approve/reject acts on, or throw. A label means its pending
   * record, else (admin approve only; reject refuses it) its approved one. A
   * rejected record is only reachable by id, so a label can never bring back a
   * file someone rejected.
   */
  async function findForAction(ref: string, outcome: "approved" | "rejected", onlyPending = false) {
    const state = await getState();
    const found =
      pick(state, ref, (v) => v.status === "pending") ??
      (onlyPending ? null : pick(state, ref, (v) => v.id === ref || v.status === "approved"));
    if (found) return { state, found };
    throw onlyPending ? settled(state, ref, outcome) : new UnknownVersionError(ref);
  }

  /**
   * Approve and reject look up their record and write under one lock, so decisions never
   * interleave. When the lock is held, a failing lookup wins over "busy": an unknown version,
   * or an approval of a record that is no longer pending, gets its real answer at once.
   */
  async function decide<L, T>(lookup: () => Promise<L>, run: (found: L) => Promise<T>): Promise<T> {
    const token = await store.tryLock();
    if (!token) {
      await lookup();
      throw new BusyError("Another KBOB approve or reject is running. Try again.");
    }
    try {
      return await run(await lookup());
    } finally {
      // The lock expires anyway; a failed release must not turn a done decision into an error.
      await store.unlock(token).catch((error) => console.error("[kbob] unlock failed", error));
    }
  }

  async function resolve(ref: string): Promise<VersionRecord | null> {
    const state = await getState();
    if (ref === "current") return state.current;
    // The API never serves pending or rejected datasets. (Their Blob URLs are public but unlisted.)
    return pick(state, ref, (v) => v.status === "approved");
  }

  return {
    listPublications,
    getState,

    /**
     * One approved record per KBOB label (the one `?version=<label>` serves), newest version first,
     * and the newest pending record from the same read, so one response never shows a record twice.
     */
    async published(): Promise<{ current: VersionRecord | null; versions: VersionRecord[]; pending: VersionRecord | null }> {
      const state = await getState();
      const labels = [...new Set(state.versions.map((v) => v.version))].sort((a, b) => compareVersions(b, a));
      const versions = labels
        .map((label) => pick(state, label, (v) => v.status === "approved"))
        .filter((v): v is VersionRecord => v !== null);
      return { current: state.current, versions, pending: newest(state.versions, "pending") };
    },

    /**
     * Daily check: store the newest KBOB file as pending, unless it is already known. When that file
     * is decided, the newest pending record of a label with nothing approved (a backfill) is offered
     * instead, unless a later file was ingested under its label (KBOB likely withdrew it). A pending
     * file under an approved label is offered only while it is KBOB's newest file: ingest order cannot
     * tell a replacement from a replaced file. After that, an admin approves it. A check that fails
     * (KBOB down, or its newest file broken) offers nothing.
     */
    check: () =>
      reportFailure("check", async (): Promise<CheckResult> => {
        const result = await ingest((await listPublications())[0]);
        if (result.record.status === "pending") return result;
        const state = await getState();
        const approvedLabels = new Set(state.versions.filter((v) => v.status === "approved").map((v) => v.version));
        const laterSibling = (v: VersionRecord) =>
          state.versions.some((o) => o.version === v.version && o.ingestedAt > v.ingestedAt);
        const pending = newest(state.versions.filter((v) => !approvedLabels.has(v.version) && !laterSibling(v)), "pending");
        return pending ? offer(state, pending) : result;
      }),

    /** Store a listed KBOB version as pending, e.g. to backfill old releases. */
    ingestVersion: (version: string) =>
      reportFailure(`ingest ${version}`, async () => {
        const publication = await publicationFor(version);
        if (!publication) throw new UnknownVersionError(version);
        return ingest(publication);
      }),

    /**
     * Publish a stored version. By default it also becomes current, which is
     * the rollback path too. `current: false` publishes an old version
     * (backfill) without changing what consumers get by default.
     * `"unless-older"` makes it current only if its label is not
     * older than current's, so a backfill never replaces current.
     *
     * Which file answers for a label (label reads, after current moves on):
     * - `"unless-older"` never lets an earlier parser revision of a file that has an approved later revision take
     *   the label or become current; that is decided from the stored records alone. Exception: re-approving the
     *   current record while it holds its label goes on to the rules below.
     * - Otherwise `"unless-older"`, when another record shares the label, asks KBOB. The file KBOB serves takes the label
     *   and its approved siblings are marked `superseded`. A file KBOB replaced is `superseded`; it
     *   becomes current only if nothing is current and no other approved file holds the label.
     * - Otherwise (other modes, which never ask KBOB, or a label KBOB no longer lists), a record
     *   takes its label if it is made current without "unless-older" or no other approved file holds the label, and
     *   is `superseded` otherwise. `"unless-older"` makes it current only if its label is not older than
     *   current's and no other approved file holds the label (earlier parser revisions of the same file do not
     *   count here). A current record keeps what it had.
     *   To move a held label without asking KBOB, make the right file current, then current again
     *   what should be current. Exception: a later parser revision of the same file (same sha256, see
     *   PARSER_REVISION) takes the label from its earlier revisions, unless one of them stays current.
     * `onlyPending` refuses anything not waiting for approval.
     * `expectCurrent` (a check's `baseline`) refuses when current has changed since the review.
     */
    approve: (
      ref: string,
      options: { current?: boolean | "unless-older"; onlyPending?: boolean; expectCurrent?: string | null } = {},
    ) =>
      decide(() => findForAction(ref, "approved", options.onlyPending), async ({ state, found }) => {
        const now = state.current?.id ?? null;
        if (options.expectCurrent !== undefined && options.expectCurrent !== now) {
          throw new ConflictError(`Current is ${now ?? "nothing"} now, not ${options.expectCurrent ?? "nothing"} as when ${found.id} was reviewed. Run the check again.`);
        }
        const unlessOlder = options.current === "unless-older";
        const notOlder = !state.current || compareVersions(found.version, state.current.version) >= 0;
        const sameLabel = state.versions.filter((v) => v.version === found.version && v.id !== found.id);
        // Ingest order says nothing about which of two files under one label is KBOB's latest:
        // a slow download or a delayed listing finishes last. Ask KBOB.
        // "unless-older" waits for KBOB when the label is shared; other modes never ask.
        const holders = sameLabel.filter((v) => v.status === "approved" && !v.superseded);
        const labelHeld = holders.length > 0;
        // Revision of a holder relative to this record when it holds the same file, else NaN.
        const revisionGap = (h: VersionRecord) => (h.sha256 === found.sha256 ? parserRevisionOf(h.id) - parserRevisionOf(found.id) : NaN);
        // An earlier parser revision of a file never takes the label or current back from a later one in the job,
        // whatever KBOB serves, so KBOB is not asked.
        // A current record that holds its label keeps what it had (admin re-approve; the job only approves pending records).
        const keepsLabel = found.id === state.current?.id && !found.superseded;
        const outdated = unlessOlder && !keepsLabel && sameLabel.some((v) => v.status === "approved" && revisionGap(v) > 0);
        const askKbob = unlessOlder && sameLabel.length > 0 && !outdated;
        const served = askKbob ? await servedSha256(found.version) : null; // null: not asked, or not listed
        const replaced = served !== null && served !== found.sha256;
        // Holders that are only earlier parser revisions of this same file do not block it.
        const sameFileOlder = labelHeld && holders.every((h) => revisionGap(h) < 0);
        const blocked = labelHeld && !sameFileOlder;
        // Unless KBOB serves this file, a held label blocks "unless-older" (earlier revisions of this file do not count
        // when KBOB lists no file for the label). A file KBOB replaced becomes current only with nothing current and a free label.
        const makeCurrent = unlessOlder
          ? !outdated && notOlder && (served !== null ? !replaced || (!state.current && !labelHeld) : !blocked)
          : options.current !== false;
        const wasCurrent = found.id === state.current?.id;
        // KBOB's answer decides the label. Without one: an admin making it current, or a free label, takes it;
        // the current record keeps what it had.
        // A later parser revision of the same file takes the label from the earlier ones, unless one of
        // them is current and stays current: a current record keeps what it had.
        const reread = sameFileOlder && (makeCurrent || !holders.some((h) => h.id === state.current?.id));
        const labelsFile =
          !outdated && (served !== null ? !replaced : reread || (!unlessOlder && makeCurrent) || !labelHeld || (wasCurrent && !found.superseded));
        const record: VersionRecord = { ...found, status: "approved", superseded: labelsFile ? undefined : true };
        // The other approved files under its label are its past. One write in KV (MULTI) with the
        // approval: a failure leaves the record pending, so the job can be re-run. fileStore writes
        // them one by one; see its putRecord.
        await store.putRecord(record, makeCurrent, labelsFile ? holders.map((old) => ({ ...old, superseded: true as const })) : []);
        const current = makeCurrent || wasCurrent;
        await notify({ kind: "approved", record, previous: state.current, current });
        // `replaced`: KBOB said it serves another file ("unless-older" only; an admin approve never asks).
        // A superseded record that is not `replaced` lost to an approved holder.
        return { record, current, superseded: !labelsFile, replaced };
      }),

    reject: (ref: string, options: { onlyPending?: boolean } = {}) =>
      decide(() => findForAction(ref, "rejected", options.onlyPending), async ({ state, found }) => {
        if (found.status === "rejected") throw new ConflictError(`${found.id} is already rejected.`);
        if (found.id === state.current?.id) throw new ConflictError(`Version ${found.version} is current. Approve another version first.`);
        if (found.status === "approved" && found.id !== ref) {
          throw new ConflictError(`No pending KBOB version "${ref}". Use the record id (${found.id}) to unpublish it.`);
        }
        const record = { ...found, status: "rejected" as const };
        await store.putRecord(record);
        await notify({ kind: "rejected", record });
        return record;
      }),

    /** The v1 dataset for an approved version, or the current one. Null when there is none. */
    async getDataset(ref: string = "current"): Promise<KbobDataset | null> {
      const record = await resolve(ref);
      return record && stored(record, await store.getDataset(record));
    },

    /** The approved record a label or id names (current for "current"), without its files. */
    getRecord: resolve,

    /** Both stored files of a record from getRecord. */
    async getStoredFiles(record: VersionRecord): Promise<{ dataset: KbobDataset; legacy: LegacyMaterial[] }> {
      const [dataset, legacy] = await Promise.all([store.getDataset(record), store.getLegacy(record)]);
      return { dataset: stored(record, dataset), legacy: stored(record, legacy) };
    },

    /** Materials in the pre-v1 shape, for /api/kbob/materials and the data explorer. */
    async getLegacyMaterials(ref: string = "current"): Promise<{ version: string; materials: LegacyMaterial[] } | null> {
      const record = await resolve(ref);
      return record && { version: record.version, materials: stored(record, await store.getLegacy(record)) };
    },
  };
}

/** An approved record whose file is gone is a storage fault (500), not an unknown version (404). */
function stored<T>(record: VersionRecord, file: T | null): T {
  if (file === null) throw new Error(`Stored files for approved record ${record.id} are missing.`);
  return file;
}

function newest(versions: VersionRecord[], status: VersionRecord["status"]) {
  return versions.filter((v) => v.status === status).sort(compareRecords).at(-1) ?? null;
}

function withoutCredentials(url: URL): string {
  const copy = new URL(url);
  copy.username = copy.password = "";
  return copy.toString();
}

/** Runs a request step, turning a network failure or timeout into KbobUnreachableError. */
async function reach<T>(url: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // fetch reports network failures as TypeError, timeouts as TimeoutError or AbortError. A TypeError
    // from a bug in the request itself looks the same; fetch gives no portable way to tell them apart.
    const network = error instanceof TypeError || (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name));
    if (!network) throw error;
    throw new KbobUnreachableError(`GET ${url} failed: ${error.message}`, { cause: error });
  }
}

/**
 * Records ordered by label, then by ingest time within a label. A file KBOB no longer serves
 * under its label (superseded) ranks below the others: it answers only when nothing else does.
 */
function compareRecords(a: VersionRecord, b: VersionRecord) {
  return compareVersions(a.version, b.version) || Number(!a.superseded) - Number(!b.superseded) || a.ingestedAt.localeCompare(b.ingestedAt);
}

export class UnknownVersionError extends Error {
  name = "UnknownVersionError";
  constructor(version: string) {
    super(`Unknown KBOB version "${version}".`);
  }
}

/** The request conflicts with the current state (e.g. rejecting the current version). */
export class ConflictError extends Error {
  name = "ConflictError";
}

/** Why an `onlyPending` action on `ref` cannot go ahead: already decided that way (a re-run job), or not pending at all. */
function settled(state: KbobState, ref: string, outcome: "approved" | "rejected"): ConflictError {
  const record = state.versions.find((v) => v.id === ref);
  return new ConflictError(record?.status === outcome ? `${record.id} is already ${outcome}.` : `No pending KBOB version "${ref}".`);
}

/** KBOB's site could not be reached or answered with an error. Retrying later is safe. */
export class KbobUnreachableError extends Error {
  name = "KbobUnreachableError";
}

/** Another decision holds the lock. Retrying shortly is safe. */
export class BusyError extends ConflictError {
  name = "BusyError";
}
