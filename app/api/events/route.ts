import { NextResponse } from "next/server";

import { getLiveDeal } from "@/lib/data/deals.server";
import { listEvents, recordEvent, type EventKind } from "@/lib/events/bus";
import { applyExternalUpdate } from "@/lib/write/external";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS: EventKind[] = [
  "broker_email",
  "price_change",
  "document_uploaded",
  "manual_wake",
];

/**
 * Inbound events — the only way the agent is ever woken.
 *
 * A `price_change` also moves the record, because that is what it means for a
 * price to change. The write goes through the external-update path, which trips
 * the staleness sweep on anything pending.
 *
 * `dedupeKey` is how a redelivery of one real happening stays one happening.
 * Send the same key twice and the second call records nothing and wakes nobody.
 */
export async function POST(req: Request) {
  let body: {
    orgId?: string;
    dealId?: string;
    kind?: EventKind;
    payload?: Record<string, unknown>;
    dedupeKey?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body must be JSON: { orgId, dealId, kind }" },
      { status: 400 },
    );
  }

  const { orgId, dealId, kind } = body;
  if (!orgId || !dealId || !kind || !KINDS.includes(kind)) {
    return NextResponse.json(
      { ok: false, error: `Need orgId, dealId and kind (one of ${KINDS.join(", ")})` },
      { status: 400 },
    );
  }

  const deal = await getLiveDeal(dealId);
  if (!deal) {
    return NextResponse.json({ ok: false, error: "No such deal" }, { status: 404 });
  }

  const payload = body.payload ?? {};
  let recordUpdate: Awaited<ReturnType<typeof applyExternalUpdate>> | null = null;

  if (kind === "price_change") {
    const amountUsd =
      typeof payload.amountUsd === "number"
        ? payload.amountUsd
        : Math.round(deal.amountUsd * 0.952);
    recordUpdate = await applyExternalUpdate({
      dealId,
      kind: "price_change",
      fields: { amountUsd },
      body:
        typeof payload.body === "string"
          ? payload.body
          : `Seller reduced the asking price; deal amount restated to $${amountUsd.toLocaleString("en-US")}.`,
      source: typeof payload.from === "string" ? payload.from : "broker",
      dedupeKey: body.dedupeKey ?? `price_${dealId}_${amountUsd}`,
    });
    payload.amountUsd = amountUsd;
  }

  const { event, duplicate } = await recordEvent({
    orgId,
    dealId,
    kind,
    payload,
    dedupeKey: body.dedupeKey,
  });

  return NextResponse.json({
    ok: true,
    duplicate,
    event,
    recordUpdate,
  });
}

export async function GET(req: Request) {
  const dealId = new URL(req.url).searchParams.get("dealId") ?? undefined;
  const events = await listEvents({ dealId, limit: 40 });
  return NextResponse.json({ ok: true, events });
}
