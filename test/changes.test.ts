import { describe, expect, it } from "vitest";
import { compareMaterials } from "@/lib/kbob/changes";
import { parseKbobWorkbook } from "@/lib/kbob/workbook";
import { V9 } from "./fixtures";

const before = parseKbobWorkbook(V9).materials;

describe("compareMaterials", () => {
  it("counts every added material and keeps at most ten examples", () => {
    const added = before.slice(0, 12).map((m, i) => ({ ...m, uuid: `new-${i}` }));
    const changes = compareMaterials("9.0-9ae2dfecbbc1", before, [...before, ...added]);

    expect(changes).toMatchObject({ against: "9.0-9ae2dfecbbc1", added: 12, removed: 0, changed: 0 });
    expect(changes.examples).toHaveLength(10);
    expect(changes.examples[0]).toBe(`${added[0].kbobId} ${added[0].name.de}: new`);
  });

  it("counts a material whose density unit changed as changed", () => {
    const [first, ...rest] = before;
    const moved = { ...first, density: { ...first.density, unit: first.density.unit === "kg/m2" ? "kg/m3" : "kg/m2" } };
    expect(compareMaterials("x", before, [moved, ...rest])).toMatchObject({ added: 0, removed: 0, changed: 1 });
  });

  it("counts removed and changed materials", () => {
    const [first, ...rest] = before;
    const changed = { ...rest[0], totals: { ...rest[0].totals, GWP: (rest[0].totals.GWP ?? 0) + 1 } };
    const changes = compareMaterials("x", before, [changed, ...rest.slice(1)]);

    expect(changes).toMatchObject({ added: 0, removed: 1, changed: 1 });
    expect(changes.examples).toEqual([
      `${changed.kbobId} ${changed.name.de}: GWP ${rest[0].totals.GWP} -> ${changed.totals.GWP}`,
      `${first.kbobId} ${first.name.de}: removed`,
    ]);
  });
});
