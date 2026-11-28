import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  askRepoLibrary,
  compareRepoBranches,
  deleteRepoLibrarySnapshot,
  getRepoLibrarySnapshot,
  listRepoLibrarySnapshots,
  scanRepoBranchToLibrary,
} from "../src/library/repo-library.ts";
import {
  buildNotebookLmSourcePack,
  syncSnapshotToNotebookLm,
  validateNotebookLmEndpoint,
} from "../src/plugins/notebooklm.ts";
import {
  addCustomKnowledgeProvider,
  buildRepomixAiBundle,
  configureKnowledgeProvider,
  listKnowledgeProviders,
  removeCustomKnowledgeProvider,
  syncSnapshotToKnowledgeProvider,
} from "../src/plugins/knowledge-providers.ts";
import { updatePlugin } from "../src/plugins/store.ts";
import type { GuardConfig } from "../src/types.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeTempConfig(repoDir: string, dataDir: string): GuardConfig {
  return {
    root: dataDir,
    dataDir,
    vault: join(dataDir, "vault"),
    repos: [{ id: "sample-app", path: repoDir, defaultBranch: "main" }],
    providers: [],
    brain: { backend: "auto" },
    redact: [],
    redactedStrings: [],
    redactedEnvFiles: [],
    forbidden: [],
  } as unknown as GuardConfig;
}

function createTwoBranchRepo(): { dir: string; repoDir: string; dataDir: string } {
  const dir = mkdtempSync(join(tmpdir(), "reo-lib-test-"));
  const repoDir = join(dir, "sample-app");
  const dataDir = join(dir, "data");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "docs"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "REO Test"]);

  writeFileSync(
    join(repoDir, "README.md"),
    "# Sample App\n\n## Architecture\nModular checkout and auth service.\n",
  );
  writeFileSync(
    join(repoDir, "src", "auth.ts"),
    [
      "export function authenticateUser(userId: string): boolean {",
      "  return userId.length > 0;",
      "}",
      'app.get("/api/health", () => ({ ok: true }));',
    ].join("\n"),
  );
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "Initial main architecture and auth"]);

  git(repoDir, ["checkout", "-b", "feature/orders"]);
  writeFileSync(
    join(repoDir, "docs", "ORDERS.md"),
    "# Orders Flow\n\n## Checkout Pipeline\nHandles createOrder validation and order totals.\n",
  );
  writeFileSync(
    join(repoDir, "src", "orders.ts"),
    [
      'import { authenticateUser } from "./auth.ts";',
      "export class OrderService {",
      "  createOrder(userId: string) {",
      "    return authenticateUser(userId);",
      "  }",
      "}",
      "export async function createOrderHandler(id: string) {",
      "  return new OrderService().createOrder(id);",
      "}",
      'app.post("/api/orders", () => ({ created: true }));',
    ].join("\n"),
  );
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "Add Orders module and createOrderHandler"]);

  // Switch checkout back to main so we verify scanning feature/orders is purely read-only!
  git(repoDir, ["checkout", "main"]);
  return { dir, repoDir, dataDir };
}

