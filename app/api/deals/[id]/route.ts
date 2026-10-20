import { NextResponse } from "next/server";

import { listDocumentsForDeal } from "@/lib/data/seed";
import { hasDocumentText } from "@/lib/data/seed/doc-content";
import { getLiveDeal, listLiveActivity } from "@/lib/data/deals.server";
import { listDrafts } from "@/lib/drafts/index";
import { listEvents } from "@/lib/events/bus";
import { listLedger } from "@/lib/write/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const deal = await getLiveDeal(id);
  if (!deal) {
    return NextResponse.json({ ok: false, error: "No such deal" }, { status: 404 });
  }

  const [activity, drafts, ledger, events] = await Promise.all([
    listLiveActivity({ dealId: id }),
    listDrafts({ dealId: id, limit: 25 }),
    listLedger({ dealId: id, limit: 25 }),
    listEvents({ dealId: id, limit: 25 }),
  ]);

  const documents = listDocumentsForDeal(id).map((d) => ({
    ...d,
    readable: hasDocumentText(d.filename),
  }));

  return NextResponse.json({
    ok: true,
    deal,
    activity,
    documents,
    drafts,
    ledger,
    events,
  });
}
