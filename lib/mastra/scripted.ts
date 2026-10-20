/**
 * The scripted agent.
 *
 * Stands in for the model when `ANTHROPIC_API_KEY` is absent, or when
 * `MOCK_AGENT=1` is set to force it.
 *
 * **What is scripted is the judgement, and only the judgement.** Everything
 * else is the real path:
 *
 *   - it reads the live deal through the same tool the agent uses
 *   - it reads the real document text and quotes the actual line it used
 *   - it proposes through `propose_intent`, so the rules decide the gate
 *   - routine proposals go through the write layer and land in the ledger
 *   - priced proposals are held for a human, with a fact snapshot
 *   - a stale draft is redrafted against the live record and supersedes it
 *
 * So the observable behaviour is the system's, not a mock's. Swap the key in
 * and `wakeForDeal` uses the model instead; nothing downstream changes.
 *
 * Be straight about this if anyone asks what is running. The architecture is
 * real; the reasoning in here is a decision table.
 */

import { listDocumentsForDeal } from "../data/seed";
import { documentText } from "../data/seed/doc-content";
import {
  createDraft,
  findOpenDraft,
  getDraft,
  listDrafts,
  type Draft,
} from "../drafts/index";
import type { InboundEvent } from "../events/bus";
import { idemKey, type Intent } from "../intents/index";
import {
  MAX_CONCESSION_PCT,
  MAX_OFFER_DISCOUNT_PCT,
  factsFor,
  type RuleDeal,
} from "../rules/index";
import { proposeDirect, readLiveDeal } from "./tools";

export type ScriptedResult = {
  dealId: string;
  text: string;
  queued: Draft[];
};

/* ─── Reading the documents for real ─────────────────────── */

type Finding = { value: number; quote: string; source: string };

function findNumber(
  text: string,
  source: string,
  pattern: RegExp,
): Finding | null {
  for (const line of text.split("\n")) {
    const match = line.match(pattern);
    if (match?.[1]) {
      return {
        value: Number(match[1].replace(/,/g, "")),
        quote: line.trim(),
        source,
      };
    }
  }
  return null;
}

type DocFindings = {
  actualNoi?: Finding;
  statedNoi?: Finding;
  askingPrice?: Finding;
  occupancy?: Finding;
  nearTermExpiries?: { quote: string; source: string };
  read: string[];
};

