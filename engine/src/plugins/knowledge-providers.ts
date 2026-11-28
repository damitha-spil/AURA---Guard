// SPIL REO — Community Knowledge, RAG & NotebookLM-like Provider Hub.
// Lets engineers link popular community AI notebook, local RAG, wiki, and context-packing tools
// (Google NotebookLM, Open Notebook, AnythingLLM, Dify, RAGFlow, Obsidian Local REST, Outline, Repomix,
// plus custom HTTP/Webhook bridges) to REO's Repo Knowledge Library with encrypted keys & secret masking.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKeyStore, validateApiKey } from "../brain/keystore.ts";
import type { KeySlot, SecretBackend } from "../brain/keystore.ts";
import { compareRepoBranches, getRepoLibrarySnapshot } from "../library/repo-library.ts";
import { maskOutgoing } from "../mask/mask.ts";
import { maskDeep } from "../qa/safe-out.ts";
import type { GuardConfig } from "../types.ts";
import { buildNotebookLmSourcePack } from "./notebooklm.ts";

export const KNOWLEDGE_PROVIDER_TIMEOUT_MS = 15_000;

export type KnowledgeAuthHeader = "bearer" | "x-api-key" | "none";
export type KnowledgeProviderKind = "notebook" | "rag" | "wiki" | "vault" | "bundle" | "custom";

export interface KnowledgeProviderSpec {
  id: string;
  name: string;
  tagline: string;
  kind: KnowledgeProviderKind;
  description: string;
  bestFor: string;
  defaultEndpoint: string;
  docsHint: string;
  authHeader: KnowledgeAuthHeader;
  envVar: string;
  requiresWorkspaceId?: boolean;
  workspaceLabel?: string;
  supportsRemoteSync: boolean;
  builtin: boolean;
}

export interface KnowledgeProviderSavedConfig {
  id: string;
  enabled: boolean;
  endpoint: string;
  workspaceId: string;
  authHeader?: KnowledgeAuthHeader;
  name?: string;
  tagline?: string;
  description?: string;
  updatedAt?: string;
}

export interface KnowledgeProviderStatus extends KnowledgeProviderSpec {
  enabled: boolean;
  endpoint: string;
  workspaceId: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
  configured: boolean;
}

export interface KnowledgeProviderOptions {
  env?: NodeJS.ProcessEnv;
  secrets?: SecretBackend;
  fetchFn?: typeof fetch;
}

export interface RepomixBundleResult {
  snapshotId: string;
  repoId: string;
  branch: string;
  filename: string;
  format: "repomix-markdown";
  estimatedTokens: number;
  bytes: number;
  content: string;
}

