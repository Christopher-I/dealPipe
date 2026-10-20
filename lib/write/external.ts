/**
 * External record updates.
 *
 * Not everything that moves a deal is an agent intent. A broker cuts the price,
 * a seller pulls a date forward, someone on the team edits a deal by hand —
 * these are writes by other people, and they are the reason a pending draft can
 * go stale while nobody is doing anything wrong.
 *
 * They go through their own entry point, but they share the ledger (so every
 * mutation is in one place and still idempotent) and they trip the same
 * staleness sweep. The sweep is driven by the record moving, not by who moved
 * it.
 */

import { withTransaction } from "../db/client";
import { sweepDealDrafts } from "../drafts/index";
import { canonicalJson, sha256 } from "../intents/index";

export type ExternalUpdate = {
  dealId: string;
  /** What happened, in the language of the sender. */
  kind: string;
  /** Mutable deal fields this update sets. */
  fields: { amountUsd?: number; expectedClose?: string };
  /** Human-readable, for the activity feed. */
  body: string;
  source: string;
  /** Stable per real-world happening, so a redelivery changes nothing. */
  dedupeKey: string;
};

export type ExternalResult =
  | { status: "applied"; ledgerId: string; staled: number }
  | { status: "duplicate"; appliedAt: string }
  | { status: "refused"; reason: string };

export async function applyExternalUpdate(
  update: ExternalUpdate,
): Promise<ExternalResult> {
  const idemKey = sha256(
    canonicalJson({ kind: update.kind, fields: update.fields, key: update.dedupeKey }),
  );

  const result = await withTransaction<ExternalResult>(async (client) => {
    const { rows: dealRows } = await client.query<{
      id: string;
      org_id: string;
    }>("select id, org_id from deals where id = $1 for update", [update.dealId]);
    if (!dealRows.length) {
      return { status: "refused", reason: `No deal ${update.dealId}.` };
    }
    const orgId = dealRows[0].org_id;

    const inserted = await client.query<{ id: string }>(
      `insert into write_ledger
         (org_id, deal_id, intent_type, idem_key, payload, source)
       values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (deal_id, intent_type, idem_key) do nothing
       returning id::text`,
      [
        orgId,
        update.dealId,
        `external:${update.kind}`,
        idemKey,
        JSON.stringify({ external: update.fields, body: update.body }),
        update.source,
      ],
    );

    if (!inserted.rows.length) {
      const existing = await client.query<{ applied_at: Date }>(
        `select applied_at from write_ledger
          where deal_id = $1 and intent_type = $2 and idem_key = $3`,
        [update.dealId, `external:${update.kind}`, idemKey],
      );
      return {
        status: "duplicate",
        appliedAt: existing.rows[0].applied_at.toISOString(),
      };
    }

    const sets: string[] = [];
    const values: unknown[] = [update.dealId];
    if (typeof update.fields.amountUsd === "number") {
      values.push(update.fields.amountUsd);
      sets.push(`amount_usd = $${values.length}`);
    }
    if (update.fields.expectedClose) {
      values.push(update.fields.expectedClose);
      sets.push(`expected_close = $${values.length}::date`);
    }
    if (sets.length) {
      await client.query(
        `update deals set ${sets.join(", ")}, updated_at = now(), revision = revision + 1
          where id = $1`,
        values,
      );
    }

    await client.query(
      `insert into activity_log (org_id, deal_id, actor, type, body, metadata)
       values ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        orgId,
        update.dealId,
        update.source,
        update.kind,
        update.body,
        JSON.stringify(update.fields),
      ],
    );

    return { status: "applied", ledgerId: inserted.rows[0].id, staled: 0 };
  });

  if (result.status !== "applied") return result;

  // The record moved. Anything pending against the old record is re-checked and
  // requeued — same sweep the agent's own writes trip.
  const staled = await sweepDealDrafts(update.dealId);
  return { ...result, staled: staled.length };
}