test("Repo Library scans any branch read-only without changing git checkout and computes branch delta", async () => {
  const { dir, repoDir, dataDir } = createTwoBranchRepo();
  try {
    const cfg = makeTempConfig(repoDir, dataDir);
    const phases: string[] = [];

    const mainSnap = scanRepoBranchToLibrary(cfg, { repoId: "sample-app", branch: "main" }, (ev) => {
      if (ev.phase) phases.push(ev.phase);
    });
    const featSnap = scanRepoBranchToLibrary(cfg, { repoId: "sample-app", branch: "feature/orders" });

    assert.equal(git(repoDir, ["branch", "--show-current"]), "main");
    assert.ok(phases.length >= 3);
    assert.equal(mainSnap.branch, "main");
    assert.equal(featSnap.branch, "feature/orders");
    assert.ok(mainSnap.symbols.some((s) => s.name === "authenticateUser"));
    assert.ok(!mainSnap.symbols.some((s) => s.name === "createOrderHandler"));
    assert.ok(featSnap.symbols.some((s) => s.name === "createOrderHandler"));
    assert.ok(featSnap.docs.some((d) => d.path === "docs/ORDERS.md"));
    assert.ok(featSnap.features.some((f) => f.routes.some((r) => r.includes("/api/orders"))));

    const list = listRepoLibrarySnapshots(dataDir);
    assert.equal(list.length, 2);
    assert.ok(getRepoLibrarySnapshot(dataDir, featSnap.id));

    const delta = compareRepoBranches(cfg, {
      repoId: "sample-app",
      fromBranch: "main",
      toBranch: "feature/orders",
    });
    assert.ok(delta.addedFiles.includes("src/orders.ts"));
    assert.ok(delta.addedFiles.includes("docs/ORDERS.md"));
    assert.ok(delta.addedSymbols.some((s) => s.name === "createOrderHandler"));
    assert.ok(delta.changedDocs.includes("docs/ORDERS.md"));

    const qa = await askRepoLibrary(cfg, {
      id: featSnap.id,
      question: "How does createOrderHandler work in Orders Flow?",
    });
    assert.equal(qa.mode, "grounded_index");
    assert.ok(qa.citations.length > 0);
    assert.match(qa.answer, /createOrderHandler|ORDERS\.md/);

    const qaAi = await askRepoLibrary(cfg, {
      id: featSnap.id,
      question: "Explain Orders Flow",
      useModel: true,
      completeFn: async (req) => {
        assert.match(req.user, /createOrderHandler|ORDERS\.md/);
        return { text: "OrderService authenticates users and handles /api/orders.", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    });
    assert.equal(qaAi.mode, "ai_synthesized");
    assert.match(qaAi.answer, /OrderService/);

    assert.equal(deleteRepoLibrarySnapshot(dataDir, mainSnap.id), true);
    assert.equal(listRepoLibrarySnapshots(dataDir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Google NotebookLM connector exports secret-masked Markdown Source Pack and syncs cleanly", async () => {
  const { dir, repoDir, dataDir } = createTwoBranchRepo();
  try {
    const cfg = makeTempConfig(repoDir, dataDir);
    scanRepoBranchToLibrary(cfg, { repoId: "sample-app", branch: "main" });
    const featSnap = scanRepoBranchToLibrary(cfg, { repoId: "sample-app", branch: "feature/orders" });

    assert.equal(validateNotebookLmEndpoint("https://notebooklm.example.com/v1/sources"), "https://notebooklm.example.com/v1/sources");
    assert.throws(() => validateNotebookLmEndpoint("ftp://bad.example.com"));

    const pack = buildNotebookLmSourcePack(cfg, { snapshotId: featSnap.id, compareBranch: "main" });
    assert.ok(pack.files.length >= 4);
    assert.ok(pack.exportDir.length > 0);
    const names = pack.files.map((f) => f.name);
    assert.ok(names.some((n) => n.includes("architecture")));
    assert.ok(names.some((n) => n.includes("delta")));
    const diskExportDir = join(dataDir, "notebooklm-exports", "sample-app-feature-orders");
    assert.equal(existsSync(diskExportDir), true);
    const firstFile = readFileSync(join(diskExportDir, pack.files[0]!.name), "utf8");
    assert.ok(firstFile.length > 20);

    updatePlugin(dataDir, "notebooklm", {
      enabled: true,
      endpoint: "https://notebooklm.example.com/v1/import",
    });

    let postedUrl = "";
    let authHeader = "";
    let postedSourceCount = 0;
    const syncRes = await syncSnapshotToNotebookLm(
      cfg,
      { snapshotId: featSnap.id, title: "Sample Orders Notebook", compareBranch: "main" },
      {
        env: { NOTEBOOKLM_API_KEY: "test-nlm-token-value" } as unknown as NodeJS.ProcessEnv,
        fetchFn: (async (url, init) => {
          postedUrl = String(url);
          const headers = init?.headers as Record<string, string>;
          authHeader = headers["Authorization"] || "";
          const body = JSON.parse(String(init?.body || "{}")) as { sources?: unknown[] };
          postedSourceCount = body.sources?.length ?? 0;
          return new Response(JSON.stringify({ ok: true, imported: postedSourceCount }), { status: 200 });
        }) as typeof fetch,
      },
    );

    assert.equal(syncRes.ok, true);
    assert.equal(postedUrl, "https://notebooklm.example.com/v1/import/notebooks/sync");
    assert.equal(authHeader, "Bearer test-nlm-token-value");
    assert.equal(postedSourceCount, pack.files.length);

    // Community providers catalog + Repomix bundle + Open Notebook / Obsidian / Custom bridge sync
    const providers = await listKnowledgeProviders(dataDir);
    assert.ok(providers.some((p) => p.id === "open-notebook"));
    assert.ok(providers.some((p) => p.id === "anythingllm"));
    assert.ok(providers.some((p) => p.id === "dify"));
    assert.ok(providers.some((p) => p.id === "obsidian-rest"));
    assert.ok(providers.some((p) => p.id === "repomix-bundle"));

    const bundle = buildRepomixAiBundle(cfg, { snapshotId: featSnap.id, compareBranch: "main" });
    assert.ok(bundle.estimatedTokens > 20);
    assert.match(bundle.content, /<file name="01-architecture-and-docs\.md"/);

    await configureKnowledgeProvider(dataDir, "obsidian-rest", {
      enabled: true,
      endpoint: "http://127.0.0.1:27123",
      workspaceId: "REO-Notes",
      apiKey: "obsidian-secret-token-123",
    });

    let putUrl = "";
    let putMethod = "";
    const obsSync = await syncSnapshotToKnowledgeProvider(
      cfg,
      "obsidian-rest",
      { snapshotId: featSnap.id },
      {
        fetchFn: (async (url, init) => {
          putUrl = String(url);
          putMethod = String(init?.method || "");
          return new Response(null, { status: 204 });
        }) as typeof fetch,
      },
    );
    assert.equal(obsSync.ok, true);
    assert.equal(putMethod, "PUT");
    assert.match(putUrl, /\/vault\/REO-Notes\/sample-app-feature_orders\.md$/);

    const custom = await addCustomKnowledgeProvider(dataDir, {
      name: "Khoj Community",
      endpoint: "https://khoj.example.com/api/sync",
      authHeader: "x-api-key",
      apiKey: "khoj-community-test-key-012345",
    });
    assert.ok(custom.id.startsWith("custom-"));
    assert.equal(await removeCustomKnowledgeProvider(dataDir, custom.id), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
