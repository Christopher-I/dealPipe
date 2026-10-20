"use client";

import {
  Bot,
  FileText,
  Fingerprint,
  Radio,
  ScrollText,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import type { Draft } from "@/lib/drafts/index";
import type { LedgerEntry } from "@/lib/write/ledger";
import { formatMoney } from "@/lib/format";

type DocumentRow = { id: string; filename: string; readable: boolean };

type EventRow = {
  id: string;
  kind: string;
  receivedAt: string;
  dispatchedAt: string | null;
  batchId: string | null;
  payload: Record<string, unknown>;
};

type Payload = {
  ok: boolean;
  documents: DocumentRow[];
  drafts: Draft[];
  ledger: LedgerEntry[];
  events: EventRow[];
};

/**
 * The agent's side of a deal.
 *
 * Three things on purpose: what it read, what it proposed, and what actually
 * got written. The ledger is here because "the agent did something" and "a row
 * exists" should be the same claim.
 */
export function DealAgentPanel({
  orgId,
  dealId,
}: {
  orgId: string;
  dealId: string;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/deals/${dealId}`, { cache: "no-store" });
    const out = await res.json();
    if (out.ok) setData(out);
  }, [dealId]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const t = setInterval(() => void load(), 3000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  const wake = async (thread: "pipeline" | "documents") => {
    setBusy(true);
    setError(null);
    setReply(null);
    try {
      const res = await fetch("/api/wake", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orgId, dealId, thread }),
      });
      const out = await res.json();
      if (!out.ok) {
        setError(out.error ?? "The run failed.");
      } else {
        setReply(out.text || "The agent found nothing that needed doing.");
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The run failed.");
    } finally {
      setBusy(false);
    }
  };

  const open = data?.drafts.filter(
    (d) => d.status === "pending" || d.status === "stale",
  );

  return (
    <section
      className="rounded-[var(--radius-card)] border p-5 flex flex-col gap-5"
      style={{
        backgroundColor: "var(--color-surface)",
        borderColor: "var(--color-border)",
      }}
    >
      <header className="flex items-center justify-between gap-3">
        <h2
          className="flex items-center gap-2"
          style={{ color: "var(--color-text)", fontSize: "var(--text-headline)" }}
        >
          <Bot size={15} style={{ color: "var(--color-accent)" }} />
          Agent
        </h2>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => wake("documents")}
            className="h-10 px-4 rounded-[var(--radius-chip)] flex items-center gap-2 disabled:opacity-50"
            style={{
              backgroundColor: "var(--color-ink)",
              color: "var(--color-text-on-ink)",
              fontSize: "var(--text-body)",
            }}
          >
            <Sparkles size={13} />
            {busy ? "Reading…" : "Review the documents"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => wake("pipeline")}
            className="h-10 px-4 rounded-[var(--radius-chip)] border disabled:opacity-50"
            style={{
              borderColor: "var(--color-border-strong)",
              color: "var(--color-text-2)",
              fontSize: "var(--text-body)",
            }}
          >
            Work the deal
          </button>
        </div>
      </header>

      {error && (
        <p
          className="rounded-[var(--radius-sub-card)] px-4 py-3"
          style={{
            backgroundColor: "var(--color-surface-peach)",
            color: "var(--color-accent-deep)",
            fontSize: "var(--text-body)",
          }}
        >
          {error}
        </p>
      )}

      {reply && (
        <p
          className="rounded-[var(--radius-sub-card)] px-4 py-3 whitespace-pre-wrap"
          style={{
            backgroundColor: "var(--color-surface-warm)",
            color: "var(--color-text-2)",
            fontSize: "var(--text-body)",
          }}
        >
          {reply}
        </p>
      )}

      {/* What it can read */}
      <div>
        <Label icon={FileText}>Documents on this deal</Label>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {data?.documents.map((doc) => (
            <li
              key={doc.id}
              className="h-7 px-3 rounded-full border flex items-center"
              style={{
                borderColor: "var(--color-border)",
                backgroundColor: doc.readable
                  ? "var(--color-surface-warm)"
                  : "var(--color-surface)",
                color: doc.readable
                  ? "var(--color-text-2)"
                  : "var(--color-text-subtle)",
                fontSize: "var(--text-chip)",
              }}
              title={doc.readable ? "Text extract available" : "No extract"}
            >
              {doc.filename}
            </li>
          ))}
        </ul>
      </div>

      {/* What it proposed */}
      {open && open.length > 0 && (
        <div>
          <Label icon={ScrollText}>Waiting on a human</Label>
          <ul className="mt-2 flex flex-col gap-2">
            {open.map((draft) => (
              <li
                key={draft.id}
                className="rounded-[var(--radius-sub-card)] border px-4 py-3"
                style={{
                  borderColor:
                    draft.status === "stale"
                      ? "var(--color-accent-soft-2)"
                      : "var(--color-border)",
                }}
              >
                <p
                  style={{
                    color: "var(--color-text-2)",
                    fontSize: "var(--text-body)",
                  }}
                >
                  {draft.rationale}
                </p>
                <p
                  className="mt-1"
                  style={{
                    color: "var(--color-text-muted)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  {draft.intentType.replace(/_/g, " ")} · {draft.status}
                  {draft.status === "stale" && draft.drift?.length
                    ? ` · ${draft.drift.map((d) => d.field).join(", ")} moved`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
          <Link
            href="/app/approvals"
            className="inline-flex mt-2"
            style={{ color: "var(--color-accent-deep)", fontSize: "var(--text-meta)" }}
          >
            Open the approval queue →
          </Link>
        </div>
      )}

      {/* What actually got written */}
      {data && data.ledger.length > 0 && (
        <div>
          <Label icon={Fingerprint}>Write ledger</Label>
          <ul className="mt-2 flex flex-col gap-1">
            {data.ledger.slice(0, 6).map((entry) => (
              <li
                key={entry.id}
                className="flex items-baseline justify-between gap-3"
              >
                <span
                  style={{
                    color: "var(--color-text-2)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  {entry.intentType.replace(/_/g, " ")}
                  {entry.intent && "amountUsd" in entry.intent
                    ? ` · ${formatMoney((entry.intent as { amountUsd: number }).amountUsd).sign}${formatMoney((entry.intent as { amountUsd: number }).amountUsd).amount}`
                    : ""}
                </span>
                <span
                  className="shrink-0 tabular"
                  style={{
                    color: "var(--color-text-subtle)",
                    fontSize: "var(--text-meta)",
                  }}
                  title={`idempotency key ${entry.idemKey}`}
                >
                  {entry.source} · {entry.idemKey.slice(0, 8)}
                </span>
              </li>
            ))}
          </ul>
          <p
            className="mt-2"
            style={{
              color: "var(--color-text-subtle)",
              fontSize: "var(--text-meta)",
            }}
          >
            One row per action. A second wake-up on the same intent adds nothing
            here.
          </p>
        </div>
      )}

      {/* Why it ran */}
      {data && data.events.length > 0 && (
        <div>
          <Label icon={Radio}>Wake-ups</Label>
          <ul className="mt-2 flex flex-col gap-1">
            {data.events.slice(0, 6).map((event) => (
              <li
                key={event.id}
                className="flex items-baseline justify-between gap-3"
              >
                <span
                  style={{
                    color: "var(--color-text-2)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  {event.kind.replace(/_/g, " ")}
                </span>
                <span
                  className="shrink-0"
                  style={{
                    color: "var(--color-text-subtle)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  {event.dispatchedAt
                    ? `worked${event.batchId ? ` in ${event.batchId}` : ""}`
                    : "queued"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Label({
  icon: Icon,
  children,
}: {
  icon: typeof FileText;
  children: React.ReactNode;
}) {
  return (
    <p
      className="flex items-center gap-1.5"
      style={{ color: "var(--color-text-muted)", fontSize: "var(--text-meta)" }}
    >
      <Icon size={11} />
      {children}
    </p>
  );
}
