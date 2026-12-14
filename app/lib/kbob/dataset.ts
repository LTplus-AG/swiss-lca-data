/**
 * KBOB dataset contract, schema version 1.
 *
 * One dataset per KBOB publication. Once stored, a dataset never changes.
 */

export const SCHEMA_VERSION = 1;

export type Localized = { de: string; fr: string; en: string | null };

/** EN 15804 life-cycle modules as KBOB declares them. */
export type ModuleKey = "A1-A3" | "C";

/** Indicator keys. EN 15804 names where KBOB's column means the same thing. */
export type IndicatorKey =
  | "GWP"
  | "UBP"
  | "PERE"
  | "PERM"
  | "PERT"
  | "PENRE"
  | "PENRM"
  | "PENRT";

export type IndicatorValues = Partial<Record<IndicatorKey, number | null>>;

export type Density = {
  /** Single value to compute with. For a range this is the midpoint, see `basis`. */
  value: number | null;
  min: number | null;
  max: number | null;
  basis: "declared" | "midpoint" | "none";
  /**
   * kg/m3, kg/m2 or kg/lm (per linear metre). Follows the declared unit; kg rows of a group headed
   * "kg/m3; kg/m2" (or kg/lm) use the second basis for small values. See densityUnit in workbook.ts.
   * Records stored before parser revision 2 took it from the group heading alone.
   */
  unit: string | null;
  /** Cell text as KBOB wrote it, e.g. "1'400 - 1'500". */
  raw: string | null;
};

export type KbobMaterial = {
  /** Lowercase UUID. Stable across KBOB versions. */
  uuid: string;
  /** KBOB "ID-Nummer", e.g. "02.002.01". Three segments mark a manufacturer-specific entry. */
  kbobId: string;
  name: Localized;
  group: { id: string; name: Localized };
  /** Declared unit ("Bezug"): kg, m2, m, m3, Stk. Null when KBOB leaves it empty. */
  unit: string | null;
  density: Density;
  disposal: { kbobId: string | null; name: { de: string | null; fr: string | null } };
  modules: Record<ModuleKey, IndicatorValues>;
  /** KBOB's own total column. Not recomputed from modules. */
  totals: IndicatorValues;
  /** kg C stored in the product. Never netted into GWP. */
  biogenicCarbon: number | null;
};

export type KbobSource = {
  publisher: string;
  title: string;
  /** KBOB's own version label, e.g. "9.0". */
  version: string;
  publishedAt: string | null;
  url: string;
  sha256: string;
};

export type KbobDataset = {
  schemaVersion: typeof SCHEMA_VERSION;
  source: KbobSource;
  /** When the download from KBOB started. */
  ingestedAt: string;
  indicators: Record<IndicatorKey, IndicatorInfo>;
  modules: Record<ModuleKey, string>;
  /** Problems found in the source file that did not stop ingestion. */
  warnings: string[];
  materials: KbobMaterial[];
};

export type IndicatorInfo = { unit: string; description: string };

export const INDICATORS: Record<IndicatorKey, IndicatorInfo> = {
  GWP: {
    unit: "kg CO2-eq",
    description:
      "Greenhouse gas emissions, IPCC GWP 100a as KBOB reports them. Biogenic CO2 uptake is excluded (see biogenicCarbon), so this is not EN 15804+A2 GWP-total.",
  },
  UBP: {
    unit: "UBP'21",
    description: "Swiss ecological scarcity method 2021 (Umweltbelastungspunkte). Not an EN 15804 indicator.",
  },
  PERE: { unit: "kWh oil-eq", description: "Renewable primary energy used as energy carrier (KBOB: erneuerbar, energetisch genutzt)." },
  PERM: { unit: "kWh oil-eq", description: "Renewable primary energy used as material (KBOB: erneuerbar, stofflich genutzt)." },
  PERT: { unit: "kWh oil-eq", description: "Total renewable primary energy (KBOB: erneuerbar, total)." },
  PENRE: { unit: "kWh oil-eq", description: "Non-renewable primary energy used as energy carrier (KBOB: nicht erneuerbar, energetisch genutzt)." },
  PENRM: { unit: "kWh oil-eq", description: "Non-renewable primary energy used as material (KBOB: nicht erneuerbar, stofflich genutzt)." },
  PENRT: { unit: "kWh oil-eq", description: "Total non-renewable primary energy, grey energy (KBOB: nicht erneuerbar, total)." },
};

export const MODULES: Record<ModuleKey, string> = {
  "A1-A3": "KBOB 'Herstellung': production, cradle to gate.",
  C: "KBOB 'Entsorgung': end of life. KBOB does not split it into C1-C4.",
};

/**
 * The material shape served by /api/kbob/materials since 2024.
 * list-lca and IfcLCA read it; keep field names and types unchanged.
 */
export type LegacyMaterial = {
  id: string;
  uuid: string;
  group: string;
  nameDE: string;
  nameFR: string;
  density: string | null;
  densityMin: number | null;
  densityMax: number | null;
  unit: string;
  disposalId: string;
  disposalNameDE: string;
  disposalNameFR: string;
  ubp21Total: number | null;
  ubp21Production: number | null;
  ubp21Disposal: number | null;
  gwpTotal: number | null;
  gwpProduction: number | null;
  gwpDisposal: number | null;
  biogenicCarbon: number | null;
  primaryEnergyTotal: number | null;
  primaryEnergyProductionTotal: number | null;
  primaryEnergyProductionEnergetic: number | null;
  primaryEnergyProductionMaterial: number | null;
  primaryEnergyDisposal: number | null;
  primaryEnergyRenewableTotal: number | null;
  primaryEnergyRenewableProductionTotal: number | null;
  primaryEnergyRenewableProductionEnergetic: number | null;
  primaryEnergyRenewableProductionMaterial: number | null;
  primaryEnergyRenewableDisposal: number | null;
  primaryEnergyNonRenewableTotal: number | null;
  primaryEnergyNonRenewableProductionTotal: number | null;
  primaryEnergyNonRenewableProductionEnergetic: number | null;
  primaryEnergyNonRenewableProductionMaterial: number | null;
  primaryEnergyNonRenewableDisposal: number | null;
};
