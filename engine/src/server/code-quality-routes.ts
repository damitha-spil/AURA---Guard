// HTTP routes for /api/code-quality/* (plan phase 2A). Mounted behind server.ts's session cookie,
// Host and Origin checks. Same error conventions as code-review-routes.ts: HttpError for client
// mistakes, 409 for a busy or damaged store, NDJSON progress when the caller asks for it.

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HeavyLock } from "../chat/commands.ts";
import { upsertDefect } from "../defects/store.ts";
import { findRepo, openRepo } from "../repos/repos.ts";
import { GitError } from "../repos/safe-git.ts";
import { listAdapters } from "../quality/adapters.ts";
import { buildSnapshot, DEFAULT_ADAPTERS, ScanSaveError, type QualitySnapshot, type ScanProgress } from "../quality/snapshot.ts";
import { keyForRead } from "../quality/refs.ts";
import { existsSync } from "node:fs";
import { REASON_MAX, type Finding, type SettableStatus } from "../quality/findings.ts";
import { toCycloneDx } from "../quality/supply-chain.ts";
import { getSnapshot, isSnapshotId, listSnapshots, loadFindings, snapshotBranches, StoreCorruptError, updateFindingStatus } from "../quality/store.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export interface CodeQualityRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  /** The app's one heavy-job lock. A scan holds it while it runs. */
  lock: HeavyLock;
  confirmGate: (
    res: ServerResponse,
    body: Record<string, unknown>,
    a: { action: string; what: string; where: string; sends: unknown },
  ) => boolean;
}

/** Limits on request input. Each one is a plain number with its reason beside it. */
export const MAX_ADAPTER_IDS_IN_REQUEST = 20; // reason: there are fewer adapters than this; more means a bad request
export const MAX_ID_CHARS = 200; // reason: finding and snapshot ids are much shorter; longer input is refused
const SCAN_LOCK_NAME = "code-quality-scan";
const FINDING_ID = /^fnd-[a-f0-9]{1,64}$/;
const SETTABLE: readonly SettableStatus[] = ["new", "accepted", "rejected", "false_positive", "suppressed"];
const DEFECT_SEVERITY: readonly ("critical" | "high" | "medium" | "low")[] = ["critical", "high", "medium", "low"];

/** Request and response shapes the UI uses. Kept here so the web side can copy them exactly. */
export interface ScanRequest {
  repoId: string;
  branch: string;
  adapters?: string[];
  network?: { semgrep?: boolean; osv?: boolean };
}

export interface SnapshotSummary {
  id: string;
  repoId: string;
  branch: string;
  commitSha: string | null;
  worktree: boolean;
  createdAt: string;
  gate: "pass" | "fail" | "incomplete";
  openFindings: number;
  truncated: boolean;
}

export interface FindingPatchRequest {
  repoId: string;
  /** The finding has the same id on every branch; only this branch's copy changes. */
  branch: string;
  status: SettableStatus;
  reason?: string;
}

export interface FileDefectRequest {
  repoId: string;
  branch: string;
  /** Required when the finding's severity is "unknown": a person chooses it. */
  severity?: "critical" | "high" | "medium" | "low";
  title?: string;
  testedBy?: string;
}

function summaryOf(s: QualitySnapshot): SnapshotSummary {
  return {
    id: s.id,
    repoId: s.repoId,
    branch: s.branch,
    commitSha: s.commitSha,
    worktree: s.worktree,
    createdAt: s.createdAt,
    gate: s.gate.result,
    openFindings: s.findings.open,
    truncated: s.truncated,
  };
}

