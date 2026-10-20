/**
 * The write layer, pinned down.
 *
 * Run with:
 *   node --env-file=.env.local --import tsx --test lib/write/write.test.ts
 *
 * Needs Postgres, because the idempotency guarantee *is* a database constraint
 * and a test that mocked it away would be testing nothing. Still no model: the
 * two properties that matter — write once, and never write against state that
 * has moved — are both decided in plain code.
 */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { DEALS } from "../data/seed";
import { getPool, query } from "../db/client";
import { createDraft, getDraft } from "../drafts/index";
import type { Intent } from "../intents/index";
import { factsFor } from "../rules/index";
import { applyIntent } from "./applyIntent";

const deal = DEALS[0];

async function resetDeal() {
  await query("delete from write_ledger where deal_id = $1", [deal.id]);
  await query("delete from agent_drafts where deal_id = $1", [deal.id]);
  await query("delete from activity_log where deal_id = $1", [deal.id]);
  await query("delete from inbound_events where deal_id = $1", [deal.id]);
  await query(
    `update deals
        set stage = 'diligence', amount_usd = 12400000, probability = 65,
            expected_close = '2026-12-01', revision = 1
      where id = $1`,
    [deal.id],
  );
}

async function liveDeal() {
  const [row] = await query<{
    id: string;
    org_id: string;
    stage: string;
    amount_usd: string;
    probability: number;
    expected_close: Date;
  }>(
    `select id, org_id, stage, amount_usd, probability, expected_close
       from deals where id = $1`,
    [deal.id],
  );
  return {
    id: row.id,
    orgId: row.org_id,
    stage: row.stage,
    amountUsd: Number(row.amount_usd),
    probability: row.probability,
    expectedClose: row.expected_close.toISOString().slice(0, 10),
  };
}

const advance: Intent = {
  type: "advance_stage",
  toStage: "closing",
  reason: "Diligence items are cleared and the lender term sheet is signed.",
};

const offer: Intent = {
  type: "draft_offer",
  amountUsd: 12_000_000,
  concessionPct: 3,
  expiresInDays: 14,
  body: "We are pleased to submit the enclosed letter of intent on the terms described.",
  reason: "Rent roll and comparable cap rates support this number.",
};

before(resetDeal);
after(async () => {
  await resetDeal();
  await getPool().end();
});

describe("idempotency", () => {
  it("applies a routine intent once", async () => {
    const result = await applyIntent({
      dealId: deal.id,
      intent: advance,
      actor: "agent",
    });
    assert.equal(result.status, "applied");
    assert.equal((await liveDeal()).stage, "closing");
  });

  it("treats a second wake-up on the same intent as a no-op", async () => {
    const again = await applyIntent({
      dealId: deal.id,
      intent: advance,
      actor: "agent",
    });
    assert.equal(again.status, "duplicate");

    const ledger = await query<{ n: string }>(
      `select count(*)::text as n from write_ledger
        where deal_id = $1 and intent_type = 'advance_stage'`,
      [deal.id],
    );
    assert.equal(ledger[0].n, "1", "one action, one ledger row");

    const activity = await query<{ n: string }>(
      `select count(*)::text as n from activity_log
        where deal_id = $1 and type = 'stage_change'`,
      [deal.id],
    );
    assert.equal(activity[0].n, "1", "and the deal was only moved once");
  });

  it("holds even when the two wake-ups race", async () => {
    await resetDeal();
    const [a, b] = await Promise.all([
      applyIntent({ dealId: deal.id, intent: advance, actor: "agent" }),
      applyIntent({ dealId: deal.id, intent: advance, actor: "agent" }),
    ]);
    const outcomes = [a.status, b.status].sort();
    assert.deepEqual(outcomes, ["applied", "duplicate"]);
  });
});

describe("the approval gate", () => {
  before(resetDeal);

  it("refuses an outbound offer that no human signed", async () => {
    const result = await applyIntent({
      dealId: deal.id,
      intent: offer,
      actor: "agent",
    });
    assert.equal(result.status, "refused");
    assert.ok(
      result.status === "refused" &&
        result.violations.some((v) => v.code === "approval_required"),
    );
  });

  it("applies an approved offer whose facts still hold", async () => {
    const live = await liveDeal();
    const draft = await createDraft({
      orgId: live.orgId,
      dealId: live.id,
      intent: offer,
      facts: factsFor("draft_offer", live),
      rationale: "Priced off the rent roll.",
    });

    const result = await applyIntent({
      dealId: deal.id,
      intent: offer,
      actor: "user_principal",
      draftId: draft.id,
    });
    assert.equal(result.status, "applied");
  });
});

describe("the re-check at approval time", () => {
  before(resetDeal);

  it("refuses an approved draft whose facts moved underneath it", async () => {
    const live = await liveDeal();
    const draft = await createDraft({
      orgId: live.orgId,
      dealId: live.id,
      intent: offer,
      facts: factsFor("draft_offer", live),
      rationale: "Priced off the rent roll.",
    });

    // The world moves while the draft sits in the queue.
    await query("update deals set amount_usd = 11800000 where id = $1", [deal.id]);

    const result = await applyIntent({
      dealId: deal.id,
      intent: offer,
      actor: "user_principal",
      draftId: draft.id,
    });

    assert.equal(result.status, "refused");
    assert.ok(
      result.status === "refused" &&
        result.violations.some((v) => v.code === "facts_drifted"),
      "the write layer itself refuses it, not the UI",
    );
    assert.ok(
      result.status === "refused" &&
        result.drift?.some((d) => d.field === "amountUsd"),
    );

    const ledger = await query<{ n: string }>(
      `select count(*)::text as n from write_ledger
        where deal_id = $1 and intent_type = 'draft_offer'`,
      [deal.id],
    );
    assert.equal(ledger[0].n, "0", "nothing went out");
  });

  it("marks the draft stale and queues a redraft when the record moves", async () => {
    await resetDeal();
    const live = await liveDeal();
    const draft = await createDraft({
      orgId: live.orgId,
      dealId: live.id,
      intent: offer,
      facts: factsFor("draft_offer", live),
      rationale: "Priced off the rent roll.",
    });

    // A routine write through the write layer trips the sweep.
    await applyIntent({
      dealId: deal.id,
      intent: advance,
      actor: "agent",
    });

    const after = await getDraft(draft.id);
    assert.equal(after?.status, "stale");
    assert.ok(after?.drift?.some((d) => d.field === "stage"));

    const events = await query<{ kind: string }>(
      `select kind from inbound_events where deal_id = $1 and kind = 'draft_stale'`,
      [deal.id],
    );
    assert.equal(events.length, 1, "the redraft arrives as an event, like any other wake-up");
  });
});
