import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { mutateV9, V9, withTitle } from "./fixtures";
import { declaredVersion, KbobLayoutError, parseDensity, parseKbobWorkbook, parseSwissNumber, stripFootnoteMarks } from "@/lib/kbob/workbook";

describe("parseKbobWorkbook on the published V9.0 file", () => {
  const { version, materials, legacy, warnings } = parseKbobWorkbook(new Uint8Array(V9));
  const byKbobId = new Map(materials.map((m) => [m.kbobId, m]));

  it("reads the version the file declares", () => {
    expect(version).toBe("9.0");
    expect(declaredVersion("KBOB / ecobau / IPB  2009/1:2022, Version 6")).toBe("6.0");
    expect(declaredVersion("KBOB/ecobau-Liste 2022, Version 9.0.1")).toBe("9.0.1");
    expect(declaredVersion("KBOB / ecobau / IPB  2009/1:2022, Version 6.")).toBe("6.0");
    expect(() => declaredVersion("KBOB/ecobau-Liste 2022, Version 8.02a")).toThrow(/declares no version/);
    expect(() => declaredVersion("KBOB/ecobau-Liste 2022, Version 9.0-rc1")).toThrow(/declares no version/);
    expect(() => declaredVersion("KBOB/ecobau-Liste 2022, Version 9..0")).toThrow(/declares no version/);
    expect(() => declaredVersion("KBOB/ecobau-Liste 2022, Version 9.0, Entwurf")).toThrow(/declares no version/);
    expect(declaredVersion("Ökobilanzdaten im Baubereich (Version 9.0)")).toBe("9.0");
    expect(declaredVersion("Ökobilanzdaten im Baubereich (Version 9.0).")).toBe("9.0");
    for (const bad of ["Version 9..", "Version 9.0..", "Version 9.0))"]) {
      expect(() => declaredVersion(`KBOB/ecobau-Liste 2022, ${bad}`)).toThrow(/declares no version/);
    }
    expect(() => declaredVersion("Ökobilanzdaten im Baubereich (Version 9.0)-Entwurf")).toThrow(/declares no version/);
  });

  it("reads every material row once", () => {
    expect(materials).toHaveLength(352);
    expect(new Set(materials.map((m) => m.uuid)).size).toBe(352);
    expect(legacy).toHaveLength(352);
  });

  it("lowercases UUIDs in v1 and keeps KBOB's case in legacy", () => {
    expect(materials.every((m) => m.uuid === m.uuid.toLowerCase())).toBe(true);
    const sandLime = legacy.find((m) => m.id === "02.002.01")!;
    expect(sandLime.uuid).toBe("564C9F25-EE8A-4799-A049-6D26DF586F05");
  });

  it("maps a material onto modules and totals", () => {
    const m = byKbobId.get("02.002.01")!;
    expect(m.name).toEqual({ de: "Kalksandstein, FBB", fr: "Grès, FBB", en: null });
    expect(m.group).toEqual({ id: "02", name: { de: "Mauersteine", fr: "Pierres de taille", en: null } });
    expect(m.unit).toBe("kg");
    expect(m.density).toEqual({ value: 1600, min: 1200, max: 2000, basis: "midpoint", unit: "kg/m3", raw: "1200-2000" });
    expect(m.disposal.kbobId).toBe("91.136");
    // GWP total is KBOB's own column, production + disposal are the modules.
    expect(m.totals.GWP).toBeCloseTo((m.modules["A1-A3"].GWP ?? 0) + (m.modules.C.GWP ?? 0), 2);
    for (const key of ["GWP", "UBP", "PERE", "PERM", "PERT", "PENRE", "PENRM", "PENRT"] as const) {
      expect(typeof m.modules["A1-A3"][key]).toBe("number");
    }
  });

  it("assigns every material to one of the 17 group headings", () => {
    const groups = new Set(materials.map((m) => m.group.id));
    expect(groups.size).toBe(17);
    expect(byKbobId.get("01.002.01")!.group.name.de).toBe("Beton");
    expect(byKbobId.get("10.001")!.group.name.de).toBe("Wärmedämmstoffe");
  });

  it("takes the density unit from the declared unit, and from the value in mixed groups", () => {
    expect(byKbobId.get("01.001")!.density.unit).toBe("kg/m3");
    expect(byKbobId.get("11.001")!.density.unit).toBe("kg/m2");
    // "Vorbereitungsarbeiten" gives no unit in its heading; the declared unit (m2, m) decides.
    expect(byKbobId.get("00.001")!.density).toMatchObject({ value: 4883.55, unit: "kg/m2" });
    expect(byKbobId.get("00.013")!.density.unit).toBe("kg/lm");
    // Wood lists "kg/m3; kg/lm": a kg row of 453 is a density, 12.6 is a mass per metre.
    expect(byKbobId.get("07.001")!.density.unit).toBe("kg/m3");
    expect(byKbobId.get("07.025.01")!.density).toMatchObject({ value: 12.6, unit: "kg/lm" });
    // Sealing lists "kg/m3; kg/m2": membranes declared per kg weigh a few kg per m2.
    expect(byKbobId.get("09.003.12")!.density).toMatchObject({ value: 4.6, unit: "kg/m2" });
    expect(byKbobId.get("09.010.01")!.density).toMatchObject({ value: 0.284, unit: "kg/m2" });
    expect(warnings.some((w) => /could be kg\/m3/.test(w))).toBe(false);
  });

  it("drops footnote marks from names using the superscript formatting", () => {
    expect(byKbobId.get("03.013")!.name).toMatchObject({ de: "Sand", fr: "Sable" }); // "Sand ¹"
    expect(byKbobId.get("05.004")!.name.de).toBe("Fensterrahmen Aluminium"); // "⁷,⁵"
    // A unit's exponent stays, the trailing mark goes.
    expect(byKbobId.get("05.001")!.name.de).toBe("Isolierverglasung 2-fach, Ug-Wert 1.1 W/m2K, Dicke 24 mm");
    expect(byKbobId.get("05.001")!.name.fr).toBe("Double vitrage, U<1.1 W/m2K, épaisseur 24 mm");
    // Trailing numbers in plain text are part of the name.
    expect(byKbobId.get("09.003.13")!.name.de).toBe("Elastomerbitumen-Dichtungsbahn Sopralen EGV 3");
    expect(byKbobId.get("10.004.03")!.name.de).toBe("swissporEPS R 100");
    expect(materials.filter((m) => /\s\d+(,\d+)?$/.test(m.name.de) && !/EGV 3|R 100|EP 5/.test(m.name.de)).map((m) => m.name.de)).toEqual([]);
  });

  it("parses apostrophe ranges and flags midpoints", () => {
    const m = byKbobId.get("03.011")!;
    expect(m.density).toMatchObject({ value: 1450, min: 1400, max: 1500, basis: "midpoint", raw: "1'400 - 1'500" });
    expect(materials.filter((x) => x.density.basis === "midpoint")).toHaveLength(20);
  });

  it("keeps placeholder rows and says so", () => {
    const placeholder = byKbobId.get("03.023")!;
    expect(placeholder.unit).toBeNull();
    expect(placeholder.totals.GWP).toBeNull();
    expect(warnings.some((w) => w.startsWith("03.023 ") && w.endsWith(": no declared unit."))).toBe(true);
  });

  it("keeps the legacy shape and values the live API serves", () => {
    // Every value as it stands in the 02.002.01 row of the V9.0 file.
    expect(legacy.find((x) => x.id === "02.002.01")).toEqual({
      id: "02.002.01",
      uuid: "564C9F25-EE8A-4799-A049-6D26DF586F05",
      group: "Mauersteine",
      nameDE: "Kalksandstein, FBB",
      nameFR: "Grès, FBB",
      density: "1200-2000",
      densityMin: 1200,
      densityMax: 2000,
      unit: "kg",
      disposalId: "91.136",
      disposalNameDE: "Entsorgung, Baumaterialien, mineralisch, unspezifisch",
      disposalNameFR: "Élimination, matériaux de construction, minéral, non spécifique",
      ubp21Total: 196,
      ubp21Production: 153,
      ubp21Disposal: 42.5,
      gwpTotal: 0.115,
      gwpProduction: 0.102,
      gwpDisposal: 0.0127,
      biogenicCarbon: 0,
      primaryEnergyTotal: 0.35,
      primaryEnergyProductionTotal: 0.295,
      primaryEnergyProductionEnergetic: 0.295,
      primaryEnergyProductionMaterial: 0,
      primaryEnergyDisposal: 0.0548,
      primaryEnergyRenewableTotal: 0.0347,
      primaryEnergyRenewableProductionTotal: 0.0325,
      primaryEnergyRenewableProductionEnergetic: 0.0325,
      primaryEnergyRenewableProductionMaterial: 0,
      primaryEnergyRenewableDisposal: 0.00221,
      primaryEnergyNonRenewableTotal: 0.315,
      primaryEnergyNonRenewableProductionTotal: 0.263,
      primaryEnergyNonRenewableProductionEnergetic: 0.263,
      primaryEnergyNonRenewableProductionMaterial: 0,
      primaryEnergyNonRenewableDisposal: 0.0526,
    });
    expect(legacy.find((x) => x.id === "05.004.01")!.density).toBeNull(); // "-" in the file
  });
});

