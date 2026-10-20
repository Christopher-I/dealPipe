/**
 * End-to-end check of the agent spine, without the model.
 *
 * Exercises: idempotent writes, the approval gate, the staleness sweep, the
 * re-check at approval time, and the requeue event.
 */

import { heroDealId, resetScenario } from "../lib/demo/scenario";
import { getPool, query } from "../lib/db/client";
import {
  createDraft,
  getDraft,
  listDrafts,
} from "../lib/drafts/index";
import { listEvents } from "../lib/events/bus";
import type { Intent } from "../lib/intents/index";
import { factsFor } from "../lib/rules/index";
import { applyIntent } from "../lib/write/applyIntent";
import { applyExternalUpdate } from "../lib/write/external";
import { approveDraft, wakeForDeal } from "../lib/mastra/run";
import { scriptedWake } from "../lib/mastra/scripted";
import { proposeDirect, readLiveDeal } from "../lib/mastra/tools";

const ORG = "org_hudson";
const out: string[] = [];
const say = (ok: boolean, line: string) =>
  out.push(`${ok ? "PASS" : "FAIL"}  ${line}`);

async function main() {
  const reset = await resetScenario({ orgId: ORG });
  const dealId = heroDealId(ORG);
  say(reset.heroDealId === dealId, `scenario reset, hero deal ${dealId}`);

  const before = await readLiveDeal(dealId);
  say(
    before?.stage === "diligence" && before?.amountUsd === 12_900_000,
    `hero deal starts at diligence / $12,900,000 (got ${before?.stage} / ${before?.amountUsd})`,
  );

  /* 1. Idempotency on a human write ------------------------------------- */
  const move: Intent = {
    type: "advance_stage",
    toStage: "closing",
    reason: "Diligence cleared; moving to closing for the demo check.",
  };
  const first = await applyIntent({
    dealId,
    intent: move,
    actor: "user_principal",
    actorIsHuman: true,
  });
  const second = await applyIntent({
    dealId,
    intent: move,
    actor: "user_principal",
    actorIsHuman: true,
  });
  say(
    first.status === "applied" && second.status === "duplicate",
    `same write twice → ${first.status}, then ${second.status}`,
  );

  const ledgerRows = await query<{ n: string }>(
    `select count(*)::text as n from write_ledger where deal_id = $1 and intent_type = 'advance_stage'`,
    [dealId],
  );
  say(ledgerRows[0].n === "1", `one ledger row for that action (got ${ledgerRows[0].n})`);

  /* 2. The gate --------------------------------------------------------- */
  await resetScenario({ orgId: ORG });
  const live = (await readLiveDeal(dealId))!;
  const offer: Intent = {
    type: "draft_offer",
    amountUsd: 12_100_000,
    concessionPct: 2,
    expiresInDays: 14,
    body: "We are pleased to submit the enclosed letter of intent on the terms described.",
    reason: "Actual NOI in the rent roll does not support the asking price.",
  };
  const ungated = await applyIntent({ dealId, intent: offer, actor: "agent" });
  say(
    ungated.status === "refused" &&
      ungated.violations.some((v) => v.code === "approval_required"),
    `agent cannot send an offer unapproved → ${ungated.status}`,
  );

  /* 3. Sweep + requeue -------------------------------------------------- */
  const draft = await createDraft({
    orgId: ORG,
    dealId,
    intent: offer,
    facts: factsFor("draft_offer", live),
    rationale: "Priced off actual NOI of $552,150, not the memorandum's $864,300.",
    citations: [
      {
        source: "Rent Roll.xlsx",
        quote: "NET OPERATING INCOME (actual): $552,150",
      },
    ],
  });
  say(draft.status === "pending", `draft queued, fingerprint ${draft.factsHash.slice(0, 12)}`);

  const external = await applyExternalUpdate({
    dealId,
    kind: "price_change",
    fields: { amountUsd: 12_280_000 },
    body: "Seller cut the asking price.",
    source: "broker",
    dedupeKey: `verify_price_${dealId}`,
  });
  say(
    external.status === "applied" && external.staled === 1,
    `price change staled ${external.status === "applied" ? external.staled : "?"} pending draft(s)`,
  );

  const swept = await getDraft(draft.id);
  say(
    swept?.status === "stale" && Boolean(swept.drift?.length),
    `draft marked stale with drift on ${swept?.drift?.map((d) => d.field).join(", ")}`,
  );

  const events = await listEvents({ dealId, limit: 10 });
  say(
    events.some((e) => e.kind === "draft_stale"),
    "requeue arrived as an event, like any other wake-up",
  );

  const repeat = await applyExternalUpdate({
    dealId,
    kind: "price_change",
    fields: { amountUsd: 12_280_000 },
    body: "Seller cut the asking price.",
    source: "broker",
    dedupeKey: `verify_price_${dealId}`,
  });
  say(repeat.status === "duplicate", `redelivered price change → ${repeat.status}`);

  /* 4. The re-check at approval time ------------------------------------ */
  const stale = await approveDraft({ draftId: draft.id, by: "user_principal" });
  say(
    stale.status === "refused" || stale.status === "stale",
    `approving a stale draft → ${stale.status}`,
  );

  const offerLedger = await query<{ n: string }>(
    `select count(*)::text as n from write_ledger where deal_id = $1 and intent_type = 'draft_offer'`,
    [dealId],
  );
  say(offerLedger[0].n === "0", `nothing went out (offer ledger rows: ${offerLedger[0].n})`);

  /* 5. A sound draft applies -------------------------------------------- */
  const nowLive = (await readLiveDeal(dealId))!;
  const fresh = await createDraft({
    orgId: ORG,
    dealId,
    intent: { ...offer, amountUsd: 11_900_000 },
    facts: factsFor("draft_offer", nowLive),
    rationale: "Redrafted against the reduced asking price.",
    supersedes: draft.id,
  });
  const applied = await approveDraft({ draftId: fresh.id, by: "user_principal" });
  say(applied.status === "applied", `redrafted offer approved → ${applied.status}`);

  const supersededDraft = await getDraft(draft.id);
  say(
    supersededDraft?.status === "superseded",
    `the stale draft was superseded (got ${supersededDraft?.status})`,
  );

  const finalDrafts = await listDrafts({ dealId, limit: 10 });
  say(
    finalDrafts.filter((d) => d.status === "pending").length === 0,
    "queue is clear",
  );

  /* 6. The agent's own tool, without the model -------------------------- */
  // propose_intent is an ordinary function. Calling it directly exercises the
  // exact path a model takes, minus the model.
  await resetScenario({ orgId: ORG });

  const routine = await proposeDirect({
    dealId,
    intent: {
      type: "log_note",
      body: "Rent roll shows three leases expiring inside nine months.",
    },
    rationale: "Worth recording before the offer goes together.",
  });
  say(
    routine.outcome === "applied",
    `routine proposal applies with no human → ${routine.outcome}`,
  );

  const gated = await proposeDirect({
    dealId,
    intent: offer,
    rationale: "Actual NOI of $552,150 does not support the asking price.",
    citations: [
      { source: "Rent Roll.xlsx", quote: "NET OPERATING INCOME (actual): $552,150" },
    ],
  });
  say(
    gated.outcome === "queued_for_approval",
    `priced proposal is held for a human → ${gated.outcome}`,
  );

  const queued = await listDrafts({ dealId, statuses: ["pending"], limit: 5 });
  say(
    queued.length === 1 && queued[0].citations.length === 1,
    `it reached the queue with its citation (${queued.length} draft, ${queued[0]?.citations.length ?? 0} citation)`,
  );

  const repeatProposal = await proposeDirect({
    dealId,
    intent: offer,
    rationale: "Same proposal, second wake-up.",
  });
  const stillOne = await listDrafts({ dealId, statuses: ["pending"], limit: 5 });
  say(
    repeatProposal.outcome === "queued_for_approval" && stillOne.length === 1,
    `a second wake-up proposing the same thing does not double the queue (${stillOne.length} draft)`,
  );

  const approvedByHuman = await approveDraft({
    draftId: queued[0].id,
    by: "user_principal",
  });
  say(
    approvedByHuman.status === "applied",
    `approved proposal is written → ${approvedByHuman.status}`,
  );

  /* 7. The three frames, driven by the scripted agent ------------------- */
  // Same tools, same rules, same write layer. Only the judgement is scripted,
  // so this is the demo path end to end with no model and no browser.
  await resetScenario({ orgId: ORG });

  // Frame 1 — the agent moves a deal.
  // Through the real entry point, so the mode routing is part of the check.
  const wake1 = await wakeForDeal({
    dealId,
    orgId: ORG,
    prompt: "A broker email arrived on this deal.",
    thread: "pipeline",
    events: [
      {
        id: "0",
        orgId: ORG,
        dealId,
        kind: "broker_email",
        payload: { subject: "Position this week?" },
        receivedAt: new Date().toISOString(),
      },
    ],
  });
  const moved = await readLiveDeal(dealId);
  say(
    moved?.stage === "closing",
    `frame 1: agent moved the deal to ${moved?.stage}`,
  );

  const agentLedger = await query<{ source: string }>(
    `select source from write_ledger where deal_id = $1 and intent_type = 'advance_stage'`,
    [dealId],
  );
  say(
    agentLedger.length === 1 && agentLedger[0].source.startsWith("agent"),
    `frame 1: one ledger row, written by ${agentLedger[0]?.source}`,
  );
  say(wake1.mode === "scripted", `frame 1: ran in ${wake1.mode} mode`);

  const wake1again = await scriptedWake({
    dealId,
    orgId: ORG,
    thread: "pipeline",
    events: [
      {
        id: "0",
        orgId: ORG,
        dealId,
        kind: "broker_email",
        payload: {},
        receivedAt: new Date().toISOString(),
      },
    ],
  });
  const ledgerAfterRepeat = await query<{ n: string }>(
    `select count(*)::text as n from write_ledger where deal_id = $1 and intent_type = 'advance_stage'`,
    [dealId],
  );
  say(
    ledgerAfterRepeat[0].n === "1",
    `frame 1: woken twice, still one move (${wake1again.text.split("\n")[0].slice(0, 60)}…)`,
  );

  // Frame 2 — document review.
  await resetScenario({ orgId: ORG });
  const wake2 = await scriptedWake({ dealId, orgId: ORG, thread: "documents" });
  say(
    /Rent Roll|Offering Memorandum/.test(wake2.text),
    "frame 2: said which documents it read",
  );
  say(
    /552,150/.test(wake2.text) && /864,300/.test(wake2.text),
    "frame 2: quoted both NOI figures from the real document text",
  );

  const reviewDrafts = await listDrafts({
    dealId,
    statuses: ["pending"],
    limit: 5,
  });
  const offerDraft = reviewDrafts.find((d) => d.intentType === "draft_offer");
  say(
    Boolean(offerDraft) && (offerDraft?.citations.length ?? 0) >= 1,
    `frame 2: offer queued with ${offerDraft?.citations.length ?? 0} citation(s)`,
  );
  say(
    offerDraft?.citations.some((c) => c.quote.includes("552,150")) ?? false,
    "frame 2: the citation is the actual line from the rent roll",
  );

  const risk = await query<{ n: string }>(
    `select count(*)::text as n from activity_log where deal_id = $1 and type = 'risk_flagged'`,
    [dealId],
  );
  say(risk[0].n === "1", "frame 2: the routine risk flag applied without a human");

  // Frame 3 — stale, requeue, refusal, redraft.
  const priceCut = await applyExternalUpdate({
    dealId,
    kind: "price_change",
    fields: { amountUsd: 12_280_000 },
    body: "Seller cut the asking price.",
    source: "broker",
    dedupeKey: `frame3_${dealId}`,
  });
  say(
    priceCut.status === "applied" && priceCut.staled === 1,
    "frame 3: the price cut staled the queued offer",
  );

  const refused = await approveDraft({
    draftId: offerDraft!.id,
    by: "user_principal",
  });
  say(refused.status === "stale", `frame 3: approving it is refused → ${refused.status}`);

  const staleEvents = await listEvents({ dealId, limit: 10 });
  const requeue = staleEvents.find((e) => e.kind === "draft_stale");
  say(Boolean(requeue), "frame 3: a requeue event was raised");

  const wake3 = await scriptedWake({
    dealId,
    orgId: ORG,
    thread: "pipeline",
    events: requeue ? [requeue] : [],
  });
  say(
    /superseded|replacement/.test(wake3.text),
    "frame 3: the agent redrafted against the live record",
  );

  const redrafted = (
    await listDrafts({ dealId, statuses: ["pending"], limit: 5 })
  ).find((d) => d.intentType === "draft_offer");
  const supersededNow = await getDraft(offerDraft!.id);
  say(
    Boolean(redrafted) &&
      redrafted!.id !== offerDraft!.id &&
      supersededNow?.status === "superseded",
    `frame 3: replacement queued at $${redrafted?.intent.type === "draft_offer" ? redrafted.intent.amountUsd.toLocaleString("en-US") : "?"}, original superseded`,
  );

  const finalApproval = await approveDraft({
    draftId: redrafted!.id,
    by: "user_principal",
  });
  say(
    finalApproval.status === "applied",
    `frame 3: the replacement approves cleanly → ${finalApproval.status}`,
  );

  await resetScenario({ orgId: ORG });
  console.log(out.join("\n"));
  const failures = out.filter((l) => l.startsWith("FAIL")).length;
  console.log(`\n${out.length - failures}/${out.length} checks passed`);
  await getPool().end();
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  // Print what passed before the failure; a bare stack trace hides the progress.
  if (out.length) console.log(out.join("\n"));
  console.error("\n", err);
  process.exit(1);
});
