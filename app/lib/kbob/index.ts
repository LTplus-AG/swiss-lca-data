import { createKbobPipeline, type KbobPipeline } from "./pipeline";
import { fileStore, vercelStore } from "./store";

export * from "./dataset";
export { ConflictError, createKbobPipeline, KbobUnreachableError, UnknownVersionError, type KbobEvent, type KbobPipeline } from "./pipeline";
export { fileStore, parserRevisionOf, type VersionRecord } from "./store";
export { PARSER_REVISION } from "./workbook";

let instance: KbobPipeline | null = null;

/**
 * The pipeline wired from the environment. KBOB_STORE_DIR selects a local
 * directory store (development, tests); otherwise Vercel KV + Blob.
 */
export function kbob(): KbobPipeline {
  instance ??= createKbobPipeline({
    store: process.env.KBOB_STORE_DIR ? fileStore(process.env.KBOB_STORE_DIR) : vercelStore(),
  });
  return instance;
}
