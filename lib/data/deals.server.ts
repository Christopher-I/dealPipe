/**
 * Server-side deal reads, straight off the record.
 *
 * `lib/data/index.ts` stays as it was — fixtures, safe to import from a client
 * component — and still serves orgs, users and properties, none of which move.
 * Deals do move, so they live in Postgres and are read here.
 */

import type { Activity, Deal, DealStage } from "../../types/domain";
import { query } from "../db/client";
import { listActivitiesForDeal, listActivitiesForOrg } from "./seed";

type DealRow = {
  id: string;
  org_id: string;
  property_id: string;
  name: string;
  stage: DealStage;
  amount_usd: string;
  probability: number;
  owner_id: string;
  expected_close: Date;
  notes: string;
  created_at: Date;
  updated_at: Date;
  revision: number;
};

const SELECT = `
  select id, org_id, property_id, name, stage, amount_usd, probability,
         owner_id, expected_close, notes, created_at, updated_at, revision
    from deals`;

function toDeal(row: DealRow): Deal & { revision: number } {
  return {
    id: row.id,
    orgId: row.org_id,
    propertyId: row.property_id,
    name: row.name,
    stage: row.stage,
    amountUsd: Number(row.amount_usd),
    probability: row.probability,
    ownerId: row.owner_id,
    expectedClose: row.expected_close.toISOString().slice(0, 10),
    notes: row.notes,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    revision: row.revision,
  };
}

export async function listLiveDeals(args: {
  orgId: string;
  stage?: DealStage;
  limit?: number;
}): Promise<(Deal & { revision: number })[]> {
  const rows = await query<DealRow>(
    `${SELECT}
      where org_id = $1 and ($2::text is null or stage = $2)
      order by updated_at desc
      limit $3`,
    [args.orgId, args.stage ?? null, args.limit ?? 500],
  );
  return rows.map(toDeal);
}

export async function getLiveDeal(
  id: string,
): Promise<(Deal & { revision: number }) | null> {
  const rows = await query<DealRow>(`${SELECT} where id = $1`, [id]);
  return rows.length ? toDeal(rows[0]) : null;
}

export type LiveSummary = {
  totalCount: number;
  pipelineValueUsd: number;
  byStage: Record<DealStage, { count: number; valueUsd: number }>;
};

export async function getLiveSummary(orgId: string): Promise<LiveSummary> {
  const rows = await query<{ stage: DealStage; n: string; total: string }>(
    `select stage, count(*)::text as n, coalesce(sum(amount_usd),0)::text as total
       from deals where org_id = $1 group by stage`,
    [orgId],
  );

  const byStage: LiveSummary["byStage"] = {
    sourcing: { count: 0, valueUsd: 0 },
    loi: { count: 0, valueUsd: 0 },
    diligence: { count: 0, valueUsd: 0 },
    closing: { count: 0, valueUsd: 0 },
    closed_won: { count: 0, valueUsd: 0 },
    closed_lost: { count: 0, valueUsd: 0 },
  };

  let totalCount = 0;
  let pipelineValueUsd = 0;
  for (const row of rows) {
    const count = Number(row.n);
    const valueUsd = Number(row.total);
    byStage[row.stage] = { count, valueUsd };
    totalCount += count;
    if (row.stage !== "closed_lost") pipelineValueUsd += valueUsd;
  }

  return { totalCount, pipelineValueUsd, byStage };
}

/**
 * Activity for a deal: everything the agent and the team have done, in front of
 * the seeded history.
 */
export async function listLiveActivity(args: {
  dealId: string;
  limit?: number;
}): Promise<Activity[]> {
  const rows = await query<{
    id: string;
    org_id: string;
    deal_id: string;
    actor: string;
    type: string;
    body: string;
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `select id::text, org_id, deal_id, actor, type, body, metadata, created_at
       from activity_log where deal_id = $1
      order by created_at desc limit $2`,
    [args.dealId, args.limit ?? 40],
  );

  const live: Activity[] = rows.map((r) => ({
    id: `live_${r.id}`,
    orgId: r.org_id,
    dealId: r.deal_id,
    userId: r.actor,
    type: r.type as Activity["type"],
    body: r.body,
    metadata: r.metadata,
    createdAt: r.created_at.toISOString(),
  }));

  return [...live, ...listActivitiesForDeal(args.dealId)];
}

export async function listLiveOrgActivity(args: {
  orgId: string;
  limit?: number;
}): Promise<Activity[]> {
  const rows = await query<{
    id: string;
    org_id: string;
    deal_id: string;
    actor: string;
    type: string;
    body: string;
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `select id::text, org_id, deal_id, actor, type, body, metadata, created_at
       from activity_log where org_id = $1
      order by created_at desc limit $2`,
    [args.orgId, args.limit ?? 20],
  );

  const live: Activity[] = rows.map((r) => ({
    id: `live_${r.id}`,
    orgId: r.org_id,
    dealId: r.deal_id,
    userId: r.actor,
    type: r.type as Activity["type"],
    body: r.body,
    metadata: r.metadata,
    createdAt: r.created_at.toISOString(),
  }));

  const limit = args.limit ?? 20;
  return [...live, ...listActivitiesForOrg(args.orgId, limit)].slice(0, limit);
}
