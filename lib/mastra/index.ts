/**
 * The Mastra instance.
 *
 * Storage is Postgres, which is what makes a held approval durable: the
 * suspended run is a row, not a promise sitting in memory, so a restart between
 * proposal and approval changes nothing.
 */

import { Mastra } from "@mastra/core";

import { dealAgent, store } from "./agent";

type Globals = typeof globalThis & { __dealpipeMastra?: Mastra };

const g = globalThis as Globals;

export function mastra(): Mastra {
  if (!g.__dealpipeMastra) {
    g.__dealpipeMastra = new Mastra({
      storage: store(),
      agents: { dealAgent: dealAgent() },
    });
  }
  return g.__dealpipeMastra;
}

export { dealAgent, memoryFor, MODEL } from "./agent";
