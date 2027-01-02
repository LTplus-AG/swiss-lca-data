import { parse, type DefaultTreeAdapterTypes as Html } from "parse5";

export const KBOB_PAGE_URL = "https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich";

export type Publication = {
  /** KBOB's version label, e.g. "9.0" or "8.02". */
  version: string;
  title: string;
  url: string;
  /** ISO date (YYYY-MM-DD) from the download list, when KBOB shows one. */
  publishedAt: string | null;
};

const MONTHS: Record<string, string> = {
  januar: "01", februar: "02", märz: "03", april: "04", mai: "05", juni: "06",
  juli: "07", august: "08", september: "09", oktober: "10", november: "11", dezember: "12",
};

/**
 * Reads the KBOB download list. The page is server-rendered: every xlsx link
 * carries an aria-label like
 * "Download Ökobilanzdaten im Baubereich (Version 9.0) . XLSX, 605.13 kB, 14. Juli 2026".
 */
export function findPublications(html: string): Publication[] {
  const byVersion = new Map<string, Publication>();

  for (const el of descendants(parse(html))) {
    if (!("tagName" in el) || el.tagName !== "a") continue;
    const href = attribute(el, "href");
    if (href === undefined || !/\.xlsx(\?|$)/i.test(href)) continue;
    const label = (attribute(el, "aria-label") || textContent(el)).replace(/\s+/g, " ").trim();
    if (!/Ökobilanzdaten im Baubereich/i.test(label)) continue;
    const version = label.match(/Version\s+(\d+(?:\.\d+)*)/i)?.[1];
    if (!version) continue;

    const date = label.match(/(\d{1,2})\.\s*([A-Za-zäöüÄÖÜ]+)\s+(\d{4})/);
    const month = date && MONTHS[date[2].toLowerCase()];
    const publication: Publication = {
      version: normalizeVersion(version),
      title: label.replace(/^Download\s+/i, "").replace(/\s*\.\s*XLSX.*$/i, "").trim(),
      url: new URL(href, KBOB_PAGE_URL).toString(),
      publishedAt: date && month ? `${date[3]}-${month}-${date[1].padStart(2, "0")}` : null,
    };
    if (!byVersion.has(publication.version)) byVersion.set(publication.version, publication);
  }

  return [...byVersion.values()].sort((a, b) => compareVersions(b.version, a.version));
}

/** Every node below `root` in document order, including the content of `<template>`. */
function descendants(root: Html.ParentNode): Html.ChildNode[] {
  const children = (node: Html.Node): Html.ChildNode[] =>
    "content" in node ? node.content.childNodes : "childNodes" in node ? node.childNodes : [];
  const found: Html.ChildNode[] = [];
  const stack = children(root).slice().reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    found.push(node);
    const below = children(node);
    for (let i = below.length - 1; i >= 0; i--) stack.push(below[i]);
  }
  return found;
}

/** An SVG link can carry both `href` and `xlink:href`; the later one wins. */
function attribute(el: Html.Element, name: string): string | undefined {
  let value: string | undefined;
  for (const attr of el.attrs) if (attr.name === name) value = attr.value;
  return value;
}

function textContent(el: Html.Element): string {
  return descendants(el)
    .map((node) => (node.nodeName === "#text" ? (node as Html.TextNode).value : ""))
    .join("");
}

/** "6" -> "6.0", so the same release is never stored twice under two names. */
export function normalizeVersion(version: string): string {
  return version.includes(".") ? version : `${version}.0`;
}

/** Numeric, segment by segment: 8.02 < 8.10 < 9.0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
