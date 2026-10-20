/**
 * Pending drafts — work waiting on a human, and the facts it was built on.
 *
 * A draft is not a message sitting in an outbox. It is a proposal plus a
 * snapshot of the state that justified it. That snapshot is what lets the
 * system tell the difference between "still fine" and "was fine when it was
 * written", which is the whole reason a queue of drafts is safe to keep.
 *
 * No model in here either: going stale is arithmetic, not judgement.
 */

import { query } from "../db/client";
import { recordEvent } from "../events/bus";
import {
  idemKey,
  intentSchema,
  type Intent,
  type IntentType,
} from "../intents/index";
import {
  diffFacts,
  describeDrift,
  factsFor,
  hashFacts,
  type FactDrift,
  type Facts,
  type RuleDeal,
} from "../rules/index";

export type DraftStatus =
  | "pending"
  | "stale"
  | "superseded"
  /** A human said yes; the write is in flight and may still be refused. */
  | "approved"
  | "applied"
  | "rejected";

export type Draft = {
  id: string;
  orgId: string;
  dealId: string;
  intentType: IntentType;
  intent: Intent;
  facts: Facts;
  factsHash: string;
  status: DraftStatus;
  rationale: string;
  citations: Citation[];
  drift: FactDrift[] | null;
  runId: string | null;
  toolCallId: string | null;
  supersedes: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
};

export type Citation = { source: string; quote: string };

type DraftRow = {
  id: string;
  org_id: string;
  deal_id: string;
  intent_type: IntentType;
  payload: Intent;
  facts: Facts;
  facts_hash: string;
  status: DraftStatus;
  rationale: string;
  citations: Citation[];
  drift: FactDrift[] | null;
  run_id: string | null;
  tool_call_id: string | null;
  supersedes: string | null;
  created_at: Date;
  decided_at: Date | null;
  decided_by: string | null;
};

const SELECT = `
  select id, org_id, deal_id, intent_type, payload, facts, facts_hash, status,
         rationale, citations, drift, run_id, tool_call_id, supersedes,
         created_at, decided_at, decided_by
    from agent_drafts`;

function toDraft(row: DraftRow): Draft {
  return {
    id: row.id,
    orgId: row.org_id,
    dealId: row.deal_id,
    intentType: row.intent_type,
    intent: row.payload,
    facts: row.facts,
    factsHash: row.facts_hash,
    status: row.status,
    rationale: row.rationale,
    citations: row.citations ?? [],
    drift: row.drift,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    supersedes: row.supersedes,
    createdAt: row.created_at.toISOString(),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    decidedBy: row.decided_by,
  };
}

/* ─── Writing ─────────────────────────────────────────────── */

