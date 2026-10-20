# DealPipe on Mastra — Build Plan

_Author: CTO build · Date: 2026-10-20 · Sister docs: `SPEC.md`, `DESIGN.md`, `DASHBOARD_FIXES.md`_

---

## Status — 2026-10-20, end of build

Built and verified: the record layer in Postgres, intents, rules, the idempotent
write layer, drafts with fact snapshots, the staleness sweep, the requeue event,
the event bus and dispatcher, the Mastra agent with deal-scoped memory and five
tools, the approval queue UI, agent badges on the pipeline, the document review
panel, and the demo reset.

- `pnpm test` — 28 checks. Rules and write layer. No model.
- `pnpm verify` — 35 checks end to end against Postgres, including all three
  demo frames driven by the scripted agent. No model.
- `pnpm typecheck`, `pnpm build` — clean.

Not verified: a live **model** run, because no `ANTHROPIC_API_KEY` was present
during the build. The scripted agent (`lib/mastra/scripted.ts`) stands in when
there is no key, or under `MOCK_AGENT=1`: same tools, same rules, same drafts,
same write layer, with the judgement replaced by a decision table. It is a
substitute for the model's reasoning, not for any part of the architecture. See
`DEMO.md`.

Two departures from the plan below, both deliberate:

1. **The tool queues the draft, not the suspended run.** Mastra's approval
   interception is used when it fires, but the draft is written by
   `propose_intent` itself, so a gated proposal reaches the queue whether or not
   the framework behaves as documented. The run is attached to the draft
   afterwards. This also means an approval applies correctly even if the agent
   run is gone — the decision lives in the draft, not in the conversation.
2. **There are two agents behind one entry point.** `wakeForDeal` routes to the
   model or to the scripted agent. This was added so the demo runs without a
   key; it also makes the whole proposal path testable with no model in the
   loop, which is the same boundary the architecture argues for.
3. **Humans are held to different rules than the agent.** A person dragging a
   deal on the board can move it backwards or reopen it; the agent cannot, and
   needs approval for anything with money on it. Same write layer, same ledger,
   same sweep — `actorIsHuman` in `lib/rules/index.ts`.

---

## 0. What this doc is

