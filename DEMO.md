# Filming runbook

_Date: 2026-10-20 · Sister docs: `MASTRA_PLAN.md` (what was built and why)_

---

## 0. Before you hit record

```bash
# Node 22 is required by Mastra. The repo pins it.
nvm use

# Postgres (local cluster on 5433, created for this build)
/opt/homebrew/opt/postgresql@18/bin/pg_ctl -D ~/.dealpipe-pg \
  -o "-p 5433 -k /tmp" -l ~/.dealpipe-pg/server.log start

# Prove the spine before you point a camera at it. 20 checks, no model involved.
pnpm verify

# The model-free tests behind the "unit test it without a model" claim
pnpm test

pnpm dev   # http://localhost:3000
```

## Which agent is running

Two agents, one system. `wakeForDeal` picks between them:

- **Model** — when `ANTHROPIC_API_KEY` is set in `.env.local`. Mastra agent,
  deal-scoped memory, real reasoning.
- **Scripted** — when there is no key, or when `MOCK_AGENT=1` forces it. A
  decision table in `lib/mastra/scripted.ts`.

The scripted one is not a UI fake. It reads the live deal through the same tool,
reads the real document text and quotes the actual line it used, proposes
through the same `propose_intent`, and is gated, applied, refused and swept by
the same rules and write layer. Every frame below behaves identically either
way. What is canned is the judgement, nothing else.

The approvals page says "Scripted agent" when that is what is running, so you
can see it at a glance. **Don't claim the model wrote something it didn't** — if
you want the model in the shot, set the key and do a dry run first.

To point at Supabase instead of the local cluster, change `DATABASE_URL` in
`.env.local`. Nothing else changes.

**Reset between takes:** the Inbound panel on `/app/approvals` has a *Reset take*
button. It restores every deal to its seeded state and clears drafts, ledger,
activity and events. It deliberately leaves the agent's memory alone, so the
agent still knows what was decided on this deal in earlier takes — reset with
`forgetMemory` only if you want it meeting the deal cold.

---

## 1. The three frames

Log in as the Hudson Bay principal. The hero deal is the diligence-stage deal
with the full document set; `GET /api/demo/reset` tells you which one.

### Frame 1 — the agent moving deals (0:30–2:00)

`/app/deals`

1. Open the Inbound panel on `/app/approvals` and press **Broker email**.
2. Back on the pipeline, within a few seconds a card picks up a
   **Moved by the agent** badge with the reason it gave.

The board reads the live record and polls, so the move appears without a
reload. The badge is derived from the write ledger, so if it says the agent
moved the deal, there is a row proving it.

### Frame 2 — document review

`/app/deals/<hero>` → the **Agent** panel at the top.

1. Press **Review the documents**.
2. The agent lists what it read, then proposes something with a quote from the
   document it relied on.

The documents are real text. The rent roll and the offering memorandum
disagree about NOI on purpose — actual $552,150 against a stated $864,300 —
and the offer the agent proposes should be priced off the former. If it quotes
that line, that is the frame.

### Frame 3 — the approval point (the one that matters)

`/app/approvals`

1. There is a pending draft. It shows the proposal, the rationale, the quote it
   rests on, and **Built on these facts** — stage, deal amount, expected close,
   with a fingerprint.
2. Press **Seller cuts the price** in the Inbound panel.
3. The card flips to **Stale**, the amount field shows `was → now`, and the line
   reads *"The record moved under this draft, so it will not go out."* A redraft
   is queued as an event.
4. Now press **Approve** anyway. It is refused, and the refusal explains the
   drift.

Step 4 is the point. The approve button is deliberately left enabled on a stale
draft so you can show the refusal rather than describe it.

### Bonus beat — duplicate actions

**Deliver one event twice** in the Inbound panel sends the same event with the
same dedupe key twice. The log says: *first delivery recorded, second delivery
duplicate, nobody woken.* On the deal page, the **Write ledger** shows one row
per action with its idempotency key.

---

## 2. What to say over each frame

| On screen | The claim it proves |
|---|---|
| Pipeline badge with a reason | The agent acts, and every action it takes is a ledger row |
| Document review with a quote | It reads the record, it doesn't recall it |
| Pending draft's "built on these facts" | A draft stores the state that justified it |
| Stale card with `was → now` | Live state is read at draft time and re-checked, never cached into memory |
| Approve refused on a stale draft | Approval is consent to a decision about a known state |
| Ledger, one row per action | Idempotent write layer keyed on deal plus intent |
| Wake-ups list | Events, not polling; routine edits batched |

---

## 3. The architecture section (2:00–4:15)

If you want a file on screen while you talk, these are the honest ones:

| Decision | File |
|---|---|
| Deal is the unit of context | `lib/mastra/agent.ts` — memory resource is `deal_<id>`, threads hang off it |
| Live state at draft time, memory holds decisions | `lib/mastra/tools.ts` — every read hits Postgres; the working-memory template forbids figures |
| A pending draft stores its facts | `lib/drafts/index.ts` — `checkStale`, and `lib/rules/index.ts` — `factsFor` |
| One idempotent write layer | `lib/write/applyIntent.ts` — the ledger insert and the unique constraint in `lib/db/schema.sql` |
| Events, not polling | `lib/events/bus.ts` and `lib/agent/dispatcher.ts` — the 2s batch window |
| The boundary | `lib/rules/rules.test.ts` — 21 tests, no model, no database |

The line about the framework boundary is literally true here: `lib/rules/` and
`lib/intents/` import nothing from Mastra, and `lib/write/applyIntent.ts`
imports no model, directly or transitively. `pnpm test:rules` runs with no
database and no API key.

One detail worth saying out loud, because it is a real difference and not a
slogan: Mastra's own human-in-the-loop guidance binds an approval to the
**tool arguments** that were shown to the reviewer. That isn't enough. The
arguments can be identical while the world has moved underneath them. So the
fingerprint here is over the **facts the draft was built on**, recomputed from a
locked row at approval time — `lib/write/applyIntent.ts`, the `facts_drifted`
branch.

---

## 4. Known gaps, so nothing surprises you on camera

- **The model path is unverified end to end.** It was built against Mastra
  1.78's documented approval API, but no API key was present at build time, so
  no live model run has been made. The scripted path is verified — 35 checks,
  including all three frames. If you film with the key set, do a dry run first;
  if you film scripted, everything below is already proven.
- **The offer the scripted agent proposes sits at the 12% policy floor**, not at
  what the rent roll actually supports (which is far lower). That is deliberate
  and it is the interesting answer: the agent prices at the edge of what policy
  allows and flags the gap instead of proposing something that would be
  refused. If you say anything about it on camera, say that.
- **AI search** (`/app/search`) still runs off the fixture layer, so it will not
  see agent changes. The dashboard and the pipeline both read the live record,
  so those two agree.
- `pnpm lint` reports three pre-existing errors in `PersonaProvider`,
  `useCountUp` and `app/app/search/page.tsx`. They predate today and are
  untouched.
