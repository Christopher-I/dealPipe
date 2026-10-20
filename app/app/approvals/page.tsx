"use client";

import { ApprovalsBoard } from "@/components/agent/ApprovalsBoard";
import { usePersona } from "@/components/shared/PersonaProvider";

export default function ApprovalsPage() {
  const { persona } = usePersona();
  return <ApprovalsBoard orgId={persona.orgId} />;
}
