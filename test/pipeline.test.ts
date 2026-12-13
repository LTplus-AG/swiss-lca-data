import { mkdtempSync, readdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { createKbobPipeline, fileStore, UnknownVersionError, type KbobEvent } from "@/lib/kbob";
import { decideFromSlack } from "@/lib/kbob/slack";
import { PAGE, V802_URL, V9, V9_AS_802, V9_REUPLOAD, V9_URL } from "./fixtures";
import { KBOB_PAGE_URL } from "@/lib/kbob/publications";

/** A fake kbob.admin.ch: the page, the V9.0 file, overrides, and 404 for everything else. */
function fakeFetch(files: Record<string, Uint8Array | string>) {
  const served: Record<string, Uint8Array | string> = { [KBOB_PAGE_URL]: PAGE, [V9_URL]: V9, ...files };
  return (async (input: RequestInfo | URL) => {
    const body = served[String(input)];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  }) as typeof fetch;
}

/** A pipeline over a store directory; pass `dir` to simulate a later run on the same store. */
function setup(
  files: Record<string, Uint8Array | string> = {},
  dir = mkdtempSync(path.join(tmpdir(), "kbob-store-")),
  at = "2026-12-13T09:00:00Z",
) {
  const events: KbobEvent[] = [];
  const pipeline = createKbobPipeline({
    store: fileStore(dir),
    fetch: fakeFetch(files),
    notify: async (e) => void events.push(e),
    now: () => new Date(at),
  });
  return { pipeline, events, dir };
}

const pendingVersions = async (p: ReturnType<typeof setup>["pipeline"]) =>
  (await p.getState()).versions.filter((v) => v.status === "pending").map((v) => v.version);

describe("KBOB update path", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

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
    // V9.0 bytes stand in for V8.02: only the version bookkeeping matters here.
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
    let reached!: () => void;
    let release!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    const resume = new Promise<void>((r) => (release = r));
    const base = fileStore(ctx.dir);
    const stalled = createKbobPipeline({
      store: { ...base, putDataset: async (...args) => (reached(), await resume, base.putDataset(...args)) },
      fetch: fakeFetch({}),
      notify: async () => {},
      now: () => new Date("2026-12-13T09:05:00Z"),
    });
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
      fetch: fakeFetch({}),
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
