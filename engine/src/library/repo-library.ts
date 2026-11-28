// SPIL REO — Repo Knowledge Library & Branch-Aware Codebase Scanner.
// Reads ANY git branch read-only via git objects (never switches checkout or mutates cfg.repos),
// extracts architecture docs, modules, functions/classes/methods, features/routes, and commits,
// computes branch-to-branch deltas, and answers grounded NotebookLM-style Q&A queries.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { CompleteFn } from "../brain/client.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { maskDeep } from "../qa/safe-out.ts";
import { gitTry } from "../review/git.ts";
import type { GuardConfig } from "../types.ts";

/** Hard caps to keep scanning safe and fast on large enterprise repos. */
export const MAX_LIBRARY_FILES = 1500;
export const MAX_CONTENT_INSPECT_FILES = 500;
export const MAX_FILE_READ_BYTES = 128 * 1024;
export const MAX_LIBRARY_DOCS = 80;
export const MAX_LIBRARY_SYMBOLS = 2000;
export const MAX_LIBRARY_COMMITS = 40;

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".rs", ".py", ".cs", ".go", ".java", ".sql"]);
const DOC_EXTS = new Set([".md", ".mdx", ".txt"]);
const SKIP_PREFIXES = ["node_modules/", ".git/", "dist/", "build/", "target/", ".next/", "coverage/", ".artifacts/"];

export type LibraryFileCategory = "ui" | "api" | "service" | "config" | "docs" | "test" | "other";

export interface LibrarySymbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "component" | "method" | "route";
  file: string;
  line: number;
  exported: boolean;
  signature: string;
}

export interface LibraryDoc {
  path: string;
  title: string;
  headings: string[];
  wordCount: number;
  excerpt: string;
}

export interface LibraryFileEntry {
  path: string;
  ext: string;
  bytes: number;
  lines: number;
  category: LibraryFileCategory;
  imports: string[];
  symbolCount: number;
  summary: string;
}

export interface LibraryFeatureSlice {
  name: string;
  area: string;
  fileCount: number;
  symbolCount: number;
  routes: string[];
  keyFiles: string[];
}

export interface LibraryCommit {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
}

export interface LibraryNotebookGuide {
  id: string;
  title: string;
  markdown: string;
}

export interface RepoBranchSnapshotSummary {
  id: string;
  repoId: string;
  branch: string;
  commitSha: string;
  scannedAt: string;
  fileCount: number;
  docCount: number;
  symbolCount: number;
  featureCount: number;
  commitCount: number;
}

export interface RepoBranchSnapshot extends RepoBranchSnapshotSummary {
  totalBytes: number;
  languages: Record<string, number>;
  docs: LibraryDoc[];
  files: LibraryFileEntry[];
  symbols: LibrarySymbol[];
  features: LibraryFeatureSlice[];
  commits: LibraryCommit[];
  guides: LibraryNotebookGuide[];
}

export interface BranchDeltaReport {
  repoId: string;
  fromBranch: string;
  toBranch: string;
  fromSha: string;
  toSha: string;
  addedFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  addedSymbols: LibrarySymbol[];
  removedSymbols: LibrarySymbol[];
  changedDocs: string[];
  summary: string;
}

export interface ScanProgressEvent {
  type: "progress" | "done" | "error";
  phase?: "listing" | "extracting" | "docs" | "commits" | "saving" | "done";
  pct?: number;
  detail: string;
  snapshot?: RepoBranchSnapshot;
}

function libraryDir(dataDir: string): string {
  const dir = join(dataDir, "repo-library");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function safeSnapshotId(repoId: string, branch: string): string {
  const slugRepo = repoId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32);
  const slugBranch = branch.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "head";
  const hash = createHash("sha256").update(`${repoId}|${branch}`).digest("hex").slice(0, 6);
  return `${slugRepo}__${slugBranch}-${hash}`;
}

function snapshotFile(dataDir: string, id: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{1,120}$/i.test(id)) {
    throw new Error(`Invalid snapshot ID: ${id}`);
  }
  const base = resolve(libraryDir(dataDir));
  const full = resolve(join(base, `${id}.json`));
  if (!full.startsWith(base + sep)) throw new Error("Invalid snapshot path.");
  return full;
}

