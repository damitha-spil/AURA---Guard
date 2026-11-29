// HTTP routes for /api/rsi/*: outcomes, dev/holdout benchmarks, artifact versions,
// experiments, proposals/diagnosis, post-promotion drift checks, and rollback.
// Mounted behind server.ts's session cookie, Host, and Origin checks.

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  addBenchmarkCase,
  deleteBenchmarkCase,
  getBenchmarkSummary,
} from "../rsi/benchmark.ts";
import { checkRsiDrift, rollbackRsiVersion } from "../rsi/drift.ts";
import {
  listRsiExperiments,
  listRsiVersions,
  registerRsiVersion,
  runRsiExperiment,
} from "../rsi/experiments.ts";
import {
  clusterFailureOutcomes,
  listRsiOutcomes,
  recordRsiOutcome,
  summarizeRsiOutcomes,
  type RsiFailureCluster,
} from "../rsi/outcomes.ts";
import {
  attachExperimentToProposal,
  createRsiProposal,
  decideRsiProposal,
  diagnoseAndPropose,
  getRsiProposal,
  listRsiMemory,
  listRsiProposals,
} from "../rsi/proposals.ts";
import {
  assertAllowedRsiTarget,
  type BenchmarkLabel,
  type BenchmarkSplit,
  type OutcomeKind,
  type RsiExperiment,
  type RsiLevel,
  type RsiOutcome,
  type RsiProposal,
  type RsiProposalStatus,
  type RsiVersion,
} from "../rsi/types.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export interface RsiRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
}

/** Max length for path/query identifiers accepted by RSI routes. */
const MAX_ID_CHARS = 200;

const VALID_OUTCOME_KINDS: readonly OutcomeKind[] = [
  "accepted",
  "rejected",
  "false_positive",
  "missed_bug",
  "reverted",
];
const VALID_BENCHMARK_SPLITS: readonly BenchmarkSplit[] = ["dev", "holdout"];
const VALID_BENCHMARK_LABELS: readonly BenchmarkLabel[] = ["real_bug", "false_alarm", "clean_change"];
const VALID_RSI_LEVELS: readonly RsiLevel[] = ["L1", "L2"];
const VALID_PROPOSAL_STATUSES: readonly RsiProposalStatus[] = ["proposed", "approved", "rejected", "rolled_back"];

function optText(v: unknown, max = 4000): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function reqText(v: unknown, field: string, max = 4000): string {
  const t = optText(v, max);
  if (!t) throw new HttpError(400, `${field} is required.`);
  return t;
}

function decodeId(raw: string, field: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, `Invalid ${field}.`);
  }
  const clean = decoded.trim();
  if (!clean || clean.length > MAX_ID_CHARS || /[\u0000-\u001f]/.test(clean)) {
    throw new HttpError(400, `Invalid ${field}.`);
  }
  return clean;
}

async function readOptionalJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const hasContentType = Boolean(req.headers["content-type"]);
  const contentLength = Number(req.headers["content-length"] ?? 0);
  if (!hasContentType && (!Number.isFinite(contentLength) || contentLength === 0)) {
    return {};
  }
  return readJson(req);
}

function parseEnum<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    throw new HttpError(400, `${field} must be one of: ${allowed.join(", ")}.`);
  }
  return v as T;
}

function serializeOutcome(o: RsiOutcome) {
  return {
    ...o,
    outcome: o.kind,
    message: o.detail,
    notes: o.reason,
  };
}

function serializeCluster(cl: RsiFailureCluster) {
  return {
    ...cl,
    id: cl.key,
    sampleTitle: cl.sampleTitles[0] ?? "",
    lastSeenAt: cl.latestAt,
  };
}

