import { createHmac } from "crypto";
import { mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import * as XLSX from "xlsx";
import { createKbobPipeline, fileStore, type KbobEvent } from "@/lib/kbob";
import { KBOB_PAGE_URL } from "@/lib/kbob/publications";

/** The KBOB download page as of 2026-12-13 and the V9.0 file it links. */
export const PAGE = readFileSync(path.join(__dirname, "fixtures/kbob-page-2026-12-13.html"), "utf8");
export const V9 = readFileSync(path.join(__dirname, "fixtures/kbob-v9.0.xlsx"));
/** The same file with other bytes, as when KBOB replaces a file under its label. */
export function reupload(file: Uint8Array): Uint8Array {
  const copy = Uint8Array.from(file);
  copy[copy.length - 10] ^= 0xff;
  return copy;
}
export const V9_REUPLOAD = reupload(V9);
export const V9_URL = "https://www.kbob.admin.ch/dam/de/sd-web/GUOl1trUNEVH/%C3%96kobilanzdaten_im_Baubereich_V9.0.xlsx";
export const V802_URL =
  "https://www.kbob.admin.ch/dam/de/sd-web/6F5wTHBrmsGh/Oekobilanzdaten_%20Baubereich_Donne_ecobilans_construction_2009-1-2022_v8.02.xlsx";

/** Load V9.0, change the material sheet, write it back to bytes. */
export function mutateV9(change: (rows: unknown[][]) => void): Uint8Array {
  const wb = XLSX.read(V9, { type: "buffer" });
  const name = wb.SheetNames.find((n) => n.startsWith("Baumaterialien"))!;
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, blankrows: false });
  change(rows);
  wb.Sheets[name] = XLSX.utils.aoa_to_sheet(rows);
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

let v9Workbook: XLSX.WorkBook | null = null;

/** V9.0 with another title in P1, the cell where every release declares its version. */
export function withTitle(title: string): Uint8Array {
  v9Workbook ??= XLSX.read(V9, { type: "buffer" }); // only P1 changes, and it is set on every call
  v9Workbook.Sheets[v9Workbook.SheetNames.find((n) => n.startsWith("Baumaterialien"))!].P1 = { t: "s", v: title };
  return new Uint8Array(XLSX.write(v9Workbook, { type: "array", bookType: "xlsx" }));
}

type Served = Uint8Array | string | (() => Response | Promise<Response>);

/**
 * A fake kbob.admin.ch: the page, the V9.0 file, overrides, and 404 for everything else.
 * A function value answers with its own Response (e.g. a redirect). Every URL requested lands in `requested`.
 */
export function fakeFetch(files: Record<string, Served> = {}, requested: string[] = []) {
  const served: Record<string, Served> = { [KBOB_PAGE_URL]: PAGE, [V9_URL]: V9, ...files };
  const fake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requested.push(url);
    const body = served[url];
    const res = typeof body === "function" ? await body() : new Response(body ?? "not found", { status: body ? 200 : 404 });
    const location = res.headers.get("location");
    // Like real fetch: follow redirects unless the caller asked to see them.
    return location && init?.redirect !== "manual" ? fake(new URL(location, url).toString(), init) : res;
  };
  return fake as typeof fetch;
}

/** A redirect answer for `fakeFetch`. */
export const redirectTo = (location: string) => () => new Response(null, { status: 302, headers: { location } });

/** A Slack request signature (v0 HMAC) over timestamp and body. */
export function sign(secret: string, timestamp: string, body: string) {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

/** A pipeline over a store directory; pass `dir` to simulate a later run on the same store. */
export function setup(
  files: Record<string, Served> = {},
  dir = mkdtempSync(path.join(tmpdir(), "kbob-store-")),
  at = "2026-12-13T09:00:00Z",
) {
  const events: KbobEvent[] = [];
  const requested: string[] = [];
  const pipeline = createKbobPipeline({
    store: fileStore(dir),
    fetch: fakeFetch(files, requested),
    notify: async (e) => void events.push(e),
    now: () => new Date(at),
  });
  return { pipeline, events, dir, requested };
}
