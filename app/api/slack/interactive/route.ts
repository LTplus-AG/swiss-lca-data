import { after, NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { APPROVE_ACTION, decideFromSlack, REJECT_ACTION, replyToSlack, verifySlackRequest } from "@/lib/kbob/slack";

// LOCK_TTL_S (store.ts) and the Slack busy retry are sized to this bound.
export const maxDuration = 60;
/**
 * Slack interactivity endpoint for the Approve/Reject buttons. Requests must
 * carry Slack's signature. Buttons only act on a version that is still
 * pending, and approving an older label (a backfill) does not make it
 * current, so a Slack click can never roll consumers back.
 */
export async function POST(request: Request) {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) {
    console.error("[kbob] SLACK_SIGNING_SECRET is not set; refusing Slack interaction");
    return NextResponse.json({ error: "Slack interactivity is not configured" }, { status: 503 });
  }
  const body = await request.text();
  const valid = verifySlackRequest({
    signingSecret,
    body,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
  });
  if (!valid) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  let payload;
  try {
    payload = JSON.parse(new URLSearchParams(body).get("payload") ?? "{}");
  } catch {
    return NextResponse.json({ error: "Malformed payload" }, { status: 400 });
  }
  const action = payload?.actions?.[0];
  if (payload?.type !== "block_actions" || ![APPROVE_ACTION, REJECT_ACTION].includes(action?.action_id)) {
    return new NextResponse(null, { status: 200 });
  }
  const ref: string = action.value;
  const approve = action.action_id === APPROVE_ACTION;
  const who = payload.user?.username ?? payload.user?.id ?? "someone";
  // Slack wants the ack within 3 seconds; the result goes to response_url.
  after(async () => {
    await replyToSlack(payload.response_url, await decideFromSlack(kbob(), ref, approve, who));
  });
  return new NextResponse(null, { status: 200 });
}
