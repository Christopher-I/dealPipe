"use client";

import { ArrowUpRight } from "lucide-react";
import { useRouter } from "next/navigation";

export function ShowMyTasksPill({
  label = "Show my deals",
  href = "/app/deals",
  className = "",
}: {
  label?: string;
  href?: string;
  className?: string;
}) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.push(href)}
      className={`group inline-flex items-center justify-between gap-3 h-14 pl-7 pr-1.5 rounded-full font-medium whitespace-nowrap transition-[filter,transform] duration-200 ${className}`}
      style={{
        background:
          "linear-gradient(180deg, #EB6A4D 0%, #E15B3F 50%, #D74D31 100%)",
        color: "var(--color-text-on-accent)",
        fontSize: "var(--text-body)",
      }}
    >
      {label}
      <span
        className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
        style={{ backgroundColor: "var(--color-ink)" }}
      >
        <ArrowUpRight size={18} color="white" />
      </span>
    </button>
  );
}