export const COMMUNITY_KNOWLEDGE_PROVIDERS: readonly KnowledgeProviderSpec[] = [
  {
    id: "notebooklm",
    name: "Google NotebookLM",
    tagline: "AI audio overviews, deep grounded Q&A & citations",
    kind: "notebook",
    description: "Google's AI research notebook. Upload REO's 4-file secret-masked Markdown Source Pack directly or push to a NotebookLM Enterprise / MCP HTTP bridge.",
    bestFor: "Executive architecture briefings, audio overviews, multi-branch source Q&A",
    defaultEndpoint: "",
    docsHint: "notebooklm.google.com (pack download works with zero setup)",
    authHeader: "bearer",
    envVar: "NOTEBOOKLM_API_KEY",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "open-notebook",
    name: "Open Notebook (OSS)",
    tagline: "Self-hosted open-source NotebookLM alternative",
    kind: "notebook",
    description: "Privacy-first open-source NotebookLM alternative (lfnovo/open-notebook) you can run locally with Ollama, OpenAI, Gemini, or Anthropic.",
    bestFor: "100% private team repo notebooks on localhost or private Docker",
    defaultEndpoint: "http://127.0.0.1:5055",
    docsHint: "github.com/lfnovo/open-notebook — API port 5055",
    authHeader: "bearer",
    envVar: "OPEN_NOTEBOOK_API_KEY",
    requiresWorkspaceId: true,
    workspaceLabel: "Notebook ID (optional)",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "anythingllm",
    name: "AnythingLLM",
    tagline: "Desktop & self-hosted RAG workspace for code + docs",
    kind: "rag",
    description: "Popular desktop app & Docker workspace for chatting with local codebases, PDFs, and branches using local or cloud models.",
    bestFor: "Local vector DB chat across scanned branches and markdown specs",
    defaultEndpoint: "http://127.0.0.1:3001",
    docsHint: "anythingllm.com — Developer API under Settings -> Tools",
    authHeader: "bearer",
    envVar: "ANYTHINGLLM_API_KEY",
    requiresWorkspaceId: true,
    workspaceLabel: "Workspace Slug (optional)",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "dify",
    name: "Dify Knowledge Base",
    tagline: "Agent workflows + managed RAG knowledge datasets",
    kind: "rag",
    description: "Sync scanned branch architecture, symbol catalogs, and docs straight into a Dify Knowledge Dataset for agent workflows.",
    bestFor: "Connecting REO repo knowledge into Dify pipelines & Slack bots",
    defaultEndpoint: "https://api.dify.ai/v1",
    docsHint: "docs.dify.ai — Knowledge Base Dataset API",
    authHeader: "bearer",
    envVar: "DIFY_DATASET_API_KEY",
    requiresWorkspaceId: true,
    workspaceLabel: "Dataset ID (required for sync)",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "ragflow",
    name: "RAGFlow Engine",
    tagline: "Deep layout & code-aware RAG retrieval engine",
    kind: "rag",
    description: "Open-source deep document & codebase understanding engine with grounded chunk citations.",
    bestFor: "Complex monorepos, architecture diagrams, and dense spec tables",
    defaultEndpoint: "http://127.0.0.1:9380",
    docsHint: "github.com/infiniflow/ragflow — Dataset HTTP API",
    authHeader: "bearer",
    envVar: "RAGFLOW_API_KEY",
    requiresWorkspaceId: true,
    workspaceLabel: "Dataset ID",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "obsidian-rest",
    name: "Obsidian Local REST API",
    tagline: "Write branch notebooks straight into your Obsidian Vault",
    kind: "vault",
    description: "Uses the community Obsidian Local REST API plugin so scanned branch guides appear immediately as navigable notes in Obsidian.",
    bestFor: "Engineers organizing codebase notes and architecture graphs in Obsidian",
    defaultEndpoint: "http://127.0.0.1:27123",
    docsHint: "Obsidian Community Plugin: Local REST API (port 27123 / 27124)",
    authHeader: "bearer",
    envVar: "OBSIDIAN_REST_API_KEY",
    requiresWorkspaceId: true,
    workspaceLabel: "Vault Folder (default: REO-Library)",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "outline",
    name: "Outline / Team Wiki",
    tagline: "Fast collaborative team wiki & engineering docs",
    kind: "wiki",
    description: "Publish clean architecture and branch changelog summaries into an Outline workspace collection.",
    bestFor: "Sharing up-to-date branch documentation with QA, PM, and developers",
    defaultEndpoint: "https://app.getoutline.com/api",
    docsHint: "getoutline.com — API token from Settings -> API",
    authHeader: "bearer",
    envVar: "OUTLINE_API_KEY",
    requiresWorkspaceId: true,
    workspaceLabel: "Collection ID",
    supportsRemoteSync: true,
    builtin: true,
  },
  {
    id: "repomix-bundle",
    name: "Repomix / AI Context Bundle",
    tagline: "Single-file repo pack for ChatGPT, Claude, Gemini & Cursor",
    kind: "bundle",
    description: "Community-standard single-file AI context export combining architecture, routes, exported functions, docs, commits, and branch diffs with token count.",
    bestFor: "Pasting an entire branch's knowledge into any web chat or IDE project",
    defaultEndpoint: "",
    docsHint: "Works offline — click Download Bundle on any scanned branch",
    authHeader: "none",
    envVar: "REPOMIX_UNUSED",
    supportsRemoteSync: false,
    builtin: true,
  },
];

