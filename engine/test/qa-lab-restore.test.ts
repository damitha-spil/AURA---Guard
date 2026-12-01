// QA Lab part B: the app's data is copied before a run and put back exactly after it. A fake data folder in a
// temp directory stands in for the app. Secret stores are copied as bytes and never read as text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest, listPendingRestores, protectFolders, resolveAppDataDirs, restoreRun, safeTargetRoot, snapshotFolder, restoreFolder } from "../src/qa/lab/lab-restore.ts";

function fakeApp(): { root: string; data: string; web: string } {
  const root = mkdtempSync(join(tmpdir(), "reo-restore-"));
  const data = join(root, "x", "y", "com.example.app");
  const web = join(root, "x", "z", "com.example.app");
  mkdirSync(join(data, "agents"), { recursive: true });
  mkdirSync(join(data, "workspace", "docs"), { recursive: true });
  mkdirSync(join(web, "EBWebView", "Default", "Local Storage"), { recursive: true });
  mkdirSync(join(web, "EBWebView", "Default", "Cache"), { recursive: true });
  writeFileSync(join(data, "config.json"), '{"theme":"dark"}');
  // Opaque bytes that must never be read as text.
  writeFileSync(join(data, "secrets.enc.json"), Buffer.from([0, 255, 1, 254, 2, 253]));
  writeFileSync(join(data, "orders.db"), Buffer.alloc(5000, 7));
  writeFileSync(join(data, "memory.db-wal"), "wal");
  writeFileSync(join(data, "agents", "a.json"), "{}");
  writeFileSync(join(data, "workspace", "docs", "note.txt"), "keep");
  writeFileSync(join(web, "EBWebView", "Default", "Local Storage", "leveldb.ldb"), "ui prefs");
  writeFileSync(join(web, "EBWebView", "Default", "Cache", "noise"), "cache");
  return { root, data, web };
}

const same = async (a: string, b: string): Promise<boolean> => JSON.stringify((await buildManifest(a)).entries) === JSON.stringify((await buildManifest(b)).entries);

test("snapshot, modify, add, delete, then restore: every hash equal and the report says verified", async () => {
  const f = fakeApp();
  const dataDir = join(f.root, "reo-data");
  const targets = [{ id: "data", root: f.data }, { id: "webview", root: f.web }];
  const before = await buildManifest(f.data);
  const prot = await protectFolders(dataDir, "lab-test01-aaaaaa", targets);
  assert.equal(prot.targets.length, 2);
  assert.equal(listPendingRestores(dataDir).length, 1, "a marker exists while the run is going");
  // The "app" runs: changes a file, adds files and a folder, deletes a file, changes a browser store.
  writeFileSync(join(f.data, "config.json"), '{"theme":"light"}');
  writeFileSync(join(f.data, "orders.db"), Buffer.alloc(6000, 9));
  mkdirSync(join(f.data, "new-dir", "deep"), { recursive: true });
  writeFileSync(join(f.data, "new-dir", "deep", "made-by-run.txt"), "x");
  writeFileSync(join(f.data, "memory.db"), "created");
  rmSync(join(f.data, "agents", "a.json"));
  rmSync(join(f.data, "workspace"), { recursive: true });
  writeFileSync(join(f.web, "EBWebView", "Default", "Local Storage", "leveldb.ldb"), "changed prefs");
  writeFileSync(join(f.web, "EBWebView", "Default", "Local Storage", "extra.log"), "extra");
  const r = await restoreRun(dataDir, listPendingRestores(dataDir)[0]!);
  assert.equal(r.ok, true, r.summary);
  assert.match(r.summary, /Restored and verified/);
  assert.deepEqual((await buildManifest(f.data)).entries, before.entries);
  assert.equal(existsSync(join(f.data, "new-dir")), false, "a folder the run created is removed");
  assert.equal(existsSync(join(f.data, "memory.db")), false);
  assert.equal(readFileSync(join(f.data, "config.json"), "utf8"), '{"theme":"dark"}');
  assert.equal(readFileSync(join(f.data, "workspace", "docs", "note.txt"), "utf8"), "keep");
  assert.equal(readFileSync(join(f.web, "EBWebView", "Default", "Local Storage", "leveldb.ldb"), "utf8"), "ui prefs");
  assert.equal(existsSync(join(f.web, "EBWebView", "Default", "Local Storage", "extra.log")), false);
  assert.equal(listPendingRestores(dataDir).length, 0, "the marker is removed only after a verified restore");
});