describe("parseKbobWorkbook rejects files it does not understand", () => {
  it("fails when a column moved", () => {
    const moved = mutateV9((rows) => {
      for (const row of rows) row.splice(7, 0, null); // insert a column before UBP
    });
    expect(() => parseKbobWorkbook(moved)).toThrow(KbobLayoutError);
  });

  it("fails when the total-energy energetic and material columns swap", () => {
    const swapped = mutateV9((rows) => {
      for (const row of rows) [row[12], row[13]] = [row[13], row[12]];
    });
    expect(() => parseKbobWorkbook(swapped)).toThrow(KbobLayoutError);
  });

  it("fails when an indicator unit changed", () => {
    const changed = mutateV9((rows) => {
      const header = rows.findIndex((r) => String(r[0] ?? "").startsWith("ID-Nummer"));
      rows[header + 5][10] = "MJ";
    });
    expect(() => parseKbobWorkbook(changed)).toThrow(/row \+5 column 11 is "MJ"/);
  });

  it("fails when the file does not declare its version", () => {
    expect(() => parseKbobWorkbook(withTitle("KBOB/ecobau-Liste 2022"))).toThrow(/declares no version/);
  });

  it("reads the version from P1 only, not from other title cells", () => {
    const elsewhere = (title: string) =>
      mutateV9((rows) => {
        rows[0][2] = "previous Version 8.02";
        rows[0][15] = title;
      });
    expect(parseKbobWorkbook(elsewhere("KBOB/ecobau-Liste 2022, Version 9.0")).version).toBe("9.0");
    expect(() => parseKbobWorkbook(elsewhere("KBOB/ecobau-Liste 2022"))).toThrow(/declares no version/);
  });

  it("fails when a material's ID does not belong to the group heading above it", () => {
    const noMasonryHeading = mutateV9((rows) => {
      rows.splice(rows.findIndex((r) => String(r[0]) === "02" && !r[1]), 1);
    });
    expect(() => parseKbobWorkbook(noMasonryHeading)).toThrow(/02\.001 .* under group 01/);
  });

  it("keeps a material row without an ID and says so", () => {
    const { materials, warnings } = parseKbobWorkbook(mutateV9((rows) => void (rows.find((r) => r[0] === "02.002.01")![0] = null)));
    expect(materials).toHaveLength(352);
    expect(warnings.some((w) => w.startsWith("no id Kalksandstein, FBB: no ID"))).toBe(true);
  });

  it("fails without the material sheet", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["x"]]), "Other");
    expect(() => parseKbobWorkbook(new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })))).toThrow(
      /No "Baumaterialien" sheet/,
    );
  });

  it("keeps the first of two rows sharing a UUID and warns", () => {
    const duplicated = mutateV9((rows) => {
      const a = rows.find((r) => r[0] === "02.002.01")!;
      const b = rows.find((r) => r[0] === "02.002.02")!;
      b[1] = a[1];
    });
    const { materials, warnings } = parseKbobWorkbook(duplicated);
    expect(materials).toHaveLength(351);
    expect(warnings.some((w) => w.includes("already used by 02.002.01"))).toBe(true);
  });

  it("warns about a material row whose UUID is malformed", () => {
    const bad = mutateV9((rows) => {
      rows.find((r) => r[0] === "02.002.01")![1] = "not-a-uuid";
    });
    const { materials, warnings } = parseKbobWorkbook(bad);
    expect(materials).toHaveLength(351);
    expect(warnings.some((w) => w.startsWith("02.002.01 ") && w.includes('"not-a-uuid" is not a UUID'))).toBe(true);
  });

  it("reports text in a numeric cell instead of guessing", () => {
    const bad = mutateV9((rows) => {
      rows.find((r) => r[0] === "02.002.01")![25] = "n/a";
    });
    const { materials, warnings } = parseKbobWorkbook(bad);
    expect(materials.find((m) => m.kbobId === "02.002.01")!.totals.GWP).toBeNull();
    expect(warnings.some((w) => w.includes('"n/a" is not a number'))).toBe(true);
  });
});

