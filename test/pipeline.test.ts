import { readdirSync, rmSync, writeFileSync } from "fs";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { createKbobPipeline, fileStore, KbobUnreachableError, UnknownVersionError, type KbobEvent, type KbobPipeline } from "@/lib/kbob";
import { fakeFetch, mutateV9, PAGE, redirectTo, reupload, setup, V802_URL, V9, V9_REUPLOAD, V9_URL, withTitle } from "./fixtures";
import { KBOB_PAGE_URL } from "@/lib/kbob/publications";
import { recordId } from "@/lib/kbob/store";

/** V9.0 data in a file that declares itself 8.02, to stand in for the 8.02 release. */
const V9_AS_802 = withTitle("KBOB/ecobau-Liste 2022, Version 8.02");
const V802_REUPLOAD = reupload(V9_AS_802);
/** What the GitHub approval job passes to approve. */
const job = { onlyPending: true, current: "unless-older" } as const;
/** A KBOB page that lists one file. */
const listing = (href: string, version = "9.0") =>
  `<a href="${href}" aria-label="Download Ökobilanzdaten im Baubereich (Version ${version}) . XLSX, 1 kB, 1. Dezember 2026">x</a>`;

const pendingVersions = async (p: ReturnType<typeof setup>["pipeline"]) =>
  (await p.getState()).versions.filter((v) => v.status === "pending").map((v) => v.version);

/** A pause point: code awaits `resume` after calling `reached()`; the test awaits `at`, then calls `release()`. */
function gate() {
  let reached!: () => void;
  let release!: () => void;
  const at = new Promise<void>((r) => (reached = r));
  const resume = new Promise<void>((r) => (release = r));
  return { reached, at, resume, release };
}

/** A pipeline on `dir` serving V9.0 whose dataset write waits for `release()`; `atWrite` resolves when it gets there. */
function stalledAtWrite(dir: string, at?: string) {
  const { reached, at: atWrite, resume, release } = gate();
  const base = fileStore(dir);
  const events: KbobEvent[] = [];
  const pipeline = createKbobPipeline({
    store: { ...base, putDataset: async (...args) => (reached(), await resume, base.putDataset(...args)) },
    fetch: fakeFetch(),
    notify: async (e) => void events.push(e),
    now: at ? () => new Date(at) : undefined,
  });
  return { pipeline, events, atWrite, release };
}