function configFile(dataDir: string): string {
  const dir = join(dataDir, "plugins");
  mkdirSync(dir, { recursive: true });
  return join(dir, "knowledge-providers.json");
}

function loadSavedConfigs(dataDir: string): KnowledgeProviderSavedConfig[] {
  const file = configFile(dataDir);
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(raw) ? (raw as KnowledgeProviderSavedConfig[]) : [];
  } catch {
    return [];
  }
}

function saveConfigs(dataDir: string, list: KnowledgeProviderSavedConfig[]): void {
  writeFileSync(configFile(dataDir), JSON.stringify(list, null, 2), "utf8");
}

export function knowledgeProviderKeySlot(id: string, envVar?: string): KeySlot {
  const builtin = COMMUNITY_KNOWLEDGE_PROVIDERS.find((p) => p.id === id);
  const envName = envVar || builtin?.envVar || `REO_KP_${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_KEY`;
  return { name: `kp-${id}`, env: envName };
}

export function knowledgeProviderKeyStore(dataDir: string, id: string, opts: KnowledgeProviderOptions = {}) {
  return createKeyStore({
    dataDir,
    slot: knowledgeProviderKeySlot(id),
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.secrets ? { backend: opts.secrets } : {}),
  });
}

export function validateKnowledgeEndpoint(raw: string): string {
  const text = raw.trim();
  if (!text) return "";
  if (/[\s\x00-\x1f]/.test(text)) throw new Error("Endpoint URL cannot contain spaces or control characters.");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new Error("Endpoint must be a valid http:// or https:// URL.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Endpoint URL must use http:// or https://.");
  }
  if (u.username || u.password) throw new Error("Do not embed credentials in the URL.");
  return text.replace(/\/+$/, "");
}

export async function listKnowledgeProviders(
  dataDir: string,
  opts: KnowledgeProviderOptions = {},
): Promise<KnowledgeProviderStatus[]> {
  const saved = loadSavedConfigs(dataDir);
  const byId = new Map(saved.map((c) => [c.id, c]));

  const customSpecs: KnowledgeProviderSpec[] = saved
    .filter((c) => !COMMUNITY_KNOWLEDGE_PROVIDERS.some((b) => b.id === c.id))
    .map((c) => ({
      id: c.id,
      name: c.name || c.id,
      tagline: c.tagline || "Custom community HTTP / Webhook bridge",
      kind: "custom" as const,
      description: c.description || "Custom HTTP endpoint receiving secret-masked Repo Library Markdown & JSON sources.",
      bestFor: "Any self-hosted or community tool (Flowise, Langflow, Khoj, Onyx, custom webhook)",
      defaultEndpoint: c.endpoint || "",
      docsHint: "POST JSON payload with title, branch, and sources[]",
      authHeader: c.authHeader || "bearer",
      envVar: knowledgeProviderKeySlot(c.id).env,
      requiresWorkspaceId: true,
      workspaceLabel: "Workspace / Target ID (optional)",
      supportsRemoteSync: true,
      builtin: false,
    }));

  const allSpecs = [...COMMUNITY_KNOWLEDGE_PROVIDERS, ...customSpecs];
  return Promise.all(
    allSpecs.map(async (spec) => {
      const cfg = byId.get(spec.id);
      const ks = knowledgeProviderKeyStore(dataDir, spec.id, opts);
      const [st, storage] = await Promise.all([
        ks.status().catch(() => ({ source: null })),
        ks.storage().catch(() => null),
      ]);
      const endpoint = cfg?.endpoint ?? spec.defaultEndpoint;
      const enabled = cfg?.enabled ?? !spec.supportsRemoteSync;
      return {
        ...spec,
        enabled,
        endpoint,
        workspaceId: cfg?.workspaceId ?? "",
        authHeader: cfg?.authHeader ?? spec.authHeader,
        keySource: st.source,
        canStore: Boolean(storage),
        configured: !spec.supportsRemoteSync || Boolean(endpoint && (cfg?.enabled || st.source)),
      };
    }),
  );
}

