"use client";

import { Mail, RotateCcw, TrendingDown, Upload, Zap } from "lucide-react";
import { useState } from "react";

/**
 * Inbound events.
 *
 * These are not UI fakes — each button posts a real event to /api/events, which
 * records a row, emits on the bus and wakes the dispatcher exactly as a webhook
 * from a mail or listing provider would. It's here so the thing that normally
 * arrives from outside can be made to arrive on demand.
 */
export function InboundPanel({
  orgId,
  dealId,
  onChanged,
}: {
  orgId: string;
  dealId: string;
  onChanged: () => void;
}) {
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const say = (line: string) => setLog((l) => [line, ...l].slice(0, 4));

  const send = async (
    kind: string,
    payload: Record<string, unknown>,
    dedupeKey?: string,
  ) => {
    const res = await fetch("/api/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId, dealId, kind, payload, dedupeKey }),
    });
    return res.json();
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const brokerEmail = () =>
    run(async () => {
      const out = await send("broker_email", {
        from: "broker@northpoint.example",
        subject: "Re: diligence items",
        body: "Seller has asked for a position this week. Rent roll and T-12 are in the data room.",
      });
      say(
        out.duplicate
          ? "Already had that one. Nothing recorded, nobody woken."
          : "Broker email recorded. Agent wakes once the batch window closes.",
      );
    });

  const priceCut = () =>
    run(async () => {
      const out = await send("price_change", {
        from: "broker",
        body: "Seller has cut the asking price to move this before quarter end.",
      });
      const staled = out.recordUpdate?.staled ?? 0;
      say(
        out.recordUpdate?.status === "duplicate"
          ? "Same price change again — the record was already updated, so nothing moved."
          : `Record updated. ${staled} pending draft${staled === 1 ? "" : "s"} went stale and ${staled === 1 ? "was" : "were"} requeued.`,
      );
    });

  const docUploaded = () =>
    run(async () => {
      await send("document_uploaded", {
        filename: "Rent Roll.xlsx",
        by: "analyst",
      });
      say("Document event recorded. Review runs on the documents thread.");
    });

  const twice = () =>
    run(async () => {
      const key = `demo_same_event_${dealId}`;
      const first = await send("broker_email", {
        from: "broker@northpoint.example",
        subject: "Position this week?",
        body: "Chasing a position before the weekend.",
      }, key);
      const second = await send("broker_email", {
        from: "broker@northpoint.example",
        subject: "Position this week?",
        body: "Chasing a position before the weekend.",
      }, key);
      say(
        `First delivery: ${first.duplicate ? "duplicate" : "recorded"}. Second delivery: ${second.duplicate ? "duplicate, nobody woken" : "recorded"}.`,
      );
    });

  const reset = () =>
    run(async () => {
      const res = await fetch("/api/demo/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orgId }),
      });
      const out = await res.json();
      say(`Reset. ${out.dealsRestored} deals back to seeded state.`);
    });

  const buttons = [
    { label: "Broker email", icon: Mail, onClick: brokerEmail },
    { label: "Seller cuts the price", icon: TrendingDown, onClick: priceCut },
    { label: "Document uploaded", icon: Upload, onClick: docUploaded },
    { label: "Deliver one event twice", icon: Zap, onClick: twice },
    { label: "Reset take", icon: RotateCcw, onClick: reset },
  ];

  return (
    <section
      className="rounded-[var(--radius-card)] border p-5"
      style={{
        backgroundColor: "var(--color-surface)",
        borderColor: "var(--color-border)",
      }}
    >
      <h2
        style={{ color: "var(--color-text)", fontSize: "var(--text-headline)" }}
      >
        Inbound
      </h2>
      <p
        className="mt-1"
        style={{ color: "var(--color-text-muted)", fontSize: "var(--text-meta)" }}
      >
        Real events through the real path. Nothing here is a UI stub.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {buttons.map(({ label, icon: Icon, onClick }) => (
          <button
            key={label}
            type="button"
            disabled={busy}
            onClick={onClick}
            className="h-10 px-4 rounded-[var(--radius-chip)] border flex items-center gap-2 disabled:opacity-50"
            style={{
              backgroundColor: "var(--color-surface-warm)",
              borderColor: "var(--color-border)",
              color: "var(--color-text-2)",
              fontSize: "var(--text-body)",
            }}
          >
            <Icon size={13} />
            {label}
          </button>
        ))}
      </div>

      {log.length > 0 && (
        <ul className="mt-4 flex flex-col gap-1.5">
          {log.map((line, i) => (
            <li
              key={i}
              style={{
                color: i === 0 ? "var(--color-text-2)" : "var(--color-text-subtle)",
                fontSize: "var(--text-meta)",
              }}
            >
              {line}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