describe("KBOB update path", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });
  /** A pipeline on ctx's store while KBOB serves `file` as 9.0. */
  const setupServing = (file: Uint8Array) => setup({ [V9_URL]: file }, ctx.dir).pipeline;
  /** A pipeline on ctx's store while KBOB's page answers 503. */
  const setupDown = () => setup({ [KBOB_PAGE_URL]: () => new Response("down", { status: 503 }) }, ctx.dir).pipeline;
  /** Make 8.02 current on ctx's store (KBOB serving the 9.0 replacement), so 9.0 reads go by label. */
  const moveCurrentTo802 = async () => {
    const pipeline = setup({ [V802_URL]: V9_AS_802, [V9_URL]: V9_REUPLOAD }, ctx.dir).pipeline;
    await pipeline.approve((await pipeline.ingestVersion("8.02")).record.id);
    return pipeline;
  };
  /** KBOB replaced 9.0: the replacement is ingested at 09:00, a delayed listing ingests the original at 09:05. */
  const ingestReplacementThenOriginal = async () => {
    const { record: replacement } = await setupServing(V9_REUPLOAD).check();
    const { record: original } = await setup({}, ctx.dir, "2026-12-13T09:05:00Z").pipeline.check();
    return { now: setupServing(V9_REUPLOAD), original, replacement };
  };
  /**
   * After ingestReplacementThenOriginal, the original is approved first while nothing is current (as the approval job
   * would, unless `originalOptions` says otherwise), then the replacement as the job would.
   */
  const approveOriginalThenReplacement = async (originalOptions: Parameters<KbobPipeline["approve"]>[1] = job) => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(original.id, originalOptions);
    const replacementApproval = await now.approve(replacement.id, job);
    return { now, original, replacement, replacementApproval };
  };

  it("stores a new release as pending, serves nothing until approved, then serves it", async () => {
    const result = await ctx.pipeline.check();

    expect(result.status).toBe("new-version");
    expect(result.record).toMatchObject({ version: "9.0", status: "pending", materialsCount: 352, publishedAt: "2026-07-14" });
    expect(ctx.events.map((e) => e.kind)).toEqual(["pending"]);
    expect((await ctx.pipeline.getState()).current).toBeNull();
    expect(await pendingVersions(ctx.pipeline)).toEqual(["9.0"]);
    expect(await ctx.pipeline.getDataset("current")).toBeNull();
    expect(await ctx.pipeline.getDataset("9.0")).toBeNull(); // pending is not public

    await ctx.pipeline.approve("9.0");

    expect((await ctx.pipeline.getState()).current?.version).toBe("9.0");
    expect(await pendingVersions(ctx.pipeline)).toEqual([]);
    const dataset = (await ctx.pipeline.getDataset())!;
    expect(dataset.schemaVersion).toBe(1);
    expect(dataset.source).toMatchObject({ version: "9.0", url: V9_URL, publishedAt: "2026-07-14" });
    expect(dataset.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(dataset.materials).toHaveLength(352);
    const legacy = (await ctx.pipeline.getLegacyMaterials())!;
    expect(legacy.version).toBe("9.0");
    expect(legacy.materials).toHaveLength(352);
    expect(ctx.events.map((e) => e.kind)).toEqual(["pending", "approved"]);
  });

  it("stores a release once, says it awaits approval while pending, and up-to-date once approved", async () => {
    await ctx.pipeline.check();
    expect((await ctx.pipeline.check()).status).toBe("awaiting-approval");
    await ctx.pipeline.approve("9.0");
    expect((await ctx.pipeline.check()).status).toBe("up-to-date");
    expect(ctx.events.filter((e) => e.kind === "pending")).toHaveLength(1);
    expect((await ctx.pipeline.getState()).versions).toHaveLength(1);
  });

  it("refuses a file whose declared version is not the label KBOB links it under, before storing anything", async () => {
    const { pipeline, events, dir } = setup({ [V802_URL]: V9 });
    await expect(pipeline.ingestVersion("8.02")).rejects.toThrow(/declares version 9\.0.*listed as 8\.02/);
    expect((await pipeline.getState()).versions).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
    expect(events.map((e) => e.kind)).toEqual(["failed"]);
  });

  it("fails loudly on a release whose version has a suffix, instead of skipping or truncating it", async () => {
    const page = PAGE.replaceAll("(Version 9.0)", "(Version 9.0a)");
    const { pipeline, events } = setup({ [KBOB_PAGE_URL]: page, [V9_URL]: withTitle("Version 9.0a") });
    await expect(pipeline.check()).rejects.toThrow(/declares no version/);
    expect(events.map((e) => e.kind)).toEqual(["failed"]);
  });

  it("refuses a declared version that only equals the label as a number", async () => {
    const declares82 = withTitle("KBOB / ecobau / IPB  2009/1:2022, Version 8.2");
    await expect(setup({ [V802_URL]: declares82 }).pipeline.ingestVersion("8.02")).rejects.toThrow(/declares version 8\.2 .*listed as 8\.02/);
  });

  it("does not propose a rejected release again", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.reject("9.0");
    expect((await ctx.pipeline.check()).status).toBe("rejected-before");
    expect(await ctx.pipeline.getDataset("9.0")).toBeNull();
    expect(await pendingVersions(ctx.pipeline)).toEqual([]);
  });

  it("treats a different file under a known label as a new pending record, and keeps serving the approved one", async () => {
    await ctx.pipeline.check();
    const { record: approved } = await ctx.pipeline.approve("9.0");
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir);

    const result = await later.pipeline.check();

    expect(result.status).toBe("source-changed");
    expect(result.record.id).not.toBe(approved.id);
    expect(later.events.at(-1)).toMatchObject({ kind: "pending", replacesSameLabel: true });
    expect((await later.pipeline.getDataset())!.source.sha256).toBe(approved.sha256);
    // Offered again the next day, with what the reviewer needs to decide.
    expect(result.warnings).not.toHaveLength(0);
    expect(await later.pipeline.check()).toMatchObject({ status: "awaiting-approval", changes: { against: approved.id }, warnings: result.warnings });

    await later.pipeline.approve("9.0"); // a label acts on the pending record, not the current one
    expect((await later.pipeline.getDataset())!.source.sha256).toBe(result.record.sha256);
    expect((await later.pipeline.getDataset("9.0"))!.source.sha256).toBe(result.record.sha256);
  });

  it("summarizes what a new file changes against the current dataset", async () => {
    await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    const changed = mutateV9((rows) => {
      const header = rows.findIndex((r) => r[0] === "ID-Nummer");
      const first = rows.findIndex((r, i) => i > header && /^\d{2}\.\d{3}/.test(String(r[0])));
      rows[first][25] = 999; // total GWP of the first material
      rows.splice(first + 1, 1); // the material after it is gone
    });

    const result = await setup({ [V9_URL]: changed }, ctx.dir).pipeline.check();
    expect(result.changes).toMatchObject({ against: expect.stringMatching(/^9\.0-/), added: 0, removed: 1, changed: 1 });
    expect(result.changes!.examples[0]).toMatch(/GWP .* -> 999$/);
    expect((await ctx.pipeline.check()).changes).toBeUndefined(); // a known file has nothing new to compare
  });

  /** Turn a stored record into what parser revision 1 left behind: same file, the old id, approved and current. */
  const storeAsRevisionOne = (record: { id: string }) => {
    const records = path.join(ctx.dir, "records");
    const old = { ...record, id: "9.0-9ae2dfecbbc1", status: "approved" as const };
    rmSync(path.join(records, `${record.id}.json`));
    writeFileSync(path.join(records, `${old.id}.json`), JSON.stringify(old));
    writeFileSync(path.join(ctx.dir, "current.json"), JSON.stringify({ id: old.id }));
    return old;
  };

  it("re-reads a file stored by an older parser revision as a new pending record", async () => {
    const { record } = await ctx.pipeline.check();
    expect(record.id).toMatch(/^9\.0-9ae2dfecbbc1-r2$/);
    const old = storeAsRevisionOne(record);

    const again = await ctx.pipeline.check();
    expect(again).toMatchObject({ status: "source-changed", record: { id: record.id, status: "pending" }, baseline: old.id });
    expect(await ctx.pipeline.approve(again.record.id, { ...job, expectCurrent: old.id })).toMatchObject({ current: true, superseded: false });
    const state = await ctx.pipeline.getState();
    expect(state.current?.id).toBe(record.id);
    expect(state.versions.find((v) => v.id === old.id)).toMatchObject({ status: "approved", superseded: true });
    expect((await ctx.pipeline.check()).status).toBe("up-to-date");
  });

  it("lets a re-read of an older label take the label when approved without becoming current", async () => {
    const { record } = await ctx.pipeline.check();
    const old = storeAsRevisionOne(record);
    const again = await ctx.pipeline.check();
    // Another label becomes current, so 9.0 is a backfill.
    const other = setup({ [V802_URL]: V9_AS_802 }, ctx.dir).pipeline;
    await other.approve((await other.ingestVersion("8.02")).record.id);
    expect(await ctx.pipeline.approve(again.record.id, { current: false })).toMatchObject({ current: false, superseded: false });
    const state = await ctx.pipeline.getState();
    expect(state.versions.find((v) => v.id === old.id)).toMatchObject({ superseded: true });
    expect((await ctx.pipeline.getRecord("9.0"))!.id).toBe(record.id);
  });

  it("makes a re-read of the current label current in the job even when KBOB no longer lists the label", async () => {
    const { record } = await ctx.pipeline.check();
    const old = storeAsRevisionOne(record);
    const again = await ctx.pipeline.check();
    // KBOB's page now lists only another file, so the job cannot ask KBOB which file 9.0 is.
    const delisted = setup({ [KBOB_PAGE_URL]: listing(V802_URL, "8.02"), [V802_URL]: V9_AS_802 }, ctx.dir).pipeline;
    expect(await delisted.approve(again.record.id, { ...job, expectCurrent: old.id })).toMatchObject({ current: true, superseded: false });
    const state = await delisted.getState();
    expect(state.current?.id).toBe(record.id);
    expect(state.versions.find((v) => v.id === old.id)).toMatchObject({ superseded: true });
  });

  it("never lets a pending earlier revision take the label back from an approved re-read", async () => {
    const { record } = await ctx.pipeline.check();
    await ctx.pipeline.approve(record.id);
    // A revision-1 record of the same file was left pending, e.g. stored before the parser fix.
    const stale = { ...record, id: recordId(record.version, record.sha256, 1), status: "pending" as const };
    writeFileSync(path.join(ctx.dir, "records", `${stale.id}.json`), JSON.stringify(stale));
    // KBOB is unreachable: the decision does not depend on it, so it is not asked.
    const offline = setup({ [KBOB_PAGE_URL]: () => new Response("down", { status: 503 }) }, ctx.dir).pipeline;
    expect(await offline.approve(stale.id, { ...job, expectCurrent: record.id })).toMatchObject({ current: false, superseded: true });
    const state = await ctx.pipeline.getState();
    expect(state.current?.id).toBe(record.id);
    expect(state.versions.find((v) => v.id === record.id)?.superseded).toBeUndefined();
    expect((await ctx.pipeline.getRecord("9.0"))!.id).toBe(record.id);
  });

  it("never lets an earlier revision reclaim a label from a superseded later revision, and leaves a current one alone", async () => {
    const { record } = await ctx.pipeline.check();
    const old = storeAsRevisionOne(record);
    await ctx.pipeline.check(); // stores r2 as pending again
    await ctx.pipeline.approve(record.id, { current: false }); // r2 approved but superseded, r1 current
    expect((await ctx.pipeline.getState()).versions.find((v) => v.id === record.id)).toMatchObject({ superseded: true });
    // An admin re-approving the current r1 with "unless-older" (the job only approves pending records) keeps it current and labelled.
    expect(await ctx.pipeline.approve(old.id, { current: "unless-older" })).toMatchObject({ current: true, superseded: false });
    // Once r1 is no longer current, the job cannot bring it back.
    writeFileSync(path.join(ctx.dir, "current.json"), JSON.stringify({ id: record.id }));
    const offline = setup({ [KBOB_PAGE_URL]: () => new Response("down", { status: 503 }) }, ctx.dir).pipeline;
    expect(await offline.approve(old.id, { current: "unless-older" })).toMatchObject({ current: false, superseded: true });
    expect((await offline.getState()).current?.id).toBe(record.id);
    // A current r1 that no longer holds its label cannot take it back either.
    writeFileSync(path.join(ctx.dir, "current.json"), JSON.stringify({ id: old.id }));
    expect(await offline.approve(old.id, { current: "unless-older" })).toMatchObject({ superseded: true });
  });

  it("leaves the label with a current older revision when the re-read is approved without becoming current", async () => {
    const { record } = await ctx.pipeline.check();
    const old = storeAsRevisionOne(record);
    const again = await ctx.pipeline.check();
    expect(await ctx.pipeline.approve(again.record.id, { current: false })).toMatchObject({ current: false, superseded: true });
    const state = await ctx.pipeline.getState();
    expect(state.current?.id).toBe(old.id);
    expect(state.versions.find((v) => v.id === old.id)?.superseded).toBeUndefined();
  });

  it("lets the approval job act only on pending records", async () => {
    const { record } = await ctx.pipeline.check();
    await ctx.pipeline.approve(record.id, { onlyPending: true });
    await expect(ctx.pipeline.approve(record.id, { onlyPending: true })).rejects.toThrow(/already approved/);
    await expect(ctx.pipeline.reject(record.id, { onlyPending: true })).rejects.toThrow(/No pending/);
  });

  it("rejects a re-published file by label without touching the current record", async () => {
    await ctx.pipeline.check();
    const { record: approved } = await ctx.pipeline.approve("9.0");
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir);
    const { record } = await later.pipeline.check();

    expect((await later.pipeline.reject("9.0")).id).toBe(record.id);
    expect((await later.pipeline.getState()).current?.id).toBe(approved.id);
  });

  it("never brings back a rejected file by label", async () => {
    await ctx.pipeline.check();
    const { record: approved } = await ctx.pipeline.approve("9.0", { current: false });
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir);
    const { record: reupload } = await later.pipeline.check();
    await later.pipeline.reject(reupload.id);

    expect((await later.pipeline.approve("9.0")).record.id).toBe(approved.id);
    expect((await later.pipeline.getState()).current?.id).toBe(approved.id);
  });

  it("never serves a rejected record; after a racing reject it serves the newest approved one", async () => {
    await ctx.pipeline.check();
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record: older } = await pipeline.ingestVersion("8.02");
    await pipeline.approve(older.id);
    const nine = (await pipeline.getState()).versions.find((v) => v.version === "9.0")!;
    // A reject that read state before the approve of 9.0, then wrote after it.
    await pipeline.approve(nine.id);
    await fileStore(ctx.dir).putRecord({ ...nine, status: "rejected" });

    expect((await pipeline.getState()).current?.id).toBe(older.id);
    expect((await pipeline.getDataset())!.source.version).toBe("8.02");
    await expect(pipeline.reject(nine.id)).rejects.toThrow(/already rejected/);
    // A pointer to a record that no longer exists falls back the same way.
    writeFileSync(path.join(ctx.dir, "current.json"), JSON.stringify({ id: "9.0-gone" }));
    expect((await pipeline.getState()).current?.id).toBe(older.id);
  });

  it("does not let a stale approval replace current with an earlier upload of the same label", async () => {
    const { record: first } = await ctx.pipeline.check();
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir, "2026-12-14T09:00:00Z");
    const { record: second } = await later.pipeline.check();
    await later.pipeline.approve("9.0"); // picks the newer pending upload

    const result = await later.pipeline.approve(first.id, job);
    expect(result.current).toBe(false);
    expect((await later.pipeline.getState()).current?.id).toBe(second.id);
  });

  it("does not let the approval job make a delayed download of a replaced file current", async () => {
    // KBOB now serves the replacement. The original's download started earlier but finished later.
    const { record: replacement } = await setupServing(V9_REUPLOAD).check();
    const delayed = setup({}, ctx.dir, "2026-12-13T09:05:00Z");
    const { record: original } = await delayed.pipeline.check();
    const now = setupServing(V9_REUPLOAD);
    await now.approve(replacement.id, job);

    expect(await now.approve(original.id, job)).toMatchObject({ current: false, superseded: true, replaced: true });
    expect((await now.getState()).current?.id).toBe(replacement.id);
  });

  it("lets the approval job make the file KBOB serves now current, even when it was ingested before the one it replaces", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(original.id);

    expect((await now.approve(replacement.id, job)).current).toBe(true);
    expect((await now.getState()).current?.id).toBe(replacement.id);
  });

  it("keeps a superseded file out of label reads once current moves to another label", async () => {
    const now = setupServing(V9_REUPLOAD); // KBOB serves the replacement
    const { record: replacement } = await now.check(); // 09:00
    await now.approve(replacement.id, job);
    // The original arrives later (a delayed listing) and is approved from the job as superseded.
    const { record: original } = await setup({}, ctx.dir, "2026-12-13T09:05:00Z").pipeline.check();
    expect(await now.approve(original.id, job)).toMatchObject({ superseded: true });

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
    expect((await other.published()).versions.find((v) => v.version === "9.0")?.id).toBe(replacement.id);
    expect((await other.getDataset(original.id))!.source.sha256).toBe(original.sha256); // by id it stays reachable
  });

  it("marks the earlier approved file superseded when KBOB's current file is approved over it", async () => {
    const { replacement, replacementApproval } = await approveOriginalThenReplacement();
    expect(replacementApproval.current).toBe(true);

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("falls back to KBOB's file, not a superseded one, when the current pointer is broken", async () => {
    const { now, replacement } = await approveOriginalThenReplacement();

    writeFileSync(path.join(ctx.dir, "current.json"), JSON.stringify({ id: "9.0-gone" }));
    expect((await now.getState()).current?.id).toBe(replacement.id);
  });

  it("clears superseded when an admin approves the file again, and supersedes its sibling", async () => {
    const { now, original, replacement } = await approveOriginalThenReplacement();
    // KBOB went back to the original, and an admin says so.
    const { record } = await setup({}, ctx.dir).pipeline.approve(original.id, { current: true });
    expect(record.superseded).toBeUndefined();
    const state = await now.getState();
    expect(state.versions.find((v) => v.id === replacement.id)?.superseded).toBe(true);

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(original.sha256);
  });

  it("keeps superseded when an admin publishes the file again without making it current", async () => {
    const { now, original, replacement } = await approveOriginalThenReplacement();
    const result = await setup({}, ctx.dir).pipeline.approve(original.id, { current: false });
    expect(result.record.superseded).toBe(true);
    expect(result.superseded).toBe(true);
    const state = await now.getState();
    const kept = state.versions.find((v) => v.id === replacement.id);
    expect(kept?.status).toBe("approved");
    expect(kept?.superseded).toBeUndefined();

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("makes the file the approval job makes current, with nothing current before, its label's file", async () => {
    const { replacement, replacementApproval } = await approveOriginalThenReplacement({ current: false });
    expect(replacementApproval.current).toBe(true);

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("does not let the approval job make a replaced file current over an approved file KBOB serves", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(replacement.id, { current: false });
    expect(await now.approve(original.id, job)).toMatchObject({ current: false, superseded: true });
    expect((await now.getState()).current).toBeNull();

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  describe("under a newer current label", () => {
    /** 9.0 current; KBOB replaced 8.02: replacement ingested at 09:00, a delayed original at 09:05. */
    const ingest802Pair = async () => {
      await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
      const { record: replacement } = await setup({ [V802_URL]: V802_REUPLOAD }, ctx.dir).pipeline.ingestVersion("8.02");
      const { record: original } = await setup({ [V802_URL]: V9_AS_802 }, ctx.dir, "2026-12-13T09:05:00Z").pipeline.ingestVersion("8.02");
      return { now: setup({ [V802_URL]: V802_REUPLOAD }, ctx.dir).pipeline, original, replacement };
    };

    it("keeps KBOB's 8.02 when the approval job approves the replacement, then the delayed original", async () => {
      const { now, original, replacement } = await ingest802Pair();
      await now.approve(replacement.id, job);
      expect(await now.approve(original.id, job)).toMatchObject({ current: false, superseded: true });
      expect((await now.getDataset("8.02"))!.source.sha256).toBe(replacement.sha256);
    });

    it("keeps KBOB's 8.02 when the approval job approves the original, then the replacement", async () => {
      const { now, original, replacement } = await ingest802Pair();
      await now.approve(original.id, job);
      await now.approve(replacement.id, job);
      expect((await now.getDataset("8.02"))!.source.sha256).toBe(replacement.sha256);
      expect((await now.getState()).current?.version).toBe("9.0");
    });

    it("lets the first approved 8.02 keep the label when KBOB no longer lists 8.02", async () => {
      const { original, replacement } = await ingest802Pair();
      const unlisted = setup({ [KBOB_PAGE_URL]: listing(V9_URL) }, ctx.dir).pipeline;
      expect((await unlisted.approve(replacement.id, job)).superseded).toBe(false);
      expect(await unlisted.approve(original.id, job)).toMatchObject({ current: false, superseded: true, replaced: false });
      expect((await unlisted.getDataset("8.02"))!.source.sha256).toBe(replacement.sha256);
    });
  });

  it("makes a newer label current from the approval job when KBOB no longer lists it", async () => {
    const { original, replacement } = await ingestReplacementThenOriginal();
    await moveCurrentTo802();
    const unlisted = setup({ [KBOB_PAGE_URL]: listing(V802_URL, "8.02") }, ctx.dir).pipeline;
    expect(await unlisted.approve(replacement.id, job)).toMatchObject({ current: true, superseded: false });
    // The label is held now: a second file does not take it, or current, without KBOB's word.
    expect(await unlisted.approve(original.id, job)).toMatchObject({ current: false, superseded: true });
    expect((await unlisted.getState()).current?.id).toBe(replacement.id);
  });

  it("does not let the approval job make a file current over an approved holder on a label KBOB no longer lists", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(replacement.id, { current: false });
    const unlisted = setup({ [KBOB_PAGE_URL]: listing(V802_URL, "8.02") }, ctx.dir).pipeline;
    expect(await unlisted.approve(original.id, job)).toMatchObject({ current: false, superseded: true, replaced: false });
  });

  it("keeps a superseded current record superseded on an admin re-approve without current", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    expect(await now.approve(original.id, job)).toMatchObject({ current: true, superseded: true });
    await now.approve(replacement.id, { current: false });
    expect((await now.approve(original.id, { current: false })).superseded).toBe(true);

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("never supersedes the current record on an admin re-approve", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(original.id);
    // Two holders under one label, as after a failed superseded mark.
    await fileStore(ctx.dir).putRecord({ ...replacement, status: "approved" });
    expect((await now.approve(original.id, { current: false })).superseded).toBe(false);
  });

  it("does not let an admin backfill take the label from an approved file", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(replacement.id);
    expect((await now.approve(original.id, { current: false })).superseded).toBe(true);

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("serves KBOB's replacement for its label after a slow download of the original finishes last", async () => {
    // The original's download starts at 08:59, before KBOB swaps the file, and finishes at 09:05.
    let clock = "2026-12-13T08:59:00Z";
    const { reached, at: atDownload, resume, release } = gate();
    const serve = fakeFetch();
    const slow = createKbobPipeline({
      store: fileStore(ctx.dir),
      fetch: (async (input, init) => {
        if (String(input) === V9_URL) {
          reached();
          await resume;
        }
        return serve(input, init);
      }) as typeof fetch,
      notify: async () => {},
      now: () => new Date(clock),
    });
    const pending = slow.check();
    await atDownload;
    const now = setupServing(V9_REUPLOAD); // 09:00
    const { record: replacement } = await now.check();
    await now.approve(replacement.id);
    clock = "2026-12-13T09:05:00Z";
    release();
    const { record: original } = await pending;
    await now.approve(original.id, job);

    // Current moves to another label; a request for 9.0 must still get KBOB's 9.0.
    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("makes a superseded file current when nothing is current yet", async () => {
    const { record: original } = await ctx.pipeline.check();
    await setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir, "2026-12-13T09:05:00Z").pipeline.check();
    const now = setupServing(V9_REUPLOAD);

    expect(await now.approve(original.id, job)).toMatchObject({ current: true, superseded: true });
    expect((await now.getState()).current?.id).toBe(original.id);
  });

  it("names KBOB when it cannot check which file KBOB serves, and leaves the record pending", async () => {
    await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    const { record } = await setupServing(V9_REUPLOAD).check();
    const down = setupDown();

    const error = await down.approve(record.id, job).catch((e) => e);
    expect(error).toBeInstanceOf(KbobUnreachableError);
    expect(error.message).toMatch(/^could not check which file KBOB serves under 9\.0 \(GET .* returned 503\)\. Try again\.$/);
    expect(await pendingVersions(ctx.pipeline)).toEqual(["9.0"]);
  });

  it("keeps a changed KBOB page an internal error during an approve, not 'unreachable'", async () => {
    await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    const { record } = await setupServing(V9_REUPLOAD).check();
    const redesigned = setup({ [KBOB_PAGE_URL]: "<html>new layout</html>" }, ctx.dir).pipeline;

    const error = await redesigned.approve(record.id, job).catch((e) => e);
    expect(error.message).toMatch(/No KBOB xlsx links/);
    expect(error).not.toBeInstanceOf(KbobUnreachableError);
  });

  it("leaves the approval job's first approval pending while KBOB is down; an admin approve still works", async () => {
    const { original } = await ingestReplacementThenOriginal();
    const down = setupDown();

    await expect(down.approve(original.id, job)).rejects.toBeInstanceOf(KbobUnreachableError);
    const state = await down.getState();
    expect(state.current).toBeNull();
    expect(state.versions.find((v) => v.id === original.id)?.status).toBe("pending");
    expect((await down.approve(original.id)).current).toBe(true);
  });

  it("reports KBOB being down as KbobUnreachableError from the daily check", async () => {
    const down = setup({ [KBOB_PAGE_URL]: () => new Response("down", { status: 503 }) });
    await expect(down.pipeline.check()).rejects.toBeInstanceOf(KbobUnreachableError);
    expect(down.events.at(-1)).toMatchObject({ kind: "failed", step: "check", error: expect.stringContaining("503") });
  });

  it("treats a fault of ours as an error, not as 'unreachable'", async () => {
    const broken = setup({
      [KBOB_PAGE_URL]: () => {
        throw new RangeError("our bug");
      },
    });
    await expect(broken.pipeline.check()).rejects.toBeInstanceOf(RangeError);
  });

  it.each([
    ["a network failure", () => Promise.reject(new TypeError("fetch failed")), /failed: fetch failed/],
    ["a timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError")), /failed: timed out/],
  ])("counts %s as unreachable", async (_, failure, message) => {
    const error = await setup({ [V9_URL]: failure }, ctx.dir).pipeline.check().catch((e) => e);
    expect(error).toBeInstanceOf(KbobUnreachableError);
    expect(error.message).toMatch(message);
  });

  it.each([
    ...[408, 429, 500, 502, 503, 504, 522].map((code) => [code, true] as const),
    ...[400, 403, 404, 410, 501, 505].map((code) => [code, false] as const),
  ])("status %i counts as unreachable: %s", async (code, unreachable) => {
    const answer = () => new Response("x", { status: code });
    const error = await setup({ [V9_URL]: answer }, ctx.dir).pipeline.check().catch((e) => e);
    expect(error.message).toMatch(`returned ${code}`);
    expect(error instanceof KbobUnreachableError).toBe(unreachable);
  });

  it("flags a same-label file that a concurrent check stored first", async () => {
    // A downloads the original and stalls before writing; B stores the replacement meanwhile.
    const { pipeline: stalled, events, atWrite, release } = stalledAtWrite(ctx.dir);
    const a = stalled.check();
    await atWrite;
    await setupServing(V9_REUPLOAD).check();
    release();

    expect((await a).status).toBe("source-changed");
    expect(events.at(-1)).toMatchObject({ kind: "pending", replacesSameLabel: true });
  });

  it("only unpublishes an approved, non-current record by id, not by label", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record } = await pipeline.ingestVersion("8.02");
    await pipeline.approve(record.id, { current: false });

    await expect(pipeline.reject("8.02")).rejects.toThrow(/Use the record id/);
    expect((await pipeline.reject(record.id)).status).toBe("rejected");
  });

  it("keeps current on the newer release when the approval job approves it and then an older backfill", async () => {
    await ctx.pipeline.check(); // 9.0 pending
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record: backfill } = await pipeline.ingestVersion("8.02");
    const nine = (await pipeline.getState()).versions.find((v) => v.version === "9.0")!;

    await pipeline.approve(nine.id, job);
    const result = await pipeline.approve(backfill.id, job);
    expect(result.current).toBe(false);
    expect((await pipeline.getState()).current?.id).toBe(nine.id);
  });

  it("offers a pending backfill for approval when KBOB's newest file is already decided", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record: backfill } = await pipeline.ingestVersion("8.02");

    const offered = await pipeline.check();
    expect(offered).toMatchObject({ status: "awaiting-approval", record: { id: backfill.id }, changes: { against: (await pipeline.getState()).current!.id } });
    expect(offered.warnings).toHaveLength(backfill.warnings);
    await pipeline.reject(backfill.id);
    expect((await pipeline.check()).status).toBe("up-to-date");
  });

  it.each(["not json", "{}"])("says so when a pending record offered again cannot be reloaded (%s)", async (stored) => {
    await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir).pipeline;
    const { record } = await later.check();
    writeFileSync(path.join(ctx.dir, record.datasetUrl.replace(/^file:\/\//, "")), stored);

    const offered = await later.check();
    expect(offered.status).toBe("awaiting-approval");
    expect(offered.warnings).toEqual([`Could not reload ${record.id}; its warnings and changes are missing here.`]);
  });

  it("marks the label's old file superseded in the same write as the approval", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(replacement.id);
    const store = fileStore(ctx.dir);
    const failing = createKbobPipeline({
      store: {
        ...store,
        putRecord: async (record, makeCurrent, alongside = []) => {
          if ([record, ...alongside].some((r) => r.id === replacement.id)) throw new Error("KV down");
          return store.putRecord(record, makeCurrent, alongside);
        },
      },
      fetch: fakeFetch(),
      notify: async () => {},
    });

    await expect(failing.approve(original.id)).rejects.toThrow("KV down");
    const state = await now.getState();
    expect(state.versions.find((v) => v.id === original.id)?.status).toBe("pending");
    expect(state.current?.id).toBe(replacement.id);
  });

  it("names the current record a check was made against", async () => {
    expect((await ctx.pipeline.check()).baseline).toBeNull();
    const { record: current } = await ctx.pipeline.approve("9.0");
    expect((await setupServing(V9_REUPLOAD).check()).baseline).toBe(current.id);
  });

  it("refuses an approval when current changed since the check", async () => {
    const { record: first } = await ctx.pipeline.check();
    const later = setup({ [V802_URL]: V9_AS_802 }, ctx.dir).pipeline;
    const { record: backfill } = await later.ingestVersion("8.02");
    await later.approve(first.id); // an admin moves current after the review
    await expect(later.approve(backfill.id, { ...job, expectCurrent: null })).rejects.toThrow(/Current is 9.0-[\w-]+ now, not nothing/);
    expect((await later.getState()).versions.find((v) => v.id === backfill.id)?.status).toBe("pending");
    expect((await later.approve(backfill.id, { ...job, expectCurrent: first.id })).record.status).toBe("approved");
  });

  it("reloads the warnings of a pending record another check stored first", async () => {
    const store = fileStore(ctx.dir);
    const lost = createKbobPipeline({
      store: { ...store, addRecord: async (record) => (await store.addRecord(record)) && false },
      fetch: fakeFetch(),
      notify: async () => {},
    });
    const result = await lost.check();
    expect(result.status).toBe("awaiting-approval");
    expect(result.warnings).toHaveLength(result.record.warnings);
    expect(result.warnings).not.toHaveLength(0);
  });

  it("offers nothing when the check fails, even with a record pending", async () => {
    await ctx.pipeline.check();
    await expect(setupDown().check()).rejects.toBeInstanceOf(KbobUnreachableError);
    // KBOB's newest file is broken: it declares 8.02 under the 9.0 link.
    await expect(setup({ [V9_URL]: V9_AS_802 }, ctx.dir).pipeline.check()).rejects.toThrow(/declares version 8.02/);
  });

  it.each([
    ["cannot read", "not json", "Could not read"],
    ["cannot use", "{}", "Could not read"],
    ["cannot compare against", JSON.stringify({ materials: [null], warnings: [] }), "Could not compare against"],
  ])("names the current dataset when it %s it", async (_, stored, says) => {
    const { record: current } = await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    writeFileSync(path.join(ctx.dir, current.datasetUrl.replace(/^file:\/\//, "")), stored);
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir).pipeline;
    const note = says === "Could not read" ? `Could not read ${current.id} to compare against; changes are missing here.` : `Could not compare against ${current.id}; changes are missing here.`;

    for (const result of [await later.check(), await later.check()]) {
      expect(result.changes).toBeUndefined();
      expect(result.warnings[0]).toBe(note);
      expect(result.warnings).toHaveLength(result.record.warnings + 1);
    }
  });

  it("does not offer a pending file after a later file under its label was rejected", async () => {
    await ctx.pipeline.check();
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir, "2026-12-14T09:00:00Z").pipeline;
    const { record: reupload } = await later.check();
    await later.reject(reupload.id);

    expect((await later.check()).status).toBe("rejected-before");
  });

  it("does not offer a pending file whose label already has an approved one", async () => {
    const { record: first } = await ctx.pipeline.check();
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir, "2026-12-14T09:00:00Z").pipeline;
    const { record: second } = await later.check();
    await later.approve(second.id);

    expect(await later.check()).toMatchObject({ status: "up-to-date", record: { id: second.id } });
    expect((await later.getState()).versions.find((v) => v.id === first.id)?.status).toBe("pending");
  });

  it("approves a backfill through the approval job without making it current", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record } = await pipeline.ingestVersion("8.02");

    const result = await pipeline.approve(record.id, job);
    expect(result.current).toBe(false);
    expect((await pipeline.getState()).current?.version).toBe("9.0");
    expect((await pipeline.getDataset("8.02"))!.source.version).toBe("8.02");
  });

  it("backfills an older version without moving current, and rolls back to it", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    // V9.0 data in a file labelled 8.02: only the version bookkeeping matters here.
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);

    await pipeline.ingestVersion("8.02");
    await pipeline.approve("8.02", { current: false });
    expect((await pipeline.getState()).current?.version).toBe("9.0");
    expect((await pipeline.getDataset("8.02"))!.source.version).toBe("8.02");

    await pipeline.approve("8.02");
    expect((await pipeline.getState()).current?.version).toBe("8.02");
    await expect(pipeline.reject("8.02")).rejects.toThrow(/is current/);
  });

  it("reports a broken KBOB page and stores nothing", async () => {
    const broken = setup({ [KBOB_PAGE_URL]: "<html>maintenance</html>" });
    await expect(broken.pipeline.check()).rejects.toThrow(/No KBOB xlsx links/);
    expect(broken.events.at(-1)).toMatchObject({ kind: "failed", step: "check" });
    expect((await broken.pipeline.getState()).versions).toEqual([]);
  });

  it("reports an unreadable file and stores nothing", async () => {
    const broken = setup({ [V9_URL]: "<html>not an xlsx</html>" });
    await expect(broken.pipeline.check()).rejects.toThrow();
    expect(broken.events.at(-1)).toMatchObject({ kind: "failed" });
    expect((await broken.pipeline.getState()).versions).toEqual([]);
  });

  it("runs one decision at a time, and releases only its own lock", async () => {
    const { record } = await ctx.pipeline.check();
    const store = fileStore(ctx.dir);
    const held = (await store.tryLock())!; // another approve or reject is running
    await expect(ctx.pipeline.reject(record.id, { onlyPending: true })).rejects.toThrow(/Try again/);
    await store.unlock("someone-else");
    await expect(ctx.pipeline.approve(record.id)).rejects.toThrow(/Try again/);
    await store.unlock(held);

    await ctx.pipeline.approve(record.id, { onlyPending: true });
    expect(await store.tryLock()).not.toBeNull(); // released after the decision
  });

  it("never lets a concurrent check overwrite a stored record, its decision or its dataset", async () => {
    // B downloads the same file first but stalls before writing; A stores it and it gets approved.
    const { pipeline: stalled, atWrite, release } = stalledAtWrite(ctx.dir, "2026-12-13T09:05:00Z");
    const b = stalled.check();
    await atWrite;
    const { record } = await ctx.pipeline.check();
    await ctx.pipeline.approve(record.id);
    release();

    expect((await b).status).toBe("up-to-date");
    const state = await ctx.pipeline.getState();
    expect(state.versions).toHaveLength(1);
    expect(state.current).toEqual({ ...record, status: "approved" });
    expect((await ctx.pipeline.getDataset())!.ingestedAt).toBe(record.ingestedAt);
  });

  it("leaves an approval whose write failed pending, so the job can be re-run", async () => {
    const { record } = await ctx.pipeline.check();
    const store = fileStore(ctx.dir);
    let failOnce = true;
    const flaky = createKbobPipeline({
      store: {
        ...store,
        putRecord: async (r, makeCurrent) => {
          if (failOnce) {
            failOnce = false;
            throw new Error("KV write failed");
          }
          return store.putRecord(r, makeCurrent);
        },
      },
      fetch: fakeFetch(),
      notify: async () => {},
    });
    const jobApprove = () => flaky.approve(record.id, job);
    await expect(jobApprove()).rejects.toThrow(/KV write/);
    expect(await pendingVersions(ctx.pipeline)).toEqual(["9.0"]);
    expect((await ctx.pipeline.getState()).current).toBeNull();

    expect((await jobApprove()).current).toBe(true);
    expect((await ctx.pipeline.getState()).current?.id).toBe(record.id);
  });

  it("says 'already' even when a dead holder still has the lock", async () => {
    const { record } = await ctx.pipeline.check();
    await ctx.pipeline.reject(record.id);
    await fileStore(ctx.dir).tryLock(); // never released
    await expect(ctx.pipeline.reject(record.id, { onlyPending: true })).rejects.toThrow(/already rejected/);
  });

  it("decides two simultaneous rejects once", async () => {
    const { record } = await ctx.pipeline.check();
    const results = await Promise.allSettled([1, 2].map(() => ctx.pipeline.reject(record.id, { onlyPending: true })));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(ctx.events.filter((e) => e.kind === "rejected")).toHaveLength(1);
  });

  it("refuses unknown versions, even while the decision lock is held", async () => {
    await ctx.pipeline.check();
    await expect(ctx.pipeline.ingestVersion("42.0")).rejects.toBeInstanceOf(UnknownVersionError);
    await expect(ctx.pipeline.approve("42.0")).rejects.toBeInstanceOf(UnknownVersionError);
    const store = fileStore(ctx.dir);
    expect(await store.tryLock()).not.toBeNull(); // the failed lookup released it; now held for good
    await expect(ctx.pipeline.approve("42.0")).rejects.toBeInstanceOf(UnknownVersionError);
    await expect(ctx.pipeline.reject("42.0")).rejects.toBeInstanceOf(UnknownVersionError);
    expect(ctx.events.filter((e) => e.kind === "failed")).toEqual([]); // a typo is not a pipeline failure
  });
});

