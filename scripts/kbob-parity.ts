/**
 * Compare a served `lcadata/dataset@1` document with a reference one, e.g. the KBOB 9.0
 * file @ifc-lite/lca bundles (packages/lca/datasets/kbob-2009-1-2022-v9.0.json):
 *
 *   npm run kbob:parity -- <reference.json> [<document URL or file>]
 *
 * Without a document it builds one from test/fixtures/kbob-v9.0.xlsx, the same way the
 * route does. Compares codes, UUIDs, names, groups, units, mass per unit, every factor and
 * biogenic carbon. Exits 1 on any difference.
 */
import { readFileSync } from "fs";
import { toLcaDataset, type LcaDatasetDocument } from "../app/lib/kbob/lcadata";
import { parseKbobWorkbook } from "../app/lib/kbob/workbook";
import type { KbobDataset } from "../app/lib/kbob/dataset";

async function load(source: string | undefined): Promise<LcaDatasetDocument> {
  if (!source) {
    const { version, materials, legacy } = parseKbobWorkbook(readFileSync("test/fixtures/kbob-v9.0.xlsx"));
    const dataset = { source: { version, url: "fixture" }, materials } as KbobDataset;
    return toLcaDataset(dataset, legacy);
  }
  if (/^https?:/.test(source)) {
    const res = await fetch(source, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`${source} answered ${res.status}`);
    return res.json();
  }
  return JSON.parse(readFileSync(source, "utf8"));
}

/** JSON with object keys sorted, so property order never counts as a difference. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) : v,
  );
}

async function main() {
  const [referencePath, source] = process.argv.slice(2);
  if (!referencePath) throw new Error("usage: kbob-parity.ts <reference.json> [<document URL or file>]");
  const reference: LcaDatasetDocument = JSON.parse(readFileSync(referencePath, "utf8"));
  const served = await load(source);
  const byCode = new Map(served.materials.map((m) => [m.code, m]));
  const problems: string[] = [];
  if (served.schema !== reference.schema) problems.push(`schema ${served.schema} != ${reference.schema}`);
  if (served.version !== reference.version) problems.push(`version ${served.version} != ${reference.version}`);
  if (byCode.size !== served.materials.length) problems.push(`served ${served.materials.length - byCode.size} duplicate codes`);
  for (const ref of reference.materials) {
    const got = byCode.get(ref.code);
    if (!got) {
      problems.push(`${ref.code}: missing`);
      continue;
    }
    byCode.delete(ref.code);
    for (const key of ["uuid", "name", "group", "unit", "massPer", "impacts", "biogenicCarbon"] as const) {
      const [a, b] = [canonical(got[key]), canonical(ref[key])];
      if (a !== b) problems.push(`${ref.code} ${key}: served ${a}, reference ${b}`);
    }
  }
  for (const code of byCode.keys()) problems.push(`${code}: served but not in the reference`);

  console.log(`served ${served.materials.length} materials (${served.version}), reference ${reference.materials.length} (${reference.version})`);
  console.log(`excluded by the server: ${served.excluded?.join("; ") || "none"}`);
  for (const p of problems) console.log(`  ${p}`);
  console.log(problems.length === 0 ? `parity: all ${reference.materials.length} codes match` : `parity: ${problems.length} differences`);
  process.exit(problems.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