function text(v: unknown, field: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${field} is required.`);
  const t = v.trim();
  if (t.length > max || /[\u0000-\u001f]/.test(t)) throw new HttpError(400, `${field} is not valid.`);
  return t;
}

/**
 * The history key for a read. The same canonical rule as a scan (HEAD, a short hash, a ref and a branch
 * name share one key). When the folder is missing or the name does not resolve, the exact name is used,
 * so stored history stays readable.
 */
async function keyOf(cfg: GuardConfig, repoId: string, branch: string): Promise<string> {
  const repo = cfg.repos.find((r) => r.id === repoId);
  return keyForRead(repo && existsSync(repo.path) ? repo.path : null, branch);
}

function optionalBranch(url: URL): string | undefined {
  const b = url.searchParams.get("branch");
  return b && b.trim() ? text(b, "branch", MAX_ID_CHARS) : undefined;
}

/** A repo id must name a configured repo. Its folder may be missing; read routes then return empty history. */
function repoIdOf(cfg: GuardConfig, v: unknown): string {
  const id = text(v, "repoId", MAX_ID_CHARS);
  findRepo(cfg, id);
  return id;
}

function parseScan(body: Record<string, unknown>, cfg: GuardConfig): ScanRequest {
  const repoId = repoIdOf(cfg, body["repoId"]);
  openRepo(cfg, repoId);
  const branch = text(body["branch"], "branch", MAX_ID_CHARS);
  if (branch.startsWith("-")) throw new HttpError(400, "Use a branch from the list, HEAD, WORKTREE or a commit hash.");
  let adapters: string[] | undefined;
  if (body["adapters"] !== undefined) {
    if (!Array.isArray(body["adapters"]) || body["adapters"].length > MAX_ADAPTER_IDS_IN_REQUEST) {
      throw new HttpError(400, `adapters must be a list of up to ${MAX_ADAPTER_IDS_IN_REQUEST} ids.`);
    }
    adapters = body["adapters"].map((x) => text(x, "adapter id", 40));
  }
  let network: ScanRequest["network"];
  if (body["network"] !== undefined) {
    const n = body["network"];
    if (!n || typeof n !== "object" || Array.isArray(n)) throw new HttpError(400, "network must be an object.");
    const nr = n as Record<string, unknown>;
    if ((nr["semgrep"] !== undefined && typeof nr["semgrep"] !== "boolean") || (nr["osv"] !== undefined && typeof nr["osv"] !== "boolean")) {
      throw new HttpError(400, "network flags must be true or false.");
    }
    network = { ...(nr["semgrep"] === true ? { semgrep: true } : {}), ...(nr["osv"] === true ? { osv: true } : {}) };
  }
  return { repoId, branch, ...(adapters ? { adapters } : {}), ...(network ? { network } : {}) };
}

function networkRequested(req: ScanRequest): boolean {
  return req.network?.semgrep === true || req.network?.osv === true;
}

export async function handleCodeQualityRoute(c: CodeQualityRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg } = c;
  if (!path.startsWith("/api/code-quality")) return false;
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const json = (status: number, body: unknown): true => (sendJson(res, status, body), true);

  try {
    if (path === "/api/code-quality/adapters" && method === "GET") {
      return json(200, { adapters: listAdapters() });
    }

    if (path === "/api/code-quality/snapshots" && method === "GET") {
      const repoId = repoIdOf(cfg, url.searchParams.get("repoId") ?? "");
      const branch = optionalBranch(url);
      const branches = branch ? [await keyOf(cfg, repoId, branch)] : snapshotBranches(cfg.dataDir, repoId);
      const all = branches.flatMap((b) => listSnapshots<QualitySnapshot>(cfg.dataDir, repoId, b));
      all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      return json(200, { snapshots: all.map(summaryOf) });
    }

    if (path === "/api/code-quality/snapshots/latest" && method === "GET") {
      const repoId = repoIdOf(cfg, url.searchParams.get("repoId") ?? "");
      const branch = await keyOf(cfg, repoId, text(url.searchParams.get("branch") ?? "", "branch", MAX_ID_CHARS));
      const latest = listSnapshots<QualitySnapshot>(cfg.dataDir, repoId, branch)[0];
      if (!latest) throw new HttpError(404, "No scan has been saved for this branch yet.");
      return json(200, { snapshot: latest });
    }

    const oneMatch = /^\/api\/code-quality\/snapshots\/([A-Za-z0-9-]{1,80})$/.exec(path);
    if (oneMatch && method === "GET") {
      const id = oneMatch[1]!;
      if (!isSnapshotId(id)) throw new HttpError(404, "No such snapshot.");
      const repoId = repoIdOf(cfg, url.searchParams.get("repoId") ?? "");
      const snap = getSnapshot<QualitySnapshot>(cfg.dataDir, repoId, id);
      if (!snap) throw new HttpError(404, "No such snapshot.");
      return json(200, { snapshot: snap });
    }

    if (path === "/api/code-quality/scan" && method === "POST") {
      const body = await readJson(req);
      const scan = parseScan(body, cfg);
      if (networkRequested(scan)) {
        const names = [scan.network?.semgrep ? "Semgrep" : "", scan.network?.osv ? "OSV" : ""].filter(Boolean).join(", ");
        const confirm = {
          action: "code-quality-network",
          what: `Run network scanners (${names}) on ${scan.repoId}@${scan.branch}`,
          where: names,
          // The adapter list is part of what the person approved, so a token cannot start a different scan.
          sends: { repoId: scan.repoId, branch: scan.branch, adapters: scan.adapters ?? [...DEFAULT_ADAPTERS], network: scan.network },
        };
        if (!c.confirmGate(res, body, confirm)) return true;
      }

      const stream = (req.headers.accept ?? "").includes("application/x-ndjson");
      if (!c.lock.tryAcquire(SCAN_LOCK_NAME)) {
        throw new HttpError(409, `${c.lock.running ?? "Another heavy job"} is still running. Try again when it finishes.`);
      }
      const ac = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) ac.abort();
      });
      const emit = (ev: unknown): void => {
        if (!res.headersSent) {
          res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
          res.flushHeaders();
        }
        if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + "\n");
      };
      try {
        const { snapshot } = await buildSnapshot(
          cfg,
          scan.repoId,
          scan.branch,
          {
            adapters: scan.adapters ?? [...DEFAULT_ADAPTERS],
            ...(scan.network ? { network: scan.network } : {}),
            ...(stream ? { onProgress: (p: ScanProgress) => emit(p) } : {}),
          },
          ac.signal,
        );
        if (!stream) return json(200, { snapshot });
        emit({ type: "result", snapshot: summaryOf(snapshot), full: snapshot });
        if (!res.writableEnded) res.end();
        return true;
      } catch (e) {
        if (!res.headersSent) throw e;
        emit({ type: "error", message: e instanceof Error ? e.message : "The scan failed." });
        if (!res.writableEnded) res.end();
        return true;
      } finally {
        c.lock.release();
      }
    }

    if (path === "/api/code-quality/findings" && method === "GET") {
      const repoId = repoIdOf(cfg, url.searchParams.get("repoId") ?? "");
      const branch = await keyOf(cfg, repoId, text(url.searchParams.get("branch") ?? "", "branch", MAX_ID_CHARS));
      return json(200, { findings: loadFindings(cfg.dataDir, repoId, branch) });
    }

    const patchMatch = /^\/api\/code-quality\/findings\/(fnd-[a-f0-9]{1,64})$/.exec(path);
    if (patchMatch && method === "PATCH") {
      const id = patchMatch[1]!;
      if (!FINDING_ID.test(id)) throw new HttpError(404, "No such finding.");
      const body = await readJson(req);
      const repoId = repoIdOf(cfg, body["repoId"]);
      const branch = await keyOf(cfg, repoId, text(body["branch"], "branch", MAX_ID_CHARS));
      const status = body["status"];
      if (typeof status !== "string" || !(SETTABLE as readonly string[]).includes(status)) {
        throw new HttpError(400, `status must be one of: ${SETTABLE.join(", ")}. "fixed" is set only by a later scan.`);
      }
      const rawReason = body["reason"];
      if (rawReason !== undefined && rawReason !== null && typeof rawReason !== "string") throw new HttpError(400, "reason must be text.");
      const reason = typeof rawReason === "string" ? rawReason : null;
      if (reason !== null && reason.length > REASON_MAX) throw new HttpError(400, `reason is longer than ${REASON_MAX} characters.`);
      const needsReason = status === "rejected" || status === "false_positive" || status === "suppressed";
      if (needsReason && !reason?.trim()) throw new HttpError(400, `Status "${status}" needs a reason.`);
      try {
        const updated = await updateFindingStatus(cfg.dataDir, repoId, branch, id, status as SettableStatus, reason, new Date().toISOString());
        if (!updated) throw new HttpError(404, "No such finding on this branch.");
        return json(200, { finding: updated });
      } catch (e) {
        // A damaged store is a conflict that a person must fix, not a bad request. The file is kept as it is.
        if (e instanceof HttpError || e instanceof StoreCorruptError) throw e;
        throw new HttpError(400, e instanceof Error ? e.message : "The status could not be set.");
      }
    }

    const defectMatch = /^\/api\/code-quality\/findings\/(fnd-[a-f0-9]{1,64})\/defect$/.exec(path);
    if (defectMatch && method === "POST") {
      const id = defectMatch[1]!;
      if (!FINDING_ID.test(id)) throw new HttpError(404, "No such finding.");
      const body = await readJson(req);
      const repoId = repoIdOf(cfg, body["repoId"]);
      const branch = await keyOf(cfg, repoId, text(body["branch"], "branch", MAX_ID_CHARS));
      const finding = loadFindings(cfg.dataDir, repoId, branch).find((f) => f.id === id);
      if (!finding) throw new HttpError(404, "No such finding.");
      // A person's choice wins. With no choice, an unknown severity is refused: nothing guesses it.
      const chosen = body["severity"];
      let severity: "critical" | "high" | "medium" | "low";
      if (typeof chosen === "string" && (DEFECT_SEVERITY as readonly string[]).includes(chosen)) {
        severity = chosen as "critical" | "high" | "medium" | "low";
      } else if (finding.severity === "unknown") {
        throw new HttpError(400, "This finding's severity is unknown. Choose one of: critical, high, medium, low.");
      } else {
        severity = finding.severity === "info" ? "low" : finding.severity;
      }
      const title = typeof body["title"] === "string" && body["title"].trim() ? body["title"].trim().slice(0, MAX_ID_CHARS) : finding.title;
      const testedBy = typeof body["testedBy"] === "string" && body["testedBy"].trim() ? body["testedBy"].trim().slice(0, 80) : "Reviewer";
      const rec = upsertDefect(cfg.dataDir, {
        appName: repoId,
        branch,
        commitSha: "",
        testedBy,
        assignedTo: "",
        agentSource: finding.category === "security" || finding.category === "dependency" ? "security" : "review",
        severity,
        title,
        expected: "",
        actual: finding.description,
        reproSteps: [],
        codeSuggestion: finding.recommendation ?? "",
        fileRef: finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : "",
        evidencePaths: [],
        sample: false,
        fixture: false,
      });
      return json(200, { defect: rec });
    }

    if (path === "/api/code-quality/sbom" && method === "GET") {
      const repoId = repoIdOf(cfg, url.searchParams.get("repoId") ?? "");
      const branch = await keyOf(cfg, repoId, text(url.searchParams.get("branch") ?? "", "branch", MAX_ID_CHARS));
      const latest = listSnapshots<QualitySnapshot>(cfg.dataDir, repoId, branch)[0];
      const packages = latest?.packages.value?.packages;
      // An empty list means no lock file was read; an empty SBOM would look like a clean result.
      if (!latest || !packages || packages.length === 0) throw new HttpError(404, "The latest scan read no lock file, so there is no SBOM.");
      const bom = toCycloneDx(packages, { now: new Date(), serial: randomUUID() });
      return json(200, { sbom: bom, snapshotId: latest.id });
    }

    return false;
  } catch (e) {
    if (e instanceof StoreCorruptError) throw new HttpError(409, e.message);
    if (e instanceof ScanSaveError) throw new HttpError(409, e.message);
    if (e instanceof GitError) throw new HttpError(409, e.message);
    throw e;
  }
}
