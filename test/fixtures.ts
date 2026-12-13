import { createHmac } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import * as XLSX from "xlsx";
import { KBOB_PAGE_URL } from "@/lib/kbob/publications";

/** The KBOB download page as of 2026-12-13 and the V9.0 file it links. */
export const PAGE = readFileSync(path.join(__dirname, "fixtures/kbob-page-2026-12-13.html"), "utf8");
export const V9 = readFileSync(path.join(__dirname, "fixtures/kbob-v9.0.xlsx"));
/** V9.0 with a few bytes changed: what a KBOB re-upload under the same label looks like. */
export const V9_REUPLOAD = Uint8Array.from(V9);
V9_REUPLOAD[V9_REUPLOAD.length - 10] ^= 0xff;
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

/** V9.0 data in a file that declares itself 8.02 (cell P1), to stand in for the 8.02 release. */
export const V9_AS_802 = mutateV9((rows) => {
  rows[0][15] = "KBOB/ecobau-Liste 2022, Version 8.02";
});

/** A fake kbob.admin.ch: the page, the V9.0 file, overrides, and 404 for everything else. */
export function fakeFetch(files: Record<string, Uint8Array | string> = {}) {
  const served: Record<string, Uint8Array | string> = { [KBOB_PAGE_URL]: PAGE, [V9_URL]: V9, ...files };
  return (async (input: RequestInfo | URL) => {
    const body = served[String(input)];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  }) as typeof fetch;
}

/** A Slack request signature (v0 HMAC) over timestamp and body. */
export function sign(secret: string, timestamp: string, body: string) {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}
