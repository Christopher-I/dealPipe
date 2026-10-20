import { NextResponse } from "next/server";

import { getLiveDeal } from "@/lib/data/deals.server";
import { wakeForDeal } from "@/lib/mastra/run";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Wake the agent on one deal, now.
 *
 * The ordinary path is an event plus the batch window; this is the same run
 * without the wait, for when someone asks the agent to look at something.
 */
export async function POST(req: Request) {
  let body: {
    orgId?: string;
    dealId?: string;
    thread?: "pipeline" | "documents";
    prompt?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body must be JSON: { orgId, dealId }" },
      { status: 400 },
    );
  }

  const { orgId, dealId } = body;
  if (!orgId || !dealId) {
    return NextResponse.json(
      { ok: false, error: "Need orgId and dealId" },
      { status: 400 },
    );
  }

  const deal = await getLiveDeal(dealId);
  if (!deal) {
    return NextResponse.json({ ok: false, error: "No such deal" }, { status: 404 });
  }

  const thread = body.thread ?? "pipeline";
  const prompt =
    body.prompt ??
    (thread === "documents"
      ? `Review the documents on deal ${dealId}. Read what is there, say what the numbers actually support, and propose anything that follows from it. Quote the lines you rely on.`
      : `Look at deal ${dealId} and act on anything that needs doing.`);

  try {
    const result = await wakeForDeal({ dealId, orgId, prompt, thread });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Run failed" },
      { status: 500 },
    );
  }
}
