import { NextResponse } from "next/server";
import { kbob } from "@/lib/kbob";
import { isAdmin, isCron } from "@/api/kbob/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Daily KBOB check (vercel.json). Stores a new release as pending and asks Slack for approval. */
export async function GET(request: Request) {
  if (!isCron(request) && !isAdmin(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ success: true, ...(await kbob().check()) });
  } catch (error) {
    console.error("[kbob] check failed", error);
    return NextResponse.json({ success: false, error: String(error instanceof Error ? error.message : error) }, { status: 500 });
  }
}