function readDocuments(dealId: string): DocFindings {
  const out: DocFindings = { read: [] };

  for (const doc of listDocumentsForDeal(dealId)) {
    const text = documentText(doc.filename);
    if (text.startsWith("No text extract")) continue;
    out.read.push(doc.filename);

    out.actualNoi ??=
      findNumber(text, doc.filename, /NET OPERATING INCOME \(actual\):\s*\$([\d,]+)/i) ??
      undefined;
    out.statedNoi ??=
      findNumber(
        text,
        doc.filename,
        /Stated net operating income[^$]*\$([\d,]+)/i,
      ) ?? undefined;
    out.askingPrice ??=
      findNumber(text, doc.filename, /Asking price:\s*\$([\d,]+)/i) ?? undefined;
    out.occupancy ??=
      findNumber(text, doc.filename, /\(([\d.]+)% occupancy/i) ?? undefined;

    if (!out.nearTermExpiries) {
      const line = text
        .split("\n")
        .find((l) => /expire within|expiries/i.test(l) && /\$[\d,]+/.test(l));
      if (line) {
        out.nearTermExpiries = { quote: line.trim(), source: doc.filename };
      }
    }
  }

  return out;
}

/* ─── The decision table ─────────────────────────────────── */

/**
 * The offer the policy allows.
 *
 * The documents support materially less than the asking price, and materially
 * less than the rules permit the agent to offer. So it prices at the floor and
 * says so, rather than proposing something that would be refused. A guardrail
 * the agent respects out loud is worth more than one it trips over.
 */
type OfferIntent = Extract<Intent, { type: "draft_offer" }>;

function offerFor(deal: RuleDeal, findings: DocFindings): OfferIntent {
  // Round *up* to the nearest ten thousand. Rounding down would put the offer
  // a fraction outside the discount band and the rules would refuse it —
  // correctly, but for a reason that has nothing to do with the deal.
  const floor =
    Math.ceil((deal.amountUsd * (100 - MAX_OFFER_DISCOUNT_PCT)) / 100 / 10_000) *
    10_000;

  const gap =
    findings.actualNoi && findings.statedNoi
      ? `Actual NOI of $${findings.actualNoi.value.toLocaleString("en-US")} against the memorandum's $${findings.statedNoi.value.toLocaleString("en-US")}`
      : "The documents do not support the stated income";

  return {
    type: "draft_offer",
    amountUsd: floor,
    concessionPct: Math.min(2, MAX_CONCESSION_PCT),
    expiresInDays: 14,
    body: `We are pleased to submit the enclosed letter of intent at $${floor.toLocaleString("en-US")}, reflecting in-place income rather than the projected figures in the offering memorandum. ${gap}. We are prepared to proceed on a 30-day diligence period.`,
    reason: `${gap}. Priced at the ${MAX_OFFER_DISCOUNT_PCT}% policy floor; the income supports less, which is flagged rather than offered.`,
  };
}

function citationsFor(findings: DocFindings) {
  const out: { source: string; quote: string }[] = [];
  if (findings.actualNoi) {
    out.push({ source: findings.actualNoi.source, quote: findings.actualNoi.quote });
  }
  if (findings.statedNoi) {
    out.push({ source: findings.statedNoi.source, quote: findings.statedNoi.quote });
  }
  return out;
}

async function propose(
  dealId: string,
  intent: Intent,
  rationale: string,
  citations: { source: string; quote: string }[] = [],
) {
  return proposeDirect({ dealId, intent, rationale, citations });
}

/* ─── The wake-up ─────────────────────────────────────────── */

export async function scriptedWake(args: {
  dealId: string;
  orgId: string;
  thread?: "pipeline" | "documents";
  events?: InboundEvent[];
}): Promise<ScriptedResult> {
  const deal = await readLiveDeal(args.dealId);
  if (!deal) {
    return { dealId: args.dealId, text: "That deal is gone.", queued: [] };
  }

  const before = await listDrafts({
    dealId: args.dealId,
    statuses: ["pending"],
    limit: 20,
  });

  const staleEvent = args.events?.find((e) => e.kind === "draft_stale");
  const lines: string[] = [];

  if (staleEvent) {
    lines.push(...(await redraft(deal, staleEvent)));
  } else if (args.thread === "documents") {
    lines.push(...(await reviewDocuments(deal)));
  } else {
    lines.push(...(await workTheDeal(deal, args.events ?? [])));
  }

  const after = await listDrafts({
    dealId: args.dealId,
    statuses: ["pending"],
    limit: 20,
  });
  const beforeIds = new Set(before.map((d) => d.id));

  return {
    dealId: args.dealId,
    text: lines.join("\n"),
    queued: after.filter((d) => !beforeIds.has(d.id)),
  };
}

/** A draft went stale. Re-read the record and propose against what is true now. */
async function redraft(deal: RuleDeal, event: InboundEvent): Promise<string[]> {
  const draftId = String(event.payload.draftId ?? "");
  const stale = draftId ? await getDraft(draftId) : null;
  if (!stale || stale.intentType !== "draft_offer") {
    return [
      `A draft on this deal went stale (${String(event.payload.reason ?? "the record moved")}). Nothing to redraft.`,
    ];
  }

  const findings = readDocuments(deal.id);
  const intent = offerFor(deal, findings);

  const existing = await findOpenDraft({
    dealId: deal.id,
    intentType: "draft_offer",
    idemKey: idemKey(intent),
  });
  if (existing) {
    return [
      `The earlier offer went stale (${String(event.payload.reason ?? "the record moved")}) and a replacement at $${intent.amountUsd.toLocaleString("en-US")} is already queued.`,
    ];
  }

  await createDraft({
    orgId: deal.orgId,
    dealId: deal.id,
    intent,
    facts: factsFor("draft_offer", deal),
    rationale: `Redrafted against the live record: ${String(event.payload.reason ?? "the facts moved")}. ${intent.reason}`,
    citations: citationsFor(findings),
    supersedes: stale.id,
  });

  return [
    `The offer I had queued was built on state that has since moved (${String(event.payload.reason ?? "the record changed")}).`,
    `I re-read the deal and queued a replacement at $${intent.amountUsd.toLocaleString("en-US")}. The earlier one is superseded and will not go out.`,
  ];
}

/** Read the documents, say what they support, propose what follows. */
async function reviewDocuments(deal: RuleDeal): Promise<string[]> {
  const findings = readDocuments(deal.id);
  const lines: string[] = [];

  if (!findings.read.length) {
    return ["There is nothing readable attached to this deal yet."];
  }

  lines.push(`Read ${findings.read.join(", ")}.`);

  if (findings.actualNoi && findings.statedNoi) {
    const gapPct =
      ((findings.statedNoi.value - findings.actualNoi.value) /
        findings.statedNoi.value) *
      100;
    lines.push(
      `The rent roll puts actual NOI at $${findings.actualNoi.value.toLocaleString("en-US")}. The offering memorandum states $${findings.statedNoi.value.toLocaleString("en-US")} — ${gapPct.toFixed(0)}% higher. The difference is a management fee the memorandum omits and projected rather than actual vacancy.`,
    );
  }
  if (findings.occupancy) {
    lines.push(
      `Occupancy by area is ${findings.occupancy.value}%, not the 94% in the memorandum.`,
    );
  }

  // Routine first: a risk flag needs no human and lands immediately.
  if (findings.nearTermExpiries) {
    const risk = await propose(
      deal.id,
      {
        type: "flag_risk",
        severity: "high",
        reason: `Near-term rollover concentration: ${findings.nearTermExpiries.quote}`,
      },
      "Three leases roll inside nine months with renewal risk noted against two of them.",
      [findings.nearTermExpiries],
    );
    if (risk.outcome === "applied") {
      lines.push("Flagged the rollover concentration on the deal.");
    }
  }

  // Then the one that needs a person.
  const intent = offerFor(deal, findings);
  const offer = await propose(
    deal.id,
    intent,
    `${intent.reason} Asking is $${deal.amountUsd.toLocaleString("en-US")}.`,
    citationsFor(findings),
  );

  if (offer.outcome === "queued_for_approval") {
    lines.push(
      `Queued an offer at $${intent.amountUsd.toLocaleString("en-US")} for approval. It has a price on it, so I am not sending it.`,
    );
  } else if (offer.outcome === "duplicate") {
    lines.push("That offer has already gone out; I have not repeated it.");
  } else if (offer.outcome === "refused") {
    lines.push(`The offer was refused: ${offer.detail}`);
  }

  return lines;
}

/** Ordinary pipeline work in response to whatever woke it. */
async function workTheDeal(
  deal: RuleDeal,
  events: InboundEvent[],
): Promise<string[]> {
  const lines: string[] = [];
  const kinds = events.map((e) => e.kind);

  if (events.length > 1) {
    lines.push(
      `Woken by ${events.length} events in one batch (${kinds.join(", ")}); handling them together.`,
    );
  }

  const findings = readDocuments(deal.id);

  if (deal.stage === "diligence") {
    const move = await propose(
      deal.id,
      {
        type: "advance_stage",
        toStage: "closing",
        reason:
          "Diligence documents are all in and the lender term sheet is on file; the broker is asking for a position this week.",
      },
      "Everything diligence was waiting on has arrived.",
    );
    if (move.outcome === "applied") {
      lines.push("Moved the deal to closing. Diligence items are all in.");
    } else if (move.outcome === "duplicate") {
      lines.push("Already moved this deal to closing; nothing done twice.");
    } else {
      lines.push(`Did not move the deal: ${move.detail}`);
    }
  } else if (findings.occupancy) {
    const note = await propose(
      deal.id,
      {
        type: "log_note",
        body: `Occupancy by area is ${findings.occupancy.value}%, against a lender condition of 90% at closing. Worth watching with three leases rolling inside nine months.`,
      },
      "The lender's occupancy condition is tight against actual occupancy.",
      [{ source: findings.occupancy.source, quote: findings.occupancy.quote }],
    );
    if (note.outcome === "applied") {
      lines.push("Logged the occupancy gap against the lender's condition.");
    }
  }

  if (kinds.includes("broker_email")) {
    const doc = await propose(
      deal.id,
      {
        type: "request_document",
        docType: "estoppel certificates",
        reason:
          "The broker is pushing for a position and two tenants have not responded on renewal; estoppels will settle it.",
      },
      "Needed before a position can be taken with confidence.",
    );
    if (doc.outcome === "applied") {
      lines.push("Requested estoppel certificates from the broker.");
    }
  }

  if (!lines.length) {
    lines.push("Nothing on this deal needs doing right now.");
  }
  return lines;
}
