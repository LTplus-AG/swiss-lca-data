import type { IndicatorKey, KbobDataset, KbobMaterial, LegacyMaterial } from "./dataset";
import { normalizeVersion } from "./publications";

/**
 * The `lcadata/dataset@1` document that @ifc-lite/lca parses (`parseDataset`).
 * Built on read from a stored v1 dataset and its legacy file; nothing new is stored.
 */
const LCADATA_SCHEMA = "lcadata/dataset@1";

type Factors = { total: number; production: number; disposal: number };
type MassPer = { unit: "kg/m3" | "kg/m2" | "kg/m" } & ({ value: number } | { min: number; max: number });

export type LcaMaterial = {
  code: string;
  uuid: string;
  group: { de: string; fr: string };
  name: { de: string; fr: string };
  unit: "kg" | "m3" | "m2" | "m" | "pcs";
  massPer?: MassPer;
  impacts: Record<"gwp" | "ubp21" | "pe" | "peRenewable" | "peNonRenewable", Factors>;
  biogenicCarbon: number;
};

export type LcaDatasetDocument = {
  schema: typeof LCADATA_SCHEMA;
  source: "kbob";
  /** Edition key, as the client asked for it: KBOB's label ("9.0") or the long form ("2009-1-2022-v9.0"). */
  version: string;
  /** KBOB's own label, e.g. "9.0". */
  kbobVersion: string;
  /** The long edition key, e.g. "2009-1-2022-v9.0". */
  edition: string;
  attribution: string;
  terms: string;
  /** Rows left out because they lack a supported unit, a name, a group or a factor. */
  excluded: string[];
  materials: LcaMaterial[];
};

/**
 * The long edition key is @ifc-lite/lca's naming ("2009-1-2022-v9.0", after KBOB's recommendation
 * 2009/1:2022): the prefix plus KBOB's label, for every label.
 */
const EDITION_PREFIX = "2009-1-2022-v";

/**
 * The KBOB label an edition key names: "2009-1-2022-v9.0" and "9.0" give "9.0". Null for anything
 * else, "9" included: the document echoes the key, so only canonical keys are accepted.
 */
export function kbobLabel(key: string): string | null {
  const label = key.startsWith(EDITION_PREFIX) ? key.slice(EDITION_PREFIX.length) : key;
  return /^\d+(\.\d+)*$/.test(label) && normalizeVersion(label) === label ? label : null;
}

export const editionKey = (label: string) => `${EDITION_PREFIX}${label}`;

const TERMS_URL = "https://www.lcadata.ch/terms";

const UNITS: Record<string, LcaMaterial["unit"]> = { kg: "kg", m3: "m3", m2: "m2", m: "m", Stk: "pcs", "Stk.": "pcs" };
const MASS_UNITS: Record<string, MassPer["unit"]> = { "kg/m3": "kg/m3", "kg/m2": "kg/m2", "kg/lm": "kg/m" };

/**
 * `legacy[i]` is `dataset.materials[i]` (the parser writes them together); it carries the
 * primary energy totals that v1 does not split out.
 */
export function toLcaDataset(dataset: KbobDataset, legacy: LegacyMaterial[], requested: string): LcaDatasetDocument {
  if (legacy.length !== dataset.materials.length) {
    throw new Error(`Stored files for ${dataset.source.version} disagree: ${dataset.materials.length} materials, ${legacy.length} legacy rows.`);
  }
  const excluded: string[] = [];
  const materials: LcaMaterial[] = [];
  dataset.materials.forEach((m, i) => {
    const l = legacy[i];
    if (l.uuid.toLowerCase() !== m.uuid) throw new Error(`Stored files for ${dataset.source.version} disagree at row ${i}.`);
    const impacts = {
      gwp: indicator(m, "GWP"),
      ubp21: indicator(m, "UBP"),
      pe: factors(l.primaryEnergyTotal, l.primaryEnergyProductionTotal, l.primaryEnergyDisposal),
      peRenewable: indicator(m, "PERT"),
      peNonRenewable: indicator(m, "PENRT"),
    };
    const unit = m.unit ? UNITS[m.unit] : undefined;
    const complete = Object.values(impacts).every((x) => x !== null);
    if (!m.kbobId || !unit || !complete || !m.name.de || !m.name.fr || !m.group.name.de || !m.group.name.fr) {
      excluded.push(`${m.kbobId} ${m.name.de}`.trim());
      return;
    }
    const massPer = toMassPer(m.density);
    materials.push({
      code: m.kbobId,
      uuid: m.uuid,
      group: { de: oneLine(m.group.name.de), fr: oneLine(m.group.name.fr) },
      name: { de: oneLine(m.name.de), fr: oneLine(m.name.fr) },
      unit,
      ...(massPer && { massPer }),
      impacts: impacts as LcaMaterial["impacts"],
      biogenicCarbon: m.biogenicCarbon ?? 0,
    });
  });
  materials.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  const label = dataset.source.version;
  return {
    schema: LCADATA_SCHEMA,
    source: "kbob",
    version: requested,
    kbobVersion: label,
    edition: editionKey(label),
    attribution: attribution(dataset),
    terms: TERMS_URL,
    excluded,
    materials,
  };
}

/** The line clients must show next to results computed from this data. See /terms. */
function attribution(dataset: KbobDataset) {
  return `KBOB, ecobau, IPB: ${dataset.source.title}. Baumaterialien. Source: ${dataset.source.url}. Served by lcadata.ch (${TERMS_URL}).`;
}

type Maybe = number | null | undefined;
const factors = (total: Maybe, production: Maybe, disposal: Maybe): Factors | null =>
  [total, production, disposal].every((v) => typeof v === "number" && Number.isFinite(v))
    ? { total: total!, production: production!, disposal: disposal! }
    : null;
const indicator = (m: KbobMaterial, key: IndicatorKey) => factors(m.totals[key], m.modules["A1-A3"][key], m.modules.C[key]);

/** Labels on one line with single spaces; KBOB's cells have stray double spaces and line breaks. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function toMassPer(d: KbobMaterial["density"]): MassPer | undefined {
  const unit = d.unit ? MASS_UNITS[d.unit] : undefined;
  if (!unit) return undefined;
  if (d.basis === "declared" && d.value !== null && d.value > 0) return { unit, value: d.value };
  if (d.basis === "midpoint" && d.min !== null && d.max !== null && d.min > 0 && d.max >= d.min) return { unit, min: d.min, max: d.max };
  return undefined;
}
