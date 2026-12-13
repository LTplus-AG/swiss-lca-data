import { list } from "@vercel/blob";

/** Reads a blob written before the v1 store existed. Used only by the pre-v1 fallback in ./materials. */
export async function getBlobContent(pathname: string): Promise<string | null> {
  const prefix = pathname.slice(0, pathname.lastIndexOf("/") + 1);
  const { blobs } = await list({ prefix, limit: 1000 });
  const blob = blobs.find((b) => b.pathname === pathname);
  if (!blob) return null;
  const res = await fetch(blob.url);
  return res.ok ? res.text() : null;
}
