/**
 * The rules, pinned down.
 *
 * Run with: node --test lib/rules/rules.test.ts
 *
 * No model, no database, no framework, no network. If a decision about a deal
 * can't be tested like this, it's in the wrong place.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canonicalJson, idemKey, type Intent } from "../intents/index";
import {
  checkOfferPricing,
  checkStageTransition,
  diffFacts,
  evaluateIntent,
  factsFor,
  gateFor,
  hashFacts,
  type RuleDeal,
} from "./index";

const deal: RuleDeal = {
  id: "deal_1",
  orgId: "org_hudson",
  stage: "diligence",
  amountUsd: 12_400_000,
  probability: 65,
  expectedClose: "2026-12-01",
};

describe("stage policy", () => {
  it("allows a single step forward", () => {
    assert.deepEqual(checkStageTransition("loi", "diligence"), []);
  });

  it("refuses to skip a stage", () => {
    const [v] = checkStageTransition("sourcing", "diligence");
    assert.equal(v.code, "stage_skip");
  });

  it("refuses to move backwards", () => {
    const [v] = checkStageTransition("diligence", "loi");
    assert.equal(v.code, "stage_backwards");
  });

  it("refuses to reopen a closed deal", () => {
    const [v] = checkStageTransition("closed_won", "closing");
    assert.equal(v.code, "stage_closed");
  });

  it("only closes out from closing", () => {
    assert.deepEqual(checkStageTransition("closing", "closed_won"), []);
    const [v] = checkStageTransition("diligence", "closed_won");
    assert.equal(v.code, "stage_close_too_early");
  });
});

describe("offer pricing", () => {
  it("accepts an offer inside the band", () => {
    assert.deepEqual(
      checkOfferPricing(deal, { amountUsd: 11_800_000, concessionPct: 3 }),
      [],
    );
  });

  it("rejects an offer below the floor", () => {
    const codes = checkOfferPricing(deal, {
      amountUsd: 10_000_000,
      concessionPct: 0,
    }).map((v) => v.code);
    assert.ok(codes.includes("offer_too_low"));
  });

  it("rejects an offer above the ceiling", () => {
    const codes = checkOfferPricing(deal, {
      amountUsd: 14_000_000,
      concessionPct: 0,
    }).map((v) => v.code);
    assert.ok(codes.includes("offer_too_high"));
  });

  it("caps concessions", () => {
    const codes = checkOfferPricing(deal, {
      amountUsd: 12_400_000,
      concessionPct: 9,
    }).map((v) => v.code);
    assert.ok(codes.includes("concession_too_high"));
  });
});

describe("the approval gate", () => {
  it("gates anything with a price on it", () => {
    const intent: Intent = {
      type: "draft_offer",
      amountUsd: 12_000_000,
      concessionPct: 2,
      expiresInDays: 14,
      body: "We are pleased to submit the enclosed letter of intent.",
      reason: "Rent roll supports the price at this cap rate.",
    };
    assert.equal(gateFor(intent).gate, "human");
    assert.equal(evaluateIntent(deal, intent).gate, "human");
  });

  it("lets routine pipeline movement through", () => {
    const intent: Intent = {
      type: "advance_stage",
      toStage: "closing",
      reason: "Diligence items are all cleared and the lender term sheet is in.",
    };
    const evaluation = evaluateIntent(deal, intent);
    assert.equal(evaluation.gate, "auto");
    assert.equal(evaluation.ok, true);
  });

  it("gates closing a deal out, because it is not reversible", () => {
    const closing: RuleDeal = { ...deal, stage: "closing" };
    const intent: Intent = {
      type: "advance_stage",
      toStage: "closed_won",
      reason: "Funds have settled and the deed is recorded.",
    };
    assert.equal(evaluateIntent(closing, intent).gate, "human");
  });

  it("never lets an offer go out on a closed deal", () => {
    const closed: RuleDeal = { ...deal, stage: "closed_lost" };
    const evaluation = evaluateIntent(closed, {
      type: "draft_offer",
      amountUsd: 12_000_000,
      concessionPct: 1,
      expiresInDays: 10,
      body: "We are pleased to submit the enclosed letter of intent.",
      reason: "Seller came back to the table after the retrade.",
    });
    assert.equal(evaluation.ok, false);
    assert.ok(evaluation.violations.some((v) => v.code === "offer_on_closed_deal"));
  });
});

describe("idempotency keys", () => {
  const base: Intent = {
    type: "advance_stage",
    toStage: "closing",
    reason: "Diligence cleared, lender term sheet received.",
  };

  it("is stable when the model words its reasoning differently", () => {
    const reworded: Intent = {
      ...base,
      reason: "All diligence items closed out and the lender has issued terms.",
    };
    assert.equal(idemKey(base), idemKey(reworded));
  });

  it("changes when the action itself changes", () => {
    assert.notEqual(idemKey(base), idemKey({ ...base, toStage: "diligence" }));
  });

  it("ignores key order", () => {
    assert.equal(
      canonicalJson({ a: 1, b: { c: 2, d: 3 } }),
      canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });

  it("distinguishes two offers at different prices", () => {
    const offer = (amountUsd: number): Intent => ({
      type: "draft_offer",
      amountUsd,
      concessionPct: 3,
      expiresInDays: 14,
      body: "We are pleased to submit the enclosed letter of intent.",
      reason: "Supported by the rent roll and comparable cap rates.",
    });
    assert.notEqual(idemKey(offer(12_000_000)), idemKey(offer(11_500_000)));
  });
});

describe("facts and drift", () => {
  it("snapshots only what the intent depends on", () => {
    assert.deepEqual(factsFor("advance_stage", deal), { stage: "diligence" });
    assert.deepEqual(factsFor("draft_offer", deal), {
      stage: "diligence",
      amountUsd: 12_400_000,
      expectedClose: "2026-12-01",
    });
  });

  it("a note depends on nothing, so a note never goes stale", () => {
    const facts = factsFor("log_note", deal);
    const moved: RuleDeal = { ...deal, amountUsd: 9_000_000, stage: "closing" };
    assert.deepEqual(diffFacts(facts, factsFor("log_note", moved)), []);
  });

  it("an offer goes stale when the amount moves underneath it", () => {
    const before = factsFor("draft_offer", deal);
    const after = factsFor("draft_offer", { ...deal, amountUsd: 11_800_000 });
    const drift = diffFacts(before, after);
    assert.equal(drift.length, 1);
    assert.deepEqual(drift[0], {
      field: "amountUsd",
      was: 12_400_000,
      now: 11_800_000,
    });
    assert.notEqual(hashFacts(before), hashFacts(after));
  });

  it("an unrelated edit does not invalidate a pending offer", () => {
    const before = factsFor("draft_offer", deal);
    const after = factsFor("draft_offer", { ...deal, probability: 80 });
    assert.deepEqual(diffFacts(before, after), []);
    assert.equal(hashFacts(before), hashFacts(after));
  });
});
