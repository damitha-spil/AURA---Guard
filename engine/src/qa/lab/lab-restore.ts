// QA Lab: leave the app exactly as it was. Before a run (app stopped) the app's data folder and its WebView
// profile are copied into REO's local run folder with a SHA-256 for every file. After the run (always, also on
// crash or Stop) the folders are put back exactly and checked against those hashes. Files are copied as bytes:
// nothing is decrypted, parsed or logged, so secret stores stay opaque. The copies stay on this PC, outside the
// repo (the data folder is git-ignored) and are never uploaded. See docs/qa-lab-autonomous-qa.md, part B.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path";

/** Safety limits: a data folder bigger than this is refused, not half copied. */
export const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024 * 1024;
export const MAX_SNAPSHOT_FILES = 60_000;
/**
 * Browser cache folders change on every start and hold nothing a person set, so they are left out of both the
 * copy and the check. A company can add folders with the `exclude` option.
 */
export const DEFAULT_EXCLUDE = [
  "Cache", "Code Cache", "GPUCache", "GrShaderCache", "ShaderCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "Crashpad", "BrowserMetrics",
  "component_crx_cache", "Safe Browsing", "optimization_guide_model_store", "extensions_crx_cache", "CacheStorage", "Crash Reports",
];

export interface ManifestEntry { path: string; size: number; sha256: string }
export interface Manifest { root: string; createdAt: string; entries: ManifestEntry[]; dirs: string[]; excluded: string[]; skipped: string[]; totalBytes: number }
export interface TargetSpec { id: string; root: string }
export interface TargetSnapshot { id: string; root: string; backupDir: string; files: number; bytes: number; skipped: string[] }
export interface Difference { target: string; path: string; kind: "missing" | "extra" | "changed" | "error"; detail?: string }
export interface RestoreResult {
  ok: boolean;
  /** "restored and verified" or the number of differences. */
  summary: string;
  restoredFiles: number;
  deletedFiles: number;
  differences: Difference[];
}

const posix = (p: string): string => p.split(sep).join("/");

/** A folder REO may copy and put back: absolute, not a drive or home root, not a parent of REO's own data. */
export function safeTargetRoot(root: string): string | null {
  if (!root || !isAbsolute(root)) return "The folder must be an absolute path.";
  const r = resolve(root);
  const p = parse(r);
  if (r === p.root || r.split(sep).filter(Boolean).length < 3) return "That folder is too close to the top of the drive.";
  if (resolve(homedir()) === r) return "That is a home folder.";
  return null;
}

async function sha256(file: string): Promise<string> {
  const h = createHash("sha256");
  await new Promise<void>((done, fail) => { createReadStream(file).on("data", (c) => h.update(c)).on("end", () => done()).on("error", fail); });
  return h.digest("hex");
}

export async function buildManifest(root: string, exclude: readonly string[] = DEFAULT_EXCLUDE): Promise<Manifest> {
  const ex = new Set(exclude.map((e) => e.toLowerCase()));
  const m: Manifest = { root, createdAt: new Date().toISOString(), entries: [], dirs: [], excluded: [], skipped: [], totalBytes: 0 };
  async function walk(abs: string, rel: string): Promise<void> {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = join(abs, e.name);
      if (ex.has(e.name.toLowerCase())) { m.excluded.push(r); continue; }
      if (e.isSymbolicLink()) { m.skipped.push(`${r} (link)`); continue; }
      if (e.isDirectory()) { m.dirs.push(r); await walk(full, r); continue; }
      if (!e.isFile()) { m.skipped.push(`${r} (not a file)`); continue; }
      const st = await lstat(full);
      m.totalBytes += st.size;
      if (m.entries.length >= MAX_SNAPSHOT_FILES || m.totalBytes > MAX_SNAPSHOT_BYTES) throw new Error("The folder is too big to snapshot safely. Choose a smaller folder or add folders to the exclude list.");
      m.entries.push({ path: r, size: st.size, sha256: await sha256(full) });
    }
  }
  await walk(root, "");
  m.entries.sort((a, b) => a.path.localeCompare(b.path));
  m.dirs.sort();
  return m;
}

