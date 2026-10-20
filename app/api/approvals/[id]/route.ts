import { NextResponse } from "next/server";

import { approveDraft, rejectDraft } from "@/lib/mastra/run";

export const runtime = "nodejs";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  let body: { action?: string; by?: string; reason?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body must be JSON: { action, by }" },
      { status: 400 },
    );
  }

  const by = body.by?.trim() || "unknown";

  if (body.action === "approve") {
    const result = await approveDraft({ draftId: id, by });
    return NextResponse.json({ ok: true, result });
  }

  if (body.action === "reject") {
    const result = await rejectDraft({ draftId: id, by, reason: body.reason });
    return NextResponse.json({ ok: true, result });
  }

  return NextResponse.json(
    { ok: false, error: "action must be 'approve' or 'reject'" },
    { status: 400 },
  );
}
