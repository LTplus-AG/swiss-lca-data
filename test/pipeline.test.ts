import { readdirSync, writeFileSync } from "fs";
import path from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createKbobPipeline, fileStore, KbobUnreachableError, UnknownVersionError, type KbobEvent, type KbobPipeline } from "@/lib/kbob";
import { decideFromSlack } from "@/lib/kbob/slack";
import { fakeFetch, PAGE, redirectTo, reupload, setup, V802_URL, V9, V9_REUPLOAD, V9_URL, withTitle } from "./fixtures";
import { KBOB_PAGE_URL } from "@/lib/kbob/publications";

/** V9.0 data in a file that declares itself 8.02, to stand in for the 8.02 release. */
const V9_AS_802 = withTitle("KBOB/ecobau-Liste 2022, Version 8.02");
const V802_REUPLOAD = reupload(V9_AS_802);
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
   * After ingestReplacementThenOriginal, the original is approved first while nothing is current (as Slack would, unless
   * `originalOptions` says otherwise), then the replacement as Slack would.
   */
  const approveOriginalThenReplacement = async (originalOptions: Parameters<KbobPipeline["approve"]>[1] = { onlyPending: true, current: "unless-older" }) => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(original.id, originalOptions);
    const replacementApproval = await now.approve(replacement.id, { onlyPending: true, current: "unless-older" });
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

  it("stores a release once, reminds while it is pending, and stops once approved", async () => {
    await ctx.pipeline.check();
    expect((await ctx.pipeline.check()).status).toBe("awaiting-approval");
    expect(ctx.events.filter((e) => e.kind === "pending")).toHaveLength(2); // the reminder
    await ctx.pipeline.approve("9.0");
    expect((await ctx.pipeline.check()).status).toBe("up-to-date");
    expect(ctx.events.filter((e) => e.kind === "pending")).toHaveLength(2);
    expect((await ctx.pipeline.getState()).versions).toHaveLength(1);
  });

  it("reminds about a pending backfill on the daily check, not only the newest file", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const { pipeline, events } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record } = await pipeline.ingestVersion("8.02");

    expect((await pipeline.check()).status).toBe("up-to-date");
    expect(events.filter((e) => e.kind === "pending").map((e) => e.kind === "pending" && e.record.id)).toEqual([record.id, record.id]);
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

  it("sends the reminders at once, so a slow Slack costs one timeout, not one per record", async () => {
    await ctx.pipeline.check(); // 9.0 pending
    await setup({ [V802_URL]: V9_AS_802 }, ctx.dir).pipeline.ingestVersion("8.02"); // 8.02 pending
    let inFlight = 0;
    let most = 0;
    const reminded: string[] = [];
    const slow = createKbobPipeline({
      store: fileStore(ctx.dir),
      fetch: fakeFetch(),
      notify: async (e) => {
        if (e.kind === "pending" && e.reminder) reminded.push(e.record.version);
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
      },
    });
    await slow.check();
    expect(most).toBe(2);
    expect(reminded.sort()).toEqual(["8.02", "9.0"]);
  });

  it("still reminds about pending records when the newest file is broken", async () => {
    await ctx.pipeline.check(); // 9.0 pending
    const broken = setup({ [V9_URL]: "<html>not an xlsx</html>" }, ctx.dir);
    await expect(broken.pipeline.check()).rejects.toThrow();
    expect(broken.events.map((e) => e.kind)).toEqual(["pending", "failed"]);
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
    expect((await later.pipeline.check()).status).toBe("awaiting-approval");

    await later.pipeline.approve("9.0"); // a label acts on the pending record, not the current one
    expect((await later.pipeline.getDataset())!.source.sha256).toBe(result.record.sha256);
    expect((await later.pipeline.getDataset("9.0"))!.source.sha256).toBe(result.record.sha256);
  });

  it("lets Slack buttons act only on pending records", async () => {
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

  it("does not let a stale Slack message replace current with an earlier upload of the same label", async () => {
    const { record: first } = await ctx.pipeline.check();
    const later = setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir, "2026-12-14T09:00:00Z");
    const { record: second } = await later.pipeline.check();
    await later.pipeline.approve("9.0"); // picks the newer pending upload

    const result = await later.pipeline.approve(first.id, { onlyPending: true, current: "unless-older" });
    expect(result.current).toBe(false);
    expect((await later.pipeline.getState()).current?.id).toBe(second.id);
  });

  it("does not let Slack make a delayed download of a replaced file current", async () => {
    // KBOB now serves the replacement. The original's download started earlier but finished later.
    const { record: replacement } = await setupServing(V9_REUPLOAD).check();
    const delayed = setup({}, ctx.dir, "2026-12-13T09:05:00Z");
    const { record: original } = await delayed.pipeline.check();
    const now = setupServing(V9_REUPLOAD);
    await now.approve(replacement.id, { onlyPending: true, current: "unless-older" });

    expect((await decideFromSlack(now, original.id, true, "ana")).text).toBe(
      "KBOB 9.0 approved by ana. KBOB no longer serves this file under 9.0, so it was not made current.",
    );
    expect((await now.getState()).current?.id).toBe(replacement.id);
  });

  it("lets Slack make the file KBOB serves now current, even when it was ingested before the one it replaces", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(original.id);

    expect((await now.approve(replacement.id, { onlyPending: true, current: "unless-older" })).current).toBe(true);
    expect((await now.getState()).current?.id).toBe(replacement.id);
  });

  it("keeps a superseded file out of label reads once current moves to another label", async () => {
    const now = setupServing(V9_REUPLOAD); // KBOB serves the replacement
    const { record: replacement } = await now.check(); // 09:00
    await now.approve(replacement.id, { onlyPending: true, current: "unless-older" });
    // The original arrives later (a delayed listing) and is approved from the job as superseded.
    const { record: original } = await setup({}, ctx.dir, "2026-12-13T09:05:00Z").pipeline.check();
    expect(await now.approve(original.id, { onlyPending: true, current: "unless-older" })).toMatchObject({ superseded: true });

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

  it("makes the file Slack makes current, with nothing current before, its label's file", async () => {
    const { replacement, replacementApproval } = await approveOriginalThenReplacement({ current: false });
    expect(replacementApproval.current).toBe(true);

    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("does not let Slack make a replaced file current over an approved file KBOB serves", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(replacement.id, { current: false });
    expect(await now.approve(original.id, { onlyPending: true, current: "unless-older" })).toMatchObject({ current: false, superseded: true });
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
    const slack = { onlyPending: true, current: "unless-older" } as const;

    it("keeps KBOB's 8.02 when Slack approves the replacement, then the delayed original", async () => {
      const { now, original, replacement } = await ingest802Pair();
      await now.approve(replacement.id, slack);
      expect(await now.approve(original.id, slack)).toMatchObject({ current: false, superseded: true });
      expect((await now.getDataset("8.02"))!.source.sha256).toBe(replacement.sha256);
    });

    it("keeps KBOB's 8.02 when Slack approves the original, then the replacement", async () => {
      const { now, original, replacement } = await ingest802Pair();
      await now.approve(original.id, slack);
      await now.approve(replacement.id, slack);
      expect((await now.getDataset("8.02"))!.source.sha256).toBe(replacement.sha256);
      expect((await now.getState()).current?.version).toBe("9.0");
    });

    it("lets the first approved 8.02 keep the label when KBOB no longer lists 8.02", async () => {
      const { original, replacement } = await ingest802Pair();
      const unlisted = setup({ [KBOB_PAGE_URL]: listing(V9_URL) }, ctx.dir).pipeline;
      expect((await unlisted.approve(replacement.id, slack)).superseded).toBe(false);
      expect((await decideFromSlack(unlisted, original.id, true, "ana")).text).toBe(
        "KBOB 8.02 approved by ana. Published, but another approved file answers for 8.02; current is unchanged.",
      );
      expect((await unlisted.getDataset("8.02"))!.source.sha256).toBe(replacement.sha256);
    });
  });

  it("makes a newer label current from Slack when KBOB no longer lists it", async () => {
    const { original, replacement } = await ingestReplacementThenOriginal();
    await moveCurrentTo802();
    const unlisted = setup({ [KBOB_PAGE_URL]: listing(V802_URL, "8.02") }, ctx.dir).pipeline;
    expect(await unlisted.approve(replacement.id, { onlyPending: true, current: "unless-older" })).toMatchObject({ current: true, superseded: false });
    // The label is held now: a second file does not take it, or current, without KBOB's word.
    expect(await unlisted.approve(original.id, { onlyPending: true, current: "unless-older" })).toMatchObject({ current: false, superseded: true });
    expect((await unlisted.getState()).current?.id).toBe(replacement.id);
  });

  it("lets Slack make a file current on a label KBOB no longer lists when nothing is current", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    await now.approve(replacement.id, { current: false });
    const unlisted = setup({ [KBOB_PAGE_URL]: listing(V802_URL, "8.02") }, ctx.dir).pipeline;
    expect(await unlisted.approve(original.id, { onlyPending: true, current: "unless-older" })).toMatchObject({ current: true, superseded: true });
  });

  it("keeps a superseded current record superseded on an admin re-approve without current", async () => {
    const { now, original, replacement } = await ingestReplacementThenOriginal();
    expect(await now.approve(original.id, { onlyPending: true, current: "unless-older" })).toMatchObject({ current: true, superseded: true });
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
    await now.approve(original.id, { onlyPending: true, current: "unless-older" });

    // Current moves to another label; a request for 9.0 must still get KBOB's 9.0.
    const other = await moveCurrentTo802();
    expect((await other.getDataset("9.0"))!.source.sha256).toBe(replacement.sha256);
  });

  it("makes a superseded file current when nothing is current yet", async () => {
    const { record: original } = await ctx.pipeline.check();
    await setup({ [V9_URL]: V9_REUPLOAD }, ctx.dir, "2026-12-13T09:05:00Z").pipeline.check();
    const now = setupServing(V9_REUPLOAD);

    expect((await decideFromSlack(now, original.id, true, "ana")).text).toBe(
      "KBOB 9.0 approved by ana. It is now current, though KBOB no longer serves this file under 9.0.",
    );
    expect((await now.getState()).current?.id).toBe(original.id);
  });

  it("names KBOB in Slack when it cannot check which file KBOB serves, and leaves the record pending", async () => {
    await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    const { record } = await setupServing(V9_REUPLOAD).check();
    const down = setupDown();

    expect((await decideFromSlack(down, record.id, true, "ana")).text).toMatch(
      /^Could not approve KBOB 9\.0-\w+: could not check which file KBOB serves under 9\.0 \(GET .* returned 503\)\. Try again\.$/,
    );
    expect(await pendingVersions(ctx.pipeline)).toEqual(["9.0"]);
    await expect(down.approve(record.id, { current: "unless-older" })).rejects.toBeInstanceOf(KbobUnreachableError);
  });

  it("keeps a changed KBOB page an internal error during a Slack approve, not 'unreachable'", async () => {
    await ctx.pipeline.approve((await ctx.pipeline.check()).record.id);
    const { record } = await setupServing(V9_REUPLOAD).check();
    const redesigned = setup({ [KBOB_PAGE_URL]: "<html>new layout</html>" }, ctx.dir).pipeline;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await decideFromSlack(redesigned, record.id, true, "ana")).text).toMatch(/internal error/);
    expect(logged).toHaveBeenCalledWith("[kbob] Slack decision failed", expect.any(Error));
  });

  it("leaves Slack's first approval pending while KBOB is down; an admin approve still works", async () => {
    const { original } = await ingestReplacementThenOriginal();
    const down = setupDown();

    await expect(down.approve(original.id, { onlyPending: true, current: "unless-older" })).rejects.toBeInstanceOf(KbobUnreachableError);
    const state = await down.getState();
    expect(state.current).toBeNull();
    expect(state.versions.find((v) => v.id === original.id)?.status).toBe("pending");
    expect((await down.approve(original.id)).current).toBe(true);
  });

  it("reports KBOB being down as KbobUnreachableError from the daily check, and tells Slack", async () => {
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

  it("gives up waiting for the decision lock early enough to fit one decision in the Slack route's 60 s", async () => {
    const { record } = await ctx.pipeline.check();
    await fileStore(ctx.dir).tryLock(); // never released
    let waited = 0;
    const reply = await decideFromSlack(ctx.pipeline, record.id, true, "ana", async (ms) => void (waited += ms));
    expect(reply.text).toMatch(/Try again/);
    // 20 s of waiting + up to 20 s checking KBOB + 5 s notify + 5 s reply, with room for KV.
    expect(waited).toBeLessThanOrEqual(20_000);
  });

  it("tells Slack about a same-label file that a concurrent check stored first", async () => {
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

  it("keeps current on the newer release when Slack approves it and then an older backfill", async () => {
    await ctx.pipeline.check(); // 9.0 pending
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record: backfill } = await pipeline.ingestVersion("8.02");
    const nine = (await pipeline.getState()).versions.find((v) => v.version === "9.0")!;

    await pipeline.approve(nine.id, { onlyPending: true, current: "unless-older" });
    const result = await pipeline.approve(backfill.id, { onlyPending: true, current: "unless-older" });
    expect(result.current).toBe(false);
    expect((await pipeline.getState()).current?.id).toBe(nine.id);
  });

  it("approves a backfill from Slack without making it current", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const { pipeline } = setup({ [V802_URL]: V9_AS_802 }, ctx.dir);
    const { record } = await pipeline.ingestVersion("8.02");

    const result = await pipeline.approve(record.id, { onlyPending: true, current: "unless-older" });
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

  it("leaves a Slack approval whose write failed pending, so the same button can retry", async () => {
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
    const slackApprove = () => flaky.approve(record.id, { onlyPending: true, current: "unless-older" });
    await expect(slackApprove()).rejects.toThrow(/KV write/);
    expect(await pendingVersions(ctx.pipeline)).toEqual(["9.0"]);
    expect((await ctx.pipeline.getState()).current).toBeNull();

    expect((await slackApprove()).current).toBe(true);
    expect((await ctx.pipeline.getState()).current?.id).toBe(record.id);
  });

  it("answers a repeated Slack click without crediting the clicker", async () => {
    const { record } = await ctx.pipeline.check();
    expect((await decideFromSlack(ctx.pipeline, record.id, true, "ana")).text).toBe("KBOB 9.0 approved by ana. It is now current.");
    // Lost reply, double click, or someone approved elsewhere: same answer.
    expect(await decideFromSlack(ctx.pipeline, record.id, true, "bob")).toEqual({
      replace_original: true,
      text: "KBOB 9.0 is already approved. It is current.",
    });
    // Reject on an approved record is a real conflict, not a repeat.
    expect(await decideFromSlack(ctx.pipeline, record.id, false, "bob")).toMatchObject({ replace_original: false });
  });

  it("says 'already' even when a dead holder still has the lock", async () => {
    const { record } = await ctx.pipeline.check();
    await ctx.pipeline.reject(record.id);
    await fileStore(ctx.dir).tryLock(); // never released
    const reply = await decideFromSlack(ctx.pipeline, record.id, false, "bob", async () => {});
    expect(reply).toEqual({ replace_original: true, text: "KBOB 9.0 is already rejected." });
  });

  it("decides two simultaneous Slack clicks once", async () => {
    const { record } = await ctx.pipeline.check();
    const fast = () => new Promise<void>((r) => setTimeout(r, 5));
    const replies = await Promise.all(
      ["ana", "bob"].map((who) => decideFromSlack(ctx.pipeline, record.id, false, who, fast)),
    );
    expect(ctx.events.filter((e) => e.kind === "rejected")).toHaveLength(1);
    expect(replies.map((r) => r.text.replace(/ by (ana|bob)/, " by X")).sort()).toEqual([
      "KBOB 9.0 is already rejected.",
      "KBOB 9.0 rejected by X.",
    ]);
  });

  it("answers a click that lands while another decision holds the lock, once that one is done", async () => {
    const { record } = await ctx.pipeline.check();
    const store = fileStore(ctx.dir);
    const held = (await store.tryLock())!; // ana's click is mid-decision
    const bob = decideFromSlack(ctx.pipeline, record.id, false, "bob", async () => {
      // While bob waits, ana's reject finishes and releases the lock.
      await store.putRecord({ ...record, status: "rejected" });
      await store.unlock(held);
    });
    expect(await bob).toEqual({ replace_original: true, text: "KBOB 9.0 is already rejected." });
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
