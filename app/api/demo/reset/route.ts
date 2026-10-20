import { NextResponse } from "next/server";

import { heroDealId, resetScenario } from "@/lib/demo/scenario";

export const runtime = "nodejs";

/** Resets the agent's world so a take replays identically. */
export async function POST(req: Request) {
  let body: { orgId?: string; forgetMemory?: boolean } = {};
  try {
    body = await req.json();
  } catch {
    // An empty body is fine.
  }

  const orgId = body.orgId ?? "org_hudson";
  const result = await resetScenario({ orgId, forgetMemory: body.forgetMemory });
  return NextResponse.json({ ok: true, ...result });
}

export async function GET(req: Request) {
  const orgId = new URL(req.url).searchParams.get("orgId") ?? "org_hudson";
  return NextResponse.json({ ok: true, orgId, heroDealId: heroDealId(orgId) });
}
