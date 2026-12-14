import { describe, expect, it } from "vitest";
import { V9, V9_URL } from "./fixtures";
import type { KbobDataset } from "@/lib/kbob/dataset";
import { editionKey, kbobLabel, toLcaDataset } from "@/lib/kbob/lcadata";
import { parseKbobWorkbook } from "@/lib/kbob/workbook";

const parsed = parseKbobWorkbook(new Uint8Array(V9));
const dataset = {
  source: { version: "9.0", title: "Ökobilanzdaten im Baubereich (Version 9.0)", url: V9_URL },
  materials: parsed.materials,
} as KbobDataset;

describe("toLcaDataset on V9.0", () => {
  const doc = toLcaDataset(dataset, parsed.legacy, "9.0");
  const byCode = new Map(doc.materials.map((m) => [m.code, m]));

  it("carries the edition both ways, the attribution and the terms", () => {
    expect(doc).toMatchObject({ schema: "lcadata/dataset@1", source: "kbob", version: "9.0", kbobVersion: "9.0", edition: "2009-1-2022-v9.0" });
    expect(doc.attribution).toBe(
      `KBOB, ecobau, IPB: Ökobilanzdaten im Baubereich (Version 9.0). Baumaterialien. Source: ${V9_URL}. Served by lcadata.ch (https://www.lcadata.ch/terms).`,
    );
    expect(doc.terms).toBe("https://www.lcadata.ch/terms");
  });

  it("leaves out rows without a unit or a complete set of factors", () => {
    expect(doc.materials).toHaveLength(346);
    expect(doc.excluded).toHaveLength(6);
    expect(doc.excluded.some((e) => e.startsWith("03.023 "))).toBe(true);
    expect(new Set(doc.materials.map((m) => m.code)).size).toBe(346);
    expect(doc.materials.map((m) => m.code)).toEqual(doc.materials.map((m) => m.code).sort());
  });

  it("maps units, mass per unit and factors", () => {
    expect(byCode.get("02.002.01")).toMatchObject({ unit: "kg", massPer: { unit: "kg/m3", min: 1200, max: 2000 } });
    expect(byCode.get("07.025.01")!.massPer).toEqual({ unit: "kg/m", value: 12.6 });
    expect(byCode.get("00.001")!.massPer).toEqual({ unit: "kg/m2", value: 4883.55 });
    const pe = byCode.get("00.001")!.impacts.pe;
    // KBOB's own primary energy total, not renewable + non-renewable re-added.
    expect(pe).toEqual({ total: 2250, production: 2000, disposal: 257 });
    for (const m of doc.materials) {
      for (const f of Object.values(m.impacts)) expect(Object.values(f).every(Number.isFinite)).toBe(true);
      expect(m.uuid).toBe(m.uuid.toLowerCase());
      expect(m.name.de && m.name.fr && m.group.de && m.group.fr).toBeTruthy();
      expect(m.name.de).not.toMatch(/\s{2}|^\s|\s$/);
    }
    expect(doc.materials.some((m) => m.unit === "pcs")).toBe(true);
  });

  it("refuses stored files that disagree", () => {
    expect(() => toLcaDataset(dataset, parsed.legacy.slice(1), "9.0")).toThrow(/disagree/);
    expect(() => toLcaDataset(dataset, [...parsed.legacy].reverse(), "9.0")).toThrow(/disagree at row 0/);
  });
});

describe("edition keys", () => {
  it("reads a label or the long key, nothing else", () => {
    expect(kbobLabel("9.0")).toBe("9.0");
    expect(kbobLabel("2009-1-2022-v9.0")).toBe("9.0");
    expect(kbobLabel("2009-1-2022-v8.02")).toBe("8.02");
    expect(kbobLabel("9")).toBe("9.0");
    for (const bad of ["v9.0", "2009-1-2022-v", "latest", "9.0-9ae2dfecbbc1", "../9.0"]) expect(kbobLabel(bad)).toBeNull();
    expect(editionKey("9.0")).toBe("2009-1-2022-v9.0");
  });
});