describe("stripFootnoteMarks", () => {
  const run = (t: string, sup = false) =>
    `<r>${sup ? '<rPr><vertAlign val="superscript"/></rPr>' : ""}<t xml:space="preserve">${t}</t></r>`;
  const strip = (r: string, v = "") => {
    const sheet: XLSX.WorkSheet = { "!ref": "A1:A1", A1: { t: "s", v, r } };
    stripFootnoteMarks(sheet, [0]);
    return (sheet.A1 as XLSX.CellObject).v;
  };

  it("drops trailing superscript runs and the space before them", () => {
    expect(strip(run("Sand ") + run("1", true))).toBe("Sand");
    expect(strip(run("Fensterrahmen Aluminium ") + run("7,5", true))).toBe("Fensterrahmen Aluminium");
    expect(strip(run("Triple vitrage, U&lt;0.6 W/m") + run("2", true) + run("K") + run(" 3", true))).toBe("Triple vitrage, U<0.6 W/m2K");
  });

  it("keeps a unit's exponent and leaves plain text alone", () => {
    expect(strip(run("Fläche in m") + run("2", true), "Fläche in m2")).toBe("Fläche in m2");
    expect(strip(run("Sopralen EGV 3"), "Sopralen EGV 3")).toBe("Sopralen EGV 3");
    expect(strip("", "swissporEPS R 100")).toBe("swissporEPS R 100");
  });
});

describe("number and density parsing", () => {
  it.each([
    ["1'510.5", 1510.5],
    ["1 510,5", 1510.5],
    ["0,25", 0.25],
    ["-3.2", -3.2],
    ["12", 12],
    ["73,400", 73400],
    ["1,234.56", 1234.56],
    ["2,40", 2.4],
    ["0,125", 0.125],
    ["1.2.3", null],
    ["abc", null],
  ])("parseSwissNumber(%j) = %j", (input, expected) => {
    expect(parseSwissNumber(input)).toBe(expected);
  });

  it("handles single values, ranges and empty cells", () => {
    expect(parseDensity(2400, "kg/m3")).toMatchObject({ value: 2400, basis: "declared" });
    expect(parseDensity("65-140", "kg/m3")).toMatchObject({ value: 102.5, min: 65, max: 140, basis: "midpoint" });
    expect(parseDensity("-", "kg/m3")).toMatchObject({ value: null, basis: "none", raw: "-" });
    expect(parseDensity(undefined, null)).toMatchObject({ value: null, basis: "none", raw: null });
  });
});