test("secret stores are copied byte for byte and never parsed or logged", async () => {
  const f = fakeApp();
  const dest = join(f.root, "backup");
  await snapshotFolder({ id: "data", root: f.data }, dest);
  assert.deepEqual([...readFileSync(join(dest, "files", "secrets.enc.json"))], [0, 255, 1, 254, 2, 253]);
  const manifest = readFileSync(join(dest, "manifest.json"), "utf8");
  assert.match(manifest, /secrets\.enc\.json/);
  assert.doesNotMatch(manifest, /\\u00ff/, "only a hash and a size are recorded");
  assert.equal((await same(f.data, join(dest, "files"))), true);
});

test("a restore after a simulated crash works from the marker alone (a new process knows nothing else)", async () => {
  const f = fakeApp();
  const dataDir = join(f.root, "reo-data");
  await protectFolders(dataDir, "lab-test02-bbbbbb", [{ id: "data", root: f.data }]);
  writeFileSync(join(f.data, "config.json"), "corrupt");
  writeFileSync(join(f.data, "crash-leftover.tmp"), "x");
  // REO restarts: it only has the pending marker on disk.
  const pending = listPendingRestores(dataDir);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.runId, "lab-test02-bbbbbb");
  const r = await restoreRun(dataDir, pending[0]!);
  assert.equal(r.ok, true, r.summary);
  assert.equal(readFileSync(join(f.data, "config.json"), "utf8"), '{"theme":"dark"}');
  assert.equal(existsSync(join(f.data, "crash-leftover.tmp")), false);
});

test("a restore that cannot finish reports each difference and keeps the marker", async () => {
  const f = fakeApp();
  const dataDir = join(f.root, "reo-data");
  const prot = await protectFolders(dataDir, "lab-test03-cccccc", [{ id: "data", root: f.data }]);
  writeFileSync(join(f.data, "config.json"), "changed");
  rmSync(join(prot.pending.backupRoot, "data", "files", "config.json")); // the backup lost a file
  const r = await restoreRun(dataDir, prot.pending);
  assert.equal(r.ok, false);
  assert.ok(r.differences.some((d) => d.path === "config.json"), JSON.stringify(r.differences));
  assert.equal(listPendingRestores(dataDir).length, 1, "kept so the owner can try again");
});

test("browser caches are left out of the copy and the check; unsafe folders are refused", async () => {
  const f = fakeApp();
  const m = await buildManifest(f.web);
  assert.ok(m.excluded.some((e) => e.endsWith("Cache")));
  assert.ok(!m.entries.some((e) => e.path.endsWith("noise")));
  assert.ok(safeTargetRoot("C:\\") !== null);
  assert.ok(safeTargetRoot("relative/path") !== null);
  assert.ok(safeTargetRoot(f.data) === null);
  await assert.rejects(() => snapshotFolder({ id: "x", root: "C:\\" }, join(f.root, "b")));
  const wrong = await restoreFolder({ id: "x", root: f.web }, join(f.root, "no-such-backup"));
  assert.equal(wrong.ok, false);
});

test("the app's folders come from its bundle identifier for this OS, only when they exist", () => {
  const f = fakeApp();
  const env = { APPDATA: join(f.root, "x", "y"), LOCALAPPDATA: join(f.root, "x", "z") } as NodeJS.ProcessEnv;
  const got = resolveAppDataDirs({ identifier: "com.example.app" }, env, "win32");
  assert.deepEqual(got.map((g) => g.id), ["data", "webview"]);
  assert.deepEqual(resolveAppDataDirs({ identifier: "com.example.missing" }, env, "win32"), []);
  assert.deepEqual(resolveAppDataDirs({ identifier: "../evil" }, env, "win32"), []);
  assert.deepEqual(resolveAppDataDirs({}, env, "win32"), []);
});
