/**
 * Deal rules — stage policy, pricing guardrails, and what the facts of a
 * decision are.
 *
 * Pure functions over plain values. No model, no database, no framework. If a
 * question about a deal can be answered in here, it must be answered in here,
 * because this is the part a reviewer can read and a test can pin down.
 */

import {
  canonicalJson,
  sha256,
  type Intent,
  type IntentType,
} from "../intents/index";

/** The subset of a deal the rules actually read. */
export type RuleDeal = {
  id: string;
  orgId: string;
  stage: string;
  amountUsd: number;
  probability: number;
  expectedClose: string;
};

export const STAGE_ORDER = [
  "sourcing",
  "loi",
  "diligence",
  "closing",
] as const;

export const TERMINAL_STAGES = ["closed_won", "closed_lost"] as const;

/* ─── Stage policy ────────────────────────────────────────── */

export type Violation = { code: string; message: string };

/**
 * A stage move is legal when it steps forward exactly one place in the
 * pipeline, or closes out from the last live stage. No skipping, no reopening
 * something that already closed.
 */
export type ActorOpts = {
  /**
   * A person moving a deal by hand is not an agent proposing a move. People can
   * reopen a deal, pull it back a stage, or close one out early, because they
   * are accountable for it and they are already in the loop. The agent cannot.
   */
  actorIsHuman?: boolean;
};

export function checkStageTransition(
  from: string,
  to: string,
  opts: ActorOpts = {},
): Violation[] {
  if (from === to) {
    return [{ code: "stage_noop", message: `Deal is already at ${to}.` }];
  }
  if (opts.actorIsHuman) return [];
  if ((TERMINAL_STAGES as readonly string[]).includes(from)) {
    return [
      {
        code: "stage_closed",
        message: `Deal is closed (${from}) and cannot be reopened by the agent.`,
      },
    ];
  }
  if ((TERMINAL_STAGES as readonly string[]).includes(to)) {
    return from === "closing"
      ? []
      : [
          {
            code: "stage_close_too_early",
            message: `A deal can only close from closing, not from ${from}.`,
          },
        ];
  }
  const fromIdx = STAGE_ORDER.indexOf(from as (typeof STAGE_ORDER)[number]);
  const toIdx = STAGE_ORDER.indexOf(to as (typeof STAGE_ORDER)[number]);
  if (fromIdx === -1 || toIdx === -1) {
    return [{ code: "stage_unknown", message: `Unknown stage: ${fromIdx === -1 ? from : to}.` }];
  }
  if (toIdx < fromIdx) {
    return [
      {
        code: "stage_backwards",
        message: `The agent does not move deals backwards (${from} → ${to}). A human can.`,
      },
    ];
  }
  if (toIdx - fromIdx > 1) {
    return [
      {
        code: "stage_skip",
        message: `${from} → ${to} skips a stage. One step at a time.`,
      },
    ];
  }
  return [];
}

/* ─── Pricing guardrails ──────────────────────────────────── */

export const MAX_OFFER_DISCOUNT_PCT = 12;
export const MAX_OFFER_PREMIUM_PCT = 5;
export const MAX_CONCESSION_PCT = 5;

export function checkOfferPricing(
  deal: RuleDeal,
  offer: { amountUsd: number; concessionPct: number },
): Violation[] {
  const out: Violation[] = [];
  const deltaPct = ((offer.amountUsd - deal.amountUsd) / deal.amountUsd) * 100;

  if (deltaPct < -MAX_OFFER_DISCOUNT_PCT) {
    out.push({
      code: "offer_too_low",
      message: `Offer is ${Math.abs(deltaPct).toFixed(1)}% below the deal amount; the floor is ${MAX_OFFER_DISCOUNT_PCT}%.`,
    });
  }
  if (deltaPct > MAX_OFFER_PREMIUM_PCT) {
    out.push({
      code: "offer_too_high",
      message: `Offer is ${deltaPct.toFixed(1)}% above the deal amount; the ceiling is ${MAX_OFFER_PREMIUM_PCT}%.`,
    });
  }
  if (offer.concessionPct > MAX_CONCESSION_PCT) {
    out.push({
      code: "concession_too_high",
      message: `Concession of ${offer.concessionPct}% exceeds the ${MAX_CONCESSION_PCT}% cap.`,
    });
  }
  return out;
}

