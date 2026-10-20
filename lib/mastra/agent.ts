/**
 * The agent.
 *
 * This file is the whole of what lives inside the framework: an agent, its
 * tools, and its memory. Deal rules, pricing, the approval gate and the write
 * layer are all outside it, in plain TypeScript, tested without a model.
 *
 * Memory is scoped to the **deal**, not to a conversation. Several threads —
 * pipeline work, document review — share one resource, so they see the same
 * decisions without being the same conversation.
 */

import { Agent } from "@mastra/core/agent";
import { Memory } from "@mastra/memory";
import { PostgresStore } from "@mastra/pg";

import { dealTools } from "./tools";

export const MODEL = "anthropic/claude-opus-5-5";

type Globals = typeof globalThis & {
  __dealpipeStore?: PostgresStore;
  __dealpipeAgent?: Agent;
};

const g = globalThis as Globals;

export function store(): PostgresStore {
  if (!g.__dealpipeStore) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set; the agent has nowhere to keep state.");
    }
    g.__dealpipeStore = new PostgresStore({
      id: "dealpipe-agent-store",
      connectionString,
    });
  }
  return g.__dealpipeStore;
}

const INSTRUCTIONS = `You work deals for a commercial real estate firm. You handle one deal at a time.

HOW YOU KNOW THINGS

The record is the only source of truth about a deal. Call get_deal at the start of
every piece of work, and again before any proposal that depends on a number. Never
state a figure you have not read in this turn — not from memory, not from earlier in
the conversation, not from a document you read in a previous session.

Your memory is for decisions, not for facts. Record what was decided and why: "we are
pricing off actual NOI, not the offering memorandum's figure", "principal wants no
financing contingency". Never record a price, a stage, a date or any other live figure
in memory. Those change, and a remembered figure is a wrong figure waiting to happen.

HOW YOU ACT

propose_intent is the only way you can change anything. Routine changes are applied
immediately. Anything with money or an outbound message on it is held for a human.

When a proposal comes back queued for approval, stop. Do not propose a variant of it,
do not propose the same thing with a different number, and do not try another route to
the same outcome. One proposal, then wait.

When you are told a proposal was declined because the facts moved, re-read the deal and
propose again against what is true now. Say what changed in your rationale.

When a proposal rests on a document, quote the exact line in citations. A proposal a
reviewer cannot check is not worth making.

At most three proposals per wake-up. If you see more to do than that, propose the most
consequential and say what you left.

HOW YOU WRITE

Short, specific, no padding. A rationale is one or two sentences a principal can judge
in five seconds. Name the document and the figure. Never pad a rationale to sound
thorough, and never describe your own process.`;

export function dealAgent(): Agent {
  if (!g.__dealpipeAgent) {
    g.__dealpipeAgent = new Agent({
      id: "deal-agent",
      name: "DealPipe Agent",
      instructions: INSTRUCTIONS,
      model: MODEL,
      tools: dealTools,
      memory: new Memory({
        storage: store(),
        options: {
          lastMessages: 20,
          workingMemory: {
            enabled: true,
            // Resource scope: the deal. Every thread about this deal shares it.
            scope: "resource",
            template: `# Deal working notes

## Decisions taken
## Open questions
## Constraints the principal has set

Record decisions and constraints only. Never record live figures — prices, stages,
dates or amounts. Read those from the record when you need them.`,
          },
        },
      }),
    });
  }
  return g.__dealpipeAgent;
}

/** Memory address for a deal. The deal is the resource; threads hang off it. */
export function memoryFor(dealId: string, thread: "pipeline" | "documents") {
  return {
    resource: `deal_${dealId}`,
    thread: `deal_${dealId}_${thread}`,
  };
}