export async function configureKnowledgeProvider(
  dataDir: string,
  id: string,
  input: {
    enabled?: boolean;
    endpoint?: string;
    workspaceId?: string;
    authHeader?: KnowledgeAuthHeader;
    apiKey?: string;
  },
  opts: KnowledgeProviderOptions = {},
): Promise<KnowledgeProviderStatus> {
  const safeId = id.trim().toLowerCase();
  if (!safeId) throw new Error("Provider id is required.");
  const saved = loadSavedConfigs(dataDir);
  const existing = saved.find((c) => c.id === safeId);
  const builtin = COMMUNITY_KNOWLEDGE_PROVIDERS.find((b) => b.id === safeId);
  if (!existing && !builtin) throw new Error(`Unknown knowledge provider "${id}".`);

  const nextEndpoint = input.endpoint !== undefined ? validateKnowledgeEndpoint(input.endpoint) : existing?.endpoint ?? builtin?.defaultEndpoint ?? "";
  if (input.apiKey !== undefined && input.apiKey.trim() !== "") {
    const chk = validateApiKey(input.apiKey);
    if (!chk.ok) throw new Error(chk.error);
    await knowledgeProviderKeyStore(dataDir, safeId, opts).set(chk.key);
  }

  const record: KnowledgeProviderSavedConfig = {
    ...(existing ?? {}),
    id: safeId,
    enabled: input.enabled ?? existing?.enabled ?? true,
    endpoint: nextEndpoint,
    workspaceId: (input.workspaceId ?? existing?.workspaceId ?? "").trim(),
    ...(input.authHeader ? { authHeader: input.authHeader } : {}),
    updatedAt: new Date().toISOString(),
  };
  const nextList = saved.filter((c) => c.id !== safeId).concat(record);
  saveConfigs(dataDir, nextList);

  const all = await listKnowledgeProviders(dataDir, opts);
  const updated = all.find((p) => p.id === safeId);
  if (!updated) throw new Error("Provider saved but could not reload status.");
  return updated;
}

export async function addCustomKnowledgeProvider(
  dataDir: string,
  input: {
    name: string;
    endpoint: string;
    tagline?: string;
    description?: string;
    workspaceId?: string;
    authHeader?: KnowledgeAuthHeader;
    apiKey?: string;
  },
  opts: KnowledgeProviderOptions = {},
): Promise<KnowledgeProviderStatus> {
  const name = input.name.trim();
  if (!name) throw new Error("Provider name is required.");
  const endpoint = validateKnowledgeEndpoint(input.endpoint);
  if (!endpoint) throw new Error("Endpoint URL is required.");

  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "custom";
  const hash = createHash("sha256").update(`${name}|${endpoint}`).digest("hex").slice(0, 4);
  const id = `custom-${slug}-${hash}`;

  if (input.apiKey && input.apiKey.trim()) {
    const chk = validateApiKey(input.apiKey);
    if (!chk.ok) throw new Error(chk.error);
    await knowledgeProviderKeyStore(dataDir, id, opts).set(chk.key);
  }

  const saved = loadSavedConfigs(dataDir);
  saved.push({
    id,
    name,
    tagline: (input.tagline || "Custom community bridge").trim(),
    description: (input.description || "User-configured HTTP endpoint linked to SPIL REO Repo Knowledge Library.").trim(),
    enabled: true,
    endpoint,
    workspaceId: (input.workspaceId || "").trim(),
    authHeader: input.authHeader || "bearer",
    updatedAt: new Date().toISOString(),
  });
  saveConfigs(dataDir, saved);

  const all = await listKnowledgeProviders(dataDir, opts);
  const created = all.find((p) => p.id === id);
  if (!created) throw new Error("Could not create custom provider.");
  return created;
}

