// Labels for a finding: severity and source are separate things, and AI findings are always marked as AI.
import { Bot, CircleHelp, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SEVERITY_WORD, sourceLabel, type Finding, type FindingSeverity } from "@/lib/code-quality-types";

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  if (severity === "unknown") {
    return (
      <Badge variant="outline" className="h-auto gap-1 border-dashed text-left whitespace-normal">
        <CircleHelp aria-hidden="true" className="size-3.5" />
        {SEVERITY_WORD.unknown}
      </Badge>
    );
  }
  const variant = severity === "critical" || severity === "high" ? "destructive" : severity === "medium" ? "secondary" : "outline";
  return <Badge variant={variant}>{SEVERITY_WORD[severity]}</Badge>;
}

export function SourceBadge({ finding }: { finding: Pick<Finding, "source" | "sourceKind"> }) {
  const Icon = finding.sourceKind === "model" ? Bot : Wrench;
  return (
    <Badge variant={finding.sourceKind === "model" ? "secondary" : "outline"} className="h-auto gap-1 text-left break-all whitespace-normal">
      <Icon aria-hidden="true" className="size-3.5" />
      {sourceLabel(finding)}
    </Badge>
  );
}
