"use client";

import { AlertTriangle, Check, FileText, Quote, X } from "lucide-react";
import { useState } from "react";

import type { Draft } from "@/lib/drafts/index";
import type { FactDrift } from "@/lib/rules/index";
import { formatMoney } from "@/lib/format";

const FACT_LABEL: Record<string, string> = {
  stage: "Stage",
  amountUsd: "Deal amount",
  expectedClose: "Expected close",
};

function factValue(field: string, value: string | number): string {
  if (field === "amountUsd" && typeof value === "number") {
    const m = formatMoney(value);
    return `${m.sign}${m.amount}`;
  }
  if (typeof value === "string") return value.replace(/_/g, " ");
  return String(value);
}

function intentHeadline(draft: Draft): string {
  const intent = draft.intent;
  switch (intent.type) {
    case "draft_offer":
      return `Send an offer at ${factValue("amountUsd", intent.amountUsd)}`;
    case "advance_stage":
      return `Move to ${intent.toStage.replace(/_/g, " ")}`;
    case "request_document":
      return `Request ${intent.docType}`;
    case "flag_risk":
      return `Flag ${intent.severity} risk`;
    case "log_note":
      return "Log a note";
  }
}

export function DraftCard({
  draft,
  dealName,
  liveDrift,
  onDecide,
}: {
  draft: Draft;
  dealName: string;
  liveDrift: FactDrift[];
  onDecide: (
    draftId: string,
    action: "approve" | "reject",
  ) => Promise<{ status: string; reason?: string; description?: string }>;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);

  // Stale either because the sweep marked it, or because the record moved
  // between the sweep and this render.
  const drift = draft.drift?.length ? draft.drift : liveDrift;
  const stale = draft.status === "stale" || drift.length > 0;

  const decide = async (action: "approve" | "reject") => {
    setBusy(true);
    try {
      const result = await onDecide(draft.id, action);
      setOutcome(
        result.status === "stale"
          ? `Not sent. ${result.reason ?? "The facts moved."} A replacement is being drafted against the live record.`
          : result.status === "applied"
            ? `Applied: ${result.description ?? ""}`
            : result.status === "duplicate"
              ? "Already done — nothing happened twice."
              : result.status === "rejected"
                ? "Declined."
                : (result.reason ?? result.status),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      className="rounded-[var(--radius-card)] border p-5 flex flex-col gap-4"
      style={{
        backgroundColor: "var(--color-surface)",
        borderColor: stale ? "var(--color-accent-soft-2)" : "var(--color-border)",
      }}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p
            className="truncate"
            style={{ color: "var(--color-text-muted)", fontSize: "var(--text-meta)" }}
          >
            {dealName}
          </p>
          <h3
            className="mt-1 font-medium leading-tight"
            style={{ color: "var(--color-text)", fontSize: "var(--text-headline)" }}
          >
            {intentHeadline(draft)}
          </h3>
        </div>
        <span
          className="shrink-0 rounded-[var(--radius-chip)] px-3 py-1"
          style={{
            backgroundColor: stale
              ? "var(--color-surface-peach)"
              : "var(--color-surface-warm)",
            color: stale ? "var(--color-accent-deep)" : "var(--color-text-muted)",
            fontSize: "var(--text-meta)",
          }}
        >
          {stale ? "Stale" : "Awaiting approval"}
        </span>
      </header>

      <p style={{ color: "var(--color-text-2)", fontSize: "var(--text-body)" }}>
        {draft.rationale}
      </p>

      {draft.citations.length > 0 && (
        <div
          className="rounded-[var(--radius-sub-card)] p-4 flex flex-col gap-3"
          style={{ backgroundColor: "var(--color-surface-warm)" }}
        >
          {draft.citations.map((c, i) => (
            <div key={i} className="flex gap-3">
              <Quote
                size={13}
                className="mt-1 shrink-0"
                style={{ color: "var(--color-accent)" }}
              />
              <div className="min-w-0">
                <p
                  style={{
                    color: "var(--color-text-2)",
                    fontSize: "var(--text-body)",
                  }}
                >
                  “{c.quote}”
                </p>
                <p
                  className="mt-1 flex items-center gap-1.5"
                  style={{
                    color: "var(--color-text-muted)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  <FileText size={11} />
                  {c.source}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* The facts this decision was built on. The whole point of the queue. */}
      <div>
        <p
          className="mb-2"
          style={{ color: "var(--color-text-muted)", fontSize: "var(--text-meta)" }}
        >
          Built on these facts
        </p>
        <dl className="flex flex-wrap gap-2">
          {Object.entries(draft.facts).map(([field, value]) => {
            const moved = drift.find((d) => d.field === field);
            return (
              <div
                key={field}
                className="rounded-[var(--radius-sub-card)] border px-3 py-2"
                style={{
                  borderColor: moved
                    ? "var(--color-accent-soft-2)"
                    : "var(--color-border)",
                  backgroundColor: moved
                    ? "var(--color-surface-peach)"
                    : "var(--color-surface)",
                }}
              >
                <dt
                  style={{
                    color: "var(--color-text-muted)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  {FACT_LABEL[field] ?? field}
                </dt>
                <dd
                  className="mt-0.5"
                  style={{ color: "var(--color-text)", fontSize: "var(--text-body)" }}
                >
                  {factValue(field, value)}
                  {moved && (
                    <span style={{ color: "var(--color-accent-deep)" }}>
                      {" → "}
                      {factValue(field, moved.now)}
                    </span>
                  )}
                </dd>
              </div>
            );
          })}
          {Object.keys(draft.facts).length === 0 && (
            <span
              style={{
                color: "var(--color-text-subtle)",
                fontSize: "var(--text-meta)",
              }}
            >
              This action depends on nothing, so it cannot go stale.
            </span>
          )}
        </dl>
        <p
          className="mt-2"
          style={{ color: "var(--color-text-subtle)", fontSize: "var(--text-meta)" }}
        >
          fingerprint {draft.factsHash.slice(0, 12)}
        </p>
      </div>

      {stale && (
        <div
          className="rounded-[var(--radius-sub-card)] p-4 flex gap-3"
          style={{ backgroundColor: "var(--color-surface-peach)" }}
        >
          <AlertTriangle
            size={14}
            className="mt-0.5 shrink-0"
            style={{ color: "var(--color-accent-deep)" }}
          />
          <div>
            <p
              style={{
                color: "var(--color-accent-deep)",
                fontSize: "var(--text-body)",
              }}
            >
              The record moved under this draft, so it will not go out.
            </p>
            <p
              className="mt-1"
              style={{
                color: "var(--color-text-2)",
                fontSize: "var(--text-meta)",
              }}
            >
              {drift
                .map(
                  (d) =>
                    `${FACT_LABEL[d.field] ?? d.field}: ${factValue(d.field, d.was)} → ${factValue(d.field, d.now)}`,
                )
                .join(" · ")}
            </p>
          </div>
        </div>
      )}

      {outcome && (
        <p
          className="rounded-[var(--radius-sub-card)] px-4 py-3"
          style={{
            backgroundColor: "var(--color-surface-warm)",
            color: "var(--color-text-2)",
            fontSize: "var(--text-body)",
          }}
        >
          {outcome}
        </p>
      )}

      <footer className="flex items-center gap-2 pt-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => decide("approve")}
          className="h-10 px-5 rounded-[var(--radius-chip)] flex items-center gap-2 disabled:opacity-50"
          style={{
            backgroundColor: "var(--color-ink)",
            color: "var(--color-text-on-ink)",
            fontSize: "var(--text-body)",
          }}
        >
          <Check size={14} />
          Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => decide("reject")}
          className="h-10 px-5 rounded-[var(--radius-chip)] border flex items-center gap-2 disabled:opacity-50"
          style={{
            borderColor: "var(--color-border-strong)",
            color: "var(--color-text-2)",
            fontSize: "var(--text-body)",
          }}
        >
          <X size={14} />
          Decline
        </button>
        {stale && (
          <span
            style={{
              color: "var(--color-text-muted)",
              fontSize: "var(--text-meta)",
            }}
          >
            Approving re-checks against the live record first.
          </span>
        )}
      </footer>
    </article>
  );
}
