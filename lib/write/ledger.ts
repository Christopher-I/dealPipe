/**
 * Reading the write ledger.
 *
 * Useful on screen: every action that has ever been applied to a deal, once
 * each. A duplicated wake-up leaves no second row here, which is the visible
 * form of the guarantee.
 */

import { query } from "../db/client";
import type { Intent } from "../intents/index";

export type LedgerEntry = {
  id: string;
  dealId: string;
  intentType: string;
  idemKey: string;
  intent: Intent;
  source: string;
  draftId: string | null;
  appliedAt: string;
};

export async function listLedger(args: {
  dealId?: string;
  orgId?: string;
  limit?: number;
}): Promise<LedgerEntry[]> {
  const rows = await query<{
    id: string;
    deal_id: string;
    intent_type: string;
    idem_key: string;
    payload: { intent: Intent };
    source: string;
    draft_id: string | null;
    applied_at: Date;
  }>(
    `select id::text, deal_id, intent_type, idem_key, payload, source, draft_id, applied_at
       from write_ledger
      where ($1::text is null or deal_id = $1)
        and ($2::text is null or org_id = $2)
      order by applied_at desc
      limit $3`,
    [args.dealId ?? null, args.orgId ?? null, args.limit ?? 30],
  );

  return rows.map((r) => ({
    id: r.id,
    dealId: r.deal_id,
    intentType: r.intent_type,
    idemKey: r.idem_key,
    intent: r.payload?.intent,
    source: r.source,
    draftId: r.draft_id,
    appliedAt: r.applied_at.toISOString(),
  }));
}
