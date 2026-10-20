/**
 * The dispatcher.
 *
 * Wake-ups are events, not polling. This listens to the bus and runs the agent
 * when something actually happens. Nothing here asks the database whether there
 * is work yet.
 *
 * Routine events are held for a short window and delivered as one wake-up, so
 * three edits arriving together produce one run that sees all three rather than
 * three runs that each see a third of the picture. A stale draft is requeued on
 * a much shorter timer, because somebody is probably looking at the queue.
 */

import { bus, type EventKind, type InboundEvent } from "../events/bus";
import { agentMode, closeBatch, promptForEvents, wakeForDeal } from "../mastra/run";

const ROUTINE_WINDOW_MS = 2_000;
const REQUEUE_WINDOW_MS = 300;

const WINDOW_BY_KIND: Record<EventKind, number> = {
  broker_email: ROUTINE_WINDOW_MS,
  price_change: ROUTINE_WINDOW_MS,
  document_uploaded: ROUTINE_WINDOW_MS,
  manual_wake: REQUEUE_WINDOW_MS,
  draft_stale: REQUEUE_WINDOW_MS,
};

type Batch = {
  events: InboundEvent[];
  timer: NodeJS.Timeout;
  window: number;
};

type Globals = typeof globalThis & {
  __dealpipeDispatcher?: boolean;
  __dealpipeBatches?: Map<string, Batch>;
  __dealpipeInFlight?: Set<string>;
};

const g = globalThis as Globals;

function batches(): Map<string, Batch> {
  if (!g.__dealpipeBatches) g.__dealpipeBatches = new Map();
  return g.__dealpipeBatches;
}

function inFlight(): Set<string> {
  if (!g.__dealpipeInFlight) g.__dealpipeInFlight = new Set();
  return g.__dealpipeInFlight;
}

/** Idempotent: safe to call on every server start and every hot reload. */
export function startDispatcher(): void {
  if (g.__dealpipeDispatcher) return;
  g.__dealpipeDispatcher = true;

  bus().on("inbound", (event: InboundEvent) => {
    enqueue(event);
  });

  console.log("[dealpipe] dispatcher listening — wake-ups are events, not polling");
}

function enqueue(event: InboundEvent): void {
  const window = WINDOW_BY_KIND[event.kind] ?? ROUTINE_WINDOW_MS;
  const existing = batches().get(event.dealId);

  if (existing) {
    existing.events.push(event);
    // An event that wants a shorter window pulls the whole batch forward.
    if (window < existing.window) {
      clearTimeout(existing.timer);
      existing.window = window;
      existing.timer = setTimeout(() => void flush(event.dealId), window);
    }
    return;
  }

  batches().set(event.dealId, {
    events: [event],
    window,
    timer: setTimeout(() => void flush(event.dealId), window),
  });
}

async function flush(dealId: string): Promise<void> {
  const batch = batches().get(dealId);
  if (!batch) return;

  // One run per deal at a time. A deal that is already being worked keeps its
  // events buffered rather than racing a second run against the same record.
  if (inFlight().has(dealId)) {
    batch.timer = setTimeout(() => void flush(dealId), batch.window);
    return;
  }

  batches().delete(dealId);
  clearTimeout(batch.timer);
  inFlight().add(dealId);

  const batchId = `batch_${Date.now().toString(36)}`;
  try {
    const orgId = batch.events[0].orgId;
    const thread = batch.events.some((e) => e.kind === "document_uploaded")
      ? "documents"
      : "pipeline";

    const result = await wakeForDeal({
      dealId,
      orgId,
      prompt: promptForEvents(batch.events),
      thread,
      events: batch.events,
    });

    await closeBatch({ events: batch.events, batchId });

    console.log(
      `[dealpipe] ${dealId}: ${batch.events.length} event(s) → one ${agentMode()} run, ${result.queued.length} held for approval`,
    );
  } catch (err) {
    console.error(`[dealpipe] run failed for ${dealId}:`, err);
  } finally {
    inFlight().delete(dealId);
    // Anything that arrived mid-run is still buffered; give it its turn.
    if (batches().has(dealId)) {
      const next = batches().get(dealId)!;
      clearTimeout(next.timer);
      next.timer = setTimeout(() => void flush(dealId), next.window);
    }
  }
}
