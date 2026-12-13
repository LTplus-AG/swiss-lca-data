import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { APPROVE_ACTION, REJECT_ACTION, verifySlackRequest } from "@/lib/kbob/slack";

/** Slack interactivity endpoint for the Approve/Reject buttons. Requests must carry Slack's signature. */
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

  const payload = JSON.parse(new URLSearchParams(body).get("payload") ?? "{}");
  const action = payload.actions?.[0];
  if (payload.type !== "block_actions" || ![APPROVE_ACTION, REJECT_ACTION].includes(action?.action_id)) {
    return NextResponse.json({ text: "Action not handled." });
  }
  const version: string = action.value;
  const who = payload.user?.username ?? payload.user?.id ?? "someone";
  try {
    if (action.action_id === APPROVE_ACTION) await kbob().approve(version);
    else await kbob().reject(version);
    const verb = action.action_id === APPROVE_ACTION ? "approved" : "rejected";
    return NextResponse.json({ replace_original: true, text: `KBOB ${version} ${verb} by ${who}.` });
  } catch (error) {
    return NextResponse.json({ replace_original: false, text: `Could not update KBOB ${version}: ${(error as Error).message}` });
  }
}