export async function removeCustomKnowledgeProvider(
  dataDir: string,
  id: string,
  opts: KnowledgeProviderOptions = {},
): Promise<boolean> {
  if (COMMUNITY_KNOWLEDGE_PROVIDERS.some((b) => b.id === id)) {
    throw new Error("Built-in community providers cannot be deleted.");
  }
  const saved = loadSavedConfigs(dataDir);
  const next = saved.filter((c) => c.id !== id);
  if (next.length === saved.length) return false;
  saveConfigs(dataDir, next);
  await knowledgeProviderKeyStore(dataDir, id, opts).remove().catch(() => {});
  return true;
}

export async function removeKnowledgeProviderKey(
  dataDir: string,
  id: string,
  opts: KnowledgeProviderOptions = {},
): Promise<boolean> {
  await knowledgeProviderKeyStore(dataDir, id, opts).remove();
  return true;
}

/** Exports a Repomix-style single-file AI context bundle (with token estimate & secret masking). */
export function buildRepomixAiBundle(
  cfg: GuardConfig,
  opts: { snapshotId: string; compareBranch?: string },
): RepomixBundleResult {
  const pack = buildNotebookLmSourcePack(cfg, opts);
  const header = [
    `<!-- REO AI Context Pack (Repomix-compatible) -->`,
    `<!-- Repo: ${pack.repoId} | Branch: ${pack.branch} -->`,
    "",
  ].join("\n");
  const body = pack.files
    .map((f) => `<file name="${f.name}" title="${f.title.replace(/"/g, "'")}">\n${f.content.trim()}\n</file>`)
    .join("\n\n");
  const full = `${header}${body}\n`;
  const masked = maskOutgoing(full);
  const safeContent = masked.ok ? masked.text : full;
  const filename = `${pack.repoId}-${pack.branch.replace(/[^a-zA-Z0-9._-]+/g, "_")}-ai-bundle.md`;
  return {
    snapshotId: pack.snapshotId,
    repoId: pack.repoId,
    branch: pack.branch,
    filename,
    format: "repomix-markdown",
    estimatedTokens: Math.ceil(safeContent.length / 4),
    bytes: Buffer.byteLength(safeContent, "utf8"),
    content: safeContent,
  };
}

