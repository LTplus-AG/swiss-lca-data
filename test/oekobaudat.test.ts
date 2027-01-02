import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { gunzipSync, gzipSync } from "zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ChecksumMismatchError,
  ingestOekobaudatRelease,
  OEKOBAUDAT_RELEASES,
  OEKOBAUDAT_SCOPE_NOTE,
  oekobaudatVercelStore,
  sha256Hex,
  UnknownOekobaudatReleaseError,
  type OekobaudatReleaseRecord,
} from "@/lib/oekobaudat";

const SAMPLE_CSV = Buffer.from(
  "UUID;Name (de);Modul;GWPfossil (A2)\na71e60a5-b64b-4715-ae8a-c8c8819149d2;Transportbeton C25/30;A1-A3;221\n",
  "latin1",
);
const SAMPLE_SHA = sha256Hex(SAMPLE_CSV);

let dir: string;
let originalSha: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "oekobaudat-test-"));
  vi.stubEnv("OEKOBAUDAT_STORE_DIR", dir);
  originalSha = OEKOBAUDAT_RELEASES.OBD_2024_III.sha256;
  (OEKOBAUDAT_RELEASES.OBD_2024_III as { sha256: string }).sha256 = SAMPLE_SHA;

  const csvFile = path.join(dir, "input.csv");
  writeFileSync(csvFile, SAMPLE_CSV);
  await ingestOekobaudatRelease("OBD_2024_III", {
    filePath: csvFile,
    retrievedAt: "2027-01-02T10:00:00.000Z",
  });
});

afterAll(() => {
  (OEKOBAUDAT_RELEASES.OBD_2024_III as { sha256: string }).sha256 = originalSha;
  rmSync(dir, { recursive: true, force: true });
});

describe("ÖKOBAUDAT ingestion & checksum verification", () => {
  it("refuses files whose SHA-256 does not match the pinned release", async () => {
    const tampered = path.join(dir, "tampered.csv");
    writeFileSync(tampered, "tampered-content");
    await expect(ingestOekobaudatRelease("OBD_2024_III", { filePath: tampered })).rejects.toBeInstanceOf(
      ChecksumMismatchError,
    );
  });

  it("refuses unknown release identifiers", async () => {
    await expect(ingestOekobaudatRelease("OBD_9999_I")).rejects.toBeInstanceOf(UnknownOekobaudatReleaseError);
  });
});

