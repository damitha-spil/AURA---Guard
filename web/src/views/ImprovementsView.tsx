import * as React from "react";
import {
  Activity,
  AlertTriangle,
  Brain,
  Bug,
  CheckCircle2,
  Database,
  FlaskConical,
  History,
  Lock,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Page, PageHeader, TableSkeleton } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import { ago } from "@/lib/pulls";
import { cn } from "@/lib/utils";

type RsiLevel = "L1" | "L2";
type RsiOutcomeKind = "accepted" | "false_positive" | "rejected" | "missed_bug" | "reverted";
type RsiBenchmarkSplit = "dev" | "holdout";
type RsiBenchmarkLabel = "real_bug" | "false_alarm" | "clean_change";
type RsiMemoryOutcome = "worked" | "failed" | "rolled_back";
type RsiTab = "proposals" | "outcomes" | "benchmark" | "drift";

interface ExperimentMetricSet {
  precision?: number | null;
  recall?: number | null;
  f1?: number | null;
  falsePositives?: number | null;
  fp?: number | null;
  truePositives?: number | null;
  falseNegatives?: number | null;
  totalCases?: number | null;
}

interface RsiExperiment {
  id: string;
  proposalId?: string;
  proposalTitle?: string;
  target?: string;
  level?: RsiLevel;
  split?: string;
  createdAt?: string;
  before?: ExperimentMetricSet;
  after?: ExperimentMetricSet;
  baseline?: ExperimentMetricSet;
  candidate?: ExperimentMetricSet;
  beforePrecision?: number | null;
  afterPrecision?: number | null;
  beforeRecall?: number | null;
  afterRecall?: number | null;
  beforeF1?: number | null;
  afterF1?: number | null;
  beforeFalsePositives?: number | null;
  afterFalsePositives?: number | null;
  safetyPass?: boolean;
  safetyPassed?: boolean;
  safetyNotes?: string;
  promotionEligible?: boolean;
  eligible?: boolean;
  verdict?: string;
  reason?: string;
}

interface RsiProposal {
  id: string;
  level: RsiLevel | string;
  target: string;
  title: string;
  diagnosis: string;
  prediction: string;
  candidateContent?: string;
  diffPreview?: string;
  diff?: string;
  status: string;
  experimentId?: string;
  experiment?: RsiExperiment | null;
  latestExperiment?: RsiExperiment | null;
  createdAt?: string;
  decidedAt?: string;
  decisionReason?: string;
  sourceCluster?: {
    sourceEngine?: string;
    ruleId?: string;
    count?: number;
  };
}

interface RsiFailureCluster {
  id?: string;
  sourceEngine: string;
  ruleId: string;
  count: number;
  sampleTitle?: string;
  lastSeenAt?: string;
}

interface RsiOutcome {
  id: string;
  outcome: RsiOutcomeKind | string;
  sourceEngine?: string;
  ruleId?: string;
  repoId?: string;
  file?: string;
  line?: number | null;
  title?: string;
  snippet?: string;
  codeSnippet?: string;
  message?: string;
  notes?: string;
  reason?: string;
  createdAt?: string;
}

interface RsiBenchmarkCase {
  id: string;
  split: RsiBenchmarkSplit | string;
  label: RsiBenchmarkLabel | string;
  repoId?: string;
  file?: string;
  ruleId?: string;
  title: string;
  snippet?: string;
  notes?: string;
  createdAt?: string;
}

interface RsiHoldoutStats {
  count?: number;
  total?: number;
  sealed?: boolean;
  byLabel?: Record<string, number>;
  real_bug?: number;
  false_alarm?: number;
  clean_change?: number;
}

interface RsiVersion {
  id?: string;
  versionId?: string;
  level?: RsiLevel | string;
  target: string;
  version?: string | number;
  proposalId?: string;
  title?: string;
  previousVersionId?: string | null;
  active?: boolean;
  status?: string;
  promotedAt?: string;
  createdAt?: string;
}

interface RsiDriftAlert {
  id: string;
  versionId: string;
  target?: string;
  level?: RsiLevel | string;
  severity?: string;
  message?: string;
  reason?: string;
  baselineFpRate?: number | null;
  currentFpRate?: number | null;
  resolved?: boolean;
  status?: string;
  detectedAt?: string;
  createdAt?: string;
}

interface RsiMemoryEntry {
  id: string;
  outcome: RsiMemoryOutcome | string;
  status?: string;
  level?: RsiLevel | string;
  target?: string;
  title?: string;
  summary?: string;
  lesson?: string;
  reason?: string;
  proposalId?: string;
  versionId?: string;
  createdAt?: string;
}

interface RsiSummaryMetrics {
  totalOutcomes?: number;
  falsePositiveRate?: number;
  falsePositiveRatePct?: number;
  falsePositives?: number;
  devBenchmarkCount?: number;
  holdoutBenchmarkCount?: number;
  pendingProposals?: number;
  driftAlertCount?: number;
}

interface RsiSummaryPayload {
  metrics?: RsiSummaryMetrics;
  stats?: RsiSummaryMetrics;
  totalOutcomes?: number;
  falsePositiveRate?: number;
  falsePositiveRatePct?: number;
  pendingProposals?: number;
  driftAlertCount?: number;
  proposals?: RsiProposal[];
  outcomes?: RsiOutcome[];
  failureClusters?: RsiFailureCluster[];
  clusters?: RsiFailureCluster[];
  devBenchmark?: RsiBenchmarkCase[];
  devCases?: RsiBenchmarkCase[];
  benchmarkCases?: RsiBenchmarkCase[];
  benchmarks?: RsiBenchmarkCase[];
  holdoutStats?: RsiHoldoutStats;
  holdoutSummary?: RsiHoldoutStats;
  holdoutCount?: number;
  experiments?: RsiExperiment[];
  activeVersions?: RsiVersion[];
  versions?: RsiVersion[];
  driftAlerts?: RsiDriftAlert[];
  alerts?: RsiDriftAlert[];
  memory?: RsiMemoryEntry[];
  memories?: RsiMemoryEntry[];
  rsiMemory?: RsiMemoryEntry[];
}

const SAFETY_NOTICE = "L1 Knowledge & L2 Behaviour only · Human approval required · Masking & gates immutable";

const OUTCOME_FILTERS: readonly (readonly [string, string])[] = [
  ["all", "All outcomes"],
  ["accepted", "Accepted"],
  ["false_positive", "False positive"],
  ["rejected", "Rejected"],
  ["missed_bug", "Missed bug"],
  ["reverted", "Reverted"],
];

const MEMORY_FILTERS: readonly (readonly [string, string])[] = [
  ["all", "All memory"],
  ["worked", "Worked"],
  ["failed", "Failed"],
  ["rolled_back", "Rolled back"],
];

function safeAgo(iso?: string): string {
  return iso ? ago(iso) : "unknown";
}

function formatScorePct(value: number | null | undefined): string {
  if (typeof value !== "number" || Number.isNaN(value)) return "—";
  const pct = value <= 1 && value >= 0 ? value * 100 : value;
  return `${pct.toFixed(1)}%`;
}

function formatFpRatePct(
  explicitPct: number | undefined,
  rawRate: number | undefined,
  outcomes: RsiOutcome[],
  totalOutcomes: number,
): string {
  if (typeof explicitPct === "number" && !Number.isNaN(explicitPct)) {
    return `${explicitPct.toFixed(1)}%`;
  }
  if (typeof rawRate === "number" && !Number.isNaN(rawRate)) {
    if (rawRate === 0) return "0.0%";
    const pct = rawRate <= 1 && rawRate > 0 ? rawRate * 100 : rawRate;
    return `${pct.toFixed(1)}%`;
  }
  if (totalOutcomes > 0 && outcomes.length > 0) {
    const fpCount = outcomes.filter((o) => o.outcome === "false_positive").length;
    return `${((fpCount / outcomes.length) * 100).toFixed(1)}%`;
  }
  return "0.0%";
}

