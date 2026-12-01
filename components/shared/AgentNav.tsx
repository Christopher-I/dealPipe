"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { usePersona } from "./PersonaProvider";

const LINKS = [
  { href: "/app/dashboard", label: "Dashboard" },
  { href: "/app/deals", label: "Pipeline" },
  { href: "/app/approvals", label: "Approvals" },
];

/**
 * Nav with a live count of work waiting on a human.
 *
 * The badge polls, because a screen should stay fresh. The agent is not polled:
 * it runs on events. Those are different problems and this is the one where
 * polling is the right answer.
 */
export function AgentNav() {
  const pathname = usePathname();
  const { persona } = usePersona();
  const [waiting, setWaiting] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/approvals?orgId=${persona.orgId}`, {
          cache: "no-store",
        });
        const out = await res.json();
        if (live && out.ok) {
          setWaiting(out.counts.pending + out.counts.stale);
        }
      } catch {
        // A nav badge is not worth an error state.
      }
    };
    void load();
    const t = setInterval(load, 4000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [persona.orgId]);

  return (
    <nav className="order-3 w-full lg:order-2 lg:w-auto flex items-center gap-1">
      {LINKS.map((link) => {
        const active = pathname.startsWith(link.href);
        const isApprovals = link.href === "/app/approvals";
        return (
          <Link
            key={link.href}
            href={link.href}
            className="h-10 px-4 rounded-[var(--radius-chip)] flex flex-1 sm:flex-none items-center justify-center gap-2 border whitespace-nowrap"
            style={{
              backgroundColor: active
                ? "var(--color-surface-peach)"
                : "var(--color-surface)",
              borderColor: active
                ? "var(--color-accent-soft-2)"
                : "var(--color-border)",
              color: active ? "var(--color-accent-deep)" : "var(--color-text-2)",
              fontSize: "var(--text-body)",
            }}
          >
            {link.label}
            {isApprovals && waiting !== null && waiting > 0 && (
              <span
                className="min-w-5 h-5 px-1.5 rounded-full flex items-center justify-center"
                style={{
                  backgroundColor: "var(--color-accent)",
                  color: "var(--color-text-on-accent)",
                  fontSize: "var(--text-chip)",
                }}
              >
                {waiting}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