describe("GET /api/oekobaudat/releases and /api/oekobaudat/releases/[release]", () => {
  it("lists hosted releases with SHA-256, retrieval date, source attribution, terms link, and non-affiliation notice", async () => {
    const { GET } = await import("@/api/oekobaudat/releases/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("BMWSB / BBSR ÖKOBAUDAT");
    expect(body.affiliationNotice).toMatch(/not affiliated with BMWSB or BBSR/i);
    expect(body.termsUrl).toBe("https://www.oekobaudat.de/en/guidance/data-users.html");
    expect(body.releases).toHaveLength(1);
    expect(body.releases[0]).toMatchObject({
      release: "OBD_2024_III",
      sha256: SAMPLE_SHA,
      retrievedAt: "2027-01-02T10:00:00.000Z",
      sizeBytes: SAMPLE_CSV.byteLength,
      downloadPath: "/api/oekobaudat/releases/OBD_2024_III",
    });
  });

  it("serves gzip-compressed bytes when Accept-Encoding includes gzip and decompresses byte-for-byte to exact SHA-256", async () => {
    const { GET } = await import("@/api/oekobaudat/releases/[release]/route");
    const res = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
        headers: { "accept-encoding": "gzip, deflate, br" },
      }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=ISO-8859-1");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("etag")).toBe(`"${SAMPLE_SHA}-gzip"`);
    expect(res.headers.get("x-oekobaudat-release")).toBe("OBD_2024_III");
    expect(res.headers.get("x-oekobaudat-sha256")).toBe(SAMPLE_SHA);
    expect(res.headers.get("x-oekobaudat-retrieved-at")).toBe("2027-01-02T10:00:00.000Z");
    expect(res.headers.get("x-oekobaudat-source")).toBe("BMWSB / BBSR ÖKOBAUDAT");
    expect(res.headers.get("x-oekobaudat-terms")).toBe("https://www.oekobaudat.de/en/guidance/data-users.html");

    const wire = Buffer.from(await res.arrayBuffer());
    const decoded = gunzipSync(wire);
    expect(Buffer.compare(decoded, SAMPLE_CSV)).toBe(0);
    expect(sha256Hex(decoded)).toBe(SAMPLE_SHA);
  });

  it("serves raw bytes when Accept-Encoding omits gzip, supports ?meta=1, HEAD, 304 ETag, and 404/503", async () => {
    const { GET, HEAD } = await import("@/api/oekobaudat/releases/[release]/route");

    const rawRes = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III"),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-encoding")).toBeNull();
    expect(Buffer.compare(Buffer.from(await rawRes.arrayBuffer()), SAMPLE_CSV)).toBe(0);

    const metaRes = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III?meta=1"),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(metaRes.status).toBe(200);
    expect(await metaRes.json()).toMatchObject({ release: "OBD_2024_III", sha256: SAMPLE_SHA });

    const notMod = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
        headers: { "if-none-match": `"${SAMPLE_SHA}-raw"` },
      }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(notMod.status).toBe(304);

    const headRes = await HEAD(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
        method: "HEAD",
        headers: { "accept-encoding": "gzip" },
      }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-encoding")).toBe("gzip");
    expect(Number(headRes.headers.get("content-length"))).toBeGreaterThan(0);

    // Pinned release not uploaded yet -> 503
    const notUploaded = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2021_II_A1_only"),
      { params: Promise.resolve({ release: "OBD_2021_II_A1_only" }) },
    );
    expect(notUploaded.status).toBe(503);

    // Unknown release -> 404
    const unknown = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/NO_SUCH_RELEASE"),
      { params: Promise.resolve({ release: "NO_SUCH_RELEASE" }) },
    );
    expect(unknown.status).toBe(404);
  });

  it("negotiates Accept-Encoding q-values, '*', and returns 406 when no representation is acceptable", async () => {
    const { GET } = await import("@/api/oekobaudat/releases/[release]/route");
    const call = (ae: string) =>
      GET(
        new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
          headers: { "accept-encoding": ae },
        }),
        { params: Promise.resolve({ release: "OBD_2024_III" }) },
      );

    // gzip;q=0, gzip;q=0., gzip;q=0.0, gzip;q=0.000 must ALL NOT receive gzip.
    for (const zeroWeight of ["gzip;q=0", "gzip;q=0.", "gzip;q=0.0", "gzip;q=0.000"]) {
      const noGzip = await call(zeroWeight);
      expect(noGzip.status).toBe(200);
      expect(noGzip.headers.get("content-encoding")).toBeNull();
      expect(Buffer.compare(Buffer.from(await noGzip.arrayBuffer()), SAMPLE_CSV)).toBe(0);
    }

    // identity preferred over gzip.
    const preferRaw = await call("identity;q=1, gzip;q=0.5");
    expect(preferRaw.status).toBe(200);
    expect(preferRaw.headers.get("content-encoding")).toBeNull();

    // '*' accepts gzip.
    const star = await call("*");
    expect(star.status).toBe(200);
    expect(star.headers.get("content-encoding")).toBe("gzip");

    // Nothing acceptable -> 406 Not Acceptable.
    expect((await call("gzip;q=0, *;q=0")).status).toBe(406);
    expect((await call("br, *;q=0")).status).toBe(406);
    expect((await call("gzip;q=0, identity;q=0")).status).toBe(406);
  });

  it("uses distinct strong ETags per representation (raw, gzip, meta) so If-None-Match never collides", async () => {
    const { GET } = await import("@/api/oekobaudat/releases/[release]/route");
    const gzRes = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
        headers: { "accept-encoding": "gzip" },
      }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    const rawRes = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III"),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    const metaRes = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III?meta=1"),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );

    const gzTag = gzRes.headers.get("etag")!;
    const rawTag = rawRes.headers.get("etag")!;
    const metaTag = metaRes.headers.get("etag")!;
    expect(new Set([gzTag, rawTag, metaTag]).size).toBe(3);

    // CSV keeps the one-year immutable cache; ?meta=1 uses the short cache on both 200 and 304.
    const expectedMetaCache = "public, max-age=300, s-maxage=600, stale-while-revalidate=86400";
    expect(gzRes.headers.get("cache-control")).toContain("immutable");
    expect(rawRes.headers.get("cache-control")).toContain("immutable");
    expect(metaRes.headers.get("cache-control")).toBe(expectedMetaCache);
    const meta304 = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III?meta=1", {
        headers: { "if-none-match": metaTag },
      }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(meta304.status).toBe(304);
    expect(meta304.headers.get("cache-control")).toBe(expectedMetaCache);

    // Sending the gzip ETag on a raw request must NOT return 304.
    const rawWithGzTag = await GET(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
        headers: { "if-none-match": gzTag },
      }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(rawWithGzTag.status).toBe(200);

    // Metadata ETag hashes the serialized JSON body so changing retrievedAt invalidates 304.
    const recPath = path.join(dir, "oekobaudat", "records", "OBD_2024_III.json");
    const origRecord = JSON.parse(await (await import("fs/promises")).readFile(recPath, "utf8")) as OekobaudatReleaseRecord;
    writeFileSync(recPath, JSON.stringify({ ...origRecord, retrievedAt: "2027-01-03T12:00:00.000Z" }));
    try {
      const updatedMeta = await GET(
        new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III?meta=1", {
          headers: { "if-none-match": metaTag },
        }),
        { params: Promise.resolve({ release: "OBD_2024_III" }) },
      );
      expect(updatedMeta.status).toBe(200);
      expect(updatedMeta.headers.get("etag")).not.toBe(metaTag);
    } finally {
      writeFileSync(recPath, JSON.stringify(origRecord));
    }
  });

  it("makes HEAD mirror GET for ?meta=1, 307 raw redirect on HTTPS blobs, and 404 for missing stored files", async () => {
    const { GET, HEAD } = await import("@/api/oekobaudat/releases/[release]/route");

    // HEAD ?meta=1 returns JSON content-type and meta ETag, with empty body.
    const headMeta = await HEAD(
      new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III?meta=1", { method: "HEAD" }),
      { params: Promise.resolve({ release: "OBD_2024_III" }) },
    );
    expect(headMeta.status).toBe(200);
    expect(headMeta.headers.get("content-type")).toContain("application/json");
    expect(await headMeta.text()).toBe("");

    // Missing file on disk -> 404 for both GET and HEAD.
    const recPath = path.join(dir, "oekobaudat", "records", "OBD_2024_III.json");
    const origRecord = JSON.parse(await (await import("fs/promises")).readFile(recPath, "utf8"));
    const gzFilePath = path.join(dir, origRecord.gzipBlobUrl.replace(/^file:\/\//, ""));
    const savedGz = await (await import("fs/promises")).readFile(gzFilePath);
    unlinkSync(gzFilePath);
    try {
      const getMissing = await GET(
        new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
          headers: { "accept-encoding": "gzip" },
        }),
        { params: Promise.resolve({ release: "OBD_2024_III" }) },
      );
      const headMissing = await HEAD(
        new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", {
          method: "HEAD",
          headers: { "accept-encoding": "gzip" },
        }),
        { params: Promise.resolve({ release: "OBD_2024_III" }) },
      );
      expect(getMissing.status).toBe(404);
      expect(headMissing.status).toBe(404);
    } finally {
      writeFileSync(gzFilePath, savedGz);
    }

    // Production HTTPS blobUrl -> HEAD raw responds 307 with Location just like GET.
    const httpsRec = { ...origRecord, blobUrl: "https://blob.example.test/OBD_2024_III.csv" };
    writeFileSync(recPath, JSON.stringify(httpsRec));
    try {
      const headRaw = await HEAD(
        new Request("https://www.lcadata.ch/api/oekobaudat/releases/OBD_2024_III", { method: "HEAD" }),
        { params: Promise.resolve({ release: "OBD_2024_III" }) },
      );
      expect(headRaw.status).toBe(307);
      expect(headRaw.headers.get("location")).toBe("https://blob.example.test/OBD_2024_III.csv");
    } finally {
      writeFileSync(recPath, JSON.stringify(origRecord));
    }
  });

  it("uploads sequentially, verifies read-back SHA-256 of both blobs before writing KV, reports leftovers on failure, and retries safely", async () => {
    const events: string[] = [];
    const uploaded = new Map<string, Buffer>();
    const kvRecords = new Map<string, OekobaudatReleaseRecord>();
    let failSecondPut = true;
    let corruptGzipReadback = false;

    const store = oekobaudatVercelStore({
      put: async (pathname, body) => {
        events.push(`put:${pathname}`);
        if (pathname.endsWith(".csv.gz") && failSecondPut) {
          throw new Error("simulated blob failure on gzip upload");
        }
        const url = `https://blob.test/${pathname}`;
        uploaded.set(url, Buffer.isBuffer(body) ? body : Buffer.from(body as Uint8Array));
        return { url };
      },
      fetch: async (input) => {
        const url = String(input);
        events.push(`get:${url}`);
        const bytes = uploaded.get(url);
        if (!bytes) return new Response(null, { status: 404 });
        if (corruptGzipReadback && url.endsWith(".csv.gz")) {
          return new Response(gzipSync(Buffer.from("corrupted")), { status: 200 });
        }
        return new Response(new Uint8Array(bytes), { status: 200 });
      },
      kv: {
        hgetall: async () => Object.fromEntries(kvRecords),
        hget: async (_k, f) => kvRecords.get(f) ?? null,
        hset: async (_k, entries) => {
          events.push("kv:hset");
          for (const [k, v] of Object.entries(entries)) kvRecords.set(k, v);
          return 1;
        },
      },
    });

    const meta = {
      release: "OBD_2024_III",
      uuid: "bca3670a-8dcf-44d0-be1f-0633d9ba1a75",
      releaseDate: "2026-11-13",
      retrievedAt: "2027-01-02T10:00:00.000Z",
      sha256: SAMPLE_SHA,
      sizeBytes: SAMPLE_CSV.byteLength,
      gzipSizeBytes: gzipSync(SAMPLE_CSV).byteLength,
      contentType: "text/csv; charset=ISO-8859-1",
      sourceName: "BMWSB / BBSR ÖKOBAUDAT",
      sourceUrl: "https://oekobaudat.de/test",
      termsUrl: "https://www.oekobaudat.de/en/guidance/data-users.html",
      scopeNote: OEKOBAUDAT_SCOPE_NOTE,
    };

    // 1) Half-finished upload: raw succeeds, gzip fails -> KV NOT written, leftover raw URL reported.
    await expect(store.putRelease(meta, SAMPLE_CSV, gzipSync(SAMPLE_CSV))).rejects.toThrow(/leftover.*\.csv/i);
    expect(kvRecords.size).toBe(0);

    // 2) Corrupt read-back verification -> KV NOT written, both leftover URLs reported.
    failSecondPut = false;
    corruptGzipReadback = true;
    await expect(store.putRelease(meta, SAMPLE_CSV, gzipSync(SAMPLE_CSV))).rejects.toThrow(/leftover/i);
    expect(kvRecords.size).toBe(0);

    // 3) Retry succeeds safely (fresh attempt path), uploads sequentially, verifies both before kv:hset.
    corruptGzipReadback = false;
    events.length = 0;
    const saved = await store.putRelease(meta, SAMPLE_CSV, gzipSync(SAMPLE_CSV));
    expect(saved.blobUrl).toMatch(/^https:\/\/blob\.test\//);
    expect(kvRecords.has("OBD_2024_III")).toBe(true);
    expect(events[0]).toMatch(/^put:.*\.csv$/);
    expect(events[1]).toMatch(/^put:.*\.csv\.gz$/);
    expect(events[2]).toMatch(/^get:.*\.csv$/);
    expect(events[3]).toMatch(/^get:.*\.csv\.gz$/);
    expect(events[4]).toBe("kv:hset");
  });

  it("uses official BMWSB/BBSR primary-purpose wording in scopeNote without overstating 'only'", () => {
    expect(OEKOBAUDAT_SCOPE_NOTE).toMatch(/primarily intended for performing life cycle assessment of buildings/i);
    expect(OEKOBAUDAT_SCOPE_NOTE).not.toMatch(/\bonly\b/i);
  });
});
