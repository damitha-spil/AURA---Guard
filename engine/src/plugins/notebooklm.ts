// SPIL REO — Google NotebookLM Connector & Source Pack Exporter.
// Exports secret-masked Markdown Source Packs from Repo Knowledge Library snapshots
// ready to drop into Google NotebookLM, or syncs directly to a configured NotebookLM Enterprise / MCP HTTP bridge.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKeyStore } from "../brain/keystore.ts";
import type { KeySlot, SecretBackend } from "../brain/keystore.ts";
import { compareRepoBranches, getRepoLibrarySnapshot } from "../library/repo-library.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { maskDeep } from "../qa/safe-out.ts";
import type { GuardConfig } from "../types.ts";
import { listPlugins } from "./store.ts";

/** Encrypted key slot for Google NotebookLM Enterprise / Bridge API token. */
export const NOTEBOOKLM_KEY_SLOT: KeySlot = { name: "notebooklm", env: "NOTEBOOKLM_API_KEY" };
export const NOTEBOOKLM_TIMEOUT_MS = 15_000;

export interface NotebookLmOptions {
  env?: NodeJS.ProcessEnv;
  secrets?: SecretBackend;
  fetchFn?: typeof fetch;
}

export interface NotebookLmSourceFile {
  name: string;
  title: string;
  bytes: number;
  content: string;
}

export interface NotebookLmExportPack {
  snapshotId: string;
  repoId: string;
  branch: string;
  exportDir: string;
  files: NotebookLmSourceFile[];
}

export function notebookLmKeyStore(dataDir: string, opts: NotebookLmOptions = {}) {
  return createKeyStore({
    dataDir,
    slot: NOTEBOOKLM_KEY_SLOT,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.secrets ? { backend: opts.secrets } : {}),
  });
}

export function validateNotebookLmEndpoint(raw: string): string {
  const text = raw.trim();
  if (!text) return "";
  if (/[\s\x00-\x1f]/.test(text)) throw new Error("NotebookLM endpoint URL cannot contain spaces or control characters.");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new Error("NotebookLM endpoint must be a valid http:// or https:// URL.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("NotebookLM endpoint must use http:// or https://.");
  }
  if (u.username || u.password) {
    throw new Error("Do not embed credentials inside the NotebookLM endpoint URL.");
  }
  return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, ""));
}

export async function getNotebookLmStatus(dataDir: string, opts: NotebookLmOptions = {}): Promise<{
  enabled: boolean;
  endpoint: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
}> {
  const plugin = listPlugins(dataDir).find((p) => p.id === "notebooklm");
  const keys = notebookLmKeyStore(dataDir, opts);
  const [st, storage] = await Promise.all([
    keys.status().catch(() => ({ source: null })),
    keys.storage().catch(() => null),
  ]);
  let endpoint = plugin?.endpoint?.trim() || "";
  if (endpoint) {
    try {
      endpoint = validateNotebookLmEndpoint(endpoint);
    } catch {
      /* retain draft */
    }
  }
  return {
    enabled: Boolean(plugin?.enabled),
    endpoint,
    keySource: st.source,
    canStore: Boolean(storage),
  };
}

