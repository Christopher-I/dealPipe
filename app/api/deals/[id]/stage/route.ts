import { NextResponse } from "next/server";

import { DEAL_STAGES } from "@/lib/intents/index";
import { applyIntent } from "@/lib/write/applyIntent";

export const runtime = "nodejs";

/**
 * A person moving a deal on the board.
 *
 * Goes through the same write layer the agent uses — same ledger, same
 * idempotency key, same staleness sweep. The only difference is that the rules
 * are told a human did it, which lets them do things the agent may not and
 * needs no approval.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  let body: { stage?: string; by?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body must be JSON: { stage, by }" },
      { status: 400 },
    );
  }

  const stage = body.stage;
  if (!stage || !(DEAL_STAGES as readonly string[]).includes(stage)) {
    return NextResponse.json(
      { ok: false, error: `stage must be one of ${DEAL_STAGES.join(", ")}` },
      { status: 400 },
    );
  }

  const result = await applyIntent({
    dealId: id,
    intent: {
      type: "advance_stage",
      toStage: stage as (typeof DEAL_STAGES)[number],
      reason: `Moved on the board by ${body.by ?? "a team member"}.`,
    },
    actor: body.by ?? "user",
    actorIsHuman: true,
  });

  return NextResponse.json({ ok: result.status !== "refused", result });
}
