import { readFileSync } from "fs";
import path from "path";

/** The KBOB download page as of 2026-12-13 and the V9.0 file it links. */
export const PAGE = readFileSync(path.join(__dirname, "fixtures/kbob-page-2026-12-13.html"), "utf8");
export const V9 = readFileSync(path.join(__dirname, "fixtures/kbob-v9.0.xlsx"));
/** V9.0 with a few bytes changed: what a KBOB re-upload under the same label looks like. */
export const V9_REUPLOAD = Uint8Array.from(V9);
V9_REUPLOAD[V9_REUPLOAD.length - 10] ^= 0xff;
export const V9_URL = "https://www.kbob.admin.ch/dam/de/sd-web/GUOl1trUNEVH/%C3%96kobilanzdaten_im_Baubereich_V9.0.xlsx";
export const V802_URL =
  "https://www.kbob.admin.ch/dam/de/sd-web/6F5wTHBrmsGh/Oekobilanzdaten_%20Baubereich_Donne_ecobilans_construction_2009-1-2022_v8.02.xlsx";