function serializeExperiment(exp: RsiExperiment, proposals: RsiProposal[], versions: RsiVersion[]) {
  const linkedProposal = proposals.find(
    (p) => p.experimentId === exp.id || p.candidateVersionId === exp.candidateVersionId,
  );
  const candidateVersion = versions.find((v) => v.id === exp.candidateVersionId);
  const useHoldout = exp.holdoutBaseline !== null && exp.holdoutCandidate !== null;
  const baseline = useHoldout ? exp.holdoutBaseline! : exp.devBaseline;
  const candidate = useHoldout ? exp.holdoutCandidate! : exp.devCandidate;
  const target = linkedProposal?.target ?? candidateVersion?.target;
  const level = linkedProposal?.level ?? candidateVersion?.level;

  return {
    ...exp,
    ...(linkedProposal ? { proposalId: linkedProposal.id, proposalTitle: linkedProposal.title } : {}),
    ...(target ? { target } : {}),
    ...(level ? { level } : {}),
    split: useHoldout ? "holdout" : "dev",
    baseline,
    candidate,
    before: baseline,
    after: candidate,
    safetyPassed: candidate.safetyPassed,
    safetyPass: candidate.safetyPassed,
    promotionEligible: exp.promotedEligible,
    eligible: exp.promotedEligible,
    verdict: exp.promotedEligible ? "Eligible for promotion" : "Not eligible",
    reason: exp.verdictReasons.join(" · "),
  };
}

function serializeActiveVersion(v: RsiVersion) {
  return {
    ...v,
    versionId: v.id,
    title: v.label,
    previousVersionId: v.parentVersionId,
    status: v.active ? "active" : "inactive",
    promotedAt: v.createdAt,
  };
}

function serializeProposal(
  p: RsiProposal,
  serializedExperiments: ReturnType<typeof serializeExperiment>[],
) {
  const linkedExp =
    (p.experimentId ? serializedExperiments.find((e) => e.id === p.experimentId) : undefined) ??
    (p.candidateVersionId
      ? serializedExperiments.find((e) => e.candidateVersionId === p.candidateVersionId)
      : undefined);

  return {
    ...p,
    ...(p.decisionNote ? { decisionReason: p.decisionNote } : {}),
    ...(linkedExp ? { latestExperiment: linkedExp, experiment: linkedExp } : {}),
  };
}

function buildSummaryPayload(dataDir: string) {
  const outcomeSummary = summarizeRsiOutcomes(dataDir);
  const rawOutcomes = listRsiOutcomes(dataDir);
  const clusters = clusterFailureOutcomes(dataDir).map(serializeCluster);
  const benchmark = getBenchmarkSummary(dataDir);
  const versions = listRsiVersions(dataDir);
  const rawProposals = listRsiProposals(dataDir);
  const rawExperiments = listRsiExperiments(dataDir);
  const experiments = rawExperiments.map((e) => serializeExperiment(e, rawProposals, versions));
  const proposals = rawProposals.map((p) => serializeProposal(p, experiments));
  const drift = checkRsiDrift(dataDir);
  const memory = listRsiMemory(dataDir);

  return {
    metrics: {
      totalOutcomes: outcomeSummary.total,
      falsePositiveRate: outcomeSummary.falsePositiveRate,
      falsePositiveRatePct: Math.round(outcomeSummary.falsePositiveRate * 1000) / 10,
      falsePositives: outcomeSummary.counts.false_positive,
      devBenchmarkCount: benchmark.devCount,
      holdoutBenchmarkCount: benchmark.holdoutCount,
      pendingProposals: rawProposals.filter((p) => p.status === "proposed").length,
      driftAlertCount: drift.alerts.filter((a) => !a.resolved).length,
    },
    outcomeSummary,
    outcomes: rawOutcomes.map(serializeOutcome),
    clusters,
    failureClusters: clusters,
    benchmark,
    devCases: benchmark.devCases,
    holdoutStats: benchmark.holdoutStats,
    holdoutCount: benchmark.holdoutCount,
    versions,
    activeVersions: versions.filter((v) => v.active).map(serializeActiveVersion),
    experiments,
    proposals,
    drift,
    driftAlerts: drift.alerts,
    memory,
  };
}

