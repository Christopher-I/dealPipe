/**
 * The agent's tools.
 *
 * Two rules hold across all of them:
 *
 *   1. **Every read hits the live record at call time.** No tool returns a
 *      cached figure, and nothing the agent reads here is written into memory
 *      as fact. Memory holds what was decided; this is how it finds out what is
 *      true, every time it asks.
 *   2. **The agent cannot write.** `propose_intent` is the only tool with an
 *      effect, and all it can do is hand an intent to the write layer, which
 *      decides for itself whether to apply it, gate it or refuse it.
 */

import { createTool } from "@mastra/core/tools";
import { z } from "zod";

import { listDocumentsForDeal } from "../data/seed";
import { documentText } from "../data/seed/doc-content";
import { getPropertyById, getUser } from "../data/seed";
import { query } from "../db/client";
import { createDraft, findApprovedDraft, findOpenDraft } from "../drafts/index";
import { idemKey, intentSchema } from "../intents/index";
import { evaluateIntent, factsFor, type RuleDeal } from "../rules/index";
import { applyIntent } from "../write/applyIntent";

/* ─── Live reads ──────────────────────────────────────────── */

export async function readLiveDeal(dealId: string): Promise<RuleDeal | null> {
  const rows = await query<{
    id: string;
    org_id: string;
    stage: string;
    amount_usd: string;
    probability: number;
    expected_close: Date;
  }>(
    `select id, org_id, stage, amount_usd, probability, expected_close
       from deals where id = $1`,
    [dealId],
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    orgId: r.org_id,
    stage: r.stage,
    amountUsd: Number(r.amount_usd),
    probability: r.probability,
    expectedClose: r.expected_close.toISOString().slice(0, 10),
  };
}

export const getDealTool = createTool({
  id: "get_deal",
  description:
    "Read the current state of a deal from the record: stage, amount, probability, expected close, the property it sits on, and who owns it. Always call this before reasoning about numbers — it is the only source of truth for them.",
  inputSchema: z.object({ dealId: z.string() }),
  outputSchema: z.object({
    dealId: z.string(),
    name: z.string(),
    stage: z.string(),
    amountUsd: z.number(),
    probability: z.number(),
    expectedClose: z.string(),
    owner: z.string(),
    property: z.object({
      name: z.string(),
      address: z.string(),
      assetClass: z.string(),
      askingPriceUsd: z.number(),
      capRate: z.number(),
      sqft: z.number(),
      yearBuilt: z.number(),
    }),
    readAt: z.string(),
  }),
  execute: async ({ dealId }) => {
    const rows = await query<{
      id: string;
      org_id: string;
      property_id: string;
      name: string;
      stage: string;
      amount_usd: string;
      probability: number;
      owner_id: string;
      expected_close: Date;
    }>(
      `select id, org_id, property_id, name, stage, amount_usd, probability,
              owner_id, expected_close
         from deals where id = $1`,
      [dealId],
    );
    if (!rows.length) throw new Error(`No deal ${dealId}`);
    const d = rows[0];
    const property = getPropertyById(d.property_id);
    const owner = getUser(d.owner_id);

    return {
      dealId: d.id,
      name: d.name,
      stage: d.stage,
      amountUsd: Number(d.amount_usd),
      probability: d.probability,
      expectedClose: d.expected_close.toISOString().slice(0, 10),
      owner: owner?.name ?? "unassigned",
      property: {
        name: property?.name ?? "unknown",
        address: property
          ? `${property.address}, ${property.city}, ${property.state}`
          : "unknown",
        assetClass: property?.assetClass ?? "unknown",
        askingPriceUsd: property?.priceUsd ?? 0,
        capRate: property?.capRate ?? 0,
        sqft: property?.sqft ?? 0,
        yearBuilt: property?.yearBuilt ?? 0,
      },
      // Stamped so it is obvious in a trace that this was read now, not recalled.
      readAt: new Date().toISOString(),
    };
  },
});

export const getActivityTool = createTool({
  id: "get_recent_activity",
  description:
    "Read the most recent activity on a deal — stage changes, notes, offers sent, documents requested, risks flagged. Use it to avoid repeating something that already happened.",
  inputSchema: z.object({
    dealId: z.string(),
    limit: z.number().int().min(1).max(50).default(12),
  }),
  outputSchema: z.object({
    entries: z.array(
      z.object({
        at: z.string(),
        actor: z.string(),
        type: z.string(),
        body: z.string(),
      }),
    ),
  }),
  execute: async ({ dealId, limit }) => {
    const rows = await query<{
      created_at: Date;
      actor: string;
      type: string;
      body: string;
    }>(
      `select created_at, actor, type, body from activity_log
        where deal_id = $1 order by created_at desc limit $2`,
      [dealId, limit ?? 12],
    );
    return {
      entries: rows.map((r) => ({
        at: r.created_at.toISOString(),
        actor: r.actor,
        type: r.type,
        body: r.body,
      })),
    };
  },
});

export const listDocumentsTool = createTool({
  id: "list_documents",
  description:
    "List the documents attached to a deal. Returns each document's id and filename, and whether a text extract is available to read.",
  inputSchema: z.object({ dealId: z.string() }),
  outputSchema: z.object({
    documents: z.array(
      z.object({
        documentId: z.string(),
        filename: z.string(),
        sizeBytes: z.number(),
      }),
    ),
  }),
  execute: async ({ dealId }) => ({
    documents: listDocumentsForDeal(dealId).map((d) => ({
      documentId: d.id,
      filename: d.filename,
      sizeBytes: d.sizeBytes,
    })),
  }),
});

