/**
 * Pinned official ÖKOBAUDAT releases mirrored byte-for-byte by lcadata.ch.
 *
 * Official terms (BMWSB / BBSR): unmodified data may be redistributed free of
 * charge when the source is named. lcadata.ch serves the exact official release
 * CSV bytes without modification and is not affiliated with BMWSB or BBSR.
 */

export const OEKOBAUDAT_SOURCE_NAME = "BMWSB / BBSR ÖKOBAUDAT";
export const OEKOBAUDAT_PORTAL_URL = "https://www.oekobaudat.de/";
export const OEKOBAUDAT_TERMS_URL = "https://www.oekobaudat.de/en/guidance/data-users.html";
export const OEKOBAUDAT_AFFILIATION_NOTICE = "lcadata.ch is not affiliated with BMWSB or BBSR.";
export const OEKOBAUDAT_SCOPE_NOTE =
  "ÖKOBAUDAT data is primarily intended for performing life cycle assessment of buildings, not of building products.";

export interface OekobaudatReleasePin {
  readonly release: string;
  readonly uuid: string;
  readonly releaseDate: string;
  readonly sha256: string;
  readonly sourceUrl: string;
  readonly contentType: string;
}

export const OEKOBAUDAT_RELEASES: Readonly<Record<string, OekobaudatReleasePin>> = {
  OBD_2024_III: {
    release: "OBD_2024_III",
    uuid: "bca3670a-8dcf-44d0-be1f-0633d9ba1a75",
    releaseDate: "2026-11-13",
    sha256: "77379823e05e9f63b068b9143afeac6a9c42885f9ed3539ebb0e9b9ecba9114a",
    sourceUrl:
      "https://oekobaudat.de/OEKOBAU.DAT/resource/datastocks/bca3670a-8dcf-44d0-be1f-0633d9ba1a75/exportCSV",
    contentType: "text/csv; charset=ISO-8859-1",
  },
  OBD_2021_II_A1_only: {
    release: "OBD_2021_II_A1_only",
    uuid: "4fb60595-6b0d-4c4f-af9d-403df2bcaf30",
    releaseDate: "2021-10-28",
    sha256: "e75a6fe77b29563fbb5ce8433490274b388b2b758e6398c89423913e8af0829b",
    sourceUrl:
      "https://oekobaudat.de/OEKOBAU.DAT/resource/datastocks/4fb60595-6b0d-4c4f-af9d-403df2bcaf30/exportCSV",
    contentType: "text/csv; charset=ISO-8859-1",
  },
};

export interface OekobaudatReleaseRecord {
  release: string;
  uuid: string;
  releaseDate: string;
  retrievedAt: string;
  sha256: string;
  sizeBytes: number;
  gzipSizeBytes: number;
  contentType: string;
  sourceName: string;
  sourceUrl: string;
  termsUrl: string;
  scopeNote: string;
  /** Public Vercel Blob URL or local `file://` path for the unmodified CSV. */
  blobUrl: string;
  /** Public Vercel Blob URL or local `file://` path for gzip-compressed unmodified CSV bytes. */
  gzipBlobUrl: string;
}

export class UnknownOekobaudatReleaseError extends Error {
  constructor(release: string) {
    super(`Unknown ÖKOBAUDAT release: ${release}`);
    this.name = "UnknownOekobaudatReleaseError";
  }
}

export class ChecksumMismatchError extends Error {
  constructor(release: string, expected: string, actual: string) {
    super(`SHA-256 mismatch for ${release}: expected ${expected}, got ${actual}`);
    this.name = "ChecksumMismatchError";
  }
}

export function getPinnedOekobaudatRelease(release: string): OekobaudatReleasePin | null {
  if (!Object.prototype.hasOwnProperty.call(OEKOBAUDAT_RELEASES, release)) return null;
  return OEKOBAUDAT_RELEASES[release];
}
