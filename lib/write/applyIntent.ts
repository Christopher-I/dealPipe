/**
 * The write layer.
 *
 * Every mutation to a deal goes through this one function. Nothing else writes
 * to `deals`, and the agent has no path to it at all — it can only propose.
 *
 * Three properties matter here, and all three are enforced in this file rather
 * than in a prompt or a UI:
 *
 *   1. **Idempotent.** Keyed on deal + intent type + a hash of the intent's
 *      semantics. An agent that wakes twice on the same event writes once. The
 *      second attempt returns `duplicate` and changes nothing. The guarantee is
 *      a unique constraint in Postgres, not a check-then-insert race.
 *   2. **Gated.** An intent the rules mark `human` cannot be applied without a
 *      draft that a person signed off.
 *   3. **Re-checked.** Applying an approved draft recomputes the facts against
 *      the locked deal row and refuses if they moved. An approval is consent to
 *      a decision about a known state, not a blank cheque.
 *
 * No model is imported here, directly or transitively. That's the test.
 */

import type { PoolClient } from "pg";

import { withTransaction } from "../db/client";
import { getDraft, sweepDealDrafts } from "../drafts/index";
import {
  describeIntent,
  idemKey,
  intentSchema,
  semanticPayload,
  type Intent,
} from "../intents/index";
import {
  diffFacts,
  describeDrift,
  evaluateIntent,
  factsFor,
  hashFacts,
  type FactDrift,
  type RuleDeal,
  type Violation,
} from "../rules/index";

export type ApplyResult =
  | {
      status: "applied";
      ledgerId: string;
      description: string;
    }
  | {
      status: "duplicate";
      ledgerId: string;
      appliedAt: string;
      description: string;
    }
  | {
      status: "refused";
      violations: Violation[];
      drift?: FactDrift[];
    };

const STAGE_PROBABILITY: Record<string, number> = {
  sourcing: 15,
  loi: 40,
  diligence: 65,
  closing: 85,
  closed_won: 100,
  closed_lost: 0,
};

export async function applyIntent(args: {
  dealId: string;
  intent: Intent;
  /** 'agent' or a user id. Recorded on the ledger row. */
  actor: string;
  /** Required for any intent the rules gate on a human. */
  draftId?: string;
  /**
   * True when a person did this directly — a drag on the board, an edit in the
   * UI. Relaxes the policy the agent is held to, and needs no approval, because
   * the human is the approval.
   */
  actorIsHuman?: boolean;
}): Promise<ApplyResult> {
  const intent = intentSchema.parse(args.intent);

  const result = await withTransaction<ApplyResult>(async (client) => {
    // Lock the deal for the life of the transaction. Everything below reads the
    // same row a concurrent writer cannot move under us.
    const deal = await lockDeal(client, args.dealId);
    if (!deal) {
      return {
        status: "refused",
        violations: [{ code: "deal_missing", message: `No deal ${args.dealId}.` }],
      };
    }

    // Idempotency is checked before policy, deliberately.
    //
    // "Have I already done this?" is logically prior to "may I do this?". An
    // agent that wakes twice asks the second question again and gets a
    // different answer — the first write already moved the deal, so the repeat
    // now looks like an invalid transition. Answering from the ledger instead
    // means a duplicate reads as "already done", which is what it is.
    const key = idemKey(intent);
    const prior = await client.query<{ id: string; applied_at: Date }>(
      `select id::text, applied_at from write_ledger
        where deal_id = $1 and intent_type = $2 and idem_key = $3`,
      [deal.id, intent.type, key],
    );
    if (prior.rows.length) {
      return {
        status: "duplicate",
        ledgerId: prior.rows[0].id,
        appliedAt: prior.rows[0].applied_at.toISOString(),
        description: describeIntent(intent),
      };
    }

    const evaluation = evaluateIntent(deal, intent, {
      actorIsHuman: args.actorIsHuman,
    });
    if (!evaluation.ok) {
      return { status: "refused", violations: evaluation.violations };
    }

    if (evaluation.gate === "human") {
      if (!args.draftId) {
        return {
          status: "refused",
          violations: [
            {
              code: "approval_required",
              message: `${describeIntent(intent)} needs a human. ${evaluation.why}`,
            },
          ],
        };
      }

      // The re-check. The facts are recomputed from the row we hold a lock on,
      // so an approval cannot be applied against state that has since moved.
      const draft = await getDraft(args.draftId);
      if (!draft) {
        return {
          status: "refused",
          violations: [
            { code: "draft_missing", message: `No draft ${args.draftId}.` },
          ],
        };
      }
      const liveFacts = factsFor(draft.intentType, deal);
      if (hashFacts(liveFacts) !== draft.factsHash) {
        const drift = diffFacts(draft.facts, liveFacts);
        return {
          status: "refused",
          drift,
          violations: [
            {
              code: "facts_drifted",
              message: `This was built on state that has changed: ${describeDrift(drift)}. It will be redrafted against the live record.`,
            },
          ],
        };
      }
    }

    // The ledger row is the action. The pre-check above catches the ordinary
    // repeat; this constraint catches the genuine race, where two transactions
    // both passed the check before either committed.
    const inserted = await client.query<{ id: string }>(
      `insert into write_ledger
         (org_id, deal_id, intent_type, idem_key, payload, source, draft_id)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7)
       on conflict (deal_id, intent_type, idem_key) do nothing
       returning id::text`,
      [
        deal.orgId,
        deal.id,
        intent.type,
        key,
        JSON.stringify({ intent, semantic: semanticPayload(intent) }),
        args.actor,
        args.draftId ?? null,
      ],
    );

    if (!inserted.rows.length) {
      const existing = await client.query<{ id: string; applied_at: Date }>(
        `select id::text, applied_at from write_ledger
          where deal_id = $1 and intent_type = $2 and idem_key = $3`,
        [deal.id, intent.type, key],
      );
      return {
        status: "duplicate",
        ledgerId: existing.rows[0].id,
        appliedAt: existing.rows[0].applied_at.toISOString(),
        description: describeIntent(intent),
      };
    }

    await mutate(client, deal, intent, args.actor);

    return {
      status: "applied",
      ledgerId: inserted.rows[0].id,
      description: describeIntent(intent),
    };
  });

  // The record moved, so anything pending against the old record is re-checked.
  // After commit, deliberately: the sweep must see what everyone else sees.
  if (result.status === "applied") {
    await sweepDealDrafts(args.dealId);
  }

  return result;
}