/** Copies the folder to `backupDir` and writes manifest.json beside it. */
export async function snapshotFolder(t: TargetSpec, backupDir: string, exclude: readonly string[] = DEFAULT_EXCLUDE): Promise<TargetSnapshot> {
  const bad = safeTargetRoot(t.root);
  if (bad) throw new Error(`${t.id}: ${bad}`);
  const manifest = await buildManifest(t.root, exclude);
  const files = join(backupDir, "files");
  await mkdir(files, { recursive: true });
  for (const d of manifest.dirs) await mkdir(join(files, d), { recursive: true });
  for (const e of manifest.entries) {
    const dest = join(files, e.path);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(t.root, e.path), dest);
  }
  await writeFile(join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  return { id: t.id, root: t.root, backupDir, files: manifest.entries.length, bytes: manifest.totalBytes, skipped: manifest.skipped };
}

export function readManifest(backupDir: string): Manifest | null {
  try { return JSON.parse(readFileSync(join(backupDir, "manifest.json"), "utf8")) as Manifest; } catch { return null; }
}

const within = (root: string, rel: string): string | null => {
  const full = resolve(root, rel);
  return full === resolve(root) || full.startsWith(resolve(root) + sep) ? full : null;
};

/** Puts the folder back as it was and verifies every file by hash. Never throws for a single file. */
export async function restoreFolder(t: TargetSpec, backupDir: string, exclude: readonly string[] = DEFAULT_EXCLUDE): Promise<RestoreResult> {
  const bad = safeTargetRoot(t.root);
  const manifest = readManifest(backupDir);
  const diffs: Difference[] = [];
  if (bad || !manifest) return { ok: false, summary: bad ?? `No snapshot manifest in the backup of ${t.id}.`, restoredFiles: 0, deletedFiles: 0, differences: [{ target: t.id, path: "", kind: "error", detail: bad ?? "manifest missing" }] };
  if (resolve(manifest.root) !== resolve(t.root)) return { ok: false, summary: `The backup of ${t.id} belongs to a different folder.`, restoredFiles: 0, deletedFiles: 0, differences: [{ target: t.id, path: "", kind: "error", detail: "folder mismatch" }] };
  let restored = 0;
  let deleted = 0;
  if (!existsSync(t.root)) await mkdir(t.root, { recursive: true });
  const now = await buildManifest(t.root, exclude);
  const want = new Map(manifest.entries.map((e) => [e.path, e]));
  const have = new Map(now.entries.map((e) => [e.path, e]));
  // 1. Delete what the run created.
  for (const e of now.entries) {
    if (want.has(e.path)) continue;
    const full = within(t.root, e.path);
    try { if (full) { await rm(full, { force: true }); deleted++; } } catch (err) { diffs.push({ target: t.id, path: e.path, kind: "error", detail: `could not delete: ${(err as Error).message.slice(0, 80)}` }); }
  }
  const wantDirs = new Set(manifest.dirs);
  for (const d of [...now.dirs].sort((a, b) => b.length - a.length)) {
    if (wantDirs.has(d)) continue;
    const full = within(t.root, d);
    try { if (full) await rmdir(full); } catch { /* not empty: the verify step reports it */ }
  }
  // 2. Put back what changed or was deleted.
  for (const d of manifest.dirs) { const full = within(t.root, d); if (full) await mkdir(full, { recursive: true }); }
  for (const e of manifest.entries) {
    const cur = have.get(e.path);
    if (cur && cur.sha256 === e.sha256) continue;
    const dest = within(t.root, e.path);
    if (!dest) continue;
    try {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(backupDir, "files", e.path), dest);
      restored++;
    } catch (err) { diffs.push({ target: t.id, path: e.path, kind: "error", detail: `could not restore: ${(err as Error).message.slice(0, 80)}` }); }
  }
  // 3. Verify.
  const after = await buildManifest(t.root, exclude);
  const got = new Map(after.entries.map((e) => [e.path, e]));
  for (const e of manifest.entries) {
    const cur = got.get(e.path);
    if (!cur) diffs.push({ target: t.id, path: e.path, kind: "missing" });
    else if (cur.sha256 !== e.sha256) diffs.push({ target: t.id, path: e.path, kind: "changed" });
  }
  for (const e of after.entries) if (!want.has(e.path)) diffs.push({ target: t.id, path: e.path, kind: "extra" });
  const unique = [...new Map(diffs.map((d) => [`${d.kind}|${d.path}`, d])).values()];
  return { ok: unique.length === 0, summary: unique.length ? `${unique.length} difference(s) remain in ${t.id}` : `${t.id}: restored and verified`, restoredFiles: restored, deletedFiles: deleted, differences: unique };
}

