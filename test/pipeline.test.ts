import { mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { createKbobPipeline, fileStore, type KbobEvent } from "@/lib/kbob";

const PAGE = readFileSync(path.join(__dirname, "fixtures/kbob-page-2026-12-13.html"), "utf8");
const V9 = readFileSync(path.join(__dirname, "fixtures/kbob-v9.0.xlsx"));
const V9_URL = "https://www.kbob.admin.ch/dam/de/sd-web/GUOl1trUNEVH/%C3%96kobilanzdaten_im_Baubereich_V9.0.xlsx";

/** A fake kbob.admin.ch: the page, the V9.0 file, and 404 for everything else. */
function fakeKbob(files: Record<string, Uint8Array | string> = {}) {
  const served: Record<string, Uint8Array | string> = {
    "https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich": PAGE,
    [V9_URL]: V9,
    ...files,
  };
  const requests: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const body = served[url];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

function setup(files?: Record<string, Uint8Array | string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "kbob-store-"));
  const events: KbobEvent[] = [];
  const kbob = fakeKbob(files);
  const pipeline = createKbobPipeline({
    store: fileStore(dir),
    fetch: kbob.fetch,
    notify: async (e) => void events.push(e),
    now: () => new Date("2026-12-13T09:00:00Z"),
  });
  return { pipeline, events, requests: kbob.requests, dir };
}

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
    expect(await ctx.pipeline.getState()).toMatchObject({ current: null, pending: "9.0" });
    expect(await ctx.pipeline.getDataset("current")).toBeNull();
    expect(await ctx.pipeline.getDataset("9.0")).toBeNull(); // pending is not public

    await ctx.pipeline.approve("9.0");

    expect(await ctx.pipeline.getState()).toMatchObject({ current: "9.0", pending: null });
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

  it("does not ask twice for the same release", async () => {
    await ctx.pipeline.check();
    expect((await ctx.pipeline.check()).status).toBe("awaiting-approval");
    await ctx.pipeline.approve("9.0");
    expect((await ctx.pipeline.check()).status).toBe("up-to-date");
    expect(ctx.events.filter((e) => e.kind === "pending")).toHaveLength(1);
  });

  it("does not propose a rejected release again", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.reject("9.0");
    expect((await ctx.pipeline.check()).status).toBe("rejected-before");
    expect(await ctx.pipeline.getDataset("9.0")).toBeNull();
    expect((await ctx.pipeline.getState()).pending).toBeNull();
  });

  it("flags KBOB replacing a file under the same version and keeps serving the approved one", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const changed = Uint8Array.from(V9);
    changed[changed.length - 10] ^= 0xff; // different bytes, same label
    const pipeline = createKbobPipeline({
      store: fileStore(ctx.dir),
      fetch: fakeKbob({ [V9_URL]: changed }).fetch,
      notify: async (e) => void ctx.events.push(e),
    });

    const result = await pipeline.check();

    expect(result.status).toBe("source-changed");
    expect(ctx.events.at(-1)).toMatchObject({ kind: "failed", step: "check" });
    expect((await pipeline.getDataset())!.source.sha256).toBe(result.record.sha256);
  });

  it("rolls back by approving an older stored version", async () => {
    await ctx.pipeline.check();
    await ctx.pipeline.approve("9.0");
    const V802_URL =
      "https://www.kbob.admin.ch/dam/de/sd-web/6F5wTHBrmsGh/Oekobilanzdaten_%20Baubereich_Donne_ecobilans_construction_2009-1-2022_v8.02.xlsx";
    // V9.0 bytes stand in for V8.02: only the version bookkeeping matters here.
    const pipeline = createKbobPipeline({ store: fileStore(ctx.dir), fetch: fakeKbob({ [V802_URL]: V9 }).fetch });

    await pipeline.ingestVersion("8.02");
    await pipeline.approve("8.02", { current: false });
    expect((await pipeline.getState()).current).toBe("9.0");
    expect((await pipeline.getDataset("8.02"))!.source.version).toBe("8.02");

    await pipeline.approve("8.02");
    expect((await pipeline.getState()).current).toBe("8.02");
    await expect(pipeline.reject("8.02")).rejects.toThrow(/is current/);
  });

  it("reports a broken KBOB page and stores nothing", async () => {
    const broken = createKbobPipeline({
      store: fileStore(ctx.dir),
      fetch: fakeKbob({ "https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich": "<html>maintenance</html>" }).fetch,
      notify: async (e) => void ctx.events.push(e),
    });
    await expect(broken.check()).rejects.toThrow(/No KBOB xlsx links/);
    expect(ctx.events.at(-1)).toMatchObject({ kind: "failed", step: "check" });
    expect((await broken.getState()).versions).toEqual([]);
  });

  it("reports an unreadable file and stores nothing", async () => {
    const broken = createKbobPipeline({
      store: fileStore(ctx.dir),
      fetch: fakeKbob({ [V9_URL]: "<html>not an xlsx</html>" }).fetch,
      notify: async (e) => void ctx.events.push(e),
    });
    await expect(broken.check()).rejects.toThrow();
    expect(ctx.events.at(-1)).toMatchObject({ kind: "failed" });
    expect((await broken.getState()).versions).toEqual([]);
  });

  it("refuses unknown versions", async () => {
    await expect(ctx.pipeline.approve("42.0")).rejects.toThrow(/Unknown KBOB version/);
    await expect(ctx.pipeline.ingestVersion("42.0")).rejects.toThrow(/Unknown KBOB version/);
  });
});
