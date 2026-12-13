import type { KbobMaterial } from "./dataset";

/** What a new dataset changes against the current one, for the person approving it. */
export type DatasetChanges = {
  /** Record id of the dataset compared against. */
  against: string;
  added: number;
  removed: number;
  /** Materials whose name, unit, density (value or unit) or indicator values differ. */
  changed: number;
  /** Up to MAX_EXAMPLES lines such as "01.002 Beton: GWP 0.1 -> 0.12". */
  examples: string[];
};

const MAX_EXAMPLES = 10;

/** Materials are matched by UUID, which KBOB keeps stable across versions. */
export function compareMaterials(against: string, before: KbobMaterial[], after: KbobMaterial[]): DatasetChanges {
  const old = new Map(before.map((m) => [m.uuid, m]));
  const now = new Set(after.map((m) => m.uuid));
  const examples: string[] = [];
  let added = 0;
  let changed = 0;
  for (const m of after) {
    const prev = old.get(m.uuid);
    if (!prev) {
      added++;
      if (examples.length < MAX_EXAMPLES) examples.push(`${m.kbobId} ${m.name.de}: new`);
    } else if (fingerprint(prev) !== fingerprint(m)) {
      changed++;
      const gwp = prev.totals.GWP !== m.totals.GWP ? `GWP ${prev.totals.GWP} -> ${m.totals.GWP}` : "values changed";
      if (examples.length < MAX_EXAMPLES) examples.push(`${m.kbobId} ${m.name.de}: ${gwp}`);
    }
  }
  const removed = before.filter((m) => !now.has(m.uuid));
  for (const m of removed.slice(0, Math.max(0, MAX_EXAMPLES - examples.length))) examples.push(`${m.kbobId} ${m.name.de}: removed`);
  return { against, added, removed: removed.length, changed, examples };
}

function fingerprint(m: KbobMaterial) {
  return JSON.stringify([m.name, m.unit, m.density, m.modules, m.totals, m.biogenicCarbon]);
}
