// Controlled Recursive Self-Improvement (R1-R5) end-to-end tests:
// R1 outcomes, R2 dev/sealed-holdout benchmark, R3 two-stage experiment runner,
// R4 L1/L2 proposals & immutable safety guards, R5 drift watch & rollback, and /api/rsi/* HTTP routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { assertAllowedRsiTarget, NEVER_MUTATE_PREFIXES } from "../src/rsi/types.ts";
import { recordRsiOutcome, summarizeRsiOutcomes } from "../src/rsi/outcomes.ts";
import { addBenchmarkCase, getBenchmarkSummary } from "../src/rsi/benchmark.ts";
import { runRsiExperiment } from "../src/rsi/experiments.ts";
import { decideRsiProposal, diagnoseAndPropose, listRsiMemory } from "../src/rsi/proposals.ts";
import { checkRsiDrift, rollbackRsiVersion } from "../src/rsi/drift.ts";
import { COOKIE_NAME, createGuardServer } from "../src/server/server.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

test("RSI immutable safety guard blocks protected paths and allows L1/L2 targets", () => {
  for (const prefix of NEVER_MUTATE_PREFIXES) {
    assert.throws(() => assertAllowedRsiTarget(`${prefix}foo.ts`), /not allowed|protected|immutable/i);
  }
  assert.throws(() => assertAllowedRsiTarget("../outside.md"), /invalid|traversal|not allowed/i);
  assert.doesNotThrow(() => assertAllowedRsiTarget("rules/review-fp-patterns.md"));
  assert.doesNotThrow(() => assertAllowedRsiTarget("prompts/reviewer.md"));
});

