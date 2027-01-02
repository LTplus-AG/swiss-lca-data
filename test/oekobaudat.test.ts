import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { gunzipSync } from "zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ChecksumMismatchError,
  ingestOekobaudatRelease,
  OEKOBAUDAT_RELEASES,
  sha256Hex,
  UnknownOekobaudatReleaseError,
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
    expect(res.headers.get("etag")).toBe(`"${SAMPLE_SHA}"`);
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
        headers: { "if-none-match": `"${SAMPLE_SHA}"` },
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
});