/** Compile a secret-masked 4-file NotebookLM Source Pack from any scanned Repo Library branch. */
export function buildNotebookLmSourcePack(
  cfg: GuardConfig,
  opts: { snapshotId: string; compareBranch?: string },
): NotebookLmExportPack {
  const snap = getRepoLibrarySnapshot(cfg.dataDir, opts.snapshotId);
  if (!snap) throw new Error(`Repo Library snapshot "${opts.snapshotId}" not found.`);

  const slugBranch = snap.branch.replace(/[^a-z0-9._-]+/gi, "-");
  const exportDir = join(cfg.dataDir, "notebooklm-exports", `${snap.repoId}-${slugBranch}`);
  mkdirSync(exportDir, { recursive: true });

  const sanitize = (raw: string): string => {
    const m = maskOutgoing(raw);
    return m.ok ? m.text : raw.replace(/[A-Za-z0-9_-]{24,}/g, "[REDACTED]");
  };

  const docMd = [
    `# ${snap.repoId} (${snap.branch}) — Architecture & Documentation`,
    `Commit: ${snap.commitSha}`,
    "",
    snap.guides.find((g) => g.id === "architecture")?.markdown ?? "",
    "",
    "## Excerpts from Markdown Docs",
    ...snap.docs.slice(0, 20).map((d) => `\n### ${d.path}\n\n${d.excerpt}`),
  ].join("\n");

  const featMd = snap.guides.find((g) => g.id === "features")?.markdown ?? "# Features & Routes\n";
  const symMd = [
    snap.guides.find((g) => g.id === "symbols")?.markdown ?? "# Symbols\n",
    "",
    "## File Catalog (Top 150)",
    ...snap.files.slice(0, 150).map((f) => `- \`${f.path}\` (${f.category}, ${f.lines} lines): ${f.summary}`),
  ].join("\n");

  let deltaBlock = "";
  if (opts.compareBranch?.trim() && opts.compareBranch !== snap.branch) {
    const delta = compareRepoBranches(cfg, {
      repoId: snap.repoId,
      fromBranch: opts.compareBranch.trim(),
      toBranch: snap.branch,
    });
    deltaBlock = [
      `\n## Branch Delta (${delta.fromBranch} -> ${delta.toBranch})`,
      delta.summary,
      ...(delta.addedFiles.length ? [`\n### Added Files\n${delta.addedFiles.map((f) => `- ${f}`).join("\n")}`] : []),
      ...(delta.modifiedFiles.length ? [`\n### Modified Files\n${delta.modifiedFiles.map((f) => `- ${f}`).join("\n")}`] : []),
      ...(delta.deletedFiles.length ? [`\n### Deleted Files\n${delta.deletedFiles.map((f) => `- ${f}`).join("\n")}`] : []),
    ].join("\n");
  }

  const changelogMd = [
    snap.guides.find((g) => g.id === "commits")?.markdown ?? "# Branch Changelog\n",
    deltaBlock,
  ].join("\n");

  const rawFiles: Array<{ name: string; title: string; content: string }> = [
    { name: "01-architecture-and-docs.md", title: `${snap.repoId}@${snap.branch} — Architecture & Docs`, content: sanitize(docMd) },
    { name: "02-features-and-routes.md", title: `${snap.repoId}@${snap.branch} — Features & Routes`, content: sanitize(featMd) },
    { name: "03-symbols-and-methods.md", title: `${snap.repoId}@${snap.branch} — Symbols & Methods`, content: sanitize(symMd) },
    { name: "04-commits-and-branch-delta.md", title: `${snap.repoId}@${snap.branch} — History & Changes`, content: sanitize(changelogMd) },
  ];

  const files: NotebookLmSourceFile[] = rawFiles.map((f) => {
    writeFileSync(join(exportDir, f.name), f.content, "utf8");
    return {
      name: f.name,
      title: f.title,
      bytes: Buffer.byteLength(f.content, "utf8"),
      content: f.content,
    };
  });

  return maskDeep({
    snapshotId: snap.id,
    repoId: snap.repoId,
    branch: snap.branch,
    exportDir,
    files,
  });
}

/** Sync a Repo Knowledge Library snapshot's masked sources to a configured NotebookLM Enterprise / MCP Bridge endpoint. */
export async function syncSnapshotToNotebookLm(
  cfg: GuardConfig,
  input: { snapshotId: string; title?: string; compareBranch?: string },
  opts: NotebookLmOptions = {},
): Promise<{ ok: boolean; notebookTitle: string; pushedFiles: number; exportDir: string; remoteResponse?: unknown }> {
  const pack = buildNotebookLmSourcePack(cfg, {
    snapshotId: input.snapshotId,
    ...(input.compareBranch ? { compareBranch: input.compareBranch } : {}),
  });

  const plugin = listPlugins(cfg.dataDir).find((p) => p.id === "notebooklm");
  const endpoint = validateNotebookLmEndpoint(plugin?.endpoint || "");
  if (!plugin?.enabled || !endpoint) {
    throw new Error("NotebookLM remote endpoint is not enabled/configured in Plugins -> NotebookLM. Clean Markdown source pack was exported locally.");
  }
  const resolved = await notebookLmKeyStore(cfg.dataDir, opts).resolve().catch(() => null);
  const key = resolved?.key ?? null;
  if (!key) {
    throw new Error("No NOTEBOOKLM_API_KEY configured in Plugins -> NotebookLM.");
  }

  const notebookTitle = input.title?.trim() || `${pack.repoId} (${pack.branch}) Knowledge Library`;
  const payload = maskOutgoing(
    JSON.stringify({
      title: notebookTitle,
      sources: pack.files.map((f) => ({ name: f.name, title: f.title, content: f.content })),
    }),
  );
  if (!payload.ok) {
    throw new Error(`Blocked NotebookLM sync: secret detected (${payload.blocked.map((b) => b.kind).join(", ")}).`);
  }

  const fetchFn = opts.fetchFn ?? fetch;
  const res = await fetchFn(`${endpoint}/notebooks/sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${key}`,
      "X-API-Key": key,
    },
    body: payload.text,
    signal: AbortSignal.timeout(NOTEBOOKLM_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`NotebookLM bridge returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-json text ok */
  }
  return maskDeep({
    ok: true,
    notebookTitle,
    pushedFiles: pack.files.length,
    exportDir: pack.exportDir,
    remoteResponse: parsed,
  });
}
