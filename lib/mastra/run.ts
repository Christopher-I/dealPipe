/**
 * Orchestration: waking the agent, holding what needs a human, and applying
 * what a human approved.
 *
 * The shape to notice: the *draft* is the unit of decision, not the agent run.
 * A run that suspends is a convenience — it keeps the conversation coherent and
 * lets the model learn the outcome. The authority sits in the draft and the
 * write layer, so an approval still applies correctly even if the run is gone.
 * That is deliberate: a decision a human made should not depend on a model
 * being available to hear about it.
 */

import {
  attachRun,
  checkStale,
  createDraft,
  findOpenDraft,
  getDraft,
  markDraftStale,
  setDraftStatus,
  type Draft,
} from "../drafts/index";
import { markDispatched, type InboundEvent } from "../events/bus";
import {
  describeIntent,
  idemKey,
  intentSchema,
  type Intent,
} from "../intents/index";
import { describeDrift, evaluateIntent, factsFor } from "../rules/index";
import { applyIntent } from "../write/applyIntent";
import { memoryFor } from "./agent";
import { mastra } from "./index";
import { readLiveDeal } from "./tools";

export type Thread = "pipeline" | "documents";

export function agentReady(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export type AgentMode = "model" | "scripted";

/**
 * Which agent runs.
 *
 * `scripted` when there is no key, or when `MOCK_AGENT=1` forces it. The
 * scripted one uses the same tools, rules, drafts and write layer — only the
 * judgement is a decision table. See `lib/mastra/scripted.ts`.
 */
export function agentMode(): AgentMode {
  if (process.env.MOCK_AGENT === "1") return "scripted";
  return agentReady() ? "model" : "scripted";
}

/* ─── Suspension plumbing ─────────────────────────────────── */

type Suspension = {
  runId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
};

/** Mastra's generate() output, narrowed to the parts this module needs. */
type GenerateOutput = {
  text?: string;
  finishReason?: string;
  runId?: string;
  suspendPayload?: {
    toolCallId?: string;
    toolName?: string;
    args?: Record<string, unknown>;
  };
};

function suspensionOf(output: GenerateOutput): Suspension | null {
  if (output.finishReason !== "suspended") return null;
  const p = output.suspendPayload;
  if (!p?.toolCallId || !p.toolName || !output.runId) return null;
  return {
    runId: output.runId,
    toolCallId: p.toolCallId,
    toolName: p.toolName,
    args: p.args ?? {},
  };
}

/**
 * Turns a suspended tool call into a pending draft.
 *
 * The facts are computed here, from the live record, at the moment the draft is
 * written — not from anything the model said and not from anything cached.
 */
async function draftFromSuspension(
  suspension: Suspension,
  fallbackOrgId: string,
): Promise<Draft | null> {
  const dealId = String(suspension.args.dealId ?? "");
  if (!dealId) return null;

  const parsed = intentSchema.safeParse(suspension.args.intent);
  if (!parsed.success) return null;

  const deal = await readLiveDeal(dealId);
  if (!deal) return null;

  const citations = Array.isArray(suspension.args.citations)
    ? (suspension.args.citations as { source: string; quote: string }[])
    : [];

  // The tool queues the draft itself, so the usual case is that one already
  // exists and all this does is tell it which run is waiting on it.
  const existing = await findOpenDraft({
    dealId,
    intentType: parsed.data.type,
    idemKey: idemKey(parsed.data),
  });
  if (existing) {
    await attachRun({
      draftId: existing.id,
      runId: suspension.runId,
      toolCallId: suspension.toolCallId,
    });
    return { ...existing, runId: suspension.runId, toolCallId: suspension.toolCallId };
  }

  return createDraft({
    orgId: deal.orgId || fallbackOrgId,
    dealId,
    intent: parsed.data,
    facts: factsFor(parsed.data.type, deal),
    rationale: String(suspension.args.rationale ?? ""),
    citations,
    runId: suspension.runId,
    toolCallId: suspension.toolCallId,
  });
}

/* ─── Waking up ───────────────────────────────────────────── */

export type WakeResult = {
  dealId: string;
  text: string;
  queued: Draft[];
  mode: AgentMode;
};

/**
 * Runs the agent once for one deal.
 *
 * `requireToolApproval` is a function rather than a flag on the tool, so the
 * gate is decided by the deal rules at call time — the same pure function the
 * write layer uses, reading the same live record. The model is never asked
 * whether its own proposal needs a human.
 */
export async function wakeForDeal(args: {
  dealId: string;
  orgId: string;
  prompt: string;
  thread?: Thread;
  /** The events that woke this run, when there were any. */
  events?: InboundEvent[];
}): Promise<WakeResult> {
  if (agentMode() === "scripted") {
    const { scriptedWake } = await import("./scripted");
    const result = await scriptedWake({
      dealId: args.dealId,
      orgId: args.orgId,
      thread: args.thread,
      events: args.events,
    });
    return { ...result, mode: "scripted" };
  }

  const agent = mastra().getAgentById("deal-agent");
  const output = (await agent.generate(args.prompt, {
    memory: memoryFor(args.dealId, args.thread ?? "pipeline"),
    requireToolApproval: async ({
      toolName,
      args: toolArgs,
    }: {
      toolName: string;
      args: Record<string, unknown>;
    }) => {
      if (toolName !== "propose_intent") return false;
      const parsed = intentSchema.safeParse(toolArgs.intent);
      // Anything we can't evaluate goes to a human by default.
      if (!parsed.success) return true;
      const deal = await readLiveDeal(String(toolArgs.dealId ?? args.dealId));
      if (!deal) return true;
      return evaluateIntent(deal, parsed.data).gate === "human";
    },
  })) as GenerateOutput;

  const queued: Draft[] = [];
  const suspension = suspensionOf(output);
  if (suspension) {
    const draft = await draftFromSuspension(suspension, args.orgId);
    if (draft) queued.push(draft);
  }

  return { dealId: args.dealId, text: output.text ?? "", queued, mode: "model" };
}

/** The prompt for a batch of events. Wake-ups say what happened, not what to do. */
export function promptForEvents(events: InboundEvent[]): string {
  if (!events.length) {
    return "Review this deal and act on anything that needs doing.";
  }
  const lines = events.map((e) => {
    const detail = JSON.stringify(e.payload);
    return `- ${e.kind} at ${e.receivedAt}: ${detail}`;
  });
  return `You have been woken by ${events.length} event${events.length > 1 ? "s" : ""} on deal ${events[0].dealId}:

${lines.join("\n")}

Read the deal, read anything relevant, and act if action is warranted. If nothing
needs doing, say so in one line and propose nothing.`;
}

/* ─── Deciding ────────────────────────────────────────────── */

export type DecisionResult =
  | { status: "applied"; description: string }
  | { status: "duplicate"; description: string }
  | { status: "stale"; reason: string }
  | { status: "refused"; reason: string }
  | { status: "rejected" };

/**
 * Approve a pending draft.
 *
 * Order matters: re-check, then write, then tell the model. The write is
 * authoritative and durable before the agent run is touched at all.
 */
export async function approveDraft(args: {
  draftId: string;
  by: string;
}): Promise<DecisionResult> {
  const draft = await getDraft(args.draftId);
  if (!draft) return { status: "refused", reason: "No such draft." };

  // Already swept. Say why it can't go out, not just that it can't.
  if (draft.status === "stale") {
    return {
      status: "stale",
      reason: draft.drift?.length
        ? describeDrift(draft.drift)
        : "The record moved after this was drafted.",
    };
  }
  if (draft.status !== "pending") {
    return {
      status: "refused",
      reason: `This draft is ${draft.status}, not pending.`,
    };
  }

  const deal = await readLiveDeal(draft.dealId);
  if (!deal) return { status: "refused", reason: "The deal is gone." };

  // The re-check at approval time. The write layer will do it again under a row
  // lock; this one exists so the queue can explain itself to the person who
  // just clicked.
  const check = checkStale(draft, deal);
  if (check.stale) {
    await markDraftStale(draft, check.drift, check.reason);
    await tellAgent(draft, "declined", `The facts moved: ${check.reason}.`);
    return { status: "stale", reason: check.reason };
  }

  await setDraftStatus({ id: draft.id, status: "approved", by: args.by });

  const result = await applyIntent({
    dealId: draft.dealId,
    intent: draft.intent,
    actor: args.by,
    draftId: draft.id,
  });

  if (result.status === "refused") {
    const reason = result.violations.map((v) => v.message).join(" ");
    if (result.drift?.length) {
      await markDraftStale(draft, result.drift, describeDrift(result.drift));
      await tellAgent(draft, "declined", reason);
      return { status: "stale", reason: describeDrift(result.drift) };
    }
    await setDraftStatus({ id: draft.id, status: "pending", by: args.by });
    return { status: "refused", reason };
  }

  await setDraftStatus({ id: draft.id, status: "applied", by: args.by });
  await tellAgent(draft, "approved");

  return result.status === "duplicate"
    ? { status: "duplicate", description: result.description }
    : { status: "applied", description: result.description };
}

export async function rejectDraft(args: {
  draftId: string;
  by: string;
  reason?: string;
}): Promise<DecisionResult> {
  const draft = await getDraft(args.draftId);
  if (!draft) return { status: "refused", reason: "No such draft." };

  await setDraftStatus({ id: draft.id, status: "rejected", by: args.by });
  await tellAgent(
    draft,
    "declined",
    args.reason ?? "A human declined this without giving a reason.",
  );
  return { status: "rejected" };
}

/**
 * Best-effort: let the suspended run know what happened, so the conversation
 * stays coherent and a declined proposal can be redrafted with the reason in
 * hand. Failure here is logged and ignored — the decision is already recorded
 * and already applied.
 */
async function tellAgent(
  draft: Draft,
  outcome: "approved" | "declined",
  reason?: string,
): Promise<void> {
  if (!draft.runId || !draft.toolCallId || !agentReady()) return;
  try {
    const agent = mastra().getAgentById("deal-agent") as unknown as {
      approveToolCallGenerate: (a: {
        runId: string;
        toolCallId: string;
      }) => Promise<unknown>;
      declineToolCallGenerate: (a: {
        runId: string;
        toolCallId: string;
        reason?: string;
      }) => Promise<unknown>;
    };

    if (outcome === "approved") {
      await agent.approveToolCallGenerate({
        runId: draft.runId,
        toolCallId: draft.toolCallId,
      });
    } else {
      await agent.declineToolCallGenerate({
        runId: draft.runId,
        toolCallId: draft.toolCallId,
        reason,
      });
    }
  } catch (err) {
    console.warn(
      `[dealpipe] could not resume run ${draft.runId} for draft ${draft.id}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Marks the events that woke a run as dispatched, with the run they produced. */
export async function closeBatch(args: {
  events: InboundEvent[];
  batchId: string;
  runId?: string;
}): Promise<void> {
  await markDispatched({
    eventIds: args.events.map((e) => e.id),
    batchId: args.batchId,
    runId: args.runId,
  });
}

export function describeDraft(draft: Draft): string {
  return describeIntent(draft.intent as Intent);
}
