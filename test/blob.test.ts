import { createHash } from "crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "http";
import type { AddressInfo } from "net";
import { gzipSync } from "zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KbobDataset, LegacyMaterial } from "@/lib/kbob";
import { vercelStore, type VersionRecord } from "@/lib/kbob/store";
import type { OekobaudatReleaseRecord } from "@/lib/oekobaudat/releases";
import { oekobaudatVercelStore } from "@/lib/oekobaudat/store";

// The real @vercel/blob client against a local stand-in for the Blob API, so an SDK
// update that changes how our uploads are sent or read back fails here.
const TOKEN = "vercel_blob_rw_teststore_secret";
const uploads = new Map<string, { headers: IncomingHttpHeaders; body: Buffer }>();
let server: Server;
let origin: string;
let refuse = false;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", origin);
      if (req.method === "GET") {
        const stored = uploads.get(url.pathname.replace(/^\/files\//, ""));
        res.writeHead(stored ? 200 : 404).end(stored?.body);
        return;
      }
      res.setHeader("content-type", "application/json");
      if (refuse) {
        res.writeHead(403).end(JSON.stringify({ error: { code: "forbidden", message: "Access denied" } }));
        return;
      }
      const pathname = url.searchParams.get("pathname") ?? "";
      uploads.set(pathname, { headers: req.headers, body: Buffer.concat(chunks) });
      res.end(JSON.stringify({ url: `${origin}/files/${pathname}`, pathname }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("VERCEL_BLOB_API_URL", `${origin}/api`);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", TOKEN);
  vi.stubEnv("BLOB_STORE_ID", "");
  vi.stubEnv("VERCEL_BLOB_RETRIES", "0");
});

afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

beforeEach(() => {
  uploads.clear();
  refuse = false;
});

const expectUpload = (pathname: string, contentType: string) => {
  const upload = uploads.get(pathname);
  expect(upload?.headers).toMatchObject({
    authorization: `Bearer ${TOKEN}`,
    "x-vercel-blob-access": "public",
    "x-content-type": contentType,
    "x-add-random-suffix": "0",
    "x-cache-control-max-age": "31536000",
  });
  return upload!.body;
};

const dataset = {
  schemaVersion: 1,
  source: { version: "9.0", sha256: "a".repeat(64) },
  materials: [{ uuid: "x", name: { de: "Dämmung" } }],
} as unknown as KbobDataset;
const legacy = [{ id: "01.001", gwpTotal: 0.1 }] as unknown as LegacyMaterial[];

const raw = Buffer.from("Name;GWP\nBeton;0.1\n".repeat(1000), "latin1");
const gzip = gzipSync(raw);
const meta = {
  release: "OBD_TEST",
  sha256: createHash("sha256").update(raw).digest("hex"),
  contentType: "text/csv; charset=ISO-8859-1",
} as OekobaudatReleaseRecord;
const oekobaudat = () => {
  const records = new Map<string, OekobaudatReleaseRecord>();
  return oekobaudatVercelStore({
    kv: {
      hgetall: async () => Object.fromEntries(records),
      hget: async (_k, f) => records.get(f) ?? null,
      hset: async (_k, entries) => {
        for (const [k, v] of Object.entries(entries)) records.set(k, v);
        return 1;
      },
    },
  });
};

describe("Vercel Blob client", () => {
  it("stores a KBOB dataset and its legacy file and reads both back", async () => {
    const store = vercelStore();
    const { datasetUrl } = await store.putDataset(dataset, legacy);
    const key = datasetUrl.replace(`${origin}/files/`, "").replace(/\/dataset\.json$/, "");
    expect(key).toMatch(/^kbob\/v1\/9\.0-/);
    expectUpload(`${key}/dataset.json`, "application/json");
    expectUpload(`${key}/legacy.json`, "application/json");
    const record = { datasetUrl } as VersionRecord;
    expect(await store.getDataset(record)).toEqual(dataset);
    expect(await store.getLegacy(record)).toEqual(legacy);
  });

  it("stores an ÖKOBAUDAT release byte for byte", async () => {
    const store = oekobaudat();
    const record = await store.putRelease(meta, raw, gzip);
    const path = (url: string) => url.replace(`${origin}/files/`, "");
    expect(expectUpload(path(record.blobUrl), meta.contentType).equals(raw)).toBe(true);
    expect(expectUpload(path(record.gzipBlobUrl), "application/octet-stream").equals(gzip)).toBe(true);
    const stream = await store.openStream(record, "raw");
    expect(Buffer.from(await new Response(stream).arrayBuffer()).equals(raw)).toBe(true);
  });

  it("passes a refused upload on as an error", async () => {
    refuse = true;
    await expect(vercelStore().putDataset(dataset, legacy)).rejects.toThrow(/Vercel Blob/);
    const store = oekobaudat();
    await expect(store.putRelease(meta, raw, gzip)).rejects.toThrow(/Vercel Blob/);
    expect(await store.getRecord("OBD_TEST")).toBeNull();
  });
});