describe("KBOB downloads", () => {

  it("refuses a file link outside https://www.kbob.admin.ch and never requests it", async () => {
    for (const href of [
      "https://evil.example/V9.0.xlsx",
      "http://www.kbob.admin.ch/V9.0.xlsx",
      "https://www.kbob.admin.ch.evil.example/V9.0.xlsx",
      "https://www.kbob.admin.ch:8443/V9.0.xlsx",
    ]) {
      const ctx = setup({ [KBOB_PAGE_URL]: listing(href), [href]: V9 });
      await expect(ctx.pipeline.check()).rejects.toThrow(/Refusing/);
      expect(ctx.requested).toEqual([KBOB_PAGE_URL]);
      expect(ctx.events.at(-1)).toMatchObject({ kind: "failed" });
      expect((await ctx.pipeline.getState()).versions).toEqual([]);
    }
  });

  it("refuses a KBOB URL with credentials in it, without repeating them", async () => {
    for (const withCredentials of ["https://user:hunter2@www.kbob.admin.ch/V9.0.xlsx", "https://user@www.kbob.admin.ch/V9.0.xlsx", "https://:hunter2@www.kbob.admin.ch/V9.0.xlsx"])
    for (const files of [{ [KBOB_PAGE_URL]: listing(withCredentials) }, { [V9_URL]: redirectTo(withCredentials) }] as Record<string, string | (() => Response)>[]) {
      const ctx = setup({ ...files, [withCredentials]: V9 });
      const error = await ctx.pipeline.check().catch((e) => e);
      expect(error.message).toMatch(/^Refusing https:\/\/www\.kbob\.admin\.ch\/V9\.0\.xlsx: /);
      expect(error).not.toBeInstanceOf(KbobUnreachableError);
      expect(JSON.stringify(ctx.events)).not.toMatch(/hunter2|user[:@]/);
      expect(ctx.requested).not.toContain(withCredentials);
    }
  });

  it("refuses a redirect off https://www.kbob.admin.ch and never follows it", async () => {
    for (const target of ["https://evil.example/V9.0.xlsx", "http://www.kbob.admin.ch/V9.0.xlsx"]) {
      const ctx = setup({ [V9_URL]: redirectTo(target), [target]: V9 });
      await expect(ctx.pipeline.check()).rejects.toThrow(/Refusing/);
      expect(ctx.requested).toEqual([KBOB_PAGE_URL, V9_URL]);
      expect((await ctx.pipeline.getState()).versions).toEqual([]);
    }
  });

  it("follows a redirect within KBOB's site", async () => {
    const moved = "https://www.kbob.admin.ch/dam/moved/V9.0.xlsx";
    const ctx = setup({ [V9_URL]: redirectTo("/dam/moved/V9.0.xlsx"), [moved]: V9 });
    expect((await ctx.pipeline.check()).record).toMatchObject({ status: "pending", sourceUrl: V9_URL });
    expect(ctx.requested).toEqual([KBOB_PAGE_URL, V9_URL, moved]);
  });

  it("gives up on a redirect loop", async () => {
    const ctx = setup({ [V9_URL]: redirectTo(V9_URL) });
    await expect(ctx.pipeline.check()).rejects.toThrow(/redirects/);
  });
});
