import * as XLSX from "xlsx";
import type { Density, IndicatorValues, KbobMaterial, LegacyMaterial, Localized } from "./dataset";

/** The file does not look like the KBOB layout this parser knows. Nothing is stored. */
export class KbobLayoutError extends Error {
  name = "KbobLayoutError";
}

/** `legacy[i]` is `materials[i]` in the pre-v1 shape that /api/kbob/materials serves. */
export type ParsedWorkbook = { materials: KbobMaterial[]; legacy: LegacyMaterial[]; warnings: string[] };

// Column indexes of the "Baumaterialien Matériaux" sheet, stable from V5 to V9.0.
const COL = {
  id: 0,
  uuid: 1,
  nameDE: 2,
  disposalId: 3,
  disposalDE: 4,
  density: 5,
  unit: 6,
  ubpTotal: 7,
  ubpProd: 8,
  ubpDisp: 9,
  peTotal: 10,
  peProd: 11,
  peProdEnergetic: 12,
  peProdMaterial: 13,
  peDisp: 14,
  peRenTotal: 15,
  peRenProd: 16,
  peRenProdEnergetic: 17,
  peRenProdMaterial: 18,
  peRenDisp: 19,
  peNonRenTotal: 20,
  peNonRenProd: 21,
  peNonRenProdEnergetic: 22,
  peNonRenProdMaterial: 23,
  peNonRenDisp: 24,
  gwpTotal: 25,
  gwpProd: 26,
  gwpDisp: 27,
  biogenicCarbon: 28,
  nameFR: 29,
  disposalFR: 30,
} as const;

