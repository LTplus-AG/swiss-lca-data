import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KbobDataset, LegacyMaterial } from "@/lib/kbob";
import { fileStore, vercelStore, type KbobStore, type VersionRecord } from "@/lib/kbob/store";

// In-memory Redis and Blob with the semantics vercelStore relies on. Values go through
// JSON as they do with Upstash, so a test cannot pass on a shared object reference.
const redis = { hashes: new Map<string, Map<string, string>>(), strings: new Map<string, string>() };
const blobs = new Map<string, string>();
const hash = (key: string) => redis.hashes.get(key) ?? redis.hashes.set(key, new Map()).get(key)!;
const ops = {
  hgetall: (key: string) =>
    redis.hashes.has(key) ? Object.fromEntries([...hash(key)].map(([f, v]) => [f, JSON.parse(v)])) : null,
  hsetnx: (key: string, field: string, value: unknown) =>
    hash(key).has(field) ? 0 : (hash(key).set(field, JSON.stringify(value)), 1),
  hset: (key: string, fields: Record<string, unknown>) => {
    for (const [f, v] of Object.entries(fields)) hash(key).set(f, JSON.stringify(v));
    return Object.keys(fields).length;
  },
  get: (key: string) => (redis.strings.has(key) ? JSON.parse(redis.strings.get(key)!) : null),
  set: (key: string, value: unknown, opts?: { nx?: boolean }) =>
    opts?.nx && redis.strings.has(key) ? null : (redis.strings.set(key, JSON.stringify(value)), "OK"),
  // The one script vercelStore runs: delete KEYS[1] if it holds ARGV[1].
  eval: (_script: string, [key]: string[], [token]: string[]) =>
    redis.strings.get(key) === JSON.stringify(token) ? (redis.strings.delete(key), 1) : 0,
};
type Op = keyof typeof ops;
vi.mock("@vercel/kv", () => {
  const multi = () => {
    const queued: [Op, unknown[]][] = [];
    const tx: Record<string, unknown> = {
      exec: async () => queued.map(([op, args]) => (ops[op] as (...a: unknown[]) => unknown)(...args)),
    };
    for (const op of Object.keys(ops)) tx[op] = (...args: unknown[]) => (queued.push([op as Op, args]), tx);
    return tx;
  };
  const kv: Record<string, unknown> = { multi };
  for (const [op, fn] of Object.entries(ops)) kv[op] = async (...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args);
  return { kv };
});
vi.mock("@vercel/blob", () => ({
  put: async (pathname: string, body: string) => {
    const url = `https://blob.test/${pathname}`;
    blobs.set(url, body);
    return { url };
  },
}));

const dataset = {
  schemaVersion: 1,
  source: { version: "9.0", sha256: "a".repeat(64) },
  materials: [{ uuid: "x" }],
} as unknown as KbobDataset;
const legacy = [{ id: "01.001", gwpTotal: 0.1 }] as unknown as LegacyMaterial[];
const record = (id: string, extra: Partial<VersionRecord> = {}): VersionRecord => ({
  id,
  version: id.split("-")[0],
  publishedAt: null,
  sourceUrl: "https://kbob.test/file.xlsx",
  sha256: "a".repeat(64),
  ingestedAt: "2026-12-13T09:00:00.000Z",
  materialsCount: 1,
  warnings: 0,
  status: "pending",
  datasetUrl: "",
  ...extra,
});

describe.each([
  ["fileStore", () => fileStore(mkdtempSync(path.join(tmpdir(), "kbob-contract-")))],
  ["vercelStore", () => vercelStore()],
])("%s", (_name, make) => {
  let store: KbobStore;
  beforeEach(() => {
    redis.hashes.clear();
    redis.strings.clear();
    blobs.clear();
    vi.stubGlobal("fetch", async (url: string) =>
      blobs.has(url) ? new Response(blobs.get(url)) : new Response("not found", { status: 404 }),
    );
    store = make();
  });

  it("starts empty", async () => {
    expect(await store.snapshot()).toEqual({ records: [], currentId: null });
  });

  it("adds a record only once", async () => {
    expect(await store.addRecord(record("9.0-a"))).toBe(true);
    expect(await store.addRecord(record("9.0-a", { status: "approved" }))).toBe(false);
    expect((await store.snapshot()).records).toEqual([record("9.0-a")]);
  });

  it("updates a record, and moves current only when asked", async () => {
    await store.addRecord(record("9.0-a"));
    await store.putRecord(record("9.0-a", { status: "rejected" }));
    expect(await store.snapshot()).toEqual({ records: [record("9.0-a", { status: "rejected" })], currentId: null });
    await store.putRecord(record("9.0-a", { status: "approved" }), true);
    expect(await store.snapshot()).toEqual({ records: [record("9.0-a", { status: "approved" })], currentId: "9.0-a" });
  });

  it("writes the alongside records with the record", async () => {
    await store.addRecord(record("9.0-a", { status: "approved" }));
    await store.addRecord(record("9.0-b"));
    await store.putRecord(record("9.0-b", { status: "approved" }), true, [record("9.0-a", { status: "approved", superseded: true })]);
    const { records, currentId } = await store.snapshot();
    expect(currentId).toBe("9.0-b");
    expect(records.find((r) => r.id === "9.0-a")).toMatchObject({ superseded: true });
    expect(records.find((r) => r.id === "9.0-b")).toMatchObject({ status: "approved" });
  });

  it("stores each dataset under its own URL and reads both files back", async () => {
    const first = await store.putDataset(dataset, legacy);
    const second = await store.putDataset(dataset, legacy);
    expect(first.datasetUrl).not.toBe(second.datasetUrl);
    const stored = record("9.0-a", first);
    expect(await store.getDataset(stored)).toEqual(dataset);
    expect(await store.getLegacy(stored)).toEqual(legacy);
    expect(await store.getDataset(record("9.0-b", { datasetUrl: first.datasetUrl.replace("9.0", "8.0") }))).toBeNull();
  });

  it("hands the lock to one holder, and only that holder releases it", async () => {
    const token = await store.tryLock();
    expect(token).toEqual(expect.any(String));
    expect(await store.tryLock()).toBeNull();
    await store.unlock("someone-else");
    expect(await store.tryLock()).toBeNull();
    await store.unlock(token!);
    expect(await store.tryLock()).toEqual(expect.any(String));
  });
});
