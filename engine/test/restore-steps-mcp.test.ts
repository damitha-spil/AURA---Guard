// Proposed step lists, restore points and the MCP read tag and credential. No network, a fake key store.
// (Written, not run: the owner has not cleared a test run for this change.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approveStepList, proposeStepList, replayStepList } from "../src/steps/store.ts";
import { listRestorePoints, MAX_RESTORE_POINTS, restorePoint, saveRestorePoint } from "../src/safety/restore-points.ts";
import { mcpToolIsReadOnly, setMcpCredential, upsertExternalMcpServer } from "../src/plugins/mcp-hub.ts";
import type { SecretBackend } from "../src/brain/keystore.ts";
import { tmpCfg } from "./chat-helpers.ts";

const temp = (): string => mkdtempSync(join(tmpdir(), "reo-"));

test("steps from a chat run are only proposed: no real run before approval, no duplicates", async () => {
  const cfg = tmpCfg();
  const trail = [{ action: "/ls", args: ["demo"] }, { action: "/time", args: [] }];
  const list = proposeStepList(cfg.dataDir, "look around", trail)!;
  assert.equal(list.status, "proposed");
  assert.equal(proposeStepList(cfg.dataDir, "again", trail), null);
  assert.equal(proposeStepList(cfg.dataDir, "write", [{ action: "/create", args: ["x"] }, ...trail]), null);
  assert.ok((await replayStepList(cfg, list, { dryRun: false })).steps.every((s) => s.outcome === "refused"));
  assert.equal(approveStepList(cfg.dataDir, list.id)!.status, undefined);
});

test("restore points: only REO's own folders, bounded, and a restore can be undone", () => {
  const roots = { dataDir: temp(), vaultDir: temp() };
  const outside = join(temp(), "other.md");
  writeFileSync(outside, "x");
  assert.equal(saveRestorePoint(roots, "vault", outside, "no"), null);
  const note = join(roots.vaultDir, "a.md");
  mkdirSync(roots.vaultDir, { recursive: true });
  writeFileSync(note, "one");
  const point = saveRestorePoint(roots, "vault", note, "change")!;
  writeFileSync(note, "two");
  assert.ok(restorePoint(roots, point.id));
  assert.equal(readFileSync(note, "utf8"), "one");
  assert.equal(listRestorePoints(roots.dataDir).length, 2);
  for (let i = 0; i < MAX_RESTORE_POINTS + 5; i++) saveRestorePoint(roots, "vault", note, "many", new Date(2_000_000_000_000 + i));
  assert.equal(listRestorePoints(roots.dataDir).length, MAX_RESTORE_POINTS);
});

test("mcp: a new server is not read only; the token never reaches the server file and is dropped on a new address", async () => {
  const dir = temp();
  let saved: string | null = null;
  const backend: SecretBackend = { name: "dpapi", available: async () => true, exists: async () => saved !== null, get: async () => saved, set: async (v) => { saved = v; }, remove: async () => { saved = null; } };
  const s = upsertExternalMcpServer(dir, { name: "Sample", transport: "http", url: "https://example.test/mcp" });
  assert.equal(mcpToolIsReadOnly(dir, s.id, "anything"), false);
  const token = ["sample", "bearer", "value", "0123456789"].join("-");
  assert.equal((await setMcpCredential(dir, s.id, token, backend)).hasAuth, true);
  const file = join(dir, "plugins", "mcp-servers.json");
  assert.ok(existsSync(file) && !readFileSync(file, "utf8").includes(token));
  assert.equal(upsertExternalMcpServer(dir, { id: s.id, name: "Sample", transport: "http", url: "https://elsewhere.test/mcp" }).hasAuth, undefined);
  const plain = upsertExternalMcpServer(dir, { name: "Plain", transport: "http", url: "http://example.test/mcp" });
  await assert.rejects(() => setMcpCredential(dir, plain.id, token, backend), /https/);
});
