-- DealPipe record layer.
--
-- Everything in here is "what is true". Memory holds what was decided; this
-- holds the record. Mastra owns its own `mastra_*` tables and creates them
-- itself — nothing below touches them.

-- The live deal record. Seeded from lib/data/seed/deals.ts on first run, then
-- mutated only through lib/write/applyIntent.ts.
create table if not exists deals (
  id             text primary key,
  org_id         text not null,
  property_id    text not null,
  name           text not null,
  stage          text not null,
  amount_usd     bigint not null,
  probability    integer not null,
  owner_id       text not null,
  expected_close date not null,
  notes          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  revision       integer not null default 1
);

create index if not exists deals_org_idx on deals (org_id);
create index if not exists deals_stage_idx on deals (org_id, stage);

-- Append-only. Seeded history stays in the TS seed; everything the agent or a
-- human does from here lands as a row.
create table if not exists activity_log (
  id         bigserial primary key,
  org_id     text not null,
  deal_id    text not null references deals (id) on delete cascade,
  actor      text not null,
  type       text not null,
  body       text not null,
  metadata   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists activity_log_deal_idx on activity_log (deal_id, created_at desc);

-- Wake-ups are events, not polling. Every reason the agent ran is a row here.
create table if not exists inbound_events (
  id            bigserial primary key,
  org_id        text not null,
  deal_id       text not null references deals (id) on delete cascade,
  kind          text not null,
  payload       jsonb not null default '{}'::jsonb,
  dedupe_key    text,
  received_at   timestamptz not null default now(),
  dispatched_at timestamptz,
  batch_id      text,
  run_id        text
);

create index if not exists inbound_events_pending_idx
  on inbound_events (deal_id, received_at)
  where dispatched_at is null;

-- Two deliveries of the same real-world event collapse to one row, which is the
-- first of two defences against duplicate action. The second is write_ledger.
create unique index if not exists inbound_events_dedupe_idx
  on inbound_events (dedupe_key)
  where dedupe_key is not null;

-- A proposal waiting on a human, plus the facts it was built on.
--
-- status:
--   pending     awaiting a human
--   stale       live state moved under it; not sendable, a replacement is queued
--   superseded  a fresher draft replaced it
--   applied     approved and written through the write layer
--   rejected    a human declined it
create table if not exists agent_drafts (
  id           text primary key,
  org_id       text not null,
  deal_id      text not null references deals (id) on delete cascade,
  intent_type  text not null,
  payload      jsonb not null,
  facts        jsonb not null,
  facts_hash   text not null,
  status       text not null default 'pending',
  rationale    text not null default '',
  citations    jsonb not null default '[]'::jsonb,
  drift        jsonb,
  run_id       text,
  tool_call_id text,
  supersedes   text,
  created_at   timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   text
);

create index if not exists agent_drafts_queue_idx
  on agent_drafts (deal_id, status, created_at desc);

-- The write ledger. Every mutation that has ever been applied, keyed so a
-- second attempt at the same intent is provably a no-op rather than a second
-- action. This constraint is the whole defence against an agent that wakes
-- twice.
create table if not exists write_ledger (
  id          bigserial primary key,
  org_id      text not null,
  deal_id     text not null references deals (id) on delete cascade,
  intent_type text not null,
  idem_key    text not null,
  payload     jsonb not null,
  source      text not null,
  draft_id    text,
  applied_at  timestamptz not null default now(),
  constraint write_ledger_idem unique (deal_id, intent_type, idem_key)
);

create index if not exists write_ledger_deal_idx on write_ledger (deal_id, applied_at desc);
