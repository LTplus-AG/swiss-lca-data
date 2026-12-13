import { createKbobPipeline, type KbobPipeline } from "./pipeline";
import { slackNotifier } from "./slack";
import { fileStore, vercelStore } from "./store";

export * from "./dataset";
export { createKbobPipeline, UnknownVersionError, type CheckResult, type KbobEvent, type KbobPipeline } from "./pipeline";
export { fileStore, vercelStore, type KbobStore, type StoreState, type VersionRecord } from "./store";

let instance: KbobPipeline | null = null;

/**
 * The pipeline wired from the environment. KBOB_STORE_DIR selects a local
 * directory store (development, tests); otherwise Vercel KV + Blob.
 */
export function kbob(): KbobPipeline {
  instance ??= createKbobPipeline({
    store: process.env.KBOB_STORE_DIR ? fileStore(process.env.KBOB_STORE_DIR) : vercelStore(),
    notify: slackNotifier(process.env.SLACK_WEBHOOK_URL),
  });
  return instance;
}