test("R1-R5 full loop: outcomes -> benchmark -> diagnose -> experiment -> approve -> drift -> rollback", async () => {
  const cfg = tmpCfg();
  try {
    // R1: Record repeated false positives on a noisy rule + some accepted real bugs.
    for (let i = 0; i < 4; i++) {
      recordRsiOutcome(cfg.dataDir, {
        kind: "false_positive",
        repoId: "sample",
        branch: "main",
        sourceEngine: "REO AST",
        ruleId: "noisy-style-rule",
        category: "style",
        file: `src/file${i}.test.ts`,
        line: 10 + i,
        title: "Noisy style warning",
        detail: "False alarm on valid code",
        reason: "Not a real bug",
        versionId: "baseline",
      });
    }
    recordRsiOutcome(cfg.dataDir, {
      kind: "accepted",
      repoId: "sample",
      branch: "main",
      sourceEngine: "REO AI",
      ruleId: "sql-injection",
      category: "security",
      file: "src/db.ts",
      line: 42,
      title: "SQL injection",
      detail: "String interpolation in SQL",
      reason: "Real bug",
      versionId: "baseline",
    });

    const summary = summarizeRsiOutcomes(cfg.dataDir);
    assert.equal(summary.total, 5);
    assert.equal(summary.counts.false_positive, 4);

    // R2: Add dev & sealed holdout benchmark cases.
    addBenchmarkCase(cfg.dataDir, {
      split: "dev",
      label: "false_alarm",
      repoId: "sample",
      file: "src/file3.test.ts",
      line: 10,
      ruleId: "noisy-style-rule",
      title: "Noisy style warning",
      snippet: "const x = 1;",
      expectedFinding: false,
      notes: "Should be suppressed",
    });
    addBenchmarkCase(cfg.dataDir, {
      split: "holdout",
      label: "real_bug",
      repoId: "sample",
      file: "src/db.ts",
      line: 42,
      ruleId: "noisy-style-rule",
      title: "Real bug in production file",
      snippet: "db.query(`SELECT * FROM u WHERE id=${id}`)",
      expectedFinding: true,
      notes: "Must keep catching on production files",
    });
    addBenchmarkCase(cfg.dataDir, {
      split: "holdout",
      label: "false_alarm",
      repoId: "sample",
      file: "src/file2.test.ts",
      line: 12,
      ruleId: "noisy-style-rule",
      title: "Noisy style warning on test",
      snippet: "const y = 2;",
      expectedFinding: false,
      notes: "Should be suppressed on holdout too",
    });

    const bm = getBenchmarkSummary(cfg.dataDir);
    assert.equal(bm.devCount, 1);
    assert.equal(bm.holdoutCount, 2);
    // Holdout raw snippets are never exposed in summary.
    assert.ok(!JSON.stringify(bm).includes("SELECT * FROM u WHERE id="));

    // R4: Diagnose repeated failures & create ONE focused L1 proposal.
    const proposal = diagnoseAndPropose(cfg);
    assert.ok(proposal, "expected a proposal from repeated false positives");
    assert.equal(proposal.level, "L1");
    assert.ok(proposal.baselineVersionId && proposal.candidateVersionId);

    // R3: Run 2-stage deterministic experiment (dev -> sealed holdout).
    const exp = await runRsiExperiment(cfg.dataDir, {
      baselineVersionId: proposal.baselineVersionId,
      candidateVersionId: proposal.candidateVersionId,
      runsPerCase: 2,
    });
    assert.equal(exp.devBaseline.falsePositives, 1);
    assert.equal(exp.devCandidate.falsePositives, 0);
    assert.equal(exp.holdoutCandidate?.truePositives, 1);
    assert.equal(exp.promotedEligible, true);

    // Approve proposal -> activates candidateVersionId & records "worked" in memory.
    const approved = decideRsiProposal(cfg, proposal.id, "approved", "Verified on benchmark");
    assert.equal(approved.status, "approved");
    assert.ok(listRsiMemory(cfg.dataDir).some((m) => m.outcome === "worked"));

    // R5: Simulate post-promotion drift (6 false positives on the new active version).
    for (let i = 0; i < 6; i++) {
      recordRsiOutcome(cfg.dataDir, {
        kind: "false_positive",
        repoId: "sample",
        branch: "main",
        sourceEngine: "REO AST",
        ruleId: "other-rule",
        category: "bug",
        file: `src/d${i}.ts`,
        line: 5,
        title: "Post-promotion FP",
        detail: "Regression",
        reason: "Noise increased",
        versionId: proposal.candidateVersionId,
      });
    }
    const drift = checkRsiDrift(cfg.dataDir);
    assert.ok(drift.alerts.length >= 1, "expected drift alert after FP rate spike");

    // Rollback to parent version & verify it is recorded in memory so it won't be retried.
    const rolled = rollbackRsiVersion(cfg, proposal.candidateVersionId, "Drift detected");
    assert.equal(rolled.restoredVersion.id, proposal.baselineVersionId);
    assert.ok(listRsiMemory(cfg.dataDir).some((m) => m.outcome === "rolled_back"));
  } finally {
    rmSync(cfg.root, { recursive: true, force: true });
  }
});

test("HTTP /api/rsi/* routes require cookie auth and serve summary/outcomes/proposals", async () => {
  const cfg = tmpCfg();
  const TOKEN = "s".repeat(48);
  const server = createGuardServer(cfg, {
    token: TOKEN,
    uiDir: fixtureUiDir(),
    openIndex: () => ({ db: seed(), release: () => {} }),
    complete: async () => ({ text: "ok", usage: { input_tokens: 1, output_tokens: 1 } }),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { Cookie: `${COOKIE_NAME}=${TOKEN}`, "Content-Type": "application/json" };

  try {
    assert.equal((await fetch(`${base}/api/rsi/summary`)).status, 401);
    const sumRes = await fetch(`${base}/api/rsi/summary`, { headers });
    assert.equal(sumRes.status, 200);
    const sumJson = (await sumRes.json()) as { outcomes: unknown[]; proposals: unknown[] };
    assert.ok(Array.isArray(sumJson.outcomes));
    assert.ok(Array.isArray(sumJson.proposals));

    const outRes = await fetch(`${base}/api/rsi/outcomes`, {
      method: "POST",
      headers,
      body: JSON.stringify({ kind: "false_positive", repoId: "sample", ruleId: "r1", sourceEngine: "REO AI", title: "FP" }),
    });
    assert.equal(outRes.status, 201);
  } finally {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
    rmSync(cfg.root, { recursive: true, force: true });
  }
});
