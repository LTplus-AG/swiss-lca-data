import { beforeAll, describe, expect, it, vi } from "vitest";
import { fakeFetch, setup, sign } from "./fixtures";

// The routes build their pipeline from the environment on first use: a file store seeded with V9.0.
beforeAll(async () => {
  const { pipeline: seed, dir } = setup();
  vi.stubEnv("KBOB_STORE_DIR", dir);
  vi.stubEnv("ADMIN_API_KEYS", "adminkey");
  vi.stubEnv("API_KEYS", "readkey");
  vi.stubEnv("CRON_SECRET", "cronsecret");
  vi.stubEnv("SLACK_SIGNING_SECRET", "slacksecret");
  vi.stubEnv("SLACK_WEBHOOK_URL", "");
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

  it("Slack interactivity, which needs the request signature", async () => {
    const route = await import("@/api/slack/interactive/route");
    const body = "payload=%7B%22type%22%3A%22view_closed%22%7D";
    const ts = String(Math.floor(Date.now() / 1000));
    expect((await post(route, body)).status).toBe(401);
    expect((await post(route, body, { "x-slack-request-timestamp": ts, "x-slack-signature": sign("wrong", ts, body) })).status).toBe(401);
    expect((await post(route, body, { "x-slack-request-timestamp": ts, "x-slack-signature": sign("slacksecret", ts, body) })).status).toBe(200);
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

describe("errorResponse", () => {
  it("answers 502 when KBOB is unreachable, 409 for a conflict", async () => {
    const { errorResponse } = await import("@/api/kbob/lib/respond");
    const { ConflictError, KbobUnreachableError } = await import("@/lib/kbob");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(errorResponse(new KbobUnreachableError("down")).status).toBe(502);
    expect(errorResponse(new ConflictError("busy")).status).toBe(409);
  });
});
