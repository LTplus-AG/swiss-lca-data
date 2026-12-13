import * as XLSX from "xlsx";
import type { Density, IndicatorValues, KbobMaterial, LegacyMaterial, Localized } from "./dataset";
import { normalizeVersion } from "./publications";

/** The file does not look like the KBOB layout this parser knows. Nothing is stored. */
export class KbobLayoutError extends Error {
  name = "KbobLayoutError";
}

/**
 * `version` is the KBOB label the file declares in its title cell ("Version 8.02").
 * `legacy[i]` is `materials[i]` in the pre-v1 shape that /api/kbob/materials serves.
 */
export type ParsedWorkbook = { version: string; materials: KbobMaterial[]; legacy: LegacyMaterial[]; warnings: string[] };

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

// What the header block must say, as [row below the header row, column, expected].
// Checked before any row is read, so a moved column fails the import instead
// of silently shifting values. A string must match exactly (units).
const LAYOUT: [number, number, RegExp | string][] = [
  [0, COL.id, /^ID-Nummer/i],
  [0, COL.uuid, /^UUID/i],
  [0, COL.nameDE, /^BAUMATERIALIEN/i],
  [0, COL.disposalId, /Entsorgung/i],
  [0, COL.density, /^Rohdichte/i],
  [0, COL.unit, /^Bezug/i],
  [0, COL.ubpTotal, /^UBP/i],
  [0, COL.peTotal, /^Primärenergie/i],
  [0, COL.gwpTotal, /^Treibhausgas/i],
  [0, COL.biogenicCarbon, /^Biogener Kohlenstoff/i],
  [0, COL.nameFR, /^MATÉRIAUX/i],
  [1, COL.peTotal, /^gesamt/i],
  [1, COL.peRenTotal, /^erneuerbar/i],
  [1, COL.peNonRenTotal, /^nicht erneuerbar/i],
  [3, COL.ubpTotal, /^Total/],
  [3, COL.ubpProd, /^Herstellung/],
  [3, COL.ubpDisp, /^Entsorgung/],
  [3, COL.peTotal, /^Total/],
  [3, COL.peProd, /^Herstellung total/],
  [3, COL.peProdEnergetic, /^Herstellung energetisch/],
  [3, COL.peProdMaterial, /^Herstellung stofflich/],
  [3, COL.peDisp, /^Entsorgung/],
  [3, COL.peRenTotal, /^Total/],
  [3, COL.peRenProd, /^Herstellung total/],
  [3, COL.peRenProdEnergetic, /^Herstellung energetisch/],
  [3, COL.peRenProdMaterial, /^Herstellung stofflich/],
  [3, COL.peRenDisp, /^Entsorgung/],
  [3, COL.peNonRenTotal, /^Total/],
  [3, COL.peNonRenProd, /^Herstellung total/],
  [3, COL.peNonRenProdEnergetic, /^Herstellung energetisch/],
  [3, COL.peNonRenProdMaterial, /^Herstellung stofflich/],
  [3, COL.peNonRenDisp, /^Entsorgung/],
  [3, COL.gwpTotal, /^Total/],
  [3, COL.gwpProd, /^Herstellung/],
  [3, COL.gwpDisp, /^Entsorgung/],
  // Every indicator column states its unit two rows under the subheadings.
  ...unitChecks(COL.ubpTotal, COL.ubpDisp, "UBP"),
  ...unitChecks(COL.peTotal, COL.peNonRenDisp, "kWh oil-eq"),
  ...unitChecks(COL.gwpTotal, COL.gwpDisp, "kg CO2-eq"),
  ...unitChecks(COL.biogenicCarbon, COL.biogenicCarbon, "kg C"),
];

function unitChecks(from: number, to: number, unit: string): [number, number, string][] {
  return Array.from({ length: to - from + 1 }, (_, i) => [5, from + i, unit]);
}

const MATERIAL_ID_RE = /^\d{2}\.\d{3}/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GROUP_ID_RE = /^\d{2}$/;

type Row = unknown[];

