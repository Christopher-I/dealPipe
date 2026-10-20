/**
 * Intents — the closed set of things that can change a deal.
 *
 * This module is deliberately outside the agent framework. It has no model, no
 * network and no database: an intent is a value, and everything here is a pure
 * function over values. The agent's only power is to *propose* one of these.
 */

import { createHash } from "node:crypto";
import { z } from "zod";

/* ─── Schemas ─────────────────────────────────────────────── */

export const DEAL_STAGES = [
  "sourcing",
  "loi",
  "diligence",
  "closing",
  "closed_won",
  "closed_lost",
] as const;

export const dealStageSchema = z.enum(DEAL_STAGES);

export const advanceStageIntent = z.object({
  type: z.literal("advance_stage"),
  toStage: dealStageSchema,
  reason: z.string().min(8).max(400),
});

export const draftOfferIntent = z.object({
  type: z.literal("draft_offer"),
  amountUsd: z.number().int().positive(),
  concessionPct: z.number().min(0).max(100),
  expiresInDays: z.number().int().min(1).max(90),
  body: z.string().min(20).max(4000),
  reason: z.string().min(8).max(400),
});

export const requestDocumentIntent = z.object({
  type: z.literal("request_document"),
  docType: z.string().min(2).max(80),
  reason: z.string().min(8).max(400),
});

export const logNoteIntent = z.object({
  type: z.literal("log_note"),
  body: z.string().min(4).max(2000),
});

export const flagRiskIntent = z.object({
  type: z.literal("flag_risk"),
  severity: z.enum(["low", "medium", "high"]),
  reason: z.string().min(8).max(400),
});

export const intentSchema = z.discriminatedUnion("type", [
  advanceStageIntent,
  draftOfferIntent,
  requestDocumentIntent,
  logNoteIntent,
  flagRiskIntent,
]);

export type Intent = z.infer<typeof intentSchema>;
export type IntentType = Intent["type"];

export const INTENT_TYPES = [
  "advance_stage",
  "draft_offer",
  "request_document",
  "log_note",
  "flag_risk",
] as const;

/* ─── Canonicalisation ────────────────────────────────────── */

/**
 * Stable JSON: object keys sorted at every depth, so two structurally equal
 * payloads always produce the same string regardless of key order. Without
 * this, idempotency keys would differ between a hand-built payload and one that
 * made a round trip through JSON.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * The idempotency key for an intent.
 *
 * Keyed on the *semantics* of the action, not on its prose. Two wake-ups that
 * decide to advance the same deal to the same stage produce the same key even
 * if the model worded the reason differently — which is the point, because the
 * second one must not be a second action.
 */
export function idemKey(intent: Intent): string {
  return sha256(canonicalJson(semanticPayload(intent)));
}

/** The fields of an intent that make it a distinct action. */
export function semanticPayload(intent: Intent): Record<string, unknown> {
  switch (intent.type) {
    case "advance_stage":
      return { type: intent.type, toStage: intent.toStage };
    case "draft_offer":
      return {
        type: intent.type,
        amountUsd: intent.amountUsd,
        concessionPct: intent.concessionPct,
        expiresInDays: intent.expiresInDays,
      };
    case "request_document":
      return { type: intent.type, docType: intent.docType.trim().toLowerCase() };
    case "log_note":
      return { type: intent.type, body: intent.body.trim().toLowerCase() };
    case "flag_risk":
      return { type: intent.type, severity: intent.severity };
  }
}

/** Human-readable one-liner, used in the ledger and the activity feed. */
export function describeIntent(intent: Intent): string {
  switch (intent.type) {
    case "advance_stage":
      return `Move to ${intent.toStage.replace(/_/g, " ")}`;
    case "draft_offer":
      return `Draft offer at $${intent.amountUsd.toLocaleString("en-US")} with ${intent.concessionPct}% concession`;
    case "request_document":
      return `Request ${intent.docType}`;
    case "log_note":
      return "Log a note";
    case "flag_risk":
      return `Flag ${intent.severity} risk`;
  }
}