function formatCount(value: number | null | undefined): string {
  return typeof value === "number" && !Number.isNaN(value) ? String(value) : "—";
}

function proposalStatusMeta(status: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch (status) {
    case "approved":
    case "promoted":
      return { label: status, variant: "default" };
    case "rejected":
    case "rolled_back":
      return { label: status.replace("_", " "), variant: "destructive" };
    case "evaluated":
      return { label: "evaluated", variant: "secondary" };
    default:
      return { label: status || "pending", variant: "outline" };
  }
}

function outcomeMeta(outcome: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (outcome) {
    case "accepted":
      return { label: "accepted", variant: "default", Icon: CheckCircle2 };
    case "false_positive":
      return { label: "false positive", variant: "destructive", Icon: AlertTriangle };
    case "missed_bug":
      return { label: "missed bug", variant: "destructive", Icon: Bug };
    case "reverted":
      return { label: "reverted", variant: "secondary", Icon: RotateCcw };
    case "rejected":
    default:
      return { label: outcome.replace("_", " ") || "rejected", variant: "outline", Icon: XCircle };
  }
}

function benchmarkLabelMeta(label: string): {
  text: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch (label) {
    case "real_bug":
      return { text: "real bug", variant: "destructive" };
    case "false_alarm":
      return { text: "false alarm", variant: "secondary" };
    case "clean_change":
      return { text: "clean change", variant: "default" };
    default:
      return { text: label.replace("_", " "), variant: "outline" };
  }
}

function memoryMeta(outcome: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (outcome) {
    case "worked":
      return { label: "worked", variant: "default", Icon: CheckCircle2 };
    case "rolled_back":
      return { label: "rolled back", variant: "destructive", Icon: RotateCcw };
    case "failed":
    default:
      return { label: outcome.replace("_", " ") || "failed", variant: "secondary", Icon: XCircle };
  }
}

function normalizeExperiment(exp: RsiExperiment) {
  const before = exp.before ?? exp.baseline ?? {};
  const after = exp.after ?? exp.candidate ?? {};
  const precisionBefore = before.precision ?? exp.beforePrecision ?? null;
  const precisionAfter = after.precision ?? exp.afterPrecision ?? null;
  const recallBefore = before.recall ?? exp.beforeRecall ?? null;
  const recallAfter = after.recall ?? exp.afterRecall ?? null;
  const f1Before = before.f1 ?? exp.beforeF1 ?? null;
  const f1After = after.f1 ?? exp.afterF1 ?? null;
  const fpBefore = before.falsePositives ?? before.fp ?? exp.beforeFalsePositives ?? null;
  const fpAfter = after.falsePositives ?? after.fp ?? exp.afterFalsePositives ?? null;
  const safetyPass = exp.safetyPass ?? exp.safetyPassed ?? true;
  const eligible = exp.promotionEligible ?? exp.eligible ?? false;
  const verdictText = exp.verdict || (eligible ? "Eligible for promotion" : "Not eligible");
  return {
    precisionBefore,
    precisionAfter,
    recallBefore,
    recallAfter,
    f1Before,
    f1After,
    fpBefore,
    fpAfter,
    safetyPass,
    eligible,
    verdictText,
  };
}

