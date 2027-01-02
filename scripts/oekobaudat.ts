/**
 * Upload or list unmodified official ÖKOBAUDAT releases in the configured store
 * (local directory via `OEKOBAUDAT_STORE_DIR` / `KBOB_STORE_DIR`, or Vercel KV + Blob).
 *
 *   npm run oekobaudat -- upload OBD_2024_III [--file /path/to/OBD_2024_III.csv]
 *   npm run oekobaudat -- list
 *
 * Data files are NEVER committed to Git. SHA-256 is verified against the pinned
 * digest in `app/lib/oekobaudat/releases.ts` before anything is written.
 */
import { existsSync } from "fs";
import { ingestOekobaudatRelease, oekobaudatStore } from "../app/lib/oekobaudat";

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const positional = process.argv.slice(2).filter((a, i, arr) => !a.startsWith("--") && arr[i - 1] !== "--file");
  const [command, release] = positional;

  if (command === "list") {
    const records = await oekobaudatStore().listRecords();
    console.log(JSON.stringify(records, null, 2));
    return;
  }

  if (command === "upload") {
    if (!release) throw new Error("Usage: npm run oekobaudat -- upload <release> [--file <csv>]");
    const filePath = argValue("--file");
    const record = await ingestOekobaudatRelease(release, { filePath });
    console.log(JSON.stringify(record, null, 2));
    return;
  }

  throw new Error("Commands: upload <release> [--file <csv>] | list");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
