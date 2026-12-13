/**
 * KBOB pipeline from the command line, same code path as the API routes.
 *
 *   KBOB_STORE_DIR=.kbob-store npm run kbob -- check
 *   npm run kbob -- ingest 8.02 | approve 9.0 [--not-current] | reject 9.0 | state | publications
 *
 * Without KBOB_STORE_DIR it uses Vercel KV + Blob. Their env vars come from
 * the shell or from .env.local (`vercel env pull`).
 */
import { existsSync } from "fs";
import { kbob } from "../app/lib/kbob";

async function main() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local"); // Node >= 20.12
  const [command, version] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const pipeline = kbob();
  const need = () => {
    if (!version) throw new Error(`${command} needs a version, e.g. 9.0`);
    return version;
  };
  const result = await (async () => {
    switch (command) {
      case "check": return pipeline.check();
      case "ingest": return pipeline.ingestVersion(need());
      case "approve": return pipeline.approve(need(), { current: !process.argv.includes("--not-current") });
      case "reject": return pipeline.reject(need());
      case "state": return pipeline.getState();
      case "publications": return pipeline.listPublications();
      default: throw new Error("Commands: check | ingest <v> | approve <v> [--not-current] | reject <v> | state | publications");
    }
  })();
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