function KpiTile({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader className="pb-1">
        <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs font-medium tracking-wide uppercase">
          <span className="truncate">{label}</span>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
        </div>
      </CardHeader>
      <CardContent className="grid gap-1">
        <div className="text-2xl font-bold tracking-tight tabular-nums">{value}</div>
        {hint && <p className="text-muted-foreground truncate text-xs">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function ExperimentScoreStrip({ experiment }: { experiment: RsiExperiment }) {
  const m = normalizeExperiment(experiment);
  return (
    <div className="bg-muted/30 grid gap-2.5 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="font-medium">Experiment evaluation</span>
          {experiment.split && (
            <Badge variant="outline" className="text-[11px]">
              {experiment.split}
            </Badge>
          )}
          {experiment.createdAt && (
            <span className="text-muted-foreground">{safeAgo(experiment.createdAt)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={m.safetyPass ? "secondary" : "destructive"} className="gap-1">
            {m.safetyPass ? (
              <ShieldCheck className="size-3" aria-hidden="true" />
            ) : (
              <ShieldAlert className="size-3" aria-hidden="true" />
            )}
            <span>{m.safetyPass ? "Safety Pass" : "Safety Fail"}</span>
          </Badge>
          <Badge variant={m.eligible ? "default" : "outline"} className="gap-1">
            {m.eligible ? (
              <CheckCircle2 className="size-3" aria-hidden="true" />
            ) : (
              <XCircle className="size-3" aria-hidden="true" />
            )}
            <span>{m.verdictText}</span>
          </Badge>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">Precision</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatScorePct(m.precisionBefore)} → {formatScorePct(m.precisionAfter)}
          </div>
        </div>
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">Recall</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatScorePct(m.recallBefore)} → {formatScorePct(m.recallAfter)}
          </div>
        </div>
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">F1 Score</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatScorePct(m.f1Before)} → {formatScorePct(m.f1After)}
          </div>
        </div>
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">False Positives</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatCount(m.fpBefore)} → {formatCount(m.fpAfter)}
          </div>
        </div>
      </div>

      {(experiment.reason || experiment.safetyNotes) && (
        <p className="text-muted-foreground text-xs break-words">
          {experiment.reason || experiment.safetyNotes}
        </p>
      )}
    </div>
  );
}

export function ImprovementsView() {
  const baseId = React.useId();

  const [summary, setSummary] = React.useState<RsiSummaryPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState("");
  const [activeTab, setActiveTab] = React.useState<RsiTab>("proposals");
  const [statusMessage, setStatusMessage] = React.useState("");

  // Proposals & Loop state
  const [diagnosing, setDiagnosing] = React.useState(false);
  const [showNewProposal, setShowNewProposal] = React.useState(false);
  const [propLevel, setPropLevel] = React.useState<RsiLevel>("L1");
  const [propTarget, setPropTarget] = React.useState("");
  const [propTitle, setPropTitle] = React.useState("");
  const [propDiagnosis, setPropDiagnosis] = React.useState("");
  const [propPrediction, setPropPrediction] = React.useState("");
  const [propCandidate, setPropCandidate] = React.useState("");
  const [propErrors, setPropErrors] = React.useState<Partial<Record<"target" | "title" | "diagnosis" | "prediction" | "candidate", string>>>({});
  const [submittingProposal, setSubmittingProposal] = React.useState(false);
  const [runningExpId, setRunningExpId] = React.useState<string | null>(null);
  const [decidingId, setDecidingId] = React.useState<string | null>(null);

  const propTargetRef = React.useRef<HTMLInputElement>(null);
  const propTitleRef = React.useRef<HTMLInputElement>(null);
  const propDiagnosisRef = React.useRef<HTMLTextAreaElement>(null);
  const propPredictionRef = React.useRef<HTMLTextAreaElement>(null);
  const propCandidateRef = React.useRef<HTMLTextAreaElement>(null);

  // Outcomes state
  const [outcomeFilter, setOutcomeFilter] = React.useState("all");
  const [addingOutcomeKey, setAddingOutcomeKey] = React.useState<string | null>(null);

  // Benchmark form & delete state
  const [benchSplit, setBenchSplit] = React.useState<RsiBenchmarkSplit>("dev");
  const [benchLabel, setBenchLabel] = React.useState<RsiBenchmarkLabel>("false_alarm");
  const [benchRepoId, setBenchRepoId] = React.useState("");
  const [benchFile, setBenchFile] = React.useState("");
  const [benchRuleId, setBenchRuleId] = React.useState("");
  const [benchTitle, setBenchTitle] = React.useState("");
  const [benchSnippet, setBenchSnippet] = React.useState("");
  const [benchNotes, setBenchNotes] = React.useState("");
  const [benchErrors, setBenchErrors] = React.useState<Partial<Record<"title", string>>>({});
  const [submittingBench, setSubmittingBench] = React.useState(false);
  const [deletingBenchId, setDeletingBenchId] = React.useState<string | null>(null);
  const benchTitleRef = React.useRef<HTMLInputElement>(null);

  // Drift & Memory state
  const [rollingBackId, setRollingBackId] = React.useState<string | null>(null);
  const [memoryFilter, setMemoryFilter] = React.useState("all");

  const loadSummary = React.useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    const res = await apiGet<RsiSummaryPayload>("/api/rsi/summary");
    if (res.ok && res.data && typeof res.data === "object") {
      setSummary(res.data);
      setLoadError("");
    } else {
      const msg = res.error || "Could not load RSI improvement summary.";
      setLoadError(msg);
      if (isRefresh) toast.error(msg);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  React.useEffect(() => {
    void loadSummary(false);
  }, [loadSummary]);

  const proposals = summary?.proposals ?? [];
  const outcomes = summary?.outcomes ?? [];
  const clusters = summary?.failureClusters ?? summary?.clusters ?? [];
  const allBenchmarkCases = summary?.devBenchmark ?? summary?.devCases ?? summary?.benchmarkCases ?? summary?.benchmarks ?? [];
  const devCases = allBenchmarkCases.filter((c) => c.split !== "holdout");
  const holdoutStats = summary?.holdoutStats ?? summary?.holdoutSummary;
  const experiments = summary?.experiments ?? [];
  const activeVersions = summary?.activeVersions ?? summary?.versions ?? [];
  const driftAlerts = summary?.driftAlerts ?? summary?.alerts ?? [];
  const memoryEntries = summary?.memory ?? summary?.memories ?? summary?.rsiMemory ?? [];

  const m = summary?.metrics ?? summary?.stats ?? {};
  const totalOutcomes = m.totalOutcomes ?? summary?.totalOutcomes ?? outcomes.length;
  const fpRateText = formatFpRatePct(
    m.falsePositiveRatePct ?? summary?.falsePositiveRatePct,
    m.falsePositiveRate ?? summary?.falsePositiveRate,
    outcomes,
    totalOutcomes,
  );
  const devCount = m.devBenchmarkCount ?? devCases.length;
  const holdoutCount =
    m.holdoutBenchmarkCount ??
    holdoutStats?.count ??
    holdoutStats?.total ??
    summary?.holdoutCount ??
    allBenchmarkCases.filter((c) => c.split === "holdout").length;
  const pendingProposals =
    m.pendingProposals ??
    summary?.pendingProposals ??
    proposals.filter((p) => p.status === "pending" || p.status === "proposed" || p.status === "evaluated").length;
  const unresolvedAlerts = driftAlerts.filter((a) => !a.resolved && a.status !== "resolved");
  const driftAlertCount = m.driftAlertCount ?? summary?.driftAlertCount ?? unresolvedAlerts.length;

  const filteredOutcomes = React.useMemo(() => {
    if (outcomeFilter === "all") return outcomes;
    return outcomes.filter((o) => o.outcome === outcomeFilter);
  }, [outcomes, outcomeFilter]);

  const filteredMemory = React.useMemo(() => {
    if (memoryFilter === "all") return memoryEntries;
    return memoryEntries.filter((entry) => (entry.outcome || entry.status) === memoryFilter);
  }, [memoryEntries, memoryFilter]);

  function findLinkedExperiment(proposal: RsiProposal): RsiExperiment | undefined {
    if (proposal.latestExperiment) return proposal.latestExperiment;
    if (proposal.experiment) return proposal.experiment;
    if (proposal.experimentId) {
      const byId = experiments.find((e) => e.id === proposal.experimentId);
      if (byId) return byId;
    }
    return experiments.find((e) => e.proposalId === proposal.id);
  }

  async function handleDiagnoseFailures() {
    setDiagnosing(true);
    const res = await apiPost<{ ok?: boolean; created?: number; proposals?: RsiProposal[]; message?: string }>(
      "/api/rsi/proposals/diagnose",
      {},
    );
    setDiagnosing(false);
    if (!res.ok) {
      toast.error(res.error || "Could not diagnose repeated failures.");
      return;
    }
    const count =
      typeof res.data.created === "number"
        ? res.data.created
        : Array.isArray(res.data.proposals)
          ? res.data.proposals.length
          : null;
    const msg =
      res.data.message ||
      (count !== null
        ? count > 0
          ? `Generated ${count} improvement proposal(s) from repeated failure clusters.`
          : "No new repeated failure patterns crossed the proposal threshold."
        : "Failure diagnosis complete.");
    toast.success(msg);
    setStatusMessage(msg);
    await loadSummary(false);
  }

  async function handleCreateProposal(e: React.FormEvent) {
    e.preventDefault();
    const nextErrors: typeof propErrors = {};
    if (!propTarget.trim()) nextErrors.target = "Target skill, rule, or policy is required.";
    if (!propTitle.trim()) nextErrors.title = "Proposal title is required.";
    if (!propDiagnosis.trim()) nextErrors.diagnosis = "Diagnosis is required.";
    if (!propPrediction.trim()) nextErrors.prediction = "Prediction is required.";
    if (!propCandidate.trim()) nextErrors.candidate = "Candidate content is required.";
    setPropErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      if (nextErrors.target) propTargetRef.current?.focus();
      else if (nextErrors.title) propTitleRef.current?.focus();
      else if (nextErrors.diagnosis) propDiagnosisRef.current?.focus();
      else if (nextErrors.prediction) propPredictionRef.current?.focus();
      else if (nextErrors.candidate) propCandidateRef.current?.focus();
      return;
    }

    setSubmittingProposal(true);
    const res = await apiPost<{ proposal?: RsiProposal }>("/api/rsi/proposals", {
      level: propLevel,
      target: propTarget.trim(),
      title: propTitle.trim(),
      diagnosis: propDiagnosis.trim(),
      prediction: propPrediction.trim(),
      candidateContent: propCandidate.trim(),
    });
    setSubmittingProposal(false);

    if (!res.ok) {
      toast.error(res.error || "Could not create proposal.");
      return;
    }

    const msg = `Created ${propLevel} proposal "${propTitle.trim()}" for human review.`;
    toast.success(msg);
    setStatusMessage(msg);
    setPropTarget("");
    setPropTitle("");
    setPropDiagnosis("");
    setPropPrediction("");
    setPropCandidate("");
    setPropErrors({});
    setShowNewProposal(false);
    await loadSummary(false);
  }

  async function handleRunExperiment(proposal: RsiProposal) {
    setRunningExpId(proposal.id);
    const res = await apiPost<{ experiment?: RsiExperiment }>("/api/rsi/experiments/run", {
      proposalId: proposal.id,
    });
    setRunningExpId(null);
    if (!res.ok) {
      toast.error(res.error || "Experiment run failed.");
      return;
    }
    const msg = `Completed benchmark experiment for "${proposal.title}".`;
    toast.success(msg);
    setStatusMessage(msg);
    await loadSummary(false);
  }

  async function handleDecideProposal(proposal: RsiProposal, decision: "approved" | "rejected") {
    setDecidingId(proposal.id);
    const res = await apiPost(`/api/rsi/proposals/${encodeURIComponent(proposal.id)}/decide`, {
      decision,
    });
    setDecidingId(null);
    if (!res.ok) {
      toast.error(res.error || `Could not ${decision === "approved" ? "approve" : "reject"} proposal.`);
      return;
    }
    const msg = `Proposal "${proposal.title}" ${decision}.`;
    toast.success(msg);
    setStatusMessage(msg);
    await loadSummary(false);
  }

  async function handleAddOutcomeToBenchmark(outcome: RsiOutcome, split: RsiBenchmarkSplit) {
    const key = `${outcome.id}-${split}`;
    setAddingOutcomeKey(key);
    const inferredLabel: RsiBenchmarkLabel =
      outcome.outcome === "false_positive" || outcome.outcome === "rejected" || outcome.outcome === "reverted"
        ? "false_alarm"
        : "real_bug";

    const res = await apiPost("/api/rsi/benchmark", {
      split,
      label: inferredLabel,
      repoId: outcome.repoId || "default",
      file: outcome.file || "unknown",
      ruleId: outcome.ruleId || "",
      title: outcome.title || `${outcome.sourceEngine || "review"} ${outcome.ruleId || outcome.outcome}`.trim(),
      snippet: outcome.snippet || outcome.codeSnippet || outcome.message || outcome.title || "",
      notes: outcome.notes || outcome.reason || `Promoted from human outcome (${outcome.outcome})`,
      outcomeId: outcome.id,
    });
    setAddingOutcomeKey(null);
    if (!res.ok) {
      toast.error(res.error || "Could not add outcome to benchmark.");
      return;
    }
    const dest = split === "holdout" ? "Hidden Holdout" : "Dev Benchmark";
    const msg = `Added outcome to ${dest}.`;
    toast.success(msg);
    setStatusMessage(msg);
    await loadSummary(false);
  }

  async function handleAddBenchmarkCase(e: React.FormEvent) {
    e.preventDefault();
    if (!benchTitle.trim()) {
      setBenchErrors({ title: "Case title is required." });
      benchTitleRef.current?.focus();
      return;
    }
    setBenchErrors({});
    setSubmittingBench(true);
    const res = await apiPost("/api/rsi/benchmark", {
      split: benchSplit,
      label: benchLabel,
      repoId: benchRepoId.trim(),
      file: benchFile.trim(),
      ruleId: benchRuleId.trim(),
      title: benchTitle.trim(),
      snippet: benchSnippet,
      notes: benchNotes.trim(),
    });
    setSubmittingBench(false);
    if (!res.ok) {
      toast.error(res.error || "Could not add benchmark case.");
      return;
    }
    const msg =
      benchSplit === "holdout"
        ? `Added sealed Holdout case "${benchTitle.trim()}".`
        : `Added Dev benchmark case "${benchTitle.trim()}".`;
    toast.success(msg);
    setStatusMessage(msg);
    setBenchFile("");
    setBenchRuleId("");
    setBenchTitle("");
    setBenchSnippet("");
    setBenchNotes("");
    await loadSummary(false);
  }

  async function handleDeleteBenchmark(item: RsiBenchmarkCase) {
    setDeletingBenchId(item.id);
    const res = await apiDelete(`/api/rsi/benchmark/${encodeURIComponent(item.id)}`);
    setDeletingBenchId(null);
    if (!res.ok) {
      toast.error(res.error || "Could not delete benchmark case.");
      return;
    }
    const msg = `Removed Dev benchmark case "${item.title}".`;
    toast.success(msg);
    setStatusMessage(msg);
    await loadSummary(false);
  }

  async function handleRollback(versionId: string) {
    setRollingBackId(versionId);
    const res = await apiPost("/api/rsi/rollback", { versionId });
    setRollingBackId(null);
    if (!res.ok) {
      toast.error(res.error || "Rollback failed.");
      return;
    }
    const msg = `Rolled back version ${versionId} to its previous state.`;
    toast.success(msg);
    setStatusMessage(msg);
    await loadSummary(false);
  }

  const newProposalFormId = `${baseId}-new-proposal-form`;
  const newProposalHeadingId = `${baseId}-new-proposal-heading`;
  const benchFormHeadingId = `${baseId}-bench-form-heading`;

  if (loading) {
    return (
      <Page>
        <PageHeader
          title="Improvements (RSI)"
          description="Controlled recursive self-improvement loop with sealed holdout benchmarking and rollback safety."
        />
        <TableSkeleton rows={6} />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Improvements (RSI)"
        description="Controlled recursive self-improvement loop: diagnose repeated failures, validate L1/L2 changes on Dev & sealed Holdout benchmarks, and guard against post-promotion drift."
        actions={
          <Button type="button" variant="outline" size="sm" onClick={() => void loadSummary(true)} disabled={refreshing}>
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden="true" />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </Button>
        }
      />

      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {loadError && (
        <div role="alert" className="border-destructive/40 bg-destructive/10 text-destructive flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-sm">
          <span>{loadError}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void loadSummary(true)}>
            Retry
          </Button>
        </div>
      )}

      {/* Top KPI strip */}
      <section aria-label="RSI key metrics" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <KpiTile
          label="Total Outcomes"
          value={totalOutcomes}
          hint="Human review & QA feedback"
          icon={Activity}
        />
        <KpiTile
          label="False-Positive Rate"
          value={fpRateText}
          hint="From recorded outcomes"
          icon={AlertTriangle}
        />
        <KpiTile
          label="Dev / Holdout Cases"
          value={`${devCount} / ${holdoutCount}`}
          hint="Holdout sealed from proposers"
          icon={Database}
        />
        <KpiTile
          label="Pending Proposals"
          value={pendingProposals}
          hint={`${proposals.length} total proposal(s)`}
          icon={TrendingUp}
        />
        <KpiTile
          label="Drift Alerts"
          value={driftAlertCount}
          hint={`${activeVersions.length} active version(s)`}
          icon={ShieldAlert}
        />
      </section>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as RsiTab)} className="min-w-0 gap-4">
        <TabsList aria-label="Improvements studio sections" className="max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="proposals" className="shrink-0">
            Proposals &amp; Loop ({proposals.length})
          </TabsTrigger>
          <TabsTrigger value="outcomes" className="shrink-0">
            Outcomes ({outcomes.length})
          </TabsTrigger>
          <TabsTrigger value="benchmark" className="shrink-0">
            Benchmark &amp; Experiments ({devCount + holdoutCount})
          </TabsTrigger>
          <TabsTrigger value="drift" className="shrink-0">
            Drift &amp; Memory ({driftAlertCount + memoryEntries.length})
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Proposals & Loop */}
        <TabsContent value="proposals">
          <div className="grid min-w-0 gap-4">
            <Card size="sm">
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="gap-1.5 px-2.5 py-1 text-xs whitespace-normal">
                    <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{SAFETY_NOTICE}</span>
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => void handleDiagnoseFailures()} disabled={diagnosing}>
                    <Radar className="size-3.5" aria-hidden="true" />
                    <span>{diagnosing ? "Diagnosing..." : "Diagnose Repeated Failures"}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    aria-expanded={showNewProposal}
                    aria-controls={newProposalFormId}
                    onClick={() => setShowNewProposal((prev) => !prev)}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>{showNewProposal ? "Close Form" : "New Proposal"}</span>
                  </Button>
                </div>
              </CardContent>
            </Card>

            {showNewProposal && (
              <Card id={newProposalFormId}>
                <CardHeader>
                  <CardTitle id={newProposalHeadingId} className="text-base">
                    New Improvement Proposal
                  </CardTitle>
                  <CardDescription>
                    Draft an L1 knowledge rule/skill patch or L2 behaviour threshold adjustment. Proposals never activate without experiment verification and explicit human approval.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form aria-labelledby={newProposalHeadingId} onSubmit={handleCreateProposal} noValidate className="grid gap-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor={`${baseId}-prop-level`}>Level</Label>
                        <Select name="level" value={propLevel} onValueChange={(v) => setPropLevel(v as RsiLevel)}>
                          <SelectTrigger id={`${baseId}-prop-level`} className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="L1">L1 — Knowledge (Skills, Rules, Prompts)</SelectItem>
                            <SelectItem value="L2">L2 — Behaviour (Thresholds, Routing, Policies)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="grid gap-1.5">
                        <Label htmlFor={`${baseId}-prop-target`}>
                          Target <span aria-hidden="true">*</span>
                        </Label>
                        <Input
                          ref={propTargetRef}
                          id={`${baseId}-prop-target`}
                          name="target"
                          value={propTarget}
                          onChange={(e) => {
                            setPropTarget(e.target.value);
                            if (propErrors.target) setPropErrors((prev) => ({ ...prev, target: undefined }));
                          }}
                          placeholder="e.g. qe-ast-rules or review-prompt"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          required
                          aria-invalid={propErrors.target ? "true" : undefined}
                          aria-describedby={propErrors.target ? `${baseId}-prop-target-err` : undefined}
                        />
                        {propErrors.target && (
                          <p id={`${baseId}-prop-target-err`} className="text-destructive text-xs">
                            {propErrors.target}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-prop-title`}>
                        Title <span aria-hidden="true">*</span>
                      </Label>
                      <Input
                        ref={propTitleRef}
                        id={`${baseId}-prop-title`}
                        name="title"
                        value={propTitle}
                        onChange={(e) => {
                          setPropTitle(e.target.value);
                          if (propErrors.title) setPropErrors((prev) => ({ ...prev, title: undefined }));
                        }}
                        placeholder="Short summary of the proposed improvement"
                        required
                        aria-invalid={propErrors.title ? "true" : undefined}
                        aria-describedby={propErrors.title ? `${baseId}-prop-title-err` : undefined}
                      />
                      {propErrors.title && (
                        <p id={`${baseId}-prop-title-err`} className="text-destructive text-xs">
                          {propErrors.title}
                        </p>
                      )}
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor={`${baseId}-prop-diagnosis`}>
                          Diagnosis <span aria-hidden="true">*</span>
                        </Label>
                        <Textarea
                          ref={propDiagnosisRef}
                          id={`${baseId}-prop-diagnosis`}
                          name="diagnosis"
                          value={propDiagnosis}
                          onChange={(e) => {
                            setPropDiagnosis(e.target.value);
                            if (propErrors.diagnosis) setPropErrors((prev) => ({ ...prev, diagnosis: undefined }));
                          }}
                          placeholder="Root cause of the repeated false positives or missed bugs"
                          className="min-h-20"
                          required
                          aria-invalid={propErrors.diagnosis ? "true" : undefined}
                          aria-describedby={propErrors.diagnosis ? `${baseId}-prop-diagnosis-err` : undefined}
                        />
                        {propErrors.diagnosis && (
                          <p id={`${baseId}-prop-diagnosis-err`} className="text-destructive text-xs">
                            {propErrors.diagnosis}
                          </p>
                        )}
                      </div>

                      <div className="grid gap-1.5">
                        <Label htmlFor={`${baseId}-prop-prediction`}>
                          Prediction <span aria-hidden="true">*</span>
                        </Label>
                        <Textarea
                          ref={propPredictionRef}
                          id={`${baseId}-prop-prediction`}
                          name="prediction"
                          value={propPrediction}
                          onChange={(e) => {
                            setPropPrediction(e.target.value);
                            if (propErrors.prediction) setPropErrors((prev) => ({ ...prev, prediction: undefined }));
                          }}
                          placeholder="Expected effect on Precision, Recall, F1, and False Positives"
                          className="min-h-20"
                          required
                          aria-invalid={propErrors.prediction ? "true" : undefined}
                          aria-describedby={propErrors.prediction ? `${baseId}-prop-prediction-err` : undefined}
                        />
                        {propErrors.prediction && (
                          <p id={`${baseId}-prop-prediction-err`} className="text-destructive text-xs">
                            {propErrors.prediction}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-prop-candidate`}>
                        Candidate Content <span aria-hidden="true">*</span>
                      </Label>
                      <Textarea
                        ref={propCandidateRef}
                        id={`${baseId}-prop-candidate`}
                        name="candidateContent"
                        value={propCandidate}
                        onChange={(e) => {
                          setPropCandidate(e.target.value);
                          if (propErrors.candidate) setPropErrors((prev) => ({ ...prev, candidate: undefined }));
                        }}
                        placeholder="Proposed L1 markdown/rule or L2 JSON policy patch"
                        className="min-h-28 font-mono text-xs"
                        required
                        aria-invalid={propErrors.candidate ? "true" : undefined}
                        aria-describedby={propErrors.candidate ? `${baseId}-prop-candidate-err` : undefined}
                      />
                      {propErrors.candidate && (
                        <p id={`${baseId}-prop-candidate-err`} className="text-destructive text-xs">
                          {propErrors.candidate}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setShowNewProposal(false)}>
                        Cancel
                      </Button>
                      <Button type="submit" size="sm" disabled={submittingProposal}>
                        <Plus className="size-3.5" aria-hidden="true" />
                        <span>{submittingProposal ? "Submitting..." : "Create Proposal"}</span>
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            )}

            <section aria-label="Improvement proposals" className="grid gap-3">
              {proposals.length === 0 ? (
                <EmptyState
                  icon={TrendingUp}
                  title="No improvement proposals yet"
                  description="Click Diagnose Repeated Failures to synthesize L1/L2 proposals from failure clusters, or draft a proposal manually."
                />
              ) : (
                proposals.map((p) => {
                  const statusInfo = proposalStatusMeta(p.status);
                  const linkedExp = findLinkedExperiment(p);
                  const preview = p.diffPreview ?? p.diff ?? p.candidateContent ?? "";
                  const alreadyDecided = p.status === "approved" || p.status === "promoted" || p.status === "rejected" || p.status === "rolled_back";
                  const busyRun = runningExpId === p.id;
                  const busyDecide = decidingId === p.id;

                  return (
                    <Card key={p.id}>
                      <CardHeader>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="grid min-w-0 gap-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={p.level === "L2" ? "secondary" : "default"}>{p.level}</Badge>
                              <Badge variant={statusInfo.variant} className="capitalize">
                                {statusInfo.label}
                              </Badge>
                              <Badge variant="outline" className="font-mono text-xs">
                                {p.target}
                              </Badge>
                              {p.createdAt && (
                                <span className="text-muted-foreground text-xs">{safeAgo(p.createdAt)}</span>
                              )}
                            </div>
                            <CardTitle className="text-base break-words">{p.title}</CardTitle>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyRun || busyDecide}
                              aria-label={`Run Experiment for ${p.title}`}
                              onClick={() => void handleRunExperiment(p)}
                            >
                              <FlaskConical className="size-3.5" aria-hidden="true" />
                              <span>{busyRun ? "Running..." : "Run Experiment"}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={alreadyDecided || busyRun || busyDecide}
                              aria-label={`Approve ${p.title}`}
                              onClick={() => void handleDecideProposal(p, "approved")}
                            >
                              <ThumbsUp className="size-3.5" aria-hidden="true" />
                              <span>Approve</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={alreadyDecided || busyRun || busyDecide}
                              aria-label={`Reject ${p.title}`}
                              onClick={() => void handleDecideProposal(p, "rejected")}
                            >
                              <ThumbsDown className="size-3.5" aria-hidden="true" />
                              <span>Reject</span>
                            </Button>
                          </div>
                        </div>
                      </CardHeader>

                      <CardContent className="grid gap-3">
                        <div className="grid gap-3 md:grid-cols-2">
                          <div className="bg-muted/30 rounded-xl border p-3 text-xs">
                            <div className="mb-1 font-medium">Diagnosis</div>
                            <p className="text-muted-foreground leading-relaxed break-words whitespace-pre-wrap">
                              {p.diagnosis || "—"}
                            </p>
                          </div>
                          <div className="bg-muted/30 rounded-xl border p-3 text-xs">
                            <div className="mb-1 font-medium">Prediction</div>
                            <p className="text-muted-foreground leading-relaxed break-words whitespace-pre-wrap">
                              {p.prediction || "—"}
                            </p>
                          </div>
                        </div>

                        {preview && (
                          <div className="grid gap-1">
                            <div className="text-muted-foreground text-xs font-medium">Diff / Candidate Preview</div>
                            <pre className="bg-muted max-h-64 overflow-auto rounded-xl border p-3 font-mono text-xs break-words whitespace-pre-wrap">
                              {preview}
                            </pre>
                          </div>
                        )}

                        {linkedExp && <ExperimentScoreStrip experiment={linkedExp} />}
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </section>
          </div>
        </TabsContent>

        {/* Tab 2: Outcomes */}
        <TabsContent value="outcomes">
          <div className="grid min-w-0 gap-6">
            <section aria-labelledby={`${baseId}-clusters-heading`} className="grid gap-3">
              <div>
                <h2 id={`${baseId}-clusters-heading`} className="text-base font-semibold">
                  Failure Clusters
                </h2>
                <p className="text-muted-foreground text-xs">
                  Repeated false positives, rejections, or missed bugs grouped by source engine and rule.
                </p>
              </div>

              {clusters.length === 0 ? (
                <EmptyState
                  icon={Bug}
                  title="No failure clusters detected"
                  description="Repeated failures across outcomes will aggregate here by sourceEngine and ruleId."
                />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {clusters.map((cluster, idx) => (
                    <Card key={cluster.id || `${cluster.sourceEngine}-${cluster.ruleId}-${idx}`} size="sm">
                      <CardContent className="grid gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Badge variant="secondary">{cluster.sourceEngine}</Badge>
                          <Badge variant="destructive" className="tabular-nums">
                            {cluster.count} failure{cluster.count === 1 ? "" : "s"}
                          </Badge>
                        </div>
                        <div className="font-mono text-xs font-medium break-all">
                          {cluster.ruleId || "unclassified-rule"}
                        </div>
                        {cluster.sampleTitle && (
                          <p className="text-muted-foreground line-clamp-2 text-xs">{cluster.sampleTitle}</p>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </section>

            <section aria-labelledby={`${baseId}-outcomes-heading`} className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 id={`${baseId}-outcomes-heading`} className="text-base font-semibold">
                    Recent Human Outcomes
                  </h2>
                  <p className="text-muted-foreground text-xs">
                    Promote real review outcomes directly into the Dev Benchmark or the sealed Hidden Holdout set.
                  </p>
                </div>

                <div role="group" aria-label="Filter outcomes by status" className="flex flex-wrap items-center gap-1">
                  {OUTCOME_FILTERS.map(([val, label]) => (
                    <Button
                      key={val}
                      type="button"
                      size="sm"
                      variant={outcomeFilter === val ? "default" : "outline"}
                      aria-pressed={outcomeFilter === val}
                      onClick={() => setOutcomeFilter(val)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>

              {filteredOutcomes.length === 0 ? (
                <EmptyState
                  icon={Activity}
                  title="No outcomes match this filter"
                  description="Human review decisions (accepted, false_positive, rejected, missed_bug, reverted) appear here as they are recorded."
                />
              ) : (
                <div className="grid gap-3">
                  {filteredOutcomes.map((o) => {
                    const meta = outcomeMeta(o.outcome);
                    const OutcomeIcon = meta.Icon;
                    const addingDev = addingOutcomeKey === `${o.id}-dev`;
                    const addingHoldout = addingOutcomeKey === `${o.id}-holdout`;

                    return (
                      <Card key={o.id} size="sm">
                        <CardContent className="grid gap-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={meta.variant} className="gap-1 capitalize">
                                <OutcomeIcon className="size-3" aria-hidden="true" />
                                <span>{meta.label}</span>
                              </Badge>
                              {o.sourceEngine && <Badge variant="outline">{o.sourceEngine}</Badge>}
                              {o.ruleId && (
                                <code className="text-muted-foreground font-mono text-xs">{o.ruleId}</code>
                              )}
                              {o.repoId && (
                                <span className="text-muted-foreground font-mono text-xs">{o.repoId}</span>
                              )}
                              {o.createdAt && (
                                <span className="text-muted-foreground text-xs">{safeAgo(o.createdAt)}</span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={addingDev || addingHoldout}
                                aria-label={`Add to Dev Benchmark: ${o.title || o.id}`}
                                onClick={() => void handleAddOutcomeToBenchmark(o, "dev")}
                              >
                                <Database className="size-3.5" aria-hidden="true" />
                                <span>{addingDev ? "Adding..." : "Add to Dev Benchmark"}</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={addingDev || addingHoldout}
                                aria-label={`Add to Hidden Holdout: ${o.title || o.id}`}
                                onClick={() => void handleAddOutcomeToBenchmark(o, "holdout")}
                              >
                                <Lock className="size-3.5" aria-hidden="true" />
                                <span>{addingHoldout ? "Adding..." : "Add to Hidden Holdout"}</span>
                              </Button>
                            </div>
                          </div>

                          <div className="text-sm font-medium break-words">
                            {o.title || `${o.sourceEngine || "Review"} finding (${o.outcome})`}
                          </div>

                          {o.file && (
                            <div className="text-muted-foreground font-mono text-xs break-all">
                              {o.file}
                              {typeof o.line === "number" ? `:${o.line}` : ""}
                            </div>
                          )}

                          {(o.notes || o.reason || o.message) && (
                            <p className="text-muted-foreground text-xs break-words">
                              {o.notes || o.reason || o.message}
                            </p>
                          )}

                          {(o.snippet || o.codeSnippet) && (
                            <pre className="bg-muted max-h-36 overflow-auto rounded-lg border p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
                              {o.snippet || o.codeSnippet}
                            </pre>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </TabsContent>

        {/* Tab 3: Benchmark & Experiments */}
        <TabsContent value="benchmark">
          <div className="grid min-w-0 gap-6">
            {/* Sealed Holdout Summary */}
            <Card size="sm">
              <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-xl border">
                    <Lock className="size-4" aria-hidden="true" />
                  </div>
                  <div className="grid gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">Sealed Hidden Holdout Set</span>
                      <Badge variant="secondary" className="tabular-nums">
                        {holdoutCount} case{holdoutCount === 1 ? "" : "s"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground text-xs">
                      Hidden holdout cases are sealed from AI proposers and are never visible in Dev prompts or diagnoses. Only aggregate experiment scores are exposed.
                    </p>
                  </div>
                </div>

                {holdoutStats && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {typeof (holdoutStats.byLabel?.real_bug ?? holdoutStats.real_bug) === "number" && (
                      <Badge variant="destructive">
                        real bug: {holdoutStats.byLabel?.real_bug ?? holdoutStats.real_bug}
                      </Badge>
                    )}
                    {typeof (holdoutStats.byLabel?.false_alarm ?? holdoutStats.false_alarm) === "number" && (
                      <Badge variant="secondary">
                        false alarm: {holdoutStats.byLabel?.false_alarm ?? holdoutStats.false_alarm}
                      </Badge>
                    )}
                    {typeof (holdoutStats.byLabel?.clean_change ?? holdoutStats.clean_change) === "number" && (
                      <Badge variant="default">
                        clean change: {holdoutStats.byLabel?.clean_change ?? holdoutStats.clean_change}
                      </Badge>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Add Labeled Benchmark Case Form */}
            <Card>
              <CardHeader>
                <CardTitle id={benchFormHeadingId} className="text-base">
                  Add Labeled Benchmark Case
                </CardTitle>
                <CardDescription>
                  Create a labeled regression case in the Dev split or seal it in the Hidden Holdout split.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form aria-labelledby={benchFormHeadingId} onSubmit={handleAddBenchmarkCase} noValidate className="grid gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-split`}>Split</Label>
                      <Select name="split" value={benchSplit} onValueChange={(v) => setBenchSplit(v as RsiBenchmarkSplit)}>
                        <SelectTrigger id={`${baseId}-bench-split`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="dev">dev — Visible development benchmark</SelectItem>
                          <SelectItem value="holdout">holdout — Sealed hidden holdout</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-label`}>Label</Label>
                      <Select name="label" value={benchLabel} onValueChange={(v) => setBenchLabel(v as RsiBenchmarkLabel)}>
                        <SelectTrigger id={`${baseId}-bench-label`} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="real_bug">real_bug — True defect / vulnerability</SelectItem>
                          <SelectItem value="false_alarm">false_alarm — False positive noise</SelectItem>
                          <SelectItem value="clean_change">clean_change — Clean code / non-issue</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-3">
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-repo`}>Repository ID</Label>
                      <Input
                        id={`${baseId}-bench-repo`}
                        name="repoId"
                        value={benchRepoId}
                        onChange={(e) => setBenchRepoId(e.target.value)}
                        placeholder="e.g. my-service"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-file`}>File Path</Label>
                      <Input
                        id={`${baseId}-bench-file`}
                        name="file"
                        value={benchFile}
                        onChange={(e) => setBenchFile(e.target.value)}
                        placeholder="e.g. src/auth/token.ts"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-rule`}>Rule ID</Label>
                      <Input
                        id={`${baseId}-bench-rule`}
                        name="ruleId"
                        value={benchRuleId}
                        onChange={(e) => setBenchRuleId(e.target.value)}
                        placeholder="e.g. sec-jwt-alg"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </div>
                  </div>

                  <div className="grid gap-1.5">
                    <Label htmlFor={`${baseId}-bench-title`}>
                      Title <span aria-hidden="true">*</span>
                    </Label>
                    <Input
                      ref={benchTitleRef}
                      id={`${baseId}-bench-title`}
                      name="title"
                      value={benchTitle}
                      onChange={(e) => {
                        setBenchTitle(e.target.value);
                        if (benchErrors.title) setBenchErrors({});
                      }}
                      placeholder="Concise description of what this benchmark case tests"
                      required
                      aria-invalid={benchErrors.title ? "true" : undefined}
                      aria-describedby={benchErrors.title ? `${baseId}-bench-title-err` : undefined}
                    />
                    {benchErrors.title && (
                      <p id={`${baseId}-bench-title-err`} className="text-destructive text-xs">
                        {benchErrors.title}
                      </p>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-snippet`}>Code Snippet</Label>
                      <Textarea
                        id={`${baseId}-bench-snippet`}
                        name="snippet"
                        value={benchSnippet}
                        onChange={(e) => setBenchSnippet(e.target.value)}
                        placeholder="Sanitized code or diff snippet..."
                        className="min-h-20 font-mono text-xs"
                      />
                    </div>

                    <div className="grid gap-1.5">
                      <Label htmlFor={`${baseId}-bench-notes`}>Notes</Label>
                      <Textarea
                        id={`${baseId}-bench-notes`}
                        name="notes"
                        value={benchNotes}
                        onChange={(e) => setBenchNotes(e.target.value)}
                        placeholder="Why this case is a real bug, false alarm, or clean change"
                        className="min-h-20"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={submittingBench}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>{submittingBench ? "Saving..." : "Add Benchmark Case"}</span>
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Dev Benchmark Cases */}
            <section aria-labelledby={`${baseId}-dev-bench-heading`} className="grid gap-3">
              <div>
                <h2 id={`${baseId}-dev-bench-heading`} className="text-base font-semibold">
                  Dev Benchmark Cases ({devCases.length})
                </h2>
                <p className="text-muted-foreground text-xs">
                  Editable development cases used during diagnostic checks and initial candidate runs.
                </p>
              </div>

              {devCases.length === 0 ? (
                <EmptyState
                  icon={Database}
                  title="No Dev benchmark cases yet"
                  description="Add labeled cases above or promote human outcomes from the Outcomes tab."
                />
              ) : (
                <div className="grid gap-3">
                  {devCases.map((c) => {
                    const labelInfo = benchmarkLabelMeta(c.label);
                    const deleting = deletingBenchId === c.id;
                    return (
                      <Card key={c.id} size="sm">
                        <CardContent className="grid gap-2">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={labelInfo.variant}>{labelInfo.text}</Badge>
                              {c.ruleId && (
                                <Badge variant="outline" className="font-mono text-xs">
                                  {c.ruleId}
                                </Badge>
                              )}
                              {c.repoId && (
                                <span className="text-muted-foreground font-mono text-xs">{c.repoId}</span>
                              )}
                              {c.createdAt && (
                                <span className="text-muted-foreground text-xs">{safeAgo(c.createdAt)}</span>
                              )}
                            </div>

                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={deleting}
                              aria-label={`Delete benchmark case ${c.title}`}
                              onClick={() => void handleDeleteBenchmark(c)}
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                              <span>{deleting ? "Deleting..." : "Delete"}</span>
                            </Button>
                          </div>

                          <div className="text-sm font-medium break-words">{c.title}</div>

                          {c.file && (
                            <div className="text-muted-foreground font-mono text-xs break-all">{c.file}</div>
                          )}

                          {c.snippet && (
                            <pre className="bg-muted max-h-36 overflow-auto rounded-lg border p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
                              {c.snippet}
                            </pre>
                          )}

                          {c.notes && (
                            <p className="text-muted-foreground text-xs break-words">{c.notes}</p>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Past Experiments */}
            <section aria-labelledby={`${baseId}-experiments-heading`} className="grid gap-3">
              <div>
                <h2 id={`${baseId}-experiments-heading`} className="text-base font-semibold">
                  Past Experiments ({experiments.length})
                </h2>
                <p className="text-muted-foreground text-xs">
                  Before/after Precision, Recall, F1, False Positives, safety verification, and promotion eligibility verdicts.
                </p>
              </div>

              {experiments.length === 0 ? (
                <EmptyState
                  icon={FlaskConical}
                  title="No benchmark experiments run yet"
                  description="Run an experiment on any proposal in Proposals & Loop to evaluate before/after metrics."
                />
              ) : (
                <div className="grid gap-3">
                  {experiments.map((exp) => (
                    <Card key={exp.id} size="sm">
                      <CardHeader className="pb-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {exp.level && <Badge variant="secondary">{exp.level}</Badge>}
                            {exp.target && (
                              <Badge variant="outline" className="font-mono text-xs">
                                {exp.target}
                              </Badge>
                            )}
                            <CardTitle className="text-sm">
                              {exp.proposalTitle || exp.proposalId || exp.id}
                            </CardTitle>
                          </div>
                          <span className="text-muted-foreground font-mono text-xs">{exp.id}</span>
                        </div>
                      </CardHeader>
                      <CardContent>
                        <ExperimentScoreStrip experiment={exp} />
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </section>
          </div>
        </TabsContent>

        {/* Tab 4: Drift & Memory */}
        <TabsContent value="drift">
          <div className="grid min-w-0 gap-6">
            {/* Post-Promotion Drift Alerts */}
            <section aria-labelledby={`${baseId}-drift-alerts-heading`} className="grid gap-3">
              <div>
                <h2 id={`${baseId}-drift-alerts-heading`} className="text-base font-semibold">
                  Post-Promotion Drift Alerts ({driftAlerts.length})
                </h2>
                <p className="text-muted-foreground text-xs">
                  Detects rising false positives or reverted outcomes after a promoted change and provides 1-click rollback.
                </p>
              </div>

              {driftAlerts.length === 0 ? (
                <EmptyState
                  icon={ShieldCheck}
                  title="No drift alerts detected"
                  description="Promoted L1/L2 versions are currently within baseline false-positive thresholds."
                />
              ) : (
                <div className="grid gap-3">
                  {driftAlerts.map((alert) => {
                    const isResolved = Boolean(alert.resolved || alert.status === "resolved");
                    const busy = rollingBackId === alert.versionId;
                    return (
                      <Card key={alert.id} size="sm">
                        <CardContent className="grid gap-2.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={isResolved ? "secondary" : "destructive"} className="gap-1">
                                <AlertTriangle className="size-3" aria-hidden="true" />
                                <span>{isResolved ? "Resolved" : alert.severity || "Drift alert"}</span>
                              </Badge>
                              {alert.level && <Badge variant="outline">{alert.level}</Badge>}
                              {alert.target && (
                                <Badge variant="outline" className="font-mono text-xs">
                                  {alert.target}
                                </Badge>
                              )}
                              <span className="text-muted-foreground font-mono text-xs">{alert.versionId}</span>
                              {(alert.detectedAt || alert.createdAt) && (
                                <span className="text-muted-foreground text-xs">
                                  {safeAgo(alert.detectedAt || alert.createdAt)}
                                </span>
                              )}
                            </div>

                            {!isResolved && alert.versionId && (
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                disabled={busy}
                                aria-label={`Rollback to Previous Version for ${alert.versionId}`}
                                onClick={() => void handleRollback(alert.versionId)}
                              >
                                <RotateCcw className="size-3.5" aria-hidden="true" />
                                <span>{busy ? "Rolling back..." : "Rollback to Previous Version"}</span>
                              </Button>
                            )}
                          </div>

                          <p className="text-sm break-words">{alert.message || alert.reason || "Post-promotion metric regression detected."}</p>

                          {(typeof alert.baselineFpRate === "number" || typeof alert.currentFpRate === "number") && (
                            <div className="text-muted-foreground font-mono text-xs">
                              False-positive rate: {formatScorePct(alert.baselineFpRate)} baseline →{" "}
                              {formatScorePct(alert.currentFpRate)} current
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Active Versions */}
            <section aria-labelledby={`${baseId}-versions-heading`} className="grid gap-3">
              <div>
                <h2 id={`${baseId}-versions-heading`} className="text-base font-semibold">
                  Active Promoted Versions ({activeVersions.length})
                </h2>
                <p className="text-muted-foreground text-xs">
                  Currently active L1/L2 versions with reversible snapshot lineage.
                </p>
              </div>

              {activeVersions.length === 0 ? (
                <EmptyState
                  icon={History}
                  title="No active promoted versions"
                  description="Approved proposals promoted into active L1/L2 versions appear here with rollback controls."
                />
              ) : (
                <div className="grid gap-3">
                  {activeVersions.map((ver, idx) => {
                    const vid = ver.versionId || ver.id || `${ver.target}-${idx}`;
                    const busy = rollingBackId === vid;
                    const isRolledBack = ver.status === "rolled_back" || ver.active === false;
                    return (
                      <Card key={vid} size="sm">
                        <CardContent className="flex flex-wrap items-center justify-between gap-3">
                          <div className="grid min-w-0 gap-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {ver.level && <Badge variant="secondary">{ver.level}</Badge>}
                              <Badge variant={isRolledBack ? "outline" : "default"}>
                                {ver.status || (isRolledBack ? "inactive" : "active")}
                              </Badge>
                              <Badge variant="outline" className="font-mono text-xs">
                                {ver.target}
                              </Badge>
                              <span className="text-muted-foreground font-mono text-xs">{vid}</span>
                              {(ver.promotedAt || ver.createdAt) && (
                                <span className="text-muted-foreground text-xs">
                                  {safeAgo(ver.promotedAt || ver.createdAt)}
                                </span>
                              )}
                            </div>
                            {ver.title && <div className="text-sm font-medium break-words">{ver.title}</div>}
                          </div>

                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isRolledBack || busy}
                            aria-label={`Rollback to Previous Version from ${vid}`}
                            onClick={() => void handleRollback(vid)}
                          >
                            <RotateCcw className="size-3.5" aria-hidden="true" />
                            <span>{busy ? "Rolling back..." : "Rollback to Previous Version"}</span>
                          </Button>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>

            {/* RSI Memory */}
            <section aria-labelledby={`${baseId}-memory-heading`} className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 id={`${baseId}-memory-heading`} className="text-base font-semibold">
                    RSI Memory ({memoryEntries.length})
                  </h2>
                  <p className="text-muted-foreground text-xs">
                    Long-term improvement ledger recording what worked, failed, or was rolled back so REO avoids repeating mistakes.
                  </p>
                </div>

                <div role="group" aria-label="Filter RSI memory by outcome" className="flex flex-wrap items-center gap-1">
                  {MEMORY_FILTERS.map(([val, label]) => (
                    <Button
                      key={val}
                      type="button"
                      size="sm"
                      variant={memoryFilter === val ? "default" : "outline"}
                      aria-pressed={memoryFilter === val}
                      onClick={() => setMemoryFilter(val)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </div>

              {filteredMemory.length === 0 ? (
                <EmptyState
                  icon={Brain}
                  title="No RSI memory entries"
                  description="Evaluated, approved, failed, and rolled-back proposals are recorded here so REO remembers not to retry failed edits."
                />
              ) : (
                <div className="grid gap-3">
                  {filteredMemory.map((entry) => {
                    const outcomeVal = entry.outcome || entry.status || "failed";
                    const meta = memoryMeta(outcomeVal);
                    const MemIcon = meta.Icon;
                    return (
                      <Card key={entry.id} size="sm">
                        <CardContent className="grid gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={meta.variant} className="gap-1 capitalize">
                              <MemIcon className="size-3" aria-hidden="true" />
                              <span>{meta.label}</span>
                            </Badge>
                            {entry.level && <Badge variant="outline">{entry.level}</Badge>}
                            {entry.target && (
                              <Badge variant="outline" className="font-mono text-xs">
                                {entry.target}
                              </Badge>
                            )}
                            {entry.createdAt && (
                              <span className="text-muted-foreground text-xs">{safeAgo(entry.createdAt)}</span>
                            )}
                          </div>
                          {entry.title && <div className="text-sm font-medium break-words">{entry.title}</div>}
                          {(entry.summary || entry.lesson || entry.reason) && (
                            <p className="text-muted-foreground text-xs break-words whitespace-pre-wrap">
                              {entry.summary || entry.lesson || entry.reason}
                            </p>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </TabsContent>
      </Tabs>
    </Page>
  );
}