/** Syncs a scanned Repo Library snapshot to any supported community provider adapter. */
export async function syncSnapshotToKnowledgeProvider(
  cfg: GuardConfig,
  providerId: string,
  input: { snapshotId: string; compareBranch?: string; title?: string },
  opts: KnowledgeProviderOptions = {},
): Promise<{ ok: boolean; providerId: string; status: number; targetUrl: string; sourceCount: number; response: unknown }> {
  const all = await listKnowledgeProviders(cfg.dataDir, opts);
  const provider = all.find((p) => p.id === providerId);
  if (!provider) throw new Error(`Unknown provider "${providerId}".`);
  if (!provider.supportsRemoteSync) {
    throw new Error(`${provider.name} is an offline bundle exporter; use Download Bundle instead.`);
  }
  const baseUrl = validateKnowledgeEndpoint(provider.endpoint || "");
  if (!baseUrl) throw new Error(`Set an endpoint URL for ${provider.name} first.`);

  const snap = getRepoLibrarySnapshot(cfg.dataDir, input.snapshotId);
  if (!snap) throw new Error(`Repo Library snapshot "${input.snapshotId}" not found.`);
  const pack = buildNotebookLmSourcePack(cfg, {
    snapshotId: input.snapshotId,
    ...(input.compareBranch ? { compareBranch: input.compareBranch } : {}),
  });
  const repomix = buildRepomixAiBundle(cfg, {
    snapshotId: input.snapshotId,
    ...(input.compareBranch ? { compareBranch: input.compareBranch } : {}),
  });

  const delta =
    input.compareBranch && input.compareBranch !== snap.branch
      ? compareRepoBranches(cfg, { repoId: snap.repoId, fromBranch: input.compareBranch, toBranch: snap.branch })
      : null;

  const title = (input.title || `${snap.repoId}@${snap.branch}`).trim();
  const key = (await knowledgeProviderKeyStore(cfg.dataDir, provider.id, opts).resolve().catch(() => null))?.key ?? "";

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) {
    if (provider.authHeader === "x-api-key") headers["x-api-key"] = key;
    else if (provider.authHeader !== "none") headers["Authorization"] = `Bearer ${key}`;
  }

  let targetUrl = baseUrl;
  let method: "POST" | "PUT" = "POST";
  let payload: unknown;

  switch (provider.id) {
    case "notebooklm":
      targetUrl = `${baseUrl}/notebooks/sync`;
      payload = { title, repoId: snap.repoId, branch: snap.branch, commitSha: snap.commitSha, sources: pack.files };
      break;
    case "open-notebook":
      targetUrl = `${baseUrl}/api/sources`;
      payload = {
        type: "text",
        title,
        ...(provider.workspaceId ? { notebook_id: provider.workspaceId } : {}),
        content: repomix.content,
      };
      break;
    case "anythingllm":
      targetUrl = `${baseUrl}/api/v1/document/raw-text`;
      payload = {
        textContent: repomix.content,
        metadata: {
          title,
          docAuthor: "SPIL REO Repo Library",
          description: `${snap.repoId}@${snap.branch} (${snap.fileCount} files, ${snap.symbolCount} symbols)`,
        },
        ...(provider.workspaceId ? { addToWorkspaces: provider.workspaceId } : {}),
      };
      break;
    case "dify": {
      const ds = provider.workspaceId.trim();
      if (!ds) throw new Error("Dify requires a Dataset ID in Workspace / Dataset ID.");
      targetUrl = `${baseUrl}/datasets/${encodeURIComponent(ds)}/document/create-by-text`;
      payload = {
        name: `${title}.md`,
        text: repomix.content,
        indexing_technique: "high_quality",
        process_rule: { mode: "automatic" },
      };
      break;
    }
    case "obsidian-rest": {
      const folder = (provider.workspaceId || "REO-Library").replace(/^\/+|\/+$/g, "");
      const safeFile = `${snap.repoId}-${snap.branch.replace(/[^a-zA-Z0-9._-]+/g, "_")}.md`;
      targetUrl = `${baseUrl}/vault/${encodeURIComponent(folder)}/${encodeURIComponent(safeFile)}`;
      method = "PUT";
      headers["Content-Type"] = "text/markdown";
      payload = repomix.content;
      break;
    }
    case "outline":
      targetUrl = `${baseUrl}/documents.create`;
      payload = {
        title,
        text: repomix.content,
        ...(provider.workspaceId ? { collectionId: provider.workspaceId } : {}),
        publish: true,
      };
      break;
    default:
      targetUrl = baseUrl;
      payload = {
        source: "spil-reo",
        providerId: provider.id,
        title,
        repoId: snap.repoId,
        branch: snap.branch,
        commitSha: snap.commitSha,
        ...(provider.workspaceId ? { workspaceId: provider.workspaceId } : {}),
        ...(delta ? { branchDelta: delta } : {}),
        sources: pack.files,
        combinedMarkdown: repomix.content,
      };
      break;
  }

  const rawBody = typeof payload === "string" ? payload : JSON.stringify(payload);
  const checked = maskOutgoing(rawBody);
  if (!checked.ok) throw new Error("Blocked outgoing knowledge sync by secret masking gate.");

  const f = opts.fetchFn ?? fetch;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), KNOWLEDGE_PROVIDER_TIMEOUT_MS);
  try {
    const res = await f(targetUrl, { method, headers, body: checked.text, signal: ac.signal });
    const text = await res.text().catch(() => "");
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      /* plain text */
    }
    if (!res.ok) {
      throw new Error(`${provider.name} returned HTTP ${res.status}: ${typeof parsed === "string" ? parsed.slice(0, 200) : JSON.stringify(parsed).slice(0, 200)}`);
    }
    return maskDeep({
      ok: true,
      providerId: provider.id,
      status: res.status,
      targetUrl,
      sourceCount: pack.files.length,
      response: parsed,
    });
  } finally {
    clearTimeout(timer);
  }
}