// What the header block must say. Checked before any row is read, so a moved
// column fails the import instead of silently shifting values.
const HEADER_LABELS: [number, RegExp][] = [
  [COL.id, /^ID-Nummer/i],
  [COL.uuid, /^UUID/i],
  [COL.nameDE, /^BAUMATERIALIEN/i],
  [COL.disposalId, /Entsorgung/i],
  [COL.density, /^Rohdichte/i],
  [COL.unit, /^Bezug/i],
  [COL.ubpTotal, /^UBP/i],
  [COL.peTotal, /^Primärenergie/i],
  [COL.gwpTotal, /^Treibhausgas/i],
  [COL.biogenicCarbon, /^Biogener Kohlenstoff/i],
  [COL.nameFR, /^MATÉRIAUX/i],
];
// Row 1 and 3 below the header name the energy column groups.
const GROUP_LABELS: [number, number, RegExp][] = [
  [1, COL.peTotal, /^gesamt/i],
  [1, COL.peRenTotal, /^erneuerbar/i],
  [1, COL.peNonRenTotal, /^nicht erneuerbar/i],
];
const SUBHEADER_LABELS: [number, RegExp][] = [
  [COL.ubpTotal, /^Total/],
  [COL.ubpProd, /^Herstellung/],
  [COL.ubpDisp, /^Entsorgung/],
  [COL.peRenTotal, /^Total/],
  [COL.peRenProd, /^Herstellung total/],
  [COL.peRenProdEnergetic, /^Herstellung energetisch/],
  [COL.peRenProdMaterial, /^Herstellung stofflich/],
  [COL.peRenDisp, /^Entsorgung/],
  [COL.peNonRenTotal, /^Total/],
  [COL.peNonRenProd, /^Herstellung total/],
  [COL.peNonRenProdEnergetic, /^Herstellung energetisch/],
  [COL.peNonRenProdMaterial, /^Herstellung stofflich/],
  [COL.peNonRenDisp, /^Entsorgung/],
  [COL.gwpTotal, /^Total/],
  [COL.gwpProd, /^Herstellung/],
  [COL.gwpDisp, /^Entsorgung/],
];
const UNIT_LABELS: [number, string][] = [
  [COL.ubpTotal, "UBP"],
  [COL.peTotal, "kWh oil-eq"],
  [COL.peNonRenDisp, "kWh oil-eq"],
  [COL.gwpTotal, "kg CO2-eq"],
  [COL.biogenicCarbon, "kg C"],
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GROUP_ID_RE = /^\d{2}$/;

type Row = unknown[];

export function parseKbobWorkbook(data: ArrayBuffer | Uint8Array): ParsedWorkbook {
  const workbook = XLSX.read(data, { type: "array" });
  const sheetName = workbook.SheetNames.find((name) => /^Baumaterialien/i.test(name));
  if (!sheetName) {
    throw new KbobLayoutError(`No "Baumaterialien" sheet. Sheets: ${workbook.SheetNames.join(", ")}`);
  }
  const rows = XLSX.utils.sheet_to_json<Row>(workbook.Sheets[sheetName], {
    header: 1,
    raw: true,
    blankrows: false,
  });

  const headerIndex = rows.findIndex((row) => /^ID-Nummer/i.test(text(row[COL.id]) ?? ""));
  if (headerIndex === -1) throw new KbobLayoutError('No header row starting with "ID-Nummer".');
  checkLayout(rows, headerIndex);

  const warnings: string[] = [];
  const materials: KbobMaterial[] = [];
  const legacy: LegacyMaterial[] = [];
  const seen = new Map<string, string>();
  let group: { id: string; name: Localized; densityUnits: string[] } | null = null;

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    const id = text(row[COL.id]);
    const uuid = text(row[COL.uuid]);

    if (!uuid && id && GROUP_ID_RE.test(id.padStart(2, "0")) && text(row[COL.nameDE])) {
      group = {
        id: id.padStart(2, "0"),
        name: { de: text(row[COL.nameDE])!, fr: text(row[COL.nameFR]) ?? "", en: null },
        densityUnits: (text(row[COL.density]) ?? "").split(/[;,]/).map((u) => u.trim()).filter((u) => u.startsWith("kg/")),
      };
      continue;
    }
    if (!uuid || !UUID_RE.test(uuid)) continue; // notes, subheaders, calculator hints

    const line = `row ${i + 1} (${id ?? "no id"})`;
    if (!group) throw new KbobLayoutError(`${line} has a UUID before any group heading.`);
    const key = uuid.toLowerCase();
    if (seen.has(key)) {
      warnings.push(`${line}: UUID ${key} already used by ${seen.get(key)}. Kept the first, skipped this one.`);
      continue;
    }
    seen.set(key, `${id} ${text(row[COL.nameDE])}`);

    const unit = text(row[COL.unit]);
    const n = (col: number) => number(row[col], `${line} column ${col + 1}`, warnings);
    const material: KbobMaterial = {
      uuid: key,
      kbobId: id ?? "",
      name: { de: text(row[COL.nameDE]) ?? "", fr: text(row[COL.nameFR]) ?? "", en: null },
      group: { id: group.id, name: group.name },
      unit,
      density: parseDensity(row[COL.density], densityUnit(group.densityUnits, unit)),
      disposal: {
        kbobId: text(row[COL.disposalId]),
        name: { de: text(row[COL.disposalDE]), fr: text(row[COL.disposalFR]) },
      },
      modules: {
        "A1-A3": {
          GWP: n(COL.gwpProd),
          UBP: n(COL.ubpProd),
          PERE: n(COL.peRenProdEnergetic),
          PERM: n(COL.peRenProdMaterial),
          PERT: n(COL.peRenProd),
          PENRE: n(COL.peNonRenProdEnergetic),
          PENRM: n(COL.peNonRenProdMaterial),
          PENRT: n(COL.peNonRenProd),
        },
        C: { GWP: n(COL.gwpDisp), UBP: n(COL.ubpDisp), PERT: n(COL.peRenDisp), PENRT: n(COL.peNonRenDisp) },
      },
      totals: { GWP: n(COL.gwpTotal), UBP: n(COL.ubpTotal), PERT: n(COL.peRenTotal), PENRT: n(COL.peNonRenTotal) },
      biogenicCarbon: n(COL.biogenicCarbon),
    };
    if (!unit) warnings.push(`${line}: no declared unit.`);
    if (!hasAnyValue(material.totals)) warnings.push(`${line}: no indicator values.`);
    materials.push(material);
    legacy.push(toLegacy(material, id ?? "", uuid, n));
  }

  if (materials.length === 0) throw new KbobLayoutError("No material rows found.");
  return { materials, legacy, warnings };
}

