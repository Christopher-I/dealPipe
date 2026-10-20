/**
 * The event bus.
 *
 * Wake-ups are events, not polling. Something happens, a row lands in
 * inbound_events, and anything listening hears about it immediately. Nothing in
 * the system asks "is there work yet?" on a timer.
 *
 * This module knows nothing about agents or models — that's what lets the write
 * layer import it. The dispatcher subscribes from the other side.
 */

import { EventEmitter } from "node:events";

import { query } from "../db/client";

export type EventKind =
  | "broker_email"
  | "price_change"
  | "document_uploaded"
  | "draft_stale"
  | "manual_wake";

export type InboundEvent = {
  id: string;
  orgId: string;
  dealId: string;
  kind: EventKind;
  payload: Record<string, unknown>;
  receivedAt: string;
};

type Globals = typeof globalThis & { __dealpipeBus?: EventEmitter };

const g = globalThis as Globals;

export function bus(): EventEmitter {
  if (!g.__dealpipeBus) {
    const emitter = new EventEmitter();
    // Several listeners per process is normal under dev hot reload.
    emitter.setMaxListeners(50);
    g.__dealpipeBus = emitter;
  }
  return g.__dealpipeBus;
}

/**
 * Records an event and announces it.
 *
 * `dedupeKey` is the first line of defence against acting twice on one
 * real-world happening: two deliveries of the same broker email collapse to one
 * row here, and the write ledger catches anything that gets past it.
 */
export async function recordEvent(args: {
  orgId: string;
  dealId: string;
  kind: EventKind;
  payload?: Record<string, unknown>;
  dedupeKey?: string;
}): Promise<{ event: InboundEvent | null; duplicate: boolean }> {
  const rows = await query<{
    id: string;
    org_id: string;
    deal_id: string;
    kind: EventKind;
    payload: Record<string, unknown>;
    received_at: Date;
  }>(
    `insert into inbound_events (org_id, deal_id, kind, payload, dedupe_key)
     values ($1, $2, $3, $4::jsonb, $5)
     on conflict (dedupe_key) where dedupe_key is not null do nothing
     returning id::text, org_id, deal_id, kind, payload, received_at`,
    [
      args.orgId,
      args.dealId,
      args.kind,
      JSON.stringify(args.payload ?? {}),
      args.dedupeKey ?? null,
    ],
  );

  if (!rows.length) {
    return { event: null, duplicate: true };
  }

  const row = rows[0];
  const event: InboundEvent = {
    id: row.id,
    orgId: row.org_id,
    dealId: row.deal_id,
    kind: row.kind,
    payload: row.payload,
    receivedAt: row.received_at.toISOString(),
  };

  bus().emit("inbound", event);
  return { event, duplicate: false };
}

export async function markDispatched(args: {
  eventIds: string[];
  batchId: string;
  runId?: string;
}): Promise<void> {
  if (!args.eventIds.length) return;
  await query(
    `update inbound_events
        set dispatched_at = now(), batch_id = $2, run_id = $3
      where id = any($1::bigint[])`,
    [args.eventIds, args.batchId, args.runId ?? null],
  );
}

export async function listEvents(args: {
  dealId?: string;
  limit?: number;
}): Promise<
  (InboundEvent & { dispatchedAt: string | null; batchId: string | null })[]
> {
  const rows = await query<{
    id: string;
    org_id: string;
    deal_id: string;
    kind: EventKind;
    payload: Record<string, unknown>;
    received_at: Date;
    dispatched_at: Date | null;
    batch_id: string | null;
  }>(
    `select id::text, org_id, deal_id, kind, payload, received_at, dispatched_at, batch_id
       from inbound_events
      where ($1::text is null or deal_id = $1)
      order by received_at desc
      limit $2`,
    [args.dealId ?? null, args.limit ?? 25],
  );

  return rows.map((row) => ({
    id: row.id,
    orgId: row.org_id,
    dealId: row.deal_id,
    kind: row.kind,
    payload: row.payload,
    receivedAt: row.received_at.toISOString(),
    dispatchedAt: row.dispatched_at ? row.dispatched_at.toISOString() : null,
    batchId: row.batch_id,
  }));
}
