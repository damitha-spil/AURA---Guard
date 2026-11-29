// Overview tab: scan controls, gate, what was not measured, trend, hotspots, figures and the detected stack.
import * as React from "react";
import { Block, LoadProblem } from "@/components/app/quality/shared";
import { GateSection, NotMeasuredSection } from "@/components/app/quality/overview-gate";
import { FiguresSection, HotspotsSection, StackSection } from "@/components/app/quality/overview-facts";
import { TrendChart } from "@/components/app/quality/trend-chart";
import type { QualityData } from "@/components/app/quality/use-quality-data";

export function OverviewPage({ data, scanSlot }: { data: QualityData; scanSlot: React.ReactNode }) {
  const latest = data.latest;
  const trend = (
    <Block id="cq-trend-h" title="Trend">
      {data.history.kind === "ready" ? <TrendChart snapshots={data.history.value} /> : <LoadProblem state={data.history} what="The scan history" />}
    </Block>
  );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {scanSlot}
      {latest.kind === "ready" ? (
        <>
          <GateSection snapshot={latest.value} />
          <NotMeasuredSection snapshot={latest.value} />
          {trend}
          <HotspotsSection snapshot={latest.value} />
          <FiguresSection snapshot={latest.value} />
          <StackSection snapshot={latest.value} />
        </>
      ) : (
        <>
          <LoadProblem state={latest} what="The latest scan" />
          {latest.kind !== "loading" && trend}
        </>
      )}
    </div>
  );
}
