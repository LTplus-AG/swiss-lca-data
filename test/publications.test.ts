import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { compareVersions, findPublications, normalizeVersion } from "@/lib/kbob/publications";

const PAGE = readFileSync(path.join(__dirname, "fixtures/kbob-page-2026-12-13.html"), "utf8");

describe("findPublications on the KBOB page as of 2026-12-13", () => {
  const publications = findPublications(PAGE);

  it("lists every xlsx release, newest version first", () => {
    expect(publications.map((p) => p.version)).toEqual(["9.0", "8.02", "8.0", "7.0", "6.2", "6.0", "5.0"]);
  });

  it("reads title, url and date of the current release", () => {
    expect(publications[0]).toEqual({
      version: "9.0",
      title: "Ökobilanzdaten im Baubereich (Version 9.0)",
      url: "https://www.kbob.admin.ch/dam/de/sd-web/GUOl1trUNEVH/%C3%96kobilanzdaten_im_Baubereich_V9.0.xlsx",
      publishedAt: "2026-07-14",
    });
  });

  it("handles the older title format", () => {
    expect(publications.find((p) => p.version === "8.02")).toMatchObject({
      title: "Liste der Ökobilanzdaten im Baubereich (2009/1:2022, Version 8.02)",
      publishedAt: "2026-03-16",
    });
  });

  it("returns nothing for a page without download links", () => {
    expect(findPublications("<html><body><a href='/x.pdf'>PDF</a></body></html>")).toEqual([]);
  });
});

describe("version helpers", () => {
  it("compares numerically per segment", () => {
    expect(["8.0", "9.0", "8.02", "10.0", "6.2"].sort(compareVersions)).toEqual(["6.2", "8.0", "8.02", "9.0", "10.0"]);
  });

  it("normalizes bare majors", () => {
    expect(normalizeVersion("6")).toBe("6.0");
    expect(normalizeVersion("8.02")).toBe("8.02");
  });
});