// Legacy keeps the UUID's case as KBOB wrote it: IfcLCA keys its cache on it.
function toLegacy(m: KbobMaterial, id: string, sourceUuid: string, n: (col: number) => number | null): LegacyMaterial {
  return {
    id,
    uuid: sourceUuid,
    group: m.group.name.de,
    nameDE: m.name.de,
    nameFR: m.name.fr,
    density: m.density.raw === "-" ? null : m.density.raw,
    densityMin: m.density.min,
    densityMax: m.density.max,
    unit: m.unit ?? "",
    disposalId: m.disposal.kbobId ?? "",
    disposalNameDE: m.disposal.name.de ?? "",
    disposalNameFR: m.disposal.name.fr ?? "",
    ubp21Total: m.totals.UBP ?? null,
    ubp21Production: m.modules["A1-A3"].UBP ?? null,
    ubp21Disposal: m.modules.C.UBP ?? null,
    gwpTotal: m.totals.GWP ?? null,
    gwpProduction: m.modules["A1-A3"].GWP ?? null,
    gwpDisposal: m.modules.C.GWP ?? null,
    biogenicCarbon: m.biogenicCarbon,
    primaryEnergyTotal: n(COL.peTotal),
    primaryEnergyProductionTotal: n(COL.peProd),
    primaryEnergyProductionEnergetic: n(COL.peProdEnergetic),
    primaryEnergyProductionMaterial: n(COL.peProdMaterial),
    primaryEnergyDisposal: n(COL.peDisp),
    primaryEnergyRenewableTotal: m.totals.PERT ?? null,
    primaryEnergyRenewableProductionTotal: m.modules["A1-A3"].PERT ?? null,
    primaryEnergyRenewableProductionEnergetic: m.modules["A1-A3"].PERE ?? null,
    primaryEnergyRenewableProductionMaterial: m.modules["A1-A3"].PERM ?? null,
    primaryEnergyRenewableDisposal: m.modules.C.PERT ?? null,
    primaryEnergyNonRenewableTotal: m.totals.PENRT ?? null,
    primaryEnergyNonRenewableProductionTotal: m.modules["A1-A3"].PENRT ?? null,
    primaryEnergyNonRenewableProductionEnergetic: m.modules["A1-A3"].PENRE ?? null,
    primaryEnergyNonRenewableProductionMaterial: m.modules["A1-A3"].PENRM ?? null,
    primaryEnergyNonRenewableDisposal: m.modules.C.PENRT ?? null,
  };
}

function checkLayout(rows: Row[], headerIndex: number) {
  const problems: string[] = [];
  const at = (offset: number, col: number) => (text(rows[headerIndex + offset]?.[col]) ?? "").replace(/\s+/g, " ");
  for (const [col, re] of HEADER_LABELS) {
    if (!re.test(at(0, col))) problems.push(`header column ${col + 1} is "${at(0, col)}", expected ${re}`);
  }
  for (const [offset, col, re] of GROUP_LABELS) {
    if (!re.test(at(offset, col))) problems.push(`group label column ${col + 1} is "${at(offset, col)}", expected ${re}`);
  }
  for (const [col, re] of SUBHEADER_LABELS) {
    if (!re.test(at(3, col))) problems.push(`subheader column ${col + 1} is "${at(3, col)}", expected ${re}`);
  }
  for (const [col, unit] of UNIT_LABELS) {
    if (at(5, col) !== unit) problems.push(`unit column ${col + 1} is "${at(5, col)}", expected "${unit}"`);
  }
  if (problems.length) throw new KbobLayoutError(`Unknown KBOB layout: ${problems.join("; ")}`);
}

function text(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s === "" ? null : s;
}

function number(value: unknown, where: string, warnings: string[]): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const s = String(value).trim();
  if (s === "" || s === "-") return null;
  const parsed = parseSwissNumber(s);
  if (parsed === null) warnings.push(`${where}: "${s}" is not a number, stored as null.`);
  return parsed;
}

/** "1'510.5", "1 510,5", "1510,5" -> 1510.5. Anything else -> null. */
export function parseSwissNumber(s: string): number | null {
  const cleaned = s.replace(/[\s'’]/g, "");
  if (!/^-?\d+([.,]\d+)?$/.test(cleaned)) return null;
  return Number(cleaned.replace(",", "."));
}

export function parseDensity(value: unknown, unit: string | null): Density {
  const raw = text(value);
  const none: Density = { value: null, min: null, max: null, basis: "none", unit, raw };
  if (raw === null || raw === "-") return none;
  if (typeof value === "number") return { value, min: value, max: value, basis: "declared", unit, raw };

  const range = raw.match(/^([\d\s'’.,]+?)\s*-\s*([\d\s'’.,]+)$/);
  if (range) {
    const min = parseSwissNumber(range[1]);
    const max = parseSwissNumber(range[2]);
    if (min === null || max === null) return none;
    return { value: (min + max) / 2, min, max, basis: "midpoint", unit, raw };
  }
  const single = parseSwissNumber(raw);
  return single === null ? none : { value: single, min: single, max: single, basis: "declared", unit, raw };
}

/** Group headings list the density unit(s), e.g. "kg/m3; kg/m2". Pick the one that fits the declared unit. */
function densityUnit(groupUnits: string[], declaredUnit: string | null): string | null {
  if (groupUnits.length <= 1) return groupUnits[0] ?? null;
  const preferred = declaredUnit === "m2" ? "kg/m2" : declaredUnit === "m" ? "kg/lm" : "kg/m3";
  return groupUnits.includes(preferred) ? preferred : null;
}

function hasAnyValue(values: IndicatorValues) {
  return Object.values(values).some((v) => v !== null && v !== undefined);
}