export async function handleRsiRoute(c: RsiRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg } = c;
  if (!path.startsWith("/api/rsi")) return false;
  if (path !== "/api/rsi" && !path.startsWith("/api/rsi/")) return false;

  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const json = (status: number, body: unknown): true => (sendJson(res, status, body), true);

  if (path === "/api/rsi/summary" && method === "GET") {
    return json(200, buildSummaryPayload(cfg.dataDir));
  }

  if (path === "/api/rsi/outcomes") {
    if (method === "GET") {
      const repoId = optText(url.searchParams.get("repoId"), MAX_ID_CHARS);
      const rawKind = url.searchParams.get("kind") ?? url.searchParams.get("outcome");
      const kind = rawKind ? parseEnum(rawKind, VALID_OUTCOME_KINDS, "kind") : undefined;
      const versionId = optText(url.searchParams.get("versionId"), MAX_ID_CHARS);
      const outcomes = listRsiOutcomes(cfg.dataDir, {
        ...(repoId ? { repoId } : {}),
        ...(kind ? { kind } : {}),
        ...(versionId ? { versionId } : {}),
      }).map(serializeOutcome);
      return json(200, {
        outcomes,
        summary: summarizeRsiOutcomes(cfg.dataDir, versionId),
      });
    }

    if (method === "POST") {
      const body = await readJson(req);
      const kind = parseEnum(body["kind"] ?? body["outcome"], VALID_OUTCOME_KINDS, "kind");
      const title =
        optText(body["title"], 300) ??
        optText(body["ruleId"], 200) ??
        (() => {
          throw new HttpError(400, "title or ruleId is required.");
        })();
      const rawLine = body["line"];
      const line = typeof rawLine === "number" && Number.isFinite(rawLine) ? Math.trunc(rawLine) : null;

      try {
        const created = recordRsiOutcome(cfg.dataDir, {
          kind,
          repoId: optText(body["repoId"], MAX_ID_CHARS) ?? "",
          branch: optText(body["branch"], MAX_ID_CHARS) ?? "",
          sourceEngine: optText(body["sourceEngine"], 120) ?? "review",
          ruleId: optText(body["ruleId"], 200) ?? "",
          category: optText(body["category"], 120) ?? "",
          file: optText(body["file"], 500) ?? "",
          line,
          title,
          detail: optText(body["detail"] ?? body["message"], 4000) ?? "",
          reason: optText(body["reason"] ?? body["notes"], 2000) ?? "",
          versionId: optText(body["versionId"], MAX_ID_CHARS) ?? "",
        });
        return json(201, { ok: true, outcome: serializeOutcome(created) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not record RSI outcome.");
      }
    }

    throw new HttpError(405, "Method not allowed.");
  }

  if (path === "/api/rsi/benchmark") {
    if (method === "GET") {
      const summary = getBenchmarkSummary(cfg.dataDir);
      const splitParam = url.searchParams.get("split");
      if (splitParam === "holdout") {
        // Sealed holdout never returns raw cases or snippets.
        return json(200, {
          split: "holdout",
          holdoutCount: summary.holdoutCount,
          holdoutStats: summary.holdoutStats,
        });
      }
      if (splitParam === "dev") {
        return json(200, {
          split: "dev",
          devCount: summary.devCount,
          devCases: summary.devCases,
        });
      }
      if (splitParam) {
        throw new HttpError(400, `split must be one of: ${VALID_BENCHMARK_SPLITS.join(", ")}.`);
      }
      return json(200, summary);
    }

    if (method === "POST") {
      const body = await readJson(req);
      const split = parseEnum(body["split"], VALID_BENCHMARK_SPLITS, "split");
      const label = parseEnum(body["label"], VALID_BENCHMARK_LABELS, "label");
      const title = reqText(body["title"], "title", 300);
      const rawLine = body["line"];
      const line = typeof rawLine === "number" && Number.isFinite(rawLine) ? Math.trunc(rawLine) : null;
      const expectedFinding =
        typeof body["expectedFinding"] === "boolean" ? body["expectedFinding"] : undefined;

      try {
        const created = addBenchmarkCase(cfg.dataDir, {
          split,
          label,
          repoId: optText(body["repoId"], MAX_ID_CHARS) ?? "",
          file: optText(body["file"], 500) ?? "",
          line,
          ruleId: optText(body["ruleId"], 200) ?? "",
          title,
          snippet: typeof body["snippet"] === "string" ? body["snippet"].slice(0, 16_000) : "",
          ...(expectedFinding !== undefined ? { expectedFinding } : {}),
          notes: optText(body["notes"], 2000) ?? "",
        });
        if (split === "holdout") {
          return json(201, {
            ok: true,
            case: {
              id: created.id,
              createdAt: created.createdAt,
              split: created.split,
              label: created.label,
              title: created.title,
            },
          });
        }
        return json(201, { ok: true, case: created });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not add benchmark case.");
      }
    }

    throw new HttpError(405, "Method not allowed.");
  }

  const benchMatch = /^\/api\/rsi\/benchmark\/([^/]+)$/.exec(path);
  if (benchMatch) {
    if (method !== "DELETE") throw new HttpError(405, "Method not allowed.");
    const id = decodeId(benchMatch[1]!, "benchmark id");
    const deleted = deleteBenchmarkCase(cfg.dataDir, id);
    if (!deleted) throw new HttpError(404, "Benchmark case not found.");
    return json(200, { ok: true, deleted: true, id });
  }

  if (path === "/api/rsi/versions") {
    if (method === "GET") {
      const target = optText(url.searchParams.get("target"), 500);
      return json(200, { versions: listRsiVersions(cfg.dataDir, target) });
    }

    if (method === "POST") {
      const body = await readJson(req);
      const level = parseEnum(body["level"], VALID_RSI_LEVELS, "level");
      const target = reqText(body["target"], "target", 500);
      const label = optText(body["label"] ?? body["title"], 300) ?? target;
      if (typeof body["content"] !== "string") {
        throw new HttpError(400, "content must be a string.");
      }
      try {
        assertAllowedRsiTarget(target);
        const version = registerRsiVersion(cfg.dataDir, {
          level,
          target,
          label,
          content: body["content"],
          parentVersionId: optText(body["parentVersionId"], MAX_ID_CHARS) ?? null,
          active: body["active"] === true,
        });
        return json(201, { ok: true, version });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not register RSI version.");
      }
    }

    throw new HttpError(405, "Method not allowed.");
  }

  if (path === "/api/rsi/experiments") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    const proposals = listRsiProposals(cfg.dataDir);
    const versions = listRsiVersions(cfg.dataDir);
    const experiments = listRsiExperiments(cfg.dataDir).map((e) => serializeExperiment(e, proposals, versions));
    return json(200, { experiments });
  }

  if (path === "/api/rsi/experiments/run") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readJson(req);
    const proposalId = optText(body["proposalId"], MAX_ID_CHARS);
    const runsPerCase =
      typeof body["runsPerCase"] === "number" && Number.isFinite(body["runsPerCase"])
        ? Math.trunc(body["runsPerCase"])
        : undefined;
    const maxTokenBudget =
      typeof body["maxTokenBudget"] === "number" && Number.isFinite(body["maxTokenBudget"])
        ? body["maxTokenBudget"]
        : undefined;

    let baselineVersionId = optText(body["baselineVersionId"], MAX_ID_CHARS);
    let candidateVersionId = optText(body["candidateVersionId"], MAX_ID_CHARS);

    if (proposalId) {
      const proposal = getRsiProposal(cfg.dataDir, proposalId);
      if (!proposal) throw new HttpError(404, "RSI proposal not found.");
      baselineVersionId = proposal.baselineVersionId ?? undefined;
      candidateVersionId = proposal.candidateVersionId ?? undefined;
    }

    if (!baselineVersionId || !candidateVersionId) {
      throw new HttpError(400, "baselineVersionId and candidateVersionId (or a valid proposalId) are required.");
    }

    try {
      const experiment = await runRsiExperiment(cfg.dataDir, {
        baselineVersionId,
        candidateVersionId,
        ...(runsPerCase !== undefined ? { runsPerCase } : {}),
        ...(maxTokenBudget !== undefined ? { maxTokenBudget } : {}),
      });

      const allProposals = listRsiProposals(cfg.dataDir);
      const linked = proposalId
        ? allProposals.find((p) => p.id === proposalId)
        : allProposals.find((p) => p.candidateVersionId === candidateVersionId);
      if (linked) {
        attachExperimentToProposal(cfg.dataDir, linked.id, experiment.id);
      }

      const updatedProposals = listRsiProposals(cfg.dataDir);
      const versions = listRsiVersions(cfg.dataDir);
      return json(200, {
        ok: true,
        experiment: serializeExperiment(experiment, updatedProposals, versions),
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const msg = e instanceof Error ? e.message : "Could not run RSI experiment.";
      throw new HttpError(msg.includes("not found") ? 404 : 400, msg);
    }
  }

  if (path === "/api/rsi/proposals/diagnose") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readOptionalJson(req);
    const target = optText(body["target"], 500);
    const level = body["level"] !== undefined ? parseEnum(body["level"], VALID_RSI_LEVELS, "level") : undefined;
    const minCount =
      typeof body["minCount"] === "number" && Number.isFinite(body["minCount"])
        ? Math.trunc(body["minCount"])
        : undefined;

    try {
      const proposal = diagnoseAndPropose(cfg, {
        ...(target ? { target } : {}),
        ...(level ? { level } : {}),
        ...(minCount !== undefined ? { minCount } : {}),
      });
      return json(200, {
        ok: true,
        created: proposal ? 1 : 0,
        proposal,
        proposals: proposal ? [proposal] : [],
        message: proposal
          ? `Proposed ${proposal.level} improvement for "${proposal.target}".`
          : "No new repeated failure patterns crossed the proposal threshold.",
      });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not diagnose failures.");
    }
  }

  const decideMatch = /^\/api\/rsi\/proposals\/([^/]+)\/decide$/.exec(path);
  if (decideMatch) {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const id = decodeId(decideMatch[1]!, "proposal id");
    const body = await readJson(req);
    const decision = parseEnum(body["decision"], ["approved", "rejected"] as const, "decision");
    const note = optText(body["note"] ?? body["reason"], 2000);

    try {
      const updated = decideRsiProposal(cfg, id, decision, note);
      if (!updated) throw new HttpError(404, "RSI proposal not found.");
      return json(200, { ok: true, proposal: updated });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const msg = e instanceof Error ? e.message : "Could not decide RSI proposal.";
      throw new HttpError(msg.includes("already been") ? 409 : 400, msg);
    }
  }

  if (path === "/api/rsi/proposals") {
    if (method === "GET") {
      const rawStatus = url.searchParams.get("status");
      const status = rawStatus ? parseEnum(rawStatus, VALID_PROPOSAL_STATUSES, "status") : undefined;
      const proposals = listRsiProposals(cfg.dataDir, status);
      const allProposals = status ? listRsiProposals(cfg.dataDir) : proposals;
      const versions = listRsiVersions(cfg.dataDir);
      const experiments = listRsiExperiments(cfg.dataDir).map((e) =>
        serializeExperiment(e, allProposals, versions),
      );
      return json(200, { proposals: proposals.map((p) => serializeProposal(p, experiments)) });
    }

    if (method === "POST") {
      const body = await readJson(req);
      const level = parseEnum(body["level"], VALID_RSI_LEVELS, "level");
      const target = reqText(body["target"], "target", 500);
      const title = reqText(body["title"], "title", 300);
      const diagnosis = reqText(body["diagnosis"], "diagnosis", 4000);
      const prediction = reqText(body["prediction"], "prediction", 4000);
      const candidateContent = reqText(body["candidateContent"], "candidateContent", 32_000);
      const baselineContent = typeof body["baselineContent"] === "string" ? body["baselineContent"] : undefined;

      try {
        assertAllowedRsiTarget(target);
        const proposal = createRsiProposal(cfg.dataDir, {
          level,
          target,
          title,
          diagnosis,
          prediction,
          candidateContent,
          ...(baselineContent !== undefined ? { baselineContent } : {}),
        });
        return json(201, { ok: true, proposal });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not create RSI proposal.");
      }
    }

    throw new HttpError(405, "Method not allowed.");
  }

  if (path === "/api/rsi/drift") {
    if (method !== "GET") throw new HttpError(405, "Method not allowed.");
    return json(200, checkRsiDrift(cfg.dataDir));
  }

  if (path === "/api/rsi/rollback") {
    if (method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = await readJson(req);
    const versionId = reqText(body["versionId"], "versionId", MAX_ID_CHARS);
    const reason = optText(body["reason"], 2000);

    try {
      const result = rollbackRsiVersion(cfg, versionId, reason);
      return json(200, { ok: true, ...result });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not roll back RSI version.";
      if (msg.includes("not found")) throw new HttpError(404, msg);
      if (msg.includes("no parentVersionId")) throw new HttpError(409, msg);
      throw new HttpError(400, msg);
    }
  }

  return false;
}