export async function createDraft(args: {
  orgId: string;
  dealId: string;
  intent: Intent;
  facts: Facts;
  rationale: string;
  citations?: Citation[];
  runId?: string;
  toolCallId?: string;
  supersedes?: string;
}): Promise<Draft> {
  const intent = intentSchema.parse(args.intent);
  const id = `draft_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  const rows = await query<DraftRow>(
    `insert into agent_drafts
       (id, org_id, deal_id, intent_type, payload, facts, facts_hash,
        rationale, citations, run_id, tool_call_id, supersedes)
     values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9::jsonb,$10,$11,$12)
     returning id, org_id, deal_id, intent_type, payload, facts, facts_hash, status,
               rationale, citations, drift, run_id, tool_call_id, supersedes,
               created_at, decided_at, decided_by`,
    [
      id,
      args.orgId,
      args.dealId,
      intent.type,
      JSON.stringify(intent),
      JSON.stringify(args.facts),
      hashFacts(args.facts),
      args.rationale,
      JSON.stringify(args.citations ?? []),
      args.runId ?? null,
      args.toolCallId ?? null,
      args.supersedes ?? null,
    ],
  );

  if (args.supersedes) {
    await query(
      `update agent_drafts set status = 'superseded', decided_at = now()
        where id = $1 and status in ('pending', 'stale')`,
      [args.supersedes],
    );
  }

  return toDraft(rows[0]);
}

export async function setDraftStatus(args: {
  id: string;
  status: DraftStatus;
  by: string;
}): Promise<void> {
  await query(
    `update agent_drafts
        set status = $2, decided_at = now(), decided_by = $3
      where id = $1`,
    [args.id, args.status, args.by],
  );
}

/* ─── Reading ─────────────────────────────────────────────── */

export async function getDraft(id: string): Promise<Draft | null> {
  const rows = await query<DraftRow>(`${SELECT} where id = $1`, [id]);
  return rows.length ? toDraft(rows[0]) : null;
}

export async function listDrafts(args: {
  orgId?: string;
  dealId?: string;
  statuses?: DraftStatus[];
  limit?: number;
}): Promise<Draft[]> {
  const rows = await query<DraftRow>(
    `${SELECT}
      where ($1::text is null or org_id = $1)
        and ($2::text is null or deal_id = $2)
        and ($3::text[] is null or status = any($3))
      order by created_at desc
      limit $4`,
    [
      args.orgId ?? null,
      args.dealId ?? null,
      args.statuses ?? null,
      args.limit ?? 50,
    ],
  );
  return rows.map(toDraft);
}

export async function countPending(orgId: string): Promise<number> {
  const rows = await query<{ n: string }>(
    `select count(*)::text as n from agent_drafts
      where org_id = $1 and status in ('pending', 'stale')`,
    [orgId],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Finds the draft a human just approved for this exact action.
 *
 * Matched on the intent's idempotency key rather than on recency, so an
 * approval can only ever authorise the action that was actually reviewed. If
 * the agent comes back with a different number, there is no approval for it.
 */
export async function findApprovedDraft(args: {
  dealId: string;
  intentType: IntentType;
  idemKey: string;
}): Promise<Draft | null> {
  const candidates = await listDrafts({
    dealId: args.dealId,
    statuses: ["approved"],
    limit: 20,
  });
  const match = candidates.find(
    (d) => d.intentType === args.intentType && idemKey(d.intent) === args.idemKey,
  );
  return match ?? null;
}

/** An open draft for this exact action, if one is already queued. */
export async function findOpenDraft(args: {
  dealId: string;
  intentType: IntentType;
  idemKey: string;
}): Promise<Draft | null> {
  const candidates = await listDrafts({
    dealId: args.dealId,
    statuses: ["pending", "stale"],
    limit: 20,
  });
  return (
    candidates.find(
      (d) => d.intentType === args.intentType && idemKey(d.intent) === args.idemKey,
    ) ?? null
  );
}

/**
 * Attaches the suspended agent run to a draft that already exists.
 *
 * The draft is written by the tool, so the queue is correct whether or not the
 * framework's approval interception fires. When it does fire, this is how the
 * run finds its way back to the decision.
 */
export async function attachRun(args: {
  draftId: string;
  runId: string;
  toolCallId: string;
}): Promise<void> {
  await query(
    `update agent_drafts set run_id = $2, tool_call_id = $3 where id = $1`,
    [args.draftId, args.runId, args.toolCallId],
  );
}

/* ─── Staleness ───────────────────────────────────────────── */

export type StaleCheck = {
  stale: boolean;
  drift: FactDrift[];
  liveFacts: Facts;
  reason: string;
};

/**
 * Compares a draft's snapshot against the live record.
 *
 * This is the function called twice: once by the sweep whenever the record
 * moves, so the queue tells the truth while nobody is looking at it, and again
 * inside the approval path, so a click can never apply a decision that was
 * valid five minutes ago.
 */
export function checkStale(draft: Draft, deal: RuleDeal): StaleCheck {
  const liveFacts = factsFor(draft.intentType, deal);
  const drift = diffFacts(draft.facts, liveFacts);
  return {
    stale: drift.length > 0,
    drift,
    liveFacts,
    reason: drift.length ? describeDrift(drift) : "",
  };
}

/**
 * Marks one draft stale and queues a redraft.
 *
 * Used by the approval path: a draft can be sound when the sweep last looked
 * and stale by the time someone clicks, so the click re-checks too.
 */
export async function markDraftStale(
  draft: Draft,
  drift: FactDrift[],
  reason: string,
): Promise<void> {
  await query(
    `update agent_drafts set status = 'stale', drift = $2::jsonb where id = $1`,
    [draft.id, JSON.stringify(drift)],
  );
  await recordEvent({
    orgId: draft.orgId,
    dealId: draft.dealId,
    kind: "draft_stale",
    payload: {
      draftId: draft.id,
      intentType: draft.intentType,
      reason,
      drift,
    },
  });
}

/**
 * Re-checks every open draft on a deal and requeues the ones that no longer
 * hold.
 *
 * Requeueing is an event, not a direct call into the agent: this module stays
 * model-free, and the redraft arrives through exactly the same path as any
 * other wake-up.
 */
export async function sweepDealDrafts(dealId: string): Promise<Draft[]> {
  const dealRows = await query<{
    id: string;
    org_id: string;
    stage: string;
    amount_usd: string;
    probability: number;
    expected_close: Date;
  }>(
    `select id, org_id, stage, amount_usd, probability, expected_close
       from deals where id = $1`,
    [dealId],
  );
  if (!dealRows.length) return [];

  const row = dealRows[0];
  const deal: RuleDeal = {
    id: row.id,
    orgId: row.org_id,
    stage: row.stage,
    amountUsd: Number(row.amount_usd),
    probability: row.probability,
    expectedClose: row.expected_close.toISOString().slice(0, 10),
  };

  const open = await listDrafts({ dealId, statuses: ["pending"] });
  const staled: Draft[] = [];

  for (const draft of open) {
    const check = checkStale(draft, deal);
    if (!check.stale) continue;

    await query(
      `update agent_drafts set status = 'stale', drift = $2::jsonb where id = $1`,
      [draft.id, JSON.stringify(check.drift)],
    );

    await recordEvent({
      orgId: draft.orgId,
      dealId: draft.dealId,
      kind: "draft_stale",
      payload: {
        draftId: draft.id,
        intentType: draft.intentType,
        reason: check.reason,
        drift: check.drift,
      },
    });

    staled.push({ ...draft, status: "stale", drift: check.drift });
  }

  return staled;
}
