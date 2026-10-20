import { NextResponse } from "next/server";

import { listLiveDeals } from "@/lib/data/deals.server";
import { listDrafts } from "@/lib/drafts/index";
import { listLedger } from "@/lib/write/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The live pipeline, plus what the agent has pending and what it has applied. */
export async function GET(req: Request) {
  const orgId = new URL(req.url).searchParams.get("orgId");
  if (!orgId) {
    return NextResponse.json({ ok: false, error: "Missing orgId" }, { status: 400 });
  }

  const [deals, drafts, ledger] = await Promise.all([
    listLiveDeals({ orgId }),
    listDrafts({ orgId, statuses: ["pending", "stale"], limit: 100 }),
    listLedger({ orgId, limit: 100 }),
  ]);

  return NextResponse.json({ ok: true, deals, drafts, ledger });
}