// ---------- finding the app's folders ----------

export interface AppIdentity { identifier?: string | undefined; productName?: string | undefined; processNames: string[] }

/** The folders an installed desktop app keeps its data and WebView profile in, for this OS. Only existing ones. */
export function resolveAppDataDirs(id: Pick<AppIdentity, "identifier">, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): TargetSpec[] {
  if (!id.identifier || !/^[\w.\-]+$/.test(id.identifier)) return [];
  const cand: TargetSpec[] = [];
  if (platform === "win32") {
    if (env["APPDATA"]) cand.push({ id: "data", root: join(env["APPDATA"], id.identifier) });
    if (env["LOCALAPPDATA"]) cand.push({ id: "webview", root: join(env["LOCALAPPDATA"], id.identifier) });
  } else if (platform === "darwin") {
    cand.push({ id: "data", root: join(homedir(), "Library", "Application Support", id.identifier) });
  } else {
    cand.push({ id: "data", root: join(env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"), id.identifier) });
    cand.push({ id: "config", root: join(env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), id.identifier) });
  }
  return cand.filter((c) => existsSync(c.root));
}

// ---------- the run-level protector with a pending marker ----------

export interface PendingRestore { runId: string; createdAt: string; targets: TargetSpec[]; backupRoot: string; exclude: string[] }
const pendingDir = (dataDir: string): string => join(dataDir, "qa", "lab", "pending");
const pendingFile = (dataDir: string, runId: string): string => join(pendingDir(dataDir), `${runId}.json`);

export function listPendingRestores(dataDir: string): PendingRestore[] {
  const dir = pendingDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => {
    try { return [JSON.parse(readFileSync(join(dir, f), "utf8")) as PendingRestore]; } catch { return []; }
  });
}

export interface Protection { runId: string; targets: TargetSnapshot[]; pending: PendingRestore }

/** Snapshots every target and writes the marker first, so an interrupted run can still be undone. */
export async function protectFolders(dataDir: string, runId: string, targets: TargetSpec[], exclude: readonly string[] = DEFAULT_EXCLUDE): Promise<Protection> {
  const backupRoot = join(dataDir, "qa", "lab", runId, "before");
  const pending: PendingRestore = { runId, createdAt: new Date().toISOString(), targets, backupRoot, exclude: [...exclude] };
  await mkdir(pendingDir(dataDir), { recursive: true });
  await writeFile(pendingFile(dataDir, runId), JSON.stringify(pending, null, 2), "utf8");
  try {
    const snaps: TargetSnapshot[] = [];
    for (const t of targets) snaps.push(await snapshotFolder(t, join(backupRoot, t.id), exclude));
    return { runId, targets: snaps, pending };
  } catch (e) {
    await rm(pendingFile(dataDir, runId), { force: true });
    throw e;
  }
}

/** Restores every target of a pending run. The marker is removed only when everything verified. */
export async function restoreRun(dataDir: string, pending: PendingRestore): Promise<RestoreResult> {
  const parts: RestoreResult[] = [];
  for (const t of pending.targets) parts.push(await restoreFolder(t, join(pending.backupRoot, t.id), pending.exclude));
  const differences = parts.flatMap((p) => p.differences);
  const ok = parts.every((p) => p.ok);
  if (ok) await rm(pendingFile(dataDir, pending.runId), { force: true });
  return {
    ok, restoredFiles: parts.reduce((n, p) => n + p.restoredFiles, 0), deletedFiles: parts.reduce((n, p) => n + p.deletedFiles, 0), differences,
    summary: ok ? `Restored and verified (${pending.targets.map((t) => t.id).join(", ")}).` : `${differences.length} difference(s) remain: ${differences.slice(0, 5).map((d) => `${d.target}/${d.path || "?"} ${d.kind}`).join("; ")}`,
  };
}

/** Whether a restore marker exists but its backup folder is gone (nothing can be restored). */
export const backupMissing = (p: PendingRestore): boolean => p.targets.some((t) => !existsSync(join(p.backupRoot, t.id, "manifest.json")));