/* ─── Approval gate ───────────────────────────────────────── */

export type Gate = "auto" | "human";

/**
 * What needs a human.
 *
 * Money and anything outbound is gated. Routine bookkeeping is not, which is
 * what makes batching worth having: a run that only logs notes and requests
 * documents never touches the queue.
 */
export function gateFor(
  intent: Intent,
  opts: ActorOpts = {},
): { gate: Gate; why: string } {
  // The gate exists because the agent is not a person. When a person is the one
  // acting, the human is already in the loop.
  if (opts.actorIsHuman) {
    return { gate: "auto", why: "A person did this themselves." };
  }
  switch (intent.type) {
    case "draft_offer":
      return { gate: "human", why: "Outbound offer with a price on it." };
    case "advance_stage":
      return (TERMINAL_STAGES as readonly string[]).includes(intent.toStage)
        ? { gate: "human", why: "Closing a deal is not reversible." }
        : { gate: "auto", why: "Routine pipeline movement inside policy." };
    case "request_document":
    case "log_note":
    case "flag_risk":
      return { gate: "auto", why: "Internal bookkeeping, nothing leaves the building." };
  }
}

export type Evaluation = {
  ok: boolean;
  gate: Gate;
  why: string;
  violations: Violation[];
};

/** The single policy entry point: is this intent allowed, and who signs it off? */
export function evaluateIntent(
  deal: RuleDeal,
  intent: Intent,
  opts: ActorOpts = {},
): Evaluation {
  const violations: Violation[] = [];

  if (intent.type === "advance_stage") {
    violations.push(...checkStageTransition(deal.stage, intent.toStage, opts));
  }
  if (intent.type === "draft_offer") {
    violations.push(...checkOfferPricing(deal, intent));
    if (
      !opts.actorIsHuman &&
      (TERMINAL_STAGES as readonly string[]).includes(deal.stage)
    ) {
      violations.push({
        code: "offer_on_closed_deal",
        message: `Deal is ${deal.stage}; no offer can go out on it.`,
      });
    }
  }

  const { gate, why } = gateFor(intent, opts);
  return { ok: violations.length === 0, gate, why, violations };
}

/* ─── Facts: what a decision was built on ────────────────── */

export type Facts = Record<string, string | number>;

/**
 * The facts an intent of this type depends on.
 *
 * Deliberately narrow and per-intent. Snapshotting the whole deal would make
 * every unrelated edit invalidate every pending draft, and a queue that cries
 * wolf gets approved blind. A note doesn't depend on anything, so a note never
 * goes stale.
 */
export function factsFor(intentType: IntentType, deal: RuleDeal): Facts {
  switch (intentType) {
    case "draft_offer":
      return {
        stage: deal.stage,
        amountUsd: deal.amountUsd,
        expectedClose: deal.expectedClose,
      };
    case "advance_stage":
    case "request_document":
    case "flag_risk":
      return { stage: deal.stage };
    case "log_note":
      return {};
  }
}

export function hashFacts(facts: Facts): string {
  return sha256(canonicalJson(facts));
}

export type FactDrift = {
  field: string;
  was: string | number;
  now: string | number;
};

/** Field-by-field difference between the facts a draft was built on and now. */
export function diffFacts(before: Facts, after: Facts): FactDrift[] {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: FactDrift[] = [];
  for (const field of fields) {
    const was = before[field];
    const now = after[field];
    if (was !== now) {
      out.push({ field, was: was ?? "—", now: now ?? "—" });
    }
  }
  return out.sort((a, b) => (a.field < b.field ? -1 : 1));
}

/** Plain-English drift, for the queue UI and the decline reason given to the model. */
export function describeDrift(drift: FactDrift[]): string {
  return drift
    .map((d) => {
      const fmt = (v: string | number) =>
        typeof v === "number" ? `$${v.toLocaleString("en-US")}` : String(v).replace(/_/g, " ");
      return `${d.field} was ${fmt(d.was)}, now ${fmt(d.now)}`;
    })
    .join("; ");
}
