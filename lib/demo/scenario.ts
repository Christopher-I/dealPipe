/**
 * The demo scenario.
 *
 * Filming needs takes that replay identically, so this resets the agent's world
 * to a known state and puts the hero deal where the documents make sense: the
 * offering memorandum asks $12,900,000, the rent roll disagrees with it about
 * NOI, and the deal sits in diligence where an offer is the obvious next move.
 *
 * Nothing in here is special-cased in the product. It writes ordinary rows and
 * then gets out of the way.
 */

import { DEALS, listDocumentsForDeal } from "../data/seed";
import { query } from "../db/client";

export const HERO_AMOUNT_USD = 12_900_000;
export const HERO_EXPECTED_CLOSE = "2026-12-01";

const WANTED_DOCS = ["Rent Roll.xlsx", "Offering Memorandum.pdf"];

/**
 * The deal to film on: one that actually has the documents the agent needs to
 * read, preferring one that has all of them.
 */
export function heroDealId(orgId: string): string {
  const candidates = DEALS.filter(
    (d) => d.orgId === orgId && d.stage === "diligence",
  );
  const pool = candidates.length
    ? candidates
    : DEALS.filter((d) => d.orgId === orgId);

  const scored = pool
    .map((deal) => {
      const names = listDocumentsForDeal(deal.id).map((d) => d.filename);
      const score = WANTED_DOCS.filter((w) => names.includes(w)).length;
      return { deal, score };
    })
    .sort((a, b) => b.score - a.score || a.deal.id.localeCompare(b.deal.id));

  return scored[0]?.deal.id ?? pool[0]?.id ?? DEALS[0].id;
}

export type ResetResult = {
  orgId: string;
  heroDealId: string;
  dealsRestored: number;
};

/**
 * Clears everything the agent has done and puts the deals back as seeded.
 *
 * Mastra's own tables are left alone deliberately — wiping the agent's memory
 * between takes would mean filming an agent that has never worked this deal
 * before. Pass `forgetMemory` when that is what you want.
 */
export async function resetScenario(args: {
  orgId: string;
  forgetMemory?: boolean;
}): Promise<ResetResult> {
  const { orgId } = args;

  await query("delete from agent_drafts where org_id = $1", [orgId]);
  await query("delete from write_ledger where org_id = $1", [orgId]);
  await query("delete from activity_log where org_id = $1", [orgId]);
  await query("delete from inbound_events where org_id = $1", [orgId]);

  const seeded = DEALS.filter((d) => d.orgId === orgId);
  for (const deal of seeded) {
    await query(
      `update deals
          set stage = $2, amount_usd = $3, probability = $4,
              expected_close = $5::date, notes = $6, updated_at = now(), revision = 1
        where id = $1`,
      [
        deal.id,
        deal.stage,
        deal.amountUsd,
        deal.probability,
        deal.expectedClose,
        deal.notes,
      ],
    );
  }

  const hero = heroDealId(orgId);
  await query(
    `update deals
        set stage = 'diligence', amount_usd = $2, probability = 65,
            expected_close = $3::date, updated_at = now(), revision = 1
      where id = $1`,
    [hero, HERO_AMOUNT_USD, HERO_EXPECTED_CLOSE],
  );

  if (args.forgetMemory) {
    // Mastra owns these tables; clearing them is a blunt instrument and only
    // right when you want the agent to meet the deal for the first time.
    await query(
      `delete from mastra_messages where thread_id like $1`,
      [`deal_%`],
    ).catch(() => undefined);
    await query(`delete from mastra_threads where resource_id like $1`, [
      `deal_%`,
    ]).catch(() => undefined);
    await query(`delete from mastra_resources where id like $1`, [
      `deal_%`,
    ]).catch(() => undefined);
  }

  return { orgId, heroDealId: hero, dealsRestored: seeded.length };
}
