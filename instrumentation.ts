/**
 * Runs once per server instance, before the first request is served.
 *
 * This is where the event dispatcher is wired up, so a wake-up never depends on
 * someone having loaded a page first.
 */

export async function register() {
  const { ensureDb } = await import("./lib/db/client");
  const { startDispatcher } = await import("./lib/agent/dispatcher");

  await ensureDb();
  startDispatcher();
}
