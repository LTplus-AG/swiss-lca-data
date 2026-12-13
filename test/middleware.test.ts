import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const req = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`https://www.lcadata.ch${path}`, init);

describe("API middleware", () => {
  let middleware: typeof import("../middleware").middleware;
  beforeEach(async () => {
    vi.resetModules(); // fresh rate-limit buckets
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("API_KEYS", "readkey");
    vi.stubEnv("ADMIN_API_KEYS", "adminkey");
    ({ middleware } = await import("../middleware"));
  });

  it("serves GET reads without a key, with open CORS", () => {
    const res = middleware(req("/api/v1/kbob/materials"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("answers preflight requests", () => {
    const res = middleware(req("/api/kbob/materials", { method: "OPTIONS" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
  });

  it("refuses writes without a key, and passes the cron, Slack and the xlsx export to their own checks", () => {
    expect(middleware(req("/api/kbob/ingest", { method: "POST" })).status).toBe(403);
    expect(middleware(req("/api/kbob/ingest", { method: "POST", headers: { authorization: "Bearer nope" } })).status).toBe(403);
    for (const path of ["/api/slack/interactive", "/api/export/excel"]) {
      expect(middleware(req(path, { method: "POST" })).headers.get("x-middleware-next")).toBe("1");
    }
    expect(middleware(req("/api/kbob/ingest", { method: "POST", headers: { authorization: "Bearer adminkey" } })).headers.get("x-middleware-next")).toBe("1");
  });

  it("rate-limits by IP, so made-up keys do not get fresh buckets", () => {
    const from = (i: number) => req("/api/kbob/materials", { headers: { "x-forwarded-for": "203.0.113.7", "x-api-key": `fake-${i}` } });
    for (let i = 0; i < 100; i++) expect(middleware(from(i)).status).not.toBe(429);
    expect(middleware(from(100)).status).toBe(429);
    // A valid key has its own bucket.
    expect(middleware(req("/api/kbob/materials", { headers: { "x-forwarded-for": "203.0.113.7", "x-api-key": "readkey" } })).status).not.toBe(429);
  });
});