DealPipe V0 is a mock-data CRE pipeline UI. This plan turns it into a working
human-in-the-loop agent system on [Mastra](https://mastra.ai), because the demo
video makes five specific architectural claims and every one of them has to be
verifiably true on screen.

The video is the spec. Three frames have to be filmable, in this order of
importance:

1. **The approval point** — a pending draft, the facts it was built on, that
   draft going stale when live state moves underneath it, requeueing instead of
   going out, and a re-check at approval time.
2. **The pipeline** — the agent moving deals between stages on its own, with a
   stated reason.
3. **Document review** — the agent reading a real document on a deal and
   proposing specific changes, citing what it read.

Frame 1 is the build. Frames 2 and 3 are mostly surfacing work over the same
spine.

### Domain mapping

The client's unit is a **booking**. DealPipe's is a **deal**. The product says
"deal" throughout; the mapping is narrated, not faked. A CRE app with bookings
bolted into it would read as a toy.

| Client's problem | DealPipe equivalent |
|---|---|
| The booking | The deal |
| The email thread | A conversation thread on that deal |
| A discount going stale while pending | Offer terms drafted against a deal amount that moves before approval |
| Duplicate actions when the agent wakes twice | Two wake-ups on one inbound event, both proposing the same intent |

---

## 1. The five decisions, as code

Each row is a claim in the video and the artifact that makes it true.

| # | Decision | Where it lives |
|---|---|---|
| 1 | **The unit of context is the deal, not the thread.** Several conversations share one evidence set without tangling. | Mastra `Memory` with `resource = deal_<id>`, many threads per resource, working memory scoped to the resource |
| 2 | **Live state is read at draft time, never cached into memory.** Memory holds what was decided; the record holds what is true. | Tools read Postgres at call time. Working-memory template has slots for decisions only. The agent has no tool that returns a cached number |
| 3 | **A pending draft stores the facts it was built on.** It goes stale and requeues instead of going out, and approval re-checks against live state. | `agent_drafts.facts` + `facts_hash`, a staleness sweep on every record mutation, and a re-check inside the resume path before any write |
| 4 | **One idempotent write layer keyed on deal + intent.** This is what kills duplicate actions when the agent wakes twice. | `lib/write/applyIntent.ts`, single entry point, `UNIQUE (deal_id, intent_type, idem_key)` in Postgres. Second write returns `duplicate` and changes nothing |
| 5 | **Wake-ups are events, not polling.** Routine edits batch on a short timer. | `inbound_events` rows dispatched on insert, 2s debounce collapsing routine edits into one run |

### The boundary line

Agents, tools and memory in Mastra. Deal rules, pricing and the write layer in
our own code. The test for anything else: **can it be unit tested without
calling a model?** If yes, it does not belong in the framework.

`lib/rules/` and `lib/write/` ship with tests that never instantiate an agent.
That is the proof, not the assertion.

---

## 2. What has to be built

### 2.1 Foundation

- Node 22.13+ (Mastra's floor; the repo is currently on 20.11)
- `@mastra/core`, `@mastra/memory`, `@mastra/pg`, `zod`, Anthropic provider
- Postgres via `DATABASE_URL`. Built against a plain connection string so it
  runs on Supabase or any Postgres with no code change
- `lib/mastra/` (matching the repo's existing `lib/ai-search/` convention,
  rather than Mastra's `src/mastra` scaffold default)

### 2.2 The record layer moves to Postgres

The staleness story is only real if live state can actually change between
draft time and approval time. Mock modules reset every request, so:

- `deals` → Postgres, seeded idempotently from the existing TS seed
- `activity_log` → Postgres, appended by agent and human; seeded activities stay
  historical in TS
- Orgs, users and properties stay in the TS seed. They don't move, and migrating
  them buys nothing
- `lib/data/*` keeps its current async signatures, so no UI component changes

### 2.3 Intents, rules, write layer — all model-free

- `lib/intents/` — the closed set, with zod schemas: `advance_stage`,
  `draft_offer`, `request_document`, `log_note`, `flag_risk`
- `lib/rules/` — pure functions: stage policy, price guardrails,
  `requiresApproval(intent)` (routine edits auto-apply, money and outbound are
  gated), `computeFacts(deal)`, `isStale(draft, liveFacts)`
- `lib/write/` — `applyIntent()`, the only path to a mutation, idempotent on
  `(deal_id, intent_type, idem_key)` where the key is a deterministic hash of
  the semantic payload

### 2.4 Mastra layer

- One agent, deal-scoped memory, instructions that forbid asserting a number it
  did not just read
- Tools: `getDealContext`, `listDealDocuments`, `readDocument`,
  `getComparables`, `proposeIntent`. **`proposeIntent` never writes** — it
  either creates a pending draft or hands a routine intent to the write layer
- Workflow `dealReview`: gather → propose → `suspend()` for approval → on
  resume, re-check facts, then write. Snapshots persist in Postgres, so a
  suspended approval survives a restart

### 2.5 Events

- `inbound_events` table, dispatched on insert, not swept by a cron
- 2s debounce collapsing routine edits into a single run
- Every wake-up is a visible row, which is what makes the duplicate-action demo
  legible on camera

### 2.6 UI for the three frames

- `/app/approvals` — the inbox. Each draft shows its payload, a "built on these
  facts" panel, and a stale state with a diff against live
- Deal detail — agent panel: proposals, decisions, document review trigger
- Kanban — "moved by agent" badge with the stated reason, live refresh
- An honest inbound-event panel for filming (a broker email arriving, a price
  change landing). Real events through the real path, not a mocked UI state

### 2.7 Document content

Seeded documents are filenames only today. Frame 3 needs text the agent can
actually read, so: three authored CRE documents (LOI, rent roll summary, lender
term sheet) attached to the scenario deal.

### 2.8 Demo determinism

`lib/demo/reset.ts` plus a script: truncate agent tables, reseed the scenario,
so every take replays identically.

---

## 3. Build order

Camera-first. If anything gets cut, it is polish on frames 2 and 3, never the
spine or frame 1.

1. Node 22, deps, Postgres up, schema + idempotent seed
2. Intents, rules, write layer, with tests
3. Drafts, facts snapshot, staleness sweep, requeue
4. Mastra agent, tools, deal-scoped memory
5. Approval workflow on suspend/resume, with the re-check in the resume path
6. Event dispatch and debounce
7. Approvals inbox UI (frame 1)
8. Kanban agent moves (frame 2)
9. Document content and review flow (frame 3)
10. Demo reset, scenario rehearsal

---

## 4. Risks

| Risk | Mitigation |
|---|---|
| No `ANTHROPIC_API_KEY` in the repo | **Blocking.** Nothing agentic runs without it |
| Supabase provisioning needs a browser handshake | Build against `DATABASE_URL` on local Postgres now, swap the string when it exists. Zero code change |
| Node 20 → 22 may need a dependency reinstall | Expected, and done first |
| Mastra 1.x API differs from older docs (v0 and legacy workflow examples are both still live and both wrong for us) | Read `node_modules/@mastra/*/dist/docs/` before writing, not the blog |
| Next.js 16 conventions differ from training data | Per `AGENTS.md`, read `node_modules/next/dist/docs/` before writing route handlers or actions |
| Recording today, so no rehearsal against a frozen build | Frame 1 built first and hardened; demo reset so takes are repeatable |

---

## 5. Estimate

Hand-built market value, not AI wall-clock.

**60 to 70 hours.** Revised up from the 55 to 65 quoted before the record layer
moved to Postgres, which was not in the original lean sketch. Everything else is
unchanged.

Excluded at this tier: deploy, observability surfaces, and the written
architecture review as a client-facing document. This file covers the
architecture internally.
