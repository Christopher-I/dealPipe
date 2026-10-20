/**
 * What the agent has done to a deal, in a form the board can show.
 *
 * Derived entirely from the write ledger and the draft queue — there is no
 * separate "agent activity" store to drift out of sync with what actually
 * happened. If the badge says the agent moved a deal, there is a ledger row.
 */

export type AgentNote = {
  /** The agent moved this deal, and why it said it did. */
  movedByAgent?: { toStage: string; reason: string; at: string };
  /** Proposals on this deal waiting on a human. */
  waiting: number;
  /** Proposals on this deal that went stale and are being redrafted. */
  stale: number;
};

type Ledgerish = {
  dealId: string;
  intentType: string;
  source: string;
  appliedAt: string;
  intent?: { type?: string; toStage?: string; reason?: string };
};

type Draftish = { dealId: string; status: string };

export function buildAgentNotes(
  ledger: Ledgerish[],
  drafts: Draftish[],
): Map<string, AgentNote> {
  const notes = new Map<string, AgentNote>();

  const note = (dealId: string): AgentNote => {
    const existing = notes.get(dealId);
    if (existing) return existing;
    const fresh: AgentNote = { waiting: 0, stale: 0 };
    notes.set(dealId, fresh);
    return fresh;
  };

  // Ledger comes back newest first, so the first agent stage move we see per
  // deal is the latest one.
  for (const entry of ledger) {
    if (entry.intentType !== "advance_stage") continue;
    if (!entry.source.startsWith("agent")) continue;
    const n = note(entry.dealId);
    if (n.movedByAgent) continue;
    n.movedByAgent = {
      toStage: entry.intent?.toStage ?? "",
      reason: entry.intent?.reason ?? "",
      at: entry.appliedAt,
    };
  }

  for (const draft of drafts) {
    const n = note(draft.dealId);
    if (draft.status === "pending") n.waiting += 1;
    if (draft.status === "stale") n.stale += 1;
  }

  return notes;
}
