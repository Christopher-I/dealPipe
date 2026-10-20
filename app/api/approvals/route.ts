import { NextResponse } from "next/server";

import { getLiveDeal } from "@/lib/data/deals.server";
import { checkStale, listDrafts, type Draft } from "@/lib/drafts/index";
import { agentMode } from "@/lib/mastra/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The approval queue.
 *
 * Every open draft is re-checked against the live record as it is listed, so
 * the queue cannot show a draft as sound when it isn't. The sweep marks drafts
 * stale as the record moves; this is the belt to that braces, for the case
 * where a draft was written microseconds before a change landed.
 */
export async function GET(req: Request) {
  const orgId = new URL(req.url).searchParams.get("orgId");
  if (!orgId) {
    return NextResponse.json({ ok: false, error: "Missing orgId" }, { status: 400 });
  }

  const drafts = await listDrafts({
    orgId,
    statuses: ["pending", "stale", "applied", "rejected", "superseded"],
    limit: 60,
  });

  const checked = await Promise.all(
    drafts.map(async (draft) => {
      if (draft.status !== "pending") return { draft, liveDrift: [] };
      const deal = await getLiveDeal(draft.dealId);
      if (!deal) return { draft, liveDrift: [] };
      const check = checkStale(draft, {
        id: deal.id,
        orgId: deal.orgId,
        stage: deal.stage,
        amountUsd: deal.amountUsd,
        probability: deal.probability,
        expectedClose: deal.expectedClose,
      });
      return { draft, liveDrift: check.drift };
    }),
  );

  const open = checked.filter(
    (c) => c.draft.status === "pending" || c.draft.status === "stale",
  );
  const decided = checked
    .filter((c) => c.draft.status !== "pending" && c.draft.status !== "stale")
    .slice(0, 20);

  return NextResponse.json({
    ok: true,
    agentMode: agentMode(),
    open,
    decided,
    counts: {
      pending: open.filter((c: { draft: Draft }) => c.draft.status === "pending").length,
      stale: open.filter((c: { draft: Draft }) => c.draft.status === "stale").length,
    },
  });
}
