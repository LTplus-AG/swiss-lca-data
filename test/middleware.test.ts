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
    const res = middleware(req("/api/kbob/materials"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");

    const oeko = middleware(req("/api/oekobaudat/releases/OBD_2024_III"));
    expect(oeko.headers.get("x-middleware-next")).toBe("1");
    expect(oeko.headers.get("access-control-allow-origin")).toBe("*");
    expect(oeko.headers.get("access-control-expose-headers")).toContain("X-Oekobaudat-Sha256");
  });

  it("answers preflight requests", () => {
    const res = middleware(req("/api/kbob/materials", { method: "OPTIONS" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
  });

  it("refuses writes without a key, and passes the cron and the xlsx export to their own checks", () => {
    expect(middleware(req("/api/kbob/ingest", { method: "POST" })).status).toBe(403);
    expect(middleware(req("/api/kbob/ingest", { method: "POST", headers: { authorization: "Bearer nope" } })).status).toBe(403);
    // The old read key (once shipped in the browser bundle) authorizes no write.
    expect(middleware(req("/api/kbob/ingest", { method: "POST", headers: { "x-api-key": "readkey" } })).status).toBe(403);
    // The cron is a GET, which middleware passes; the route checks CRON_SECRET.
    expect(middleware(req("/api/cron/kbob")).headers.get("x-middleware-next")).toBe("1");
    expect(middleware(req("/api/export/excel", { method: "POST" })).headers.get("x-middleware-next")).toBe("1");
    expect(middleware(req("/api/kbob/ingest", { method: "POST", headers: { authorization: "Bearer adminkey" } })).headers.get("x-middleware-next")).toBe("1");
  });

  it("rate-limits reads by IP, keys or not, and keeps CORS on the 429", () => {
    const from = (i: number) => req("/api/kbob/materials", { headers: { "x-real-ip": "203.0.113.7", "x-api-key": i % 2 ? "adminkey" : `fake-${i}` } });
    for (let i = 0; i < 300; i++) expect(middleware(from(i)).status).not.toBe(429);
    const limited = middleware(from(300));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("access-control-allow-origin")).toBe("*");
    // Another client is unaffected.
    expect(middleware(req("/api/kbob/materials", { headers: { "x-real-ip": "198.51.100.1" } })).status).not.toBe(429);
  });

  it("gives ÖKOBAUDAT its own rate-limit counter so it does not consume the KBOB quota for the same IP", () => {
    const ip = "203.0.113.99";
    for (let i = 0; i < 300; i++) {
      expect(middleware(req("/api/oekobaudat/releases/OBD_2024_III", { headers: { "x-real-ip": ip } })).status).not.toBe(429);
    }
    expect(middleware(req("/api/oekobaudat/releases/OBD_2024_III", { headers: { "x-real-ip": ip } })).status).toBe(429);
    // KBOB reads from the same IP still have their full untouched quota.
    const kbobRes = middleware(req("/api/kbob/materials", { headers: { "x-real-ip": ip } }));
    expect(kbobRes.status).not.toBe(429);
    expect(kbobRes.headers.get("x-ratelimit-remaining")).toBe("299");
  });
});

describe("next.config", () => {
  it("puts no API key into the client bundle", async () => {
    vi.resetModules();
    vi.stubEnv("API_KEYS", "readkey,other");
    const { default: config } = await import("../next.config");
    expect(JSON.stringify(config)).not.toContain("readkey");
  });
});
