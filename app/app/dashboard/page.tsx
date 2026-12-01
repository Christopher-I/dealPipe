"use client";

import { useEffect, useMemo, useState } from "react";
import { History, RotateCw, TrendingUp } from "lucide-react";

import { usePersona } from "@/components/shared/PersonaProvider";
import type { Deal } from "@/types/domain";
import { AccountCard } from "@/components/dashboard/AccountCard";
import { ActivityManagerCard } from "@/components/dashboard/ActivityManagerCard";
import { AiPromptHero } from "@/components/dashboard/AiPromptHero";
import { AnnualProfitsCard } from "@/components/dashboard/AnnualProfitsCard";
import { DateTaskRow } from "@/components/dashboard/DateTaskRow";
import { DaysCountdownCard } from "@/components/dashboard/DaysCountdownCard";
import { GrowthRateDial } from "@/components/dashboard/GrowthRateDial";
import { MainStocksCard } from "@/components/dashboard/MainStocksCard";
import { MetricCard } from "@/components/dashboard/MetricCard";
import { ReviewRatingCard } from "@/components/dashboard/ReviewRatingCard";
import { SystemLockCard } from "@/components/dashboard/SystemLockCard";
import { VerticalActionRail } from "@/components/dashboard/VerticalActionRail";
import { YearChartCard } from "@/components/dashboard/YearChartCard";



export default function DashboardPage() {
  const { persona } = usePersona();

  const [income, setIncome] = useState<number>(23194.8);
  const [paid, setPaid] = useState<number>(8145.2);
  const [stocks, setStocks] = useState<number>(16073.49);
  const [daysToClose, setDaysToClose] = useState<number>(13);

  useEffect(() => {
    let alive = true;
    // The live record, same as the pipeline, so the dashboard cannot disagree
    // with the board after the agent has moved something.
    (async () => {
      const res = await fetch(`/api/deals?orgId=${persona.orgId}`, {
        cache: "no-store",
      });
      const payload = await res.json();
      if (!alive || !payload.ok) return;
      const deals: Deal[] = payload.deals;

      const wonValueUsd = deals
        .filter((d) => d.stage === "closed_won")
        .reduce((sum, d) => sum + d.amountUsd, 0);
      const pipelineValueUsd = deals
        .filter((d) => d.stage !== "closed_lost")
        .reduce((sum, d) => sum + d.amountUsd, 0);

      const won = wonValueUsd / 1000 / 52;
      const inflow = won > 0 ? won : 23_194.8;
      const outflow = inflow * 0.35;
      setIncome(Math.round(inflow * 100) / 100);
      setPaid(Math.round(outflow * 100) / 100);
      setStocks(pipelineValueUsd / 1_000_000);

      const now = Date.now();
      const upcoming = deals
        .filter(
          (d) => d.stage !== "closed_won" && d.stage !== "closed_lost",
        )
        .map((d) => new Date(d.expectedClose).getTime())
        .filter((t) => t > now)
        .sort((a, b) => a - b)[0];
      if (upcoming) {
        const days = Math.max(
          1,
          Math.round((upcoming - now) / 86_400_000),
        );
        setDaysToClose(Math.min(99, days));
      }
    })();
    return () => {
      alive = false;
    };
  }, [persona.orgId]);

  const today = useMemo(() => new Date(), []);
  const barChartTop = (income / 1000).toFixed(2);

  const growthPercent = 36;
  const stocksDelta = 9.3;

  return (
    <div className="space-y-4">
      <div className="flex flex-col desk:flex-row desk:items-center gap-4 desk:gap-6 mt-1">
        <DateTaskRow date={today} />
        <AiPromptHero />
      </div>

      <div className="flex gap-4">
        <div className="hidden desk:block">
          <VerticalActionRail />
        </div>

        <div className="flex-1 flex flex-col gap-4 min-w-0">
          {/* ── Row 1 ── */}
          <div className="grid gap-3 sm:gap-4 grid-cols-1 sm:grid-cols-2 desk:grid-cols-[minmax(0,3.2fr)_minmax(0,3fr)_minmax(0,5.8fr)] xl:grid-cols-[minmax(0,3fr)_minmax(0,3fr)_minmax(0,6fr)]">
            <AccountCard />

            <div className="flex flex-col gap-3 sm:gap-4">
              <MetricCard
                icon={RotateCw}
                label="Pipeline inflow"
                value={income}
                cadence="Weekly"
              />
              <MetricCard
                icon={History}
                label="Cap calls"
                value={paid}
                cadence="Weekly"
                action={{ icon: TrendingUp, line1: "View", line2: "trend" }}
              />
            </div>

            {/* Right cluster. One composition at every size:
                lock | days | year chart over dial | NAV.
                Mobile runs it on six equal tracks so tiles pair up,
                tablet gives it the full row at a fixed tile height,
                desktop stretches it against the two columns beside it. */}
            <div className="grid gap-3 grid-cols-6 sm:col-span-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,2fr)] sm:auto-rows-[200px] desk:col-span-1 desk:grid-rows-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="col-span-2 sm:col-span-1">
                <SystemLockCard />
              </div>
              <div className="col-span-4 sm:col-span-1">
                <DaysCountdownCard
                  days={daysToClose}
                  totalDays={30}
                  subtitle="To next close"
                />
              </div>
              <div className="col-span-3 sm:col-span-1">
                <YearChartCard />
              </div>
              <div className="col-span-3 sm:col-span-2 flex items-center justify-center [container-type:size]">
                <GrowthRateDial percent={growthPercent} />
              </div>
              <div className="col-span-6 sm:col-span-1">
                <MainStocksCard
                  value={stocks}
                  title="Portfolio NAV"
                  subtitle="Open + closed deals"
                  deltaPercent={stocksDelta}
                />
              </div>
            </div>
          </div>

          {/* ── Row 2 ── */}
          {/* Mobile: profits, activity, review stacked.
              Small tablet: profits | review, activity full width below.
              Tablet: profits + review share the left column, activity the right.
              Desktop: profits | activity | review. */}
          <div className="grid gap-3 sm:gap-4 grid-cols-1 sm:grid-cols-2 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] desk:grid-cols-[minmax(0,3fr)_minmax(0,6fr)_minmax(0,3fr)] min-[87.5rem]:grid-cols-[minmax(0,4fr)_minmax(0,5fr)_minmax(0,3fr)]">
            <div className="contents md:flex md:flex-col md:gap-4 desk:contents">
              <div className="order-1 md:flex-1 min-w-0">
                <AnnualProfitsCard />
              </div>
              <div className="order-3 sm:order-2 desk:order-3 min-w-0">
                <ReviewRatingCard className="sm:max-md:h-full sm:max-md:justify-between" />
              </div>
            </div>
            <div className="order-2 sm:order-3 sm:col-span-2 md:col-span-1 desk:order-2 min-w-0">
              <ActivityManagerCard amount={barChartTop} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