function indexFile(dataDir: string): string {
  return join(libraryDir(dataDir), "index.json");
}

function summarize(s: RepoBranchSnapshot): RepoBranchSnapshotSummary {
  return {
    id: s.id,
    repoId: s.repoId,
    branch: s.branch,
    commitSha: s.commitSha,
    scannedAt: s.scannedAt,
    fileCount: s.fileCount,
    docCount: s.docCount,
    symbolCount: s.symbolCount,
    featureCount: s.featureCount,
    commitCount: s.commitCount,
  };
}

export function listRepoLibrarySnapshots(dataDir: string): RepoBranchSnapshotSummary[] {
  const file = indexFile(dataDir);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as RepoBranchSnapshotSummary[]) : [];
  } catch {
    return [];
  }
}

export function getRepoLibrarySnapshot(dataDir: string, id: string): RepoBranchSnapshot | null {
  try {
    const file = snapshotFile(dataDir, id);
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, "utf8")) as RepoBranchSnapshot;
  } catch {
    return null;
  }
}

export function deleteRepoLibrarySnapshot(dataDir: string, id: string): boolean {
  try {
    const file = snapshotFile(dataDir, id);
    if (existsSync(file)) rmSync(file, { force: true });
    const list = listRepoLibrarySnapshots(dataDir).filter((x) => x.id !== id);
    writeFileSync(indexFile(dataDir), JSON.stringify(list, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}

function saveSnapshot(dataDir: string, snap: RepoBranchSnapshot): void {
  const masked = maskDeep(snap);
  writeFileSync(snapshotFile(dataDir, masked.id), JSON.stringify(masked, null, 2), "utf8");
  const prev = listRepoLibrarySnapshots(dataDir).filter((s) => s.id !== masked.id);
  const next = [summarize(masked), ...prev].slice(0, 60);
  writeFileSync(indexFile(dataDir), JSON.stringify(next, null, 2), "utf8");
}

function categorizePath(rel: string): LibraryFileCategory {
  const lower = rel.toLowerCase();
  if (/\.(?:test|spec)\.|(?:^|\/)(?:test|tests|__tests__)\//.test(lower)) return "test";
  if (lower.endsWith(".md") || lower.endsWith(".mdx") || lower.includes("/docs/")) return "docs";
  if (/(?:^|\/)(?:web|ui|views|components|pages|frontend)\//.test(lower) || lower.endsWith(".tsx") || lower.endsWith(".jsx")) return "ui";
  if (/(?:^|\/)(?:routes?|controllers?|api|mcp|endpoints?)\//.test(lower) || lower.includes("openapi") || lower.includes("swagger")) return "api";
  if (/(?:package|tsconfig|vite\.config|cargo|pom|dockerfile|\.json|\.ya?ml|\.toml)$/i.test(lower)) return "config";
  if (/(?:^|\/)(?:src|engine|crates|services?|domain|lib)\//.test(lower)) return "service";
  return "other";
}

function readGitBlob(repoPath: string, ref: string, relPath: string): string {
  const raw = gitTry(repoPath, ["show", `${ref}:${relPath}`]);
  if (raw !== null) return raw.slice(0, MAX_FILE_READ_BYTES);
  const disk = resolve(join(repoPath, relPath));
  if (disk.startsWith(resolve(repoPath) + sep) && existsSync(disk)) {
    try {
      return readFileSync(disk, "utf8").slice(0, MAX_FILE_READ_BYTES);
    } catch {
      return "";
    }
  }
  return "";
}

function extractSymbolsFromSource(rel: string, text: string): { imports: string[]; symbols: LibrarySymbol[]; routes: string[] } {
  const imports: string[] = [];
  const symbols: LibrarySymbol[] = [];
  const routes: string[] = [];

  for (const m of text.matchAll(/(?:import|from)\s+["']([^"']+)["']|use\s+([a-zA-Z0-9_:]+);/g)) {
    const spec = (m[1] || m[2] || "").trim();
    if (spec && imports.length < 25) imports.push(spec);
  }

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length && symbols.length < 40; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    // Functions / exported const arrow funcs / Python def / Rust fn / C# methods
    let m: RegExpExecArray | null = null;
    if ((m = /^(export\s+)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)/.exec(trimmed))) {
      symbols.push({
        name: m[2]!,
        kind: /^[A-Z]/.test(m[2]!) && rel.endsWith(".tsx") ? "component" : "function",
        file: rel,
        line: i + 1,
        exported: Boolean(m[1]),
        signature: `function ${m[2]}(${(m[3] ?? "").slice(0, 60)})`,
      });
    } else if ((m = /^(export\s+)?(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/.exec(trimmed))) {
      symbols.push({
        name: m[2]!,
        kind: /^[A-Z]/.test(m[2]!) && rel.endsWith(".tsx") ? "component" : "function",
        file: rel,
        line: i + 1,
        exported: Boolean(m[1]),
        signature: `${m[2]}(${(m[3] ?? "").slice(0, 60)}) => ...`,
      });
    } else if ((m = /^(export\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
      symbols.push({ name: m[2]!, kind: "class", file: rel, line: i + 1, exported: Boolean(m[1]), signature: `class ${m[2]}` });
    } else if ((m = /^(export\s+)?interface\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed))) {
      symbols.push({ name: m[2]!, kind: "interface", file: rel, line: i + 1, exported: Boolean(m[1]), signature: `interface ${m[2]}` });
    } else if ((m = /^(export\s+)?type\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed))) {
      symbols.push({ name: m[2]!, kind: "type", file: rel, line: i + 1, exported: Boolean(m[1]), signature: `type ${m[2]}` });
    } else if ((m = /^(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)/.exec(trimmed))) {
      symbols.push({
        name: m[1]!,
        kind: "function",
        file: rel,
        line: i + 1,
        exported: trimmed.startsWith("pub "),
        signature: `fn ${m[1]}(${(m[2] ?? "").slice(0, 60)})`,
      });
    } else if ((m = /^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)/.exec(trimmed))) {
      symbols.push({
        name: m[1]!,
        kind: "function",
        file: rel,
        line: i + 1,
        exported: !m[1]!.startsWith("_"),
        signature: `def ${m[1]}(${(m[2] ?? "").slice(0, 60)})`,
      });
    }

    // Route & API endpoint detection
    for (const rm of line.matchAll(/["'`](\/api\/[a-zA-Z0-9_/:.-]+)["'`]/g)) {
      const rPath = rm[1]!;
      if (!routes.includes(rPath) && routes.length < 20) {
        routes.push(rPath);
        symbols.push({ name: rPath, kind: "route", file: rel, line: i + 1, exported: true, signature: `endpoint ${rPath}` });
      }
    }
  }

  return { imports, symbols, routes };
}

function buildGuides(snap: Omit<RepoBranchSnapshot, "guides">): LibraryNotebookGuide[] {
  const topAreas = Object.entries(
    snap.features.reduce<Record<string, number>>((acc, f) => {
      acc[f.area] = (acc[f.area] ?? 0) + f.fileCount;
      return acc;
    }, {}),
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);

  const archMd = [
    `# Architecture & Repository Guide — ${snap.repoId} (${snap.branch})`,
    "",
    `- **Commit:** \`${snap.commitSha.slice(0, 12) || "HEAD"}\` · **Scanned:** ${snap.scannedAt}`,
    `- **Scale:** ${snap.fileCount} files · ${snap.docCount} docs · ${snap.symbolCount} symbols · ${snap.featureCount} feature modules`,
    "",
    "## Top Architectural Areas",
    ...topAreas.map(([area, count]) => `- **\`${area}\`** (${count} files)`),
    "",
    "## Key Documentation Files",
    ...snap.docs.slice(0, 15).map((d) => `- **\`${d.path}\`** — ${d.title} (${d.wordCount} words)`),
  ].join("\n");

  const featureMd = [
    `# Features & Routes Inventory — ${snap.repoId} (${snap.branch})`,
    "",
    ...snap.features.slice(0, 30).map((f) =>
      `### ${f.name} (\`${f.area}\`)\n- Files: ${f.fileCount} · Symbols: ${f.symbolCount}${f.routes.length ? `\n- Routes: ${f.routes.join(", ")}` : ""}\n- Key files: ${f.keyFiles.join(", ")}`,
    ),
  ].join("\n");

  const symbolMd = [
    `# Exported Symbols, Functions & Classes — ${snap.repoId} (${snap.branch})`,
    "",
    ...snap.symbols
      .filter((s) => s.exported)
      .slice(0, 120)
      .map((s) => `- **${s.kind}** \`${s.signature}\` — \`${s.file}:${s.line}\``),
  ].join("\n");

  const commitMd = [
    `# Recent Branch History — ${snap.repoId} (${snap.branch})`,
    "",
    ...snap.commits.map((c) => `- \`${c.shortSha}\` (${c.date.slice(0, 10)}) **${c.subject}** — ${c.author}`),
  ].join("\n");

  return [
    { id: "architecture", title: "Architecture & Docs Briefing", markdown: archMd },
    { id: "features", title: "Features & API Endpoints", markdown: featureMd },
    { id: "symbols", title: "Functions, Classes & Methods Index", markdown: symbolMd },
    { id: "commits", title: "Branch Commit Timeline", markdown: commitMd },
  ];
}

/**
 * Deep read-only scan of ANY branch in a configured repo into REO's Repo Knowledge Library.
 */
export function scanRepoBranchToLibrary(
  cfg: GuardConfig,
  opts: { repoId: string; branch?: string },
  onProgress?: (ev: ScanProgressEvent) => void,
): RepoBranchSnapshot {
  const repo = cfg.repos.find((r) => r.id === opts.repoId);
  if (!repo || !existsSync(repo.path)) {
    throw new Error(`Repository "${opts.repoId}" not found or folder missing.`);
  }
  const currentBranch = gitTry(repo.path, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim() || "HEAD";
  const branch = opts.branch?.trim() && opts.branch !== "WORKTREE" ? opts.branch.trim() : currentBranch;
  const commitSha = gitTry(repo.path, ["rev-parse", "--verify", branch])?.trim() || "";
  if (!commitSha) {
    throw new Error(`Branch or ref "${branch}" does not exist in ${repo.id}.`);
  }

  onProgress?.({ type: "progress", phase: "listing", pct: 10, detail: `Listing git tree for ${repo.id}@${branch}...` });
  const rawTree = gitTry(repo.path, ["ls-tree", "-r", "--full-tree", "-l", branch]) ?? "";
  const treeEntries: Array<{ path: string; bytes: number }> = [];
  for (const line of rawTree.split(/\r?\n/)) {
    const m = /^\d+\s+blob\s+[0-9a-f]+\s+(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    const rel = m[2]!.replace(/\\/g, "/");
    if (SKIP_PREFIXES.some((p) => rel.startsWith(p) || rel.includes(`/${p}`))) continue;
    treeEntries.push({ path: rel, bytes: m[1] === "-" ? 0 : Number(m[1]) });
    if (treeEntries.length >= MAX_LIBRARY_FILES) break;
  }

  const languages: Record<string, number> = {};
  const docs: LibraryDoc[] = [];
  const files: LibraryFileEntry[] = [];
  const allSymbols: LibrarySymbol[] = [];
  const areaBuckets = new Map<string, { files: string[]; symbols: number; routes: Set<string> }>();
  let totalBytes = 0;

  const inspectLimit = Math.min(treeEntries.length, MAX_CONTENT_INSPECT_FILES);
  onProgress?.({ type: "progress", phase: "extracting", pct: 30, detail: `Inspecting ${inspectLimit} of ${treeEntries.length} files & symbols...` });

  for (let idx = 0; idx < treeEntries.length; idx++) {
    const ent = treeEntries[idx]!;
    totalBytes += ent.bytes;
    const dot = ent.path.lastIndexOf(".");
    const ext = dot >= 0 ? ent.path.slice(dot).toLowerCase() : "";
    languages[ext || "(none)"] = (languages[ext || "(none)"] ?? 0) + 1;
    const category = categorizePath(ent.path);

    let lineCount = 0;
    let imports: string[] = [];
    let fileSymCount = 0;
    let summary = `${category} file (${ent.bytes} bytes)`;

    const shouldReadContent =
      (idx < inspectLimit || DOC_EXTS.has(ext)) &&
      (CODE_EXTS.has(ext) || DOC_EXTS.has(ext) || ent.path.endsWith("package.json")) &&
      ent.bytes <= MAX_FILE_READ_BYTES;

    if (shouldReadContent) {
      const text = readGitBlob(repo.path, branch, ent.path);
      lineCount = text ? text.split(/\r?\n/).length : 0;

      if (DOC_EXTS.has(ext) && docs.length < MAX_LIBRARY_DOCS && text.trim()) {
        const headings = [...text.matchAll(/^#{1,3}\s+(.+)$/gm)].map((h) => h[1]!.trim()).slice(0, 15);
        const title = headings[0] || ent.path.split("/").pop() || ent.path;
        const words = text.trim().split(/\s+/).length;
        docs.push({
          path: ent.path,
          title,
          headings,
          wordCount: words,
          excerpt: text.slice(0, 1200),
        });
        summary = `${title} (${words} words)`;
      } else if (CODE_EXTS.has(ext) && text) {
        const extRes = extractSymbolsFromSource(ent.path, text);
        imports = extRes.imports;
        fileSymCount = extRes.symbols.length;
        for (const s of extRes.symbols) {
          if (allSymbols.length < MAX_LIBRARY_SYMBOLS) allSymbols.push(s);
        }
        const topSyms = extRes.symbols.slice(0, 4).map((s) => s.name).join(", ");
        summary = topSyms ? `Defines ${topSyms}` : `${lineCount} lines`;

        const parts = ent.path.split("/");
        const area = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0] || "root";
        const bucket = areaBuckets.get(area) ?? { files: [], symbols: 0, routes: new Set<string>() };
        if (bucket.files.length < 10) bucket.files.push(ent.path);
        bucket.symbols += fileSymCount;
        for (const rt of extRes.routes) bucket.routes.add(rt);
        areaBuckets.set(area, bucket);
      }
    }

    files.push({
      path: ent.path,
      ext,
      bytes: ent.bytes,
      lines: lineCount,
      category,
      imports,
      symbolCount: fileSymCount,
      summary,
    });
  }

  onProgress?.({ type: "progress", phase: "docs", pct: 70, detail: `Extracted ${docs.length} docs and ${allSymbols.length} code symbols.` });

  const features: LibraryFeatureSlice[] = [...areaBuckets.entries()]
    .map(([area, info]) => ({
      name: area.split("/").pop() || area,
      area,
      fileCount: files.filter((f) => f.path.startsWith(area === "root" ? "" : `${area}/`)).length || info.files.length,
      symbolCount: info.symbols,
      routes: [...info.routes],
      keyFiles: info.files.slice(0, 6),
    }))
    .sort((a, b) => b.symbolCount - a.symbolCount || b.fileCount - a.fileCount)
    .slice(0, 60);

  onProgress?.({ type: "progress", phase: "commits", pct: 85, detail: `Reading branch commit history on ${branch}...` });
  const rawLog = gitTry(repo.path, ["log", `-n`, String(MAX_LIBRARY_COMMITS), "--format=%H\x00%h\x00%an\x00%aI\x00%s", branch]) ?? "";
  const commits: LibraryCommit[] = rawLog
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha = "", shortSha = "", author = "", date = "", subject = ""] = line.split("\x00");
      return { sha, shortSha, author, date, subject };
    });

  const baseSnap: Omit<RepoBranchSnapshot, "guides"> = {
    id: safeSnapshotId(repo.id, branch),
    repoId: repo.id,
    branch,
    commitSha,
    scannedAt: new Date().toISOString(),
    fileCount: files.length,
    docCount: docs.length,
    symbolCount: allSymbols.length,
    featureCount: features.length,
    commitCount: commits.length,
    totalBytes,
    languages,
    docs,
    files,
    symbols: allSymbols,
    features,
    commits,
  };

  const full: RepoBranchSnapshot = maskDeep({
    ...baseSnap,
    guides: buildGuides(baseSnap),
  });

  onProgress?.({ type: "progress", phase: "saving", pct: 95, detail: "Saving Repo Knowledge Library snapshot..." });
  saveSnapshot(cfg.dataDir, full);
  onProgress?.({ type: "done", phase: "done", pct: 100, detail: `Indexed ${full.fileCount} files & ${full.symbolCount} symbols`, snapshot: full });
  return full;
}

/** Compare two branches (using saved snapshots when available + live read-only git diff). */
export function compareRepoBranches(
  cfg: GuardConfig,
  opts: { repoId: string; fromBranch: string; toBranch: string },
): BranchDeltaReport {
  const repo = cfg.repos.find((r) => r.id === opts.repoId);
  const all = listRepoLibrarySnapshots(cfg.dataDir).filter((s) => s.repoId === opts.repoId);
  const fromSummary = all.find((s) => s.branch === opts.fromBranch);
  const toSummary = all.find((s) => s.branch === opts.toBranch);
  const fromSnap = fromSummary ? getRepoLibrarySnapshot(cfg.dataDir, fromSummary.id) : null;
  const toSnap = toSummary ? getRepoLibrarySnapshot(cfg.dataDir, toSummary.id) : null;

  const addedFiles: string[] = [];
  const modifiedFiles: string[] = [];
  const deletedFiles: string[] = [];
  let fromSha = fromSnap?.commitSha ?? "";
  let toSha = toSnap?.commitSha ?? "";

  if (repo && existsSync(repo.path)) {
    fromSha = fromSha || (gitTry(repo.path, ["rev-parse", "--verify", opts.fromBranch])?.trim() ?? "");
    toSha = toSha || (gitTry(repo.path, ["rev-parse", "--verify", opts.toBranch])?.trim() ?? "");
    const rawDiff = gitTry(repo.path, ["diff", "--name-status", `${opts.fromBranch}..${opts.toBranch}`]) ?? "";
    for (const line of rawDiff.split(/\r?\n/)) {
      const m = /^([AMDCR])\d*\t(.+?)(?:\t(.+))?$/.exec(line);
      if (!m) continue;
      const status = m[1]!;
      const p = (m[3] || m[2]!).replace(/\\/g, "/");
      if (status === "A") addedFiles.push(p);
      else if (status === "D") deletedFiles.push(p);
      else modifiedFiles.push(p);
    }
  } else if (fromSnap && toSnap) {
    const fromSet = new Set(fromSnap.files.map((f) => f.path));
    const toSet = new Set(toSnap.files.map((f) => f.path));
    for (const f of toSnap.files) {
      if (!fromSet.has(f.path)) addedFiles.push(f.path);
      else {
        const old = fromSnap.files.find((x) => x.path === f.path);
        if (old && (old.bytes !== f.bytes || old.symbolCount !== f.symbolCount)) modifiedFiles.push(f.path);
      }
    }
    for (const p of fromSet) {
      if (!toSet.has(p)) deletedFiles.push(p);
    }
  }

  let addedSymbols: LibrarySymbol[] = [];
  let removedSymbols: LibrarySymbol[] = [];
  if (fromSnap && toSnap) {
    const keyOf = (s: LibrarySymbol) => `${s.file}::${s.kind}::${s.name}`;
    const oldKeys = new Set(fromSnap.symbols.map(keyOf));
    const newKeys = new Set(toSnap.symbols.map(keyOf));
    addedSymbols = toSnap.symbols.filter((s) => !oldKeys.has(keyOf(s))).slice(0, 80);
    removedSymbols = fromSnap.symbols.filter((s) => !newKeys.has(keyOf(s))).slice(0, 80);
  }

  const changedDocs = [...addedFiles, ...modifiedFiles].filter((p) => p.toLowerCase().endsWith(".md"));
  const summary =
    `${opts.fromBranch} -> ${opts.toBranch}: +${addedFiles.length} added, ~${modifiedFiles.length} modified, -${deletedFiles.length} deleted` +
    (fromSnap && toSnap ? ` · symbols +${addedSymbols.length}/-${removedSymbols.length}` : "");

  return maskDeep({
    repoId: opts.repoId,
    fromBranch: opts.fromBranch,
    toBranch: opts.toBranch,
    fromSha,
    toSha,
    addedFiles: addedFiles.slice(0, 120),
    modifiedFiles: modifiedFiles.slice(0, 120),
    deletedFiles: deletedFiles.slice(0, 120),
    addedSymbols,
    removedSymbols,
    changedDocs,
    summary,
  });
}

/** Grounded NotebookLM-style Q&A over a scanned RepoBranchSnapshot (offline search + optional LLM synthesis). */
export async function askRepoLibrary(
  cfg: GuardConfig,
  opts: { id: string; question: string; useModel?: boolean; completeFn?: CompleteFn },
): Promise<{
  answer: string;
  mode: "grounded_index" | "ai_synthesized";
  citations: Array<{ kind: "doc" | "symbol" | "file" | "commit"; ref: string; detail: string }>;
}> {
  const snap = getRepoLibrarySnapshot(cfg.dataDir, opts.id);
  if (!snap) throw new Error(`Repo Library snapshot "${opts.id}" not found.`);
  const q = opts.question.trim();
  if (!q) throw new Error("question is required.");

  const terms = [...new Set(q.toLowerCase().split(/[^a-z0-9_/-]+/).filter((w) => w.length >= 2))];
  const citations: Array<{ kind: "doc" | "symbol" | "file" | "commit"; ref: string; detail: string; score: number }> = [];

  for (const d of snap.docs) {
    const hay = `${d.path} ${d.title} ${d.headings.join(" ")} ${d.excerpt}`.toLowerCase();
    const score = terms.reduce((s, t) => s + (hay.includes(t) ? 3 : 0), 0);
    if (score > 0) citations.push({ kind: "doc", ref: d.path, detail: `${d.title}: ${d.excerpt.slice(0, 220).replace(/\s+/g, " ")}`, score });
  }
  for (const sym of snap.symbols) {
    const hay = `${sym.name} ${sym.signature} ${sym.file}`.toLowerCase();
    const score = terms.reduce((s, t) => s + (hay.includes(t) ? (sym.exported ? 4 : 2) : 0), 0);
    if (score > 0) citations.push({ kind: "symbol", ref: `${sym.file}:${sym.line}`, detail: `${sym.kind} ${sym.signature}`, score });
  }
  for (const f of snap.files) {
    const hay = `${f.path} ${f.summary} ${f.imports.join(" ")}`.toLowerCase();
    const score = terms.reduce((s, t) => s + (hay.includes(t) ? 2 : 0), 0);
    if (score > 0) citations.push({ kind: "file", ref: f.path, detail: f.summary, score });
  }
  for (const c of snap.commits) {
    const hay = `${c.subject} ${c.author}`.toLowerCase();
    const score = terms.reduce((s, t) => s + (hay.includes(t) ? 2 : 0), 0);
    if (score > 0) citations.push({ kind: "commit", ref: c.shortSha, detail: `${c.subject} (${c.date.slice(0, 10)})`, score });
  }

  citations.sort((a, b) => b.score - a.score);
  const top = citations.slice(0, 10).map(({ kind, ref, detail }) => ({ kind, ref, detail }));

  if (opts.useModel && opts.completeFn && top.length > 0) {
    const contextBlock = top.map((c, i) => `[${i + 1}] (${c.kind}) ${c.ref}: ${c.detail}`).join("\n");
    const maskedQ = maskOutgoing(`${q}\n\n${contextBlock}`);
    if (!maskedQ.ok) {
      throw new Error("Blocked outgoing query by secret masking gate.");
    }
    const res = await opts.completeFn({
      role: "repo-library",
      system: [
        `You are SPIL REO's Repo Knowledge Notebook for ${snap.repoId}@${snap.branch}. Answer strictly from the provided repository citations and reference file paths/lines accurately.`,
      ],
      user: maskedQ.text,
      maxTokens: 900,
    });
    return maskDeep({ answer: res.text, mode: "ai_synthesized", citations: top });
  }

  const fallback =
    top.length > 0
      ? [
          `Found **${top.length}** relevant references in **${snap.repoId}@${snap.branch}** (\`${snap.commitSha.slice(0, 8)}\`):`,
          "",
          ...top.map((c) => `- **[${c.kind}] \`${c.ref}\`** — ${c.detail}`),
        ].join("\n")
      : `No direct match for "${q}" in **${snap.repoId}@${snap.branch}** (${snap.fileCount} files indexed). Try another symbol, feature, or doc keyword.`;

  return maskDeep({ answer: fallback, mode: "grounded_index", citations: top });
}
