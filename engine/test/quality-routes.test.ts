// /api/code-quality/* routes (plan phase 2A): input checks, status PATCH rules, file-defect rules,
// the heavy-job lock (busy, released on error, released on abort), network confirm, corrupt store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { HeavyLock } from "../src/chat/commands.ts";
import { handleCodeQualityRoute } from "../src/server/code-quality-routes.ts";
import { HttpError, sendJson } from "../src/server/http.ts";
import type { Finding } from "../src/quality/findings.ts";
import { branchKey, listSnapshots, saveFindings } from "../src/quality/store.ts";
import type { GuardConfig } from "../src/types.ts";

function git(dir: string, ...args: string[]): void {
  execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "reo-quality-route-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "qa@example.com");
  git(dir, "config", "user.name", "QA Tester");
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content, "utf8");
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "initial");
  return dir;
}

function complexSource(): string {
  const body = Array.from({ length: 20 }, (_, i) => `  if (n > ${i}) total += ${i};`).join("\n");
  return `export function decide(n: number): number {\n  let total = 0;\n${body}\n  return total;\n}\n`;
}

interface Harness {
  base: string;
  lock: HeavyLock;
  cfg: GuardConfig;
  close: () => Promise<void>;
}

async function harness(repoDir: string): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), "reo-quality-api-"));
  const cfg: GuardConfig = { dataDir: join(root, "data"), vaultDir: join(root, "vault"), repos: [{ id: "sample", path: repoDir }], busyProcesses: [], root };
  const lock = new HeavyLock();
  const confirmGate = (res: http.ServerResponse, body: Record<string, unknown>, a: { action: string; sends: unknown }): boolean => {
    if (body["confirmToken"] === "approved") return true;
    sendJson(res, 409, { needsConfirm: true, action: a.action, sends: a.sends });
    return false;
  };
  const server = http.createServer(async (req, res) => {
    try {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      const handled = await handleCodeQualityRoute({ req, res, path, method: req.method ?? "GET", cfg, lock, confirmGate });
      if (!handled && !res.headersSent) sendJson(res, 404, { error: "Not found." });
    } catch (e) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (e instanceof HttpError) sendJson(res, e.status, { error: e.message });
      else sendJson(res, 500, { error: "Internal error." });
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    lock,
    cfg,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function scan(h: Harness, body: Record<string, unknown> = {}): Promise<Response> {
  return fetch(`${h.base}/api/code-quality/scan`, json({ repoId: "sample", branch: "main", adapters: ["measure-code"], ...body }));
}

test("adapters list shows class C as unavailable and nothing else", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    const r = await fetch(`${h.base}/api/code-quality/adapters`);
    assert.equal(r.status, 200);
    const body = (await r.json()) as { adapters: { id: string; class: string; availability: string }[] };
    const c = body.adapters.filter((a) => a.class === "C");
    assert.ok(c.length >= 1);
    assert.ok(c.every((a) => a.availability === "unavailable"));
    assert.ok(body.adapters.filter((a) => a.class !== "C").every((a) => a.availability === "available"));
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("scan saves a snapshot that the list, latest and one-by-id routes return", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    const s = await scan(h);
    assert.equal(s.status, 200);
    const { snapshot } = (await s.json()) as { snapshot: { id: string; gate: { result: string }; adapters: { id: string }[] } };
    assert.match(snapshot.id, /^qs-/);
    assert.equal(snapshot.adapters[0]?.id, "measure-code");

    const list = (await (await fetch(`${h.base}/api/code-quality/snapshots?repoId=sample`)).json()) as { snapshots: { id: string; gate: string }[] };
    assert.equal(list.snapshots.length, 1);
    assert.equal(list.snapshots[0]?.id, snapshot.id);

    const latest = await fetch(`${h.base}/api/code-quality/snapshots/latest?repoId=sample&branch=main`);
    assert.equal(latest.status, 200);
    assert.equal(((await latest.json()) as { snapshot: { id: string } }).snapshot.id, snapshot.id);

    const one = await fetch(`${h.base}/api/code-quality/snapshots/${snapshot.id}?repoId=sample`);
    assert.equal(one.status, 200);
    const missing = await fetch(`${h.base}/api/code-quality/snapshots/qs-none-0000?repoId=sample`);
    assert.equal(missing.status, 404);
    const malformed = await fetch(`${h.base}/api/code-quality/snapshots/..%2Fsecret?repoId=sample`);
    assert.equal(malformed.status, 404);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("scan input is checked: unknown repo, missing branch, bad adapter list, bad network flags", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    assert.equal((await fetch(`${h.base}/api/code-quality/scan`, json({ repoId: "nope", branch: "main" }))).status, 404);
    assert.equal((await fetch(`${h.base}/api/code-quality/scan`, json({ repoId: "sample" }))).status, 400);
    assert.equal((await fetch(`${h.base}/api/code-quality/scan`, json({ repoId: "sample", branch: "-x" }))).status, 400);
    assert.equal((await scan(h, { adapters: "measure-code" })).status, 400);
    assert.equal((await scan(h, { adapters: Array.from({ length: 21 }, (_, i) => `a${i}`) })).status, 400);
    assert.equal((await scan(h, { network: { semgrep: "yes" } })).status, 400);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("network scanners need a confirmed request; an unconfirmed one saves nothing", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    const r = await scan(h, { adapters: ["semgrep"], network: { semgrep: true } });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { needsConfirm: boolean }).needsConfirm, true);
    assert.equal(h.lock.running, null, "the lock was not taken");
    assert.equal(listSnapshots(h.cfg.dataDir, "sample", "main").length, 0);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a scan is refused with 409 while another heavy job holds the lock, and the other job keeps it", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    assert.equal(h.lock.tryAcquire("full-qa"), true);
    const r = await scan(h);
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: string }).error, /full-qa/);
    assert.equal(h.lock.running, "full-qa", "a refused scan must not release someone else's lock");
  } finally {
    h.lock.release();
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the heavy lock is released when a scan fails with a damaged store", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h)).status, 200);
    const file = join(h.cfg.dataDir, "code-quality", "snapshots", `${branchKey("sample", "main")}.json`);
    writeFileSync(file, "{broken", "utf8");
    const r = await scan(h);
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: string }).error, /damaged/);
    assert.equal(h.lock.running, null, "the lock is released after an error");
    // A damaged history is reported on read too, never shown as empty.
    const list = await fetch(`${h.base}/api/code-quality/snapshots?repoId=sample&branch=main`);
    assert.equal(list.status, 409);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

