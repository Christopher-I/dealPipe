"use client";

import { Inbox, KeyRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { Deal } from "@/types/domain";
import type { Draft } from "@/lib/drafts/index";
import type { FactDrift } from "@/lib/rules/index";
import { DraftCard } from "./DraftCard";
import { InboundPanel } from "./InboundPanel";

type Checked = { draft: Draft; liveDrift: FactDrift[] };

type ApprovalsPayload = {
  ok: boolean;
  agentMode: "model" | "scripted";
  open: Checked[];
  decided: Checked[];
  counts: { pending: number; stale: number };
};

export function ApprovalsBoard({ orgId }: { orgId: string }) {
  const [data, setData] = useState<ApprovalsPayload | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [heroDealId, setHeroDealId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [approvals, dealsRes] = await Promise.all([
      fetch(`/api/approvals?orgId=${orgId}`, { cache: "no-store" }).then((r) =>
        r.json(),
      ),
      fetch(`/api/deals?orgId=${orgId}`, { cache: "no-store" }).then((r) => r.json()),
    ]);
    if (approvals.ok) setData(approvals);
    if (dealsRes.ok) setDeals(dealsRes.deals);
  }, [orgId]);

  useEffect(() => {
    // The UI polls; the agent does not. Keeping the screen fresh is a different
    // problem from deciding when to do work. The first fetch is deferred out of
    // the effect body so no state is set synchronously during render.
    const first = setTimeout(() => void load(), 0);
    const t = setInterval(() => void load(), 2500);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  useEffect(() => {
    fetch(`/api/demo/reset?orgId=${orgId}`)
      .then((r) => r.json())
      .then((out) => setHeroDealId(out.heroDealId))
      .catch(() => undefined);
  }, [orgId]);

  const decide = async (draftId: string, action: "approve" | "reject") => {
    const res = await fetch(`/api/approvals/${draftId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, by: "user_principal" }),
    });
    const out = await res.json();
    await load();
    return out.result ?? { status: out.error ?? "failed" };
  };

  const nameOf = (dealId: string) =>
    deals.find((d) => d.id === dealId)?.name ?? dealId;

  const focusDealId = data?.open[0]?.draft.dealId ?? heroDealId;

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1
            style={{ color: "var(--color-text)", fontSize: "var(--text-metric-lg)" }}
          >
            Approvals
          </h1>
          <p
            className="mt-1"
            style={{
              color: "var(--color-text-muted)",
              fontSize: "var(--text-body)",
            }}
          >
            Work the agent has proposed and will not do without a human.
          </p>
        </div>
        <div className="flex gap-2">
          <Stat label="Awaiting approval" value={data?.counts.pending ?? 0} />
          <Stat label="Stale" value={data?.counts.stale ?? 0} accent />
        </div>
      </header>

      {data?.agentMode === "scripted" && (
        <p
          className="rounded-[var(--radius-sub-card)] px-4 py-3 flex items-center gap-2"
          style={{
            backgroundColor: "var(--color-surface-warm)",
            color: "var(--color-text-2)",
            fontSize: "var(--text-body)",
          }}
        >
          <KeyRound size={14} style={{ color: "var(--color-accent)" }} />
          Scripted agent — no model key is set. It reads the same records, quotes
          the same documents and writes through the same layer; only the judgement
          is a decision table.
        </p>
      )}

      {focusDealId && (
        <InboundPanel
          orgId={orgId}
          dealId={focusDealId}
          onChanged={() => void load()}
        />
      )}

      {data?.open.length === 0 && (
        <div
          className="rounded-[var(--radius-card)] border p-8 flex flex-col items-center gap-2"
          style={{
            backgroundColor: "var(--color-surface)",
            borderColor: "var(--color-border)",
          }}
        >
          <Inbox size={18} style={{ color: "var(--color-text-subtle)" }} />
          <p
            style={{
              color: "var(--color-text-muted)",
              fontSize: "var(--text-body)",
            }}
          >
            Nothing is waiting on a human.
          </p>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {data?.open.map(({ draft, liveDrift }) => (
          <DraftCard
            key={draft.id}
            draft={draft}
            dealName={nameOf(draft.dealId)}
            liveDrift={liveDrift}
            onDecide={decide}
          />
        ))}
      </div>

      {data && data.decided.length > 0 && (
        <section className="mt-2">
          <h2
            className="mb-2"
            style={{
              color: "var(--color-text-muted)",
              fontSize: "var(--text-meta)",
            }}
          >
            Decided
          </h2>
          <ul
            className="rounded-[var(--radius-card)] border divide-y"
            style={{
              backgroundColor: "var(--color-surface)",
              borderColor: "var(--color-border)",
            }}
          >
            {data.decided.map(({ draft }) => (
              <li
                key={draft.id}
                className="px-5 py-3 flex items-center justify-between gap-3"
                style={{ borderColor: "var(--color-border)" }}
              >
                <span
                  className="truncate"
                  style={{
                    color: "var(--color-text-2)",
                    fontSize: "var(--text-body)",
                  }}
                >
                  {nameOf(draft.dealId)} — {draft.intentType.replace(/_/g, " ")}
                </span>
                <span
                  className="shrink-0"
                  style={{
                    color: "var(--color-text-muted)",
                    fontSize: "var(--text-meta)",
                  }}
                >
                  {draft.status}
                  {draft.decidedBy ? ` · ${draft.decidedBy}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent?: boolean;
}) {
  return (
    <div
      className="rounded-[var(--radius-sub-card)] border px-4 py-2"
      style={{
        backgroundColor: accent
          ? "var(--color-surface-peach)"
          : "var(--color-surface)",
        borderColor: "var(--color-border)",
      }}
    >
      <p
        style={{ color: "var(--color-text-muted)", fontSize: "var(--text-meta)" }}
      >
        {label}
      </p>
      <p
        style={{
          color: accent ? "var(--color-accent-deep)" : "var(--color-text)",
          fontSize: "var(--text-metric-md)",
        }}
      >
        {value}
      </p>
    </div>
  );
}