export const readDocumentTool = createTool({
  id: "read_document",
  description:
    "Read the text of one document on a deal. Quote from what you read when you propose anything based on it — a proposal with no quote is not reviewable.",
  inputSchema: z.object({ dealId: z.string(), documentId: z.string() }),
  outputSchema: z.object({
    documentId: z.string(),
    filename: z.string(),
    text: z.string(),
  }),
  execute: async ({ dealId, documentId }) => {
    const doc = listDocumentsForDeal(dealId).find((d) => d.id === documentId);
    if (!doc) throw new Error(`No document ${documentId} on deal ${dealId}`);
    return {
      documentId: doc.id,
      filename: doc.filename,
      text: documentText(doc.filename),
    };
  },
});

/* ─── The one tool with an effect ─────────────────────────── */

export const proposeIntentTool = createTool({
  id: "propose_intent",
  description:
    "Propose one change to a deal. Routine changes are applied immediately. Anything with money or an outbound message attached is held for a human, and you will be told whether it was approved or why it was declined. You cannot write to a deal any other way.",
  inputSchema: z.object({
    dealId: z.string(),
    intent: intentSchema,
    rationale: z
      .string()
      .min(12)
      .describe("Why this, in one or two sentences a reviewer can judge."),
    citations: z
      .array(
        z.object({
          source: z.string().describe("The filename or record you read."),
          quote: z.string().describe("The exact line that supports this."),
        }),
      )
      .default([])
      .describe("Required when the proposal rests on a document."),
  }),
  outputSchema: z.object({
    outcome: z.enum(["applied", "duplicate", "refused", "queued_for_approval"]),
    detail: z.string(),
  }),
  execute: async ({ dealId, intent, rationale, citations }) => {
    const deal = await readLiveDeal(dealId);
    if (!deal) {
      return { outcome: "refused" as const, detail: `No deal ${dealId}.` };
    }

    const parsed = intentSchema.parse(intent);
    const evaluation = evaluateIntent(deal, parsed);

    if (!evaluation.ok) {
      // Handed back rather than thrown: the model should adjust, not retry.
      return {
        outcome: "refused" as const,
        detail: evaluation.violations.map((v) => v.message).join(" "),
      };
    }

    // A human-gated intent only reaches this point after someone approved it.
    // Even then the write layer is handed the draft, so it can re-check the
    // facts under lock and refuse if they moved.
    let draftId: string | undefined;
    if (evaluation.gate === "human") {
      const approved = await findApprovedDraft({
        dealId,
        intentType: parsed.type,
        idemKey: idemKey(parsed),
      });
      if (!approved) {
        // Queue it here rather than relying on the framework to intercept the
        // call. The facts are snapshotted from the live record at this moment,
        // which is the moment the proposal was actually made.
        const key = idemKey(parsed);
        const existing = await findOpenDraft({
          dealId,
          intentType: parsed.type,
          idemKey: key,
        });
        const draft =
          existing ??
          (await createDraft({
            orgId: deal.orgId,
            dealId,
            intent: parsed,
            facts: factsFor(parsed.type, deal),
            rationale,
            citations: citations ?? [],
          }));
        return {
          outcome: "queued_for_approval" as const,
          detail: `Held for a human (${draft.id}). ${evaluation.why}`,
        };
      }
      draftId = approved.id;
    }

    const result = await applyIntent({
      dealId,
      intent: parsed,
      actor: draftId ? "agent+approved" : "agent",
      draftId,
    });

    if (result.status === "refused") {
      return {
        outcome: "refused" as const,
        detail: result.violations.map((v) => v.message).join(" "),
      };
    }
    if (result.status === "duplicate") {
      return {
        outcome: "duplicate" as const,
        detail: `Already done at ${result.appliedAt}; nothing happened twice.`,
      };
    }
    return { outcome: "applied" as const, detail: result.description };
  },
});

export type ProposeOutcome = {
  outcome: "applied" | "duplicate" | "refused" | "queued_for_approval";
  detail: string;
};

/**
 * Calls `propose_intent` directly, outside an agent run.
 *
 * Used by the scripted agent and by the verification script. It is the same
 * function the model calls — which is the point: the proposal path can be
 * exercised, and tested, with no model in the loop.
 */
export async function proposeDirect(input: {
  dealId: string;
  intent: z.infer<typeof intentSchema>;
  rationale: string;
  citations?: { source: string; quote: string }[];
}): Promise<ProposeOutcome> {
  const execute = proposeIntentTool.execute;
  if (!execute) throw new Error("propose_intent has no execute function");

  const result = await execute(
    { ...input, citations: input.citations ?? [] },
    {} as never,
  );

  if (!result || !("outcome" in result)) {
    return {
      outcome: "refused",
      detail: "The tool returned nothing usable.",
    };
  }
  return result as ProposeOutcome;
}

export const dealTools = {
  getDealTool,
  getActivityTool,
  listDocumentsTool,
  readDocumentTool,
  proposeIntentTool,
};