async function lockDeal(
  client: PoolClient,
  dealId: string,
): Promise<RuleDeal | null> {
  const { rows } = await client.query<{
    id: string;
    org_id: string;
    stage: string;
    amount_usd: string;
    probability: number;
    expected_close: Date;
  }>(
    `select id, org_id, stage, amount_usd, probability, expected_close
       from deals where id = $1 for update`,
    [dealId],
  );
  if (!rows.length) return null;
  return {
    id: rows[0].id,
    orgId: rows[0].org_id,
    stage: rows[0].stage,
    amountUsd: Number(rows[0].amount_usd),
    probability: rows[0].probability,
    expectedClose: rows[0].expected_close.toISOString().slice(0, 10),
  };
}

/** The actual effect of each intent. Everything else in this file is guard rail. */
async function mutate(
  client: PoolClient,
  deal: RuleDeal,
  intent: Intent,
  actor: string,
): Promise<void> {
  switch (intent.type) {
    case "advance_stage":
      await client.query(
        `update deals
            set stage = $2, probability = $3, updated_at = now(), revision = revision + 1
          where id = $1`,
        [deal.id, intent.toStage, STAGE_PROBABILITY[intent.toStage] ?? deal.probability],
      );
      await logActivity(client, deal, actor, "stage_change", intent.reason, {
        from: deal.stage,
        to: intent.toStage,
      });
      return;

    case "draft_offer":
      // An offer going out doesn't restate the deal's own amount — the deal is
      // still worth what it's worth until something is signed.
      await client.query(
        `update deals set updated_at = now(), revision = revision + 1 where id = $1`,
        [deal.id],
      );
      await logActivity(
        client,
        deal,
        actor,
        "offer_sent",
        `Offer sent at $${intent.amountUsd.toLocaleString("en-US")} with ${intent.concessionPct}% concession, expiring in ${intent.expiresInDays} days.`,
        {
          amountUsd: intent.amountUsd,
          concessionPct: intent.concessionPct,
          expiresInDays: intent.expiresInDays,
          body: intent.body,
        },
      );
      return;

    case "request_document":
      await logActivity(
        client,
        deal,
        actor,
        "document_requested",
        `Requested ${intent.docType}: ${intent.reason}`,
        { docType: intent.docType },
      );
      return;

    case "log_note":
      await logActivity(client, deal, actor, "note", intent.body, {});
      return;

    case "flag_risk":
      await logActivity(
        client,
        deal,
        actor,
        "risk_flagged",
        intent.reason,
        { severity: intent.severity },
      );
      return;
  }
}

async function logActivity(
  client: PoolClient,
  deal: RuleDeal,
  actor: string,
  type: string,
  body: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `insert into activity_log (org_id, deal_id, actor, type, body, metadata)
     values ($1, $2, $3, $4, $5, $6::jsonb)`,
    [deal.orgId, deal.id, actor, type, body, JSON.stringify(metadata)],
  );
}