export function parseKbobWorkbook(data: ArrayBuffer | Uint8Array): ParsedWorkbook {
  const workbook = XLSX.read(data, { type: "array" });
  const sheetName = workbook.SheetNames.find((name) => /^Baumaterialien/i.test(name));
  if (!sheetName) {
    throw new KbobLayoutError(`No "Baumaterialien" sheet. Sheets: ${workbook.SheetNames.join(", ")}`);
  }
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<Row>(sheet, {
    header: 1,
    raw: true,
    blankrows: false,
  });

  const headerIndex = rows.findIndex((row) => /^ID-Nummer/i.test(text(row[COL.id]) ?? ""));
  if (headerIndex === -1) throw new KbobLayoutError('No header row starting with "ID-Nummer".');
  checkLayout(rows, headerIndex);
  const version = declaredVersion(sheet.P1?.v);

  const warnings: string[] = [];
  const materials: KbobMaterial[] = [];
  const legacy: LegacyMaterial[] = [];
  const seen = new Map<string, string>();
  let group: { id: string; name: Localized; densityUnits: string[] } | null = null;

  for (const row of rows.slice(headerIndex + 1)) {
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
    const line = `${id ?? "no id"} ${text(row[COL.nameDE]) ?? ""}`.trim();
    if (!uuid || !UUID_RE.test(uuid)) {
      // Notes, subheaders and calculator hints have no UUID. A material row with a bad one is reported.
      if (id && MATERIAL_ID_RE.test(id)) warnings.push(`${line}: ${uuid ? `"${uuid}" is not a UUID` : "no UUID"}, skipped this row.`);
      continue;
    }

    if (!group) throw new KbobLayoutError(`${line} has a UUID before any group heading.`);
    // A lost heading would otherwise file a whole group under the one before it.
    if (id && id.split(".")[0].padStart(2, "0") !== group.id) {
      throw new KbobLayoutError(`${line} is under group ${group.id}. Is a group heading missing, or the ID wrong?`);
    }
    const key = uuid.toLowerCase();
    if (seen.has(key)) {
      warnings.push(`${line}: UUID ${key} already used by ${seen.get(key)}. Kept the first, skipped this one.`);
      continue;
    }
    seen.set(key, line);
    if (!id) warnings.push(`${line}: no ID, so its group ${group.id} is unchecked.`);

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
    legacy.push(toLegacy(material, uuid, n));
  }

  if (materials.length === 0) throw new KbobLayoutError("No material rows found.");
  return { version, materials, legacy, warnings };
}

/**
 * Every release from 5.0 to 9.0 names itself in P1, e.g. "KBOB/ecobau-Liste 2022, Version 9.0".
 * Only P1 counts: other title cells may mention an earlier version.
 */
function declaredVersion(p1: unknown): string {
  // Stricter than the link label on purpose: the number must end the cell or be followed by a space,
  // optionally around a ")", so "Version 9.0a", "9.0-rc1" or "9..0" fail the import instead of passing as 9.0. One
  // sentence-ending period ("Version 9.0." or "(Version 9.0).") is fine.
  const match = /\bVersion\s+(\d+(?:\.\d+)*)(?=\.?\)?\.?(?:\s|$))/i.exec(text(p1) ?? "");
  if (!match) throw new KbobLayoutError('The file declares no version (no "Version x.y" in cell P1).');
  return normalizeVersion(match[1]);
}

// Legacy keeps the UUID's case as KBOB wrote it: IfcLCA keys its cache on it.
function toLegacy(m: KbobMaterial, sourceUuid: string, n: (col: number) => number | null): LegacyMaterial {
  return {
    id: m.kbobId,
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
  const problems = LAYOUT.flatMap(([offset, col, expected]) => {
    const found = (text(rows[headerIndex + offset]?.[col]) ?? "").replace(/\s+/g, " ");
    const ok = typeof expected === "string" ? found === expected : expected.test(found);
    return ok ? [] : [`row +${offset} column ${col + 1} is "${found}", expected ${typeof expected === "string" ? `"${expected}"` : expected}`];
  });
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

/**
 * "1'510.5", "1 510,5", "1510,5" -> 1510.5. A comma followed by groups of
 * exactly three digits is a thousands separator, as in the old parser:
 * "73,400" -> 73400, "1,234.56" -> 1234.56, but "0,125" -> 0.125.
 * Anything else -> null.
 */
export function parseSwissNumber(s: string): number | null {
  const cleaned = s.replace(/[\s'’]/g, "");
  if (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(cleaned)) return Number(cleaned.replace(/,/g, ""));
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