async function waitUntil(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((res) => setTimeout(res, 20));
  return check();
}

test("the heavy lock is released and nothing is saved when the client goes away mid-scan", async () => {
  // Enough files that the source read takes seconds: the abort then lands while the scan is running.
  const files: Record<string, string> = { "src/complex.ts": complexSource() };
  for (let i = 0; i < 150; i++) files[`src/m${i}.ts`] = `export function f${i}(n: number): number {\n  return n + ${i};\n}\n`;
  const repo = makeRepo(files);
  const h = await harness(repo);
  try {
    const ac = new AbortController();
    const pending = fetch(`${h.base}/api/code-quality/scan`, {
      ...json({ repoId: "sample", branch: "main", adapters: ["measure-code", "ast-grep", "dead-code"] }),
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      signal: ac.signal,
    }).catch(() => null);
    assert.ok(await waitUntil(() => h.lock.running === "code-quality-scan", 5_000), "the server took the lock");
    ac.abort();
    await pending;
    assert.ok(await waitUntil(() => h.lock.running === null, 10_000), "the lock is released after the abort");
    assert.equal(listSnapshots(h.cfg.dataDir, "sample", "main").length, 0, "a stopped scan is not saved");
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("NDJSON scan streams progress lines and a final result", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    const r = await fetch(`${h.base}/api/code-quality/scan`, {
      ...json({ repoId: "sample", branch: "main", adapters: ["measure-code"] }),
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
    });
    const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l) as { type: string });
    assert.equal(lines[0]?.type, "step");
    assert.equal(lines.at(-1)?.type, "result");
    assert.equal(h.lock.running, null);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("status PATCH: rules for reason, refused fixed, unknown ids, and a kept status", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h)).status, 200);
    const findings = ((await (await fetch(`${h.base}/api/code-quality/findings?repoId=sample&branch=main`)).json()) as { findings: Finding[] }).findings;
    const target = findings.find((f) => f.title.startsWith("Complex function"));
    assert.ok(target, "the complex function is listed");
    const url = `${h.base}/api/code-quality/findings/${target.id}`;
    const patch = (body: unknown): Promise<Response> => fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    assert.equal((await patch({ repoId: "sample", branch: "main", status: "fixed" })).status, 400, "only a scan sets fixed");
    assert.equal((await patch({ repoId: "sample", branch: "main", status: "false_positive" })).status, 400, "false positive needs a reason");
    assert.equal((await patch({ repoId: "sample", branch: "main", status: "rejected", reason: "   " })).status, 400);
    assert.equal((await patch({ repoId: "sample", branch: "main", status: "rejected", reason: "x".repeat(501) })).status, 400);
    assert.equal((await patch({ repoId: "sample", branch: "main", status: "shrug" })).status, 400);
    assert.equal((await fetch(`${h.base}/api/code-quality/findings/fnd-ffffffff`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repoId: "sample", branch: "main", status: "accepted" }) })).status, 404);

    const ok = await patch({ repoId: "sample", branch: "main", status: "accepted", reason: "Known and planned" });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { finding: Finding }).finding.status, "accepted");
    const after = ((await (await fetch(`${h.base}/api/code-quality/findings?repoId=sample&branch=main`)).json()) as { findings: Finding[] }).findings;
    assert.equal(after.find((f) => f.id === target.id)?.statusReason, "Known and planned");
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("file-defect: an unknown severity must be chosen by the person; a known one is used", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    const unknown: Finding = {
      id: "fnd-aaaaaaaaaaaaaaaa", fingerprint: "b".repeat(64), repoId: "sample", branch: "main", source: "osv-like", sourceKind: "tool",
      toolVersion: "1.0", ruleId: "ADV-1", category: "dependency", severity: "unknown", confidence: null, title: "Advisory with no severity",
      description: "The scanner did not give a severity.", file: "package-lock.json", line: null, endLine: null, evidence: null, recommendation: null,
      status: "new", reopened: false, alsoReportedBy: [], contributors: [], contributorsCapped: false, firstSeen: "2026-11-29T10:00:00.000Z",
      lastSeen: "2026-11-29T10:00:00.000Z", statusReason: null, statusAt: null,
    };
    await saveFindings(h.cfg.dataDir, "sample", "main", [unknown], "2026-11-29T10:00:00.000Z");
    const url = `${h.base}/api/code-quality/findings/${unknown.id}/defect`;
    const refused = await fetch(url, json({ repoId: "sample", branch: "main" }));
    assert.equal(refused.status, 400);
    assert.match(((await refused.json()) as { error: string }).error, /unknown/);
    const chosen = await fetch(url, json({ repoId: "sample", branch: "main", severity: "high" }));
    assert.equal(chosen.status, 200);
    assert.equal(((await chosen.json()) as { defect: { severity: string } }).defect.severity, "high");
    assert.equal((await fetch(`${h.base}/api/code-quality/findings/fnd-bbbbbbbbbbbbbbbb/defect`, json({ repoId: "sample", branch: "main", severity: "high" }))).status, 404);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("sbom: 404 without a lock file, CycloneDX once one is measured", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h)).status, 200);
    assert.equal((await fetch(`${h.base}/api/code-quality/sbom?repoId=sample&branch=main`)).status, 404);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("sbom: a repo with a package-lock.json gives a CycloneDX document", async () => {
  const lock = JSON.stringify({ name: "sample", lockfileVersion: 3, packages: { "": { name: "sample" }, "node_modules/left-pad": { version: "1.3.0", license: "MIT" } } });
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n", "package-lock.json": lock });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h)).status, 200);
    const r = await fetch(`${h.base}/api/code-quality/sbom?repoId=sample&branch=main`);
    assert.equal(r.status, 200);
    const body = (await r.json()) as { sbom: { bomFormat: string; specVersion: string; components: { name: string; version: string }[] } };
    assert.equal(body.sbom.bomFormat, "CycloneDX");
    assert.ok(body.sbom.components.some((c) => c.name === "left-pad" && c.version === "1.3.0"));
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("status PATCH: a reason that is not text is a 400", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h)).status, 200);
    const findings = ((await (await fetch(`${h.base}/api/code-quality/findings?repoId=sample&branch=main`)).json()) as { findings: Finding[] }).findings;
    const target = findings.find((f) => f.title.startsWith("Complex function"));
    assert.ok(target);
    const r = await fetch(`${h.base}/api/code-quality/findings/${target.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repoId: "sample", branch: "main", status: "accepted", reason: 5 }) });
    assert.equal(r.status, 400);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("status PATCH on a damaged findings file is a 409 and the file is kept as it was", async () => {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h)).status, 200);
    const file = join(h.cfg.dataDir, "code-quality", "findings", `${branchKey("sample", "main")}.json`);
    writeFileSync(file, "[[[", "utf8");
    const r = await fetch(`${h.base}/api/code-quality/findings/fnd-0000000000000000`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repoId: "sample", branch: "main", status: "accepted" }) });
    assert.equal(r.status, 409);
    assert.equal(readFileSync(file, "utf8"), "[[[");
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("reads canonicalise the branch name, and stored history survives the folder being removed", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    assert.equal((await scan(h, { branch: "HEAD" })).status, 200, "a scan named HEAD is keyed by its branch");
    const viaName = await fetch(`${h.base}/api/code-quality/snapshots/latest?repoId=sample&branch=main`);
    assert.equal(viaName.status, 200);
    const viaHead = await fetch(`${h.base}/api/code-quality/snapshots/latest?repoId=sample&branch=HEAD`);
    assert.equal(viaHead.status, 200);
    rmSync(repo, { recursive: true, force: true });
    const gone = await fetch(`${h.base}/api/code-quality/snapshots?repoId=sample&branch=main`);
    assert.equal(gone.status, 200);
    assert.equal(((await gone.json()) as { snapshots: unknown[] }).snapshots.length, 1);
  } finally {
    await h.close();
  }
});

test("a confirm request carries the adapter list, so its token cannot start a different scan", async () => {
  const repo = makeRepo({ "src/a.ts": "export const a = 1;\n" });
  const h = await harness(repo);
  try {
    const r = await scan(h, { adapters: ["measure-code"], network: { osv: true } });
    assert.equal(r.status, 409);
    const body = (await r.json()) as { sends: { adapters: string[]; network: { osv?: boolean } } };
    assert.deepEqual(body.sends.adapters, ["measure-code"]);
    assert.equal(body.sends.network.osv, true);
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

/** The same complex function on main and on a second branch: one finding id, two stored copies. */
async function twoBranches(): Promise<{ repo: string; h: Harness; id: string; copy: (branch: string) => Promise<Finding | undefined> }> {
  const repo = makeRepo({ "src/complex.ts": complexSource() });
  git(repo, "branch", "feature/other");
  const h = await harness(repo);
  assert.equal((await scan(h)).status, 200);
  assert.equal((await scan(h, { branch: "feature/other" })).status, 200);
  const copy = async (branch: string): Promise<Finding | undefined> => {
    const r = await fetch(`${h.base}/api/code-quality/findings?repoId=sample&branch=${encodeURIComponent(branch)}`);
    return ((await r.json()) as { findings: Finding[] }).findings.find((f) => f.title.startsWith("Complex function"));
  };
  const id = (await copy("main"))!.id;
  assert.equal((await copy("feature/other"))?.id, id, "the same finding has the same id on both branches");
  return { repo, h, id, copy };
}

const patchJson = (body: unknown): RequestInit => ({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("status PATCH changes only the named branch, with the branch name canonicalised", async () => {
  const { repo, h, id, copy } = await twoBranches();
  try {
    const url = `${h.base}/api/code-quality/findings/${id}`;
    const other = await fetch(url, patchJson({ repoId: "sample", branch: "refs/heads/feature/other", status: "accepted", reason: "on other" }));
    assert.equal(other.status, 200);
    assert.equal(((await other.json()) as { finding: Finding }).finding.branch, "feature/other");
    assert.equal((await copy("feature/other"))?.status, "accepted");
    assert.equal((await copy("main"))?.status, "new", "main is untouched");

    // HEAD is main here.
    const head = await fetch(url, patchJson({ repoId: "sample", branch: "HEAD", status: "rejected", reason: "on main" }));
    assert.equal(head.status, 200);
    assert.equal(((await head.json()) as { finding: Finding }).finding.branch, "main");
    assert.equal((await copy("main"))?.statusReason, "on main");
    assert.equal((await copy("feature/other"))?.statusReason, "on other", "feature/other is untouched");
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("status PATCH needs a branch, and is a 404 when the finding is not on it", async () => {
  const { repo, h, id, copy } = await twoBranches();
  try {
    const url = `${h.base}/api/code-quality/findings/${id}`;
    assert.equal((await fetch(url, patchJson({ repoId: "sample", status: "accepted" }))).status, 400, "no branch");
    assert.equal((await fetch(url, patchJson({ repoId: "sample", branch: "  ", status: "accepted" }))).status, 400, "blank branch");
    assert.equal((await fetch(url, patchJson({ repoId: "sample", branch: "feature/never-scanned", status: "accepted" }))).status, 404);
    assert.equal((await copy("main"))?.status, "new");
    assert.equal((await copy("feature/other"))?.status, "new");
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("file-defect uses the named branch's copy only, and is a 404 on a branch without the finding", async () => {
  const { repo, h, id } = await twoBranches();
  try {
    const url = `${h.base}/api/code-quality/findings/${id}/defect`;
    assert.equal((await fetch(url, json({ repoId: "sample", severity: "high" }))).status, 400, "no branch");
    assert.equal((await fetch(url, json({ repoId: "sample", branch: "feature/never-scanned", severity: "high" }))).status, 404);
    const filed = await fetch(url, json({ repoId: "sample", branch: "refs/heads/feature/other", severity: "high" }));
    assert.equal(filed.status, 200);
    assert.equal(((await filed.json()) as { defect: { branch: string } }).defect.branch, "feature/other");
  } finally {
    await h.close();
    rmSync(repo, { recursive: true, force: true });
  }
});
