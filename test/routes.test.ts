import { beforeAll, describe, expect, it, vi } from "vitest";
import { fakeFetch, setup, V9_REUPLOAD, V9_URL } from "./fixtures";

let storeDir: string;
// The routes build their pipeline from the environment on first use: a file store seeded with V9.0.
beforeAll(async () => {
  const { pipeline: seed, dir } = setup();
  storeDir = dir;
  vi.stubEnv("KBOB_STORE_DIR", dir);
  vi.stubEnv("ADMIN_API_KEYS", "adminkey");
  vi.stubEnv("API_KEYS", "readkey");
  vi.stubEnv("CRON_SECRET", "cronsecret");
  vi.stubGlobal("fetch", fakeFetch());
  await seed.check();
  await seed.approve("9.0");
});

const get = async (route: { GET: (r: Request) => Promise<Response> }, query = "", headers: Record<string, string> = {}) => {
  const res = await route.GET(new Request(`https://www.lcadata.ch/api/x${query}`, { headers }));
  return { status: res.status, body: await res.json() };
};
const post = (route: { POST: (r: Request) => Promise<Response> }, body: string, headers: Record<string, string> = {}) =>
  route.POST(new Request("https://www.lcadata.ch/api/x", { method: "POST", body, headers }));

describe("admin routes refuse anyone without an admin key", () => {
  const read = { authorization: "Bearer readkey" };
  const admin = { authorization: "Bearer adminkey" };

  it("ingest", async () => {
    const route = await import("@/api/kbob/ingest/route");
    expect((await post(route, "{}")).status).toBe(401);
    expect((await post(route, "{}", read)).status).toBe(401);
    expect((await post(route, "{}", admin)).status).toBe(400); // past the key check
  });

  it("approve-version", async () => {
    const route = await import("@/api/kbob/approve-version/route");
    expect((await post(route, "{}")).status).toBe(401);
    expect((await post(route, "{}", read)).status).toBe(401);
    expect((await post(route, "{}", admin)).status).toBe(400);
  });

  it("the cron", async () => {
    const route = await import("@/api/cron/kbob/route");
    expect((await get(route)).status).toBe(401);
    expect((await get(route, "", { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await get(route, "", read)).status).toBe(401);
    expect(await get(route, "", { authorization: "Bearer cronsecret" })).toMatchObject({ status: 200, body: { status: "up-to-date" } });
  });
});

describe("legacy read routes kept for existing consumers", () => {
  it("materials/all returns every material", async () => {
    const { status, body } = await get(await import("@/api/kbob/materials/all/route"));
    expect(status).toBe(200);
    expect(body).toMatchObject({ success: true, version: "9.0", count: 352 });
    expect(body.materials).toHaveLength(352);
    expect((await get(await import("@/api/kbob/materials/all/route"), "?version=9.0")).status).toBe(200);
    expect((await get(await import("@/api/kbob/materials/all/route"), "?version=7.0")).status).toBe(404);
  });

  it("materials/random returns a sample, for a version too", async () => {
    const route = await import("@/api/kbob/materials/random/route");
    const { body } = await get(route, "?count=3");
    expect(body).toMatchObject({ success: true, version: "9.0", count: 3, totalMaterials: 352 });
    expect(new Set(body.materials.map((m: { uuid: string }) => m.uuid)).size).toBe(3);
    expect((await get(route, "?version=7.0")).status).toBe(404);
  });

  it("raw-data pages and searches", async () => {
    const route = await import("@/api/kbob/raw-data/route");
    const { body } = await get(route, "?page=2");
    expect(body.materials).toMatchObject({ currentPage: 2, totalItems: 352, totalPages: 8 });
    expect(body.materials.data).toHaveLength(50);
    const found = (await get(route, "?search=kalksandstein")).body.materials;
    expect(found.totalItems).toBeGreaterThan(0);
    expect(found.data.every((m: object) => JSON.stringify(m).toLowerCase().includes("kalksandstein"))).toBe(true);
    expect((await get(route, "?version=9.0")).status).toBe(200);
    expect((await get(route, "?version=7.0")).status).toBe(404);
  });

  it("materials/stats uses the requested version and says which", async () => {
    const route = await import("@/api/kbob/materials/stats/route");
    expect(await get(route, "?metric=gwpTotal&version=9.0")).toMatchObject({ status: 200, body: { version: "9.0" } });
    expect(await get(route, "?metric=gwpTotal")).toMatchObject({ status: 200, body: { version: "9.0" } });
    expect((await get(route, "?metric=gwpTotal&version=7.0")).status).toBe(404);
  });
});

describe("GET /api/kbob/datasets/<key>", () => {
  const fetchDoc = async (key: string, headers: Record<string, string> = {}) => {
    const { GET } = await import("@/api/kbob/datasets/[version]/route");
    return GET(new Request(`https://www.lcadata.ch/api/kbob/datasets/${key}`, { headers }), { params: Promise.resolve({ version: key }) });
  };

  it("serves 9.0 under its label, its long key, current and latest", async () => {
    for (const key of ["9.0", "2009-1-2022-v9.0", "current", "latest"]) {
      const res = await fetchDoc(key);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toMatch(/public, max-age=\d+/);
      const doc = await res.json();
      expect(doc).toMatchObject({ schema: "lcadata/dataset@1", source: "kbob", version: "2009-1-2022-v9.0", kbobVersion: "9.0" });
      expect(doc.materials).toHaveLength(346);
      expect(doc.attribution).toMatch(/^KBOB, ecobau, IPB: .*Version 9\.0.*lcadata\.ch/);
    }
  });

  it("answers 304 to a matching ETag", async () => {
    const etag = (await fetchDoc("9.0")).headers.get("etag")!;
    expect(etag).toMatch(/^"[\w-]+"$/);
    const res = await fetchDoc("9.0", { "if-none-match": `"other", ${etag}` });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe(etag);
    expect((await fetchDoc("9.0", { "if-none-match": `W/${etag}` })).status).toBe(304);
    expect((await fetchDoc("9.0", { "if-none-match": "*" })).status).toBe(304);
    expect((await fetchDoc("9.0", { "if-none-match": '"other"' })).status).toBe(200);
    expect((await fetchDoc("9.0", { "if-none-match": '"a,*,b"' })).status).toBe(200); // a comma inside one tag
    expect((await fetchDoc("2009-1-2022-v9.0")).headers.get("etag")).toBe(etag); // same document
  });

  it("refuses a record stored by an older parser revision", async () => {
    const { fileStore } = await import("@/lib/kbob");
    const store = fileStore(storeDir);
    const [approved] = (await store.snapshot()).records;
    const old = { ...approved, id: "8.0-000000000000", version: "8.0", status: "approved" as const };
    await store.addRecord(old);
    try {
      const res = await fetchDoc("8.0");
      expect(res.status).toBe(503);
      expect((await res.json()).error).toMatch(/8\.0-000000000000, read by an older parser/);
    } finally {
      await store.putRecord({ ...old, status: "rejected" });
    }
  });

  it("answers 404 for an unknown or malformed key", async () => {
    for (const key of ["7.0", "2009-1-2022-v7.0", "9", "nonsense", "9.0-9ae2dfecbbc1"]) expect((await fetchDoc(key)).status).toBe(404);
  });
});

describe("follow-ups", () => {
  it("accepts a lowercase bearer scheme", async () => {
    const route = await import("@/api/kbob/approve-version/route");
    expect((await post(route, "{}", { authorization: "bearer adminkey" })).status).toBe(400); // past the key check
  });

  it("matches a group name as Next decoded it, without decoding it again", async () => {
    const route = await import("@/api/kbob/materials/group/[group]/route");
    const call = async (group: string) =>
      (await route.GET(new Request("https://www.lcadata.ch/api/x"), { params: Promise.resolve({ group }) })).json();
    expect((await call("Holz und Holzwerkstoffe")).count).toBe(38);
    expect((await call("Holz%20und%20Holzwerkstoffe")).count).toBe(0);
  });

  it("names a pending file by its URL path, without the query", async () => {
    const { fileStore } = await import("@/lib/kbob");
    const store = fileStore(storeDir);
    const [approved] = (await store.snapshot()).records;
    await store.addRecord({ ...approved, id: "9.1-000000000000", version: "9.1", status: "pending", sourceUrl: "https://www.kbob.admin.ch/dam/V9.1.xlsx?download=1" });
    try {
      const { body } = await get(await import("@/api/kbob/versions/route"));
      expect(body.pendingVersion).toMatchObject({ filename: "V9.1.xlsx", url: "https://www.kbob.admin.ch/dam/V9.1.xlsx?download=1" });
    } finally {
      await store.putRecord({ ...approved, id: "9.1-000000000000", version: "9.1", status: "rejected" });
    }
  });

  it("passes expectCurrent through and checks its type", async () => {
    const route = await import("@/api/kbob/approve-version/route");
    const admin = { authorization: "Bearer adminkey" };
    expect((await post(route, JSON.stringify({ action: "approve", version: "9.0", expectCurrent: 5 }), admin)).status).toBe(400);
    const res = await post(route, JSON.stringify({ action: "approve", version: "9.0", expectCurrent: "8.0-000000000000" }), admin);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/not 8.0-000000000000 as when .* was reviewed/);
  });
});

describe("errorResponse", () => {
  it("answers 502 when KBOB is unreachable, 409 for a conflict", async () => {
    const { errorResponse } = await import("@/api/kbob/lib/respond");
    const { ConflictError, KbobUnreachableError } = await import("@/lib/kbob");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(errorResponse(new KbobUnreachableError("down")).status).toBe(502);
    expect(errorResponse(new ConflictError("busy")).status).toBe(409);
  });
});

describe("approve-version as the GitHub approval job calls it", () => {
  const admin = { authorization: "Bearer adminkey" };
  const approve = async (body: object) => {
    const route = await import("@/api/kbob/approve-version/route");
    const res = await post(route, JSON.stringify(body), admin);
    return { status: res.status, body: await res.json() };
  };

  it("approves only a pending record, and makes it current only if KBOB still serves it", async () => {
    // KBOB (the stubbed fetch) serves the original V9.0; a re-upload under 9.0 is pending.
    const { record } = await setup({ [V9_URL]: V9_REUPLOAD }, storeDir).pipeline.check();
    const body = { action: "approve", version: record.id, current: "unless-older", onlyPending: true };

    expect(await approve(body)).toMatchObject({ status: 200, body: { current: false, superseded: true } });
    expect(await approve(body)).toMatchObject({ status: 409, body: { error: expect.stringMatching(/already approved/) } });
  });

  it("does not let a stale reject run unpublish an approved backfill", async () => {
    const { pipeline } = setup({ [V9_URL]: V9_REUPLOAD }, storeDir);
    const { record: found } = await pipeline.check();
    // The test above may have approved it already.
    const record = found.status === "pending" ? (await pipeline.approve(found.id, { current: false })).record : found;
    expect(record).toMatchObject({ status: "approved", superseded: true });

    expect(await approve({ action: "reject", version: record.id, onlyPending: true })).toMatchObject({ status: 409 });
    expect((await pipeline.getState()).versions.find((v) => v.id === record.id)?.status).toBe("approved");
  });

  it("refuses other values for current and onlyPending", async () => {
    expect((await approve({ action: "approve", version: "9.0", current: "sometimes" })).status).toBe(400);
    expect((await approve({ action: "approve", version: "9.0", onlyPending: "yes" })).status).toBe(400);
  });
});
