// QA Lab phase 1: learn a repo without running anything. Reads tracked files (git ls-files, then plain file
// reads), refuses secret-looking files, masks what it keeps, and builds a feature map, run commands and test
// ideas with fixed rules. The result is cached per commit and working-tree state. Nothing here writes into the
// repo or runs a script of it. See docs/qa-lab-autonomous-qa.md.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { maskOutgoing } from "../../mask/mask.ts";
import { safeGit, safeGitTry } from "../../repos/safe-git.ts";
import { isSecretPath } from "../../tools/native/files.ts";
import type { GuardConfig } from "../../types.ts";
import { loadFeatureMap } from "../feature_map.ts";
import { loadLabFlows } from "./lab-flows.ts";
import { buildUnderstanding } from "./lab-understand.ts";
import { findScenariosDir } from "./scenario-library.ts";
import type {
  FlowIdea, LearnedData, LearnedDoc, LearnedFeature, LearnedResult, LearnedRule, LearnedScreen, LearnedSystem, RejectedCommand, RunCommand, TestIdea,
} from "./lab-types.ts";

/** Bounds so one repo can never make the learner read without end. */
export const MAX_FILES_READ = 600;
export const MAX_FILE_BYTES = 128 * 1024;
export const MAX_DOCS = 150;
export const MAX_RULES = 60;
export const MAX_SCREENS = 80;
export const MAX_WORDS_PER_SCREEN = 12;
export const MAX_DATA_ITEMS = 80;
export const MAX_TEST_IDEAS = 200;
/** Programs a run command may start. Anything else is rejected: REO starts no shell and no unknown program. */
export const ALLOWED_PROGRAMS = ["cargo", "node", "npm", "npx", "yarn", "pnpm"] as const;
const MAX_SCRIPT_DEPTH = 3;
const MAX_PACKAGE_JSONS = 12;

/** The files of a repo as the learner sees them. A fake one is used in tests. */
export interface RepoSnapshot {
  repoName: string;
  repoPath: string;
  commit: string;
  dirty: boolean;
  dirtyHash: string;
  /** Tracked paths, forward slashes. */
  files: string[];
  /** The text of one tracked file, or null when it is secret-like, too big, binary or unreadable. */
  read: (path: string) => string | null;
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

// ---------- reading the repo ----------

export async function readRepoSnapshot(repoPath: string): Promise<RepoSnapshot> {
  const root = resolve(repoPath);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error("That folder does not exist.");
  const top = (await safeGitTry(root, ["rev-parse", "--show-toplevel"]))?.trim();
  if (!top) throw new Error("That folder is not a git repository.");
  const commit = ((await safeGitTry(root, ["rev-parse", "HEAD"])) ?? "").trim() || "no-commits";
  const status = (await safeGitTry(root, ["status", "--short", "--untracked-files=normal"])) ?? "";
  // Tracked files and new files that are not ignored: a README written an hour ago is part of the repo too.
  const listed = await safeGit(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const files = [...new Set(listed.split("\0").filter(Boolean))].map((f) => f.replace(/\\/g, "/"));
  const read = (path: string): string | null => {
    if (isSecretPath(path)) return null;
    try {
      const full = resolve(root, path);
      if (!full.startsWith(root)) return null;
      const st = statSync(full);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
      const buf = readFileSync(full);
      return buf.includes(0) ? null : buf.toString("utf8");
    } catch {
      return null;
    }
  };
  return { repoName: basename(root), repoPath: root, commit, dirty: status.trim().length > 0, dirtyHash: sha(status).slice(0, 12), files, read };
}

// ---------- small text helpers ----------

const titleCase = (s: string): string => s.replace(/[-_/]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "home";
const isMarkdown = (p: string): boolean => /\.md$/i.test(p);
/** Text kept in the learned result: masked, so a secret never lands in the cache. */
function keep(text: string, max = 200): string {
  const t = text.replace(/\s+/g, " ").trim().slice(0, max);
  const m = maskOutgoing(t);
  return m.ok ? m.text : "[withheld: looked like a secret]";
}

// ---------- docs and rules ----------

const SKIP_DIR = /(^|\/)(node_modules|target|dist|build|\.git|\.claude\/worktrees|vendor|\.artifacts|coverage)\//;
const bullet = /^\s*(?:[-*]|\d+[.)])\s+/;
const RULE_LINE = /\b(?:must|never|do not|don't|always|only|forbidden|not allowed|no\s+\w+\s+(?:in|for))\b/i;

function docKind(path: string): LearnedDoc["kind"] {
  const name = basename(path).toLowerCase();
  if (/^(agents|claude|gemini)\.md$/.test(name)) return "instructions";
  if (name === "skill.md") return "skill";
  if (/handoff/.test(name)) return "handoff";
  if (/^readme/.test(name)) return "readme";
  if (/(^|\/)(ai-)?log(s)?\//.test(path)) return "log";
  return "doc";
}
const DOC_RANK: Record<LearnedDoc["kind"], number> = { instructions: 0, readme: 1, handoff: 2, skill: 3, doc: 4, log: 5 };

export function learnDocs(snap: RepoSnapshot, budget: { reads: number }): { docs: LearnedDoc[]; rules: LearnedRule[]; texts: Map<string, string> } {
  const paths = snap.files.filter((f) => isMarkdown(f) && !SKIP_DIR.test(f));
  paths.sort((a, b) => DOC_RANK[docKind(a)] - DOC_RANK[docKind(b)] || a.length - b.length || a.localeCompare(b));
  const docs: LearnedDoc[] = [];
  const rules: LearnedRule[] = [];
  const texts = new Map<string, string>();
  for (const path of paths) {
    if (docs.length >= MAX_DOCS || budget.reads >= MAX_FILES_READ) break;
    const text = snap.read(path);
    budget.reads++;
    if (text === null) continue;
    texts.set(path, text);
    const headings = [...text.matchAll(/^#{1,3}[ \t]+(.+?)[ \t]*$/gm)].map((m) => keep(m[1]!, 100)).slice(0, 25);
    const kind = docKind(path);
    docs.push({ path, title: headings[0] ?? basename(path), headings, bytes: text.length, kind });
    if (kind === "instructions" || kind === "skill") {
      for (const line of text.split(/\r?\n/)) {
        if (rules.length >= MAX_RULES) break;
        const t = line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim();
        if (bullet.test(line) && t.length > 25 && t.length < 400 && RULE_LINE.test(t)) {
          rules.push({ text: keep(t, 300), source: path });
        }
      }
    }
  }
  return { docs, rules, texts };
}

// ---------- screens ----------

const ROUTE_LIST_NAME = /(?:routes?|pages?|screens?|views?|tabs?|sections?)$/i;
const ROUTE_FILE = /(^|\/)(router|routes|routing|navigation|nav|sidebar|app)\.(?:tsx?|jsx?)$|(^|\/)(router|routes)\//i;
const SRC_FILE = /\.(?:tsx?|jsx?)$/i;
const TEST_FILE = /\.(?:test|spec)\.|(^|\/)(test|tests|__tests__)\//i;
const strings = (src: string): string[] => [...src.matchAll(/["'`]([A-Za-z0-9][\w\-./]{0,60})["'`]/g)].map((m) => m[1]!);

/** Route names from list constants in router-like files, for example `ROUTES` and `SETTINGS_SECTIONS`. */
export function findRoutes(snap: RepoSnapshot, budget: { reads: number }): { route: string; source: string }[] {
  const top: { route: string; source: string }[] = [];
  const nested: { parent: string; name: string; source: string }[] = [];
  const candidates = snap.files.filter((f) => ROUTE_FILE.test(f) && SRC_FILE.test(f) && !TEST_FILE.test(f) && !SKIP_DIR.test(f)).slice(0, 40);
  for (const path of candidates) {
    if (budget.reads >= MAX_FILES_READ) break;
    const text = snap.read(path);
    budget.reads++;
    if (!text) continue;
    for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*(?::[^=\n]{0,80})?=\s*\[([^\]]{1,3000})\]/g)) {
      const name = m[1]!;
      if (!ROUTE_LIST_NAME.test(name)) continue;
      const items = strings(m[2]!).filter((s) => !s.includes("/") || s.startsWith("#"));
      const parts = name.split("_");
      const isUpper = name === name.toUpperCase() && parts.length > 1;
      if (isUpper) nested.push(...items.map((i) => ({ parent: parts.slice(0, -1).join("-").toLowerCase(), name: i.replace(/^#?\/?/, ""), source: path })));
      else top.push(...items.map((i) => ({ route: i.replace(/^#?\/?/, ""), source: path })));
    }
    for (const m of text.matchAll(/(?:path\s*[:=]\s*|<Route\s+path=)["'{`]+\/?([a-z0-9][\w\-/]*)["'`}]/gi)) top.push({ route: m[1]!, source: path });
    for (const m of text.matchAll(/["'`]#\/([a-z0-9][\w\-]*)(?:\/([a-z0-9][\w\-]*))?["'`]/g)) top.push({ route: m[2] ? `${m[1]}/${m[2]}` : m[1]!, source: path });
  }
  const seen = new Set<string>();
  const out: { route: string; source: string }[] = [];
  const add = (route: string, source: string): void => {
    if (!route || route.length > 60 || seen.has(route) || out.length >= MAX_SCREENS) return;
    seen.add(route);
    out.push({ route, source });
  };
  for (const t of top) add(t.route, t.source);
  const tops = new Set(out.map((o) => o.route));
  for (const n of nested) add(tops.has(n.parent) ? `${n.parent}/${n.name}` : n.name, n.source);
  return out;
}

export interface CopyFile { path: string; area: string; words: string[] }

/** Words people read on screen: string values in `copy.*` files, grouped by the folder they sit in. */
export function findCopyWords(snap: RepoSnapshot, budget: { reads: number }): CopyFile[] {
  const out: CopyFile[] = [];
  for (const path of snap.files.filter((f) => /(^|\/)copy\.(?:tsx?|jsx?)$/i.test(f) && !SKIP_DIR.test(f))) {
    if (budget.reads >= MAX_FILES_READ) break;
    const text = snap.read(path);
    budget.reads++;
    if (!text) continue;
    const words = [...new Set([...text.matchAll(/\b(?:label|title|name|about|heading|button|text)\s*:\s*["'`]([^"'`\n]{3,100})["'`]/g)].map((m) => keep(m[1]!, 100)))];
    const dir = dirname(path).replace(/\\/g, "/");
    out.push({ path, area: dir === "." ? "" : basename(dir), words });
  }
  return out;
}

export function buildScreens(routes: { route: string; source: string }[], copy: CopyFile[]): LearnedScreen[] {
  return routes.map(({ route, source }) => {
    const segs = route.split("/");
    const head = segs[0]!.toLowerCase();
    const singular = head.replace(/s$/, "");
    const matched = copy.filter((c) => c.area && [head, singular, `${head}s`].includes(c.area.toLowerCase()));
    const words = [...new Set(matched.flatMap((c) => c.words))].slice(0, MAX_WORDS_PER_SCREEN);
    return { route: `#/${route}`, source, words };
  });
}

// ---------- bundled data ----------

const DATA_DIR = /(^|\/)(bundled[\w-]*|defaults?|seed|fixtures?|templates)\//i;

export function findBundledData(snap: RepoSnapshot, budget: { reads: number }): LearnedData[] {
  const out: LearnedData[] = [];
  for (const path of snap.files.filter((f) => /\.json$/i.test(f) && DATA_DIR.test(f) && !SKIP_DIR.test(f) && !/package(-lock)?\.json$|tsconfig/.test(f))) {
    if (budget.reads >= MAX_FILES_READ || out.length >= 30) break;
    const text = snap.read(path);
    budget.reads++;
    if (!text) continue;
    let json: unknown;
    try { json = JSON.parse(text); } catch { continue; }
    const lists: [string, unknown][] = Array.isArray(json) ? [["(top)", json]] : Object.entries(json as Record<string, unknown>).filter(([, v]) => Array.isArray(v));
    for (const [listKey, v] of lists) {
      const items = (v as unknown[])
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as Record<string, unknown>)["id"] === "string")
        .map((x) => ({ id: keep(String(x["id"]), 60), label: keep(String(x["label"] ?? x["name"] ?? x["id"]), 80) }))
        .slice(0, MAX_DATA_ITEMS);
      if (items.length) out.push({ file: path, listKey, items });
    }
  }
  return out;
}

// ---------- run commands ----------

export function tokenize(line: string): string[] | null {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of line.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out.length ? out : null;
}
const SHELL_SYNTAX = /&&|\|\||[|;<>`$()]/;
const normProgram = (p: string): string => p.toLowerCase().replace(/\.(?:cmd|exe|bat)$/, "");

interface PkgScripts { dir: string; scripts: Record<string, string> }

/**
 * Turns a command line into an argument list a program can run without a shell, or says why not.
 * `npm run <script>` is replaced by what the script runs, so npm itself is never started.
 */
export function resolveCommand(line: string, pkgs: PkgScripts[], dir: string, depth = 0): { argv: string[]; cwd: string } | { reason: string } {
  if (depth > MAX_SCRIPT_DEPTH) return { reason: "scripts call each other too deeply" };
  if (SHELL_SYNTAX.test(line.replace(/^(\S+\s+)?--\s/, ""))) return { reason: "it needs a shell (pipes, chaining or variables)" };
  const toks = tokenize(line.trim().replace(/^\$\s+/, ""));
  if (!toks) return { reason: "empty command" };
  const prog = normProgram(toks[0]!);
  if (!(ALLOWED_PROGRAMS as readonly string[]).includes(prog)) return { reason: `"${toks[0]}" is not an allowed program (${ALLOWED_PROGRAMS.join(", ")})` };
  const here = pkgs.find((p) => p.dir === dir) ?? pkgs.find((p) => p.dir === ".");
  const script = (name: string): { argv: string[]; cwd: string } | { reason: string } => {
    const pkg = here;
    const body = pkg?.scripts[name];
    if (!pkg || body === undefined) return { reason: `no script "${name}" in package.json` };
    return resolveCommand(body, pkgs, pkg.dir, depth + 1);
  };
  if (prog === "npm" || prog === "pnpm" || prog === "yarn") {
    const rest = toks.slice(1);
    if (rest[0] === "run" || rest[0] === "run-script") {
      if (!rest[1]) return { reason: "no script name" };
      const got = script(rest[1]);
      // Arguments after "--" belong to the script's own command.
      const extra = rest[2] === "--" ? rest.slice(3) : [];
      return "reason" in got ? got : { argv: [...got.argv, ...extra], cwd: got.cwd };
    }
    if (prog === "yarn" && rest[0] && !rest[0].startsWith("-")) return script(rest[0]);
    if (prog !== "yarn" && ["start", "test"].includes(rest[0] ?? "")) return script(rest[0]!);
    return { reason: `"${prog} ${rest[0] ?? ""}" is not a script run` };
  }
  return { argv: [prog, ...toks.slice(1)], cwd: dir };
}

/** A word of the command that says it runs the app (dev, start, serve, or a dev-qa script). */
const RUNS_THE_APP = /^(?:dev|start|serve)$|dev[-:]qa/i;
const DEV_WORD = /(?:^|[\s:])(?:dev|start|serve)\b|tauri\b|dev:qa|dev-qa/i;
const CMD_START = /^\s*(?:\$\s+)?((?:cargo|npm(?:\.cmd)?|npx|yarn|pnpm|node)\b.*)$/i;

export function findRunCommands(snap: RepoSnapshot, docTexts: Map<string, string>, budget: { reads: number }): { commands: RunCommand[]; rejected: RejectedCommand[] } {
  const pkgs: PkgScripts[] = [];
  for (const path of snap.files.filter((f) => /(^|\/)package\.json$/.test(f) && !SKIP_DIR.test(f) && f.split("/").length <= 4).slice(0, MAX_PACKAGE_JSONS)) {
    const text = snap.read(path);
    budget.reads++;
    if (!text) continue;
    try {
      const scripts = (JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {};
      pkgs.push({ dir: dirname(path) === "." ? "." : dirname(path), scripts: Object.fromEntries(Object.entries(scripts).filter(([, v]) => typeof v === "string")) as Record<string, string> });
    } catch { /* an unreadable package.json is ignored */ }
  }
  const raw: { text: string; dir: string; source: string }[] = [];
  for (const p of pkgs) for (const [name, body] of Object.entries(p.scripts)) if (DEV_WORD.test(name) || /\btauri\s+dev\b/.test(body)) raw.push({ text: `npm run ${name}`, dir: p.dir, source: `${p.dir === "." ? "" : p.dir + "/"}package.json script "${name}"` });
  for (const [path, text] of docTexts) {
    for (const line of text.split(/\r?\n/)) {
      const code = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
      for (const c of code.length ? code : [line]) {
        const m = CMD_START.exec(c.trim());
        if (m && DEV_WORD.test(m[1]!) && m[1]!.length < 120) raw.push({ text: m[1]!.trim(), dir: ".", source: path });
      }
    }
  }
  const commands: RunCommand[] = [];
  const rejected: RejectedCommand[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const got = resolveCommand(r.text, pkgs, r.dir);
    if ("reason" in got) {
      if (!rejected.some((x) => x.text === r.text)) rejected.push({ text: keep(r.text, 120), source: r.source, reason: got.reason });
      continue;
    }
    // Building, installing or a bare tool name is not running the app: one of its words must say "dev", "start" or "serve".
    if (!got.argv.slice(1).some((a) => RUNS_THE_APP.test(a))) {
      if (!rejected.some((x) => x.text === r.text)) rejected.push({ text: keep(r.text, 120), source: r.source, reason: "it does not run the app (no dev, start or serve in it)" });
      continue;
    }
    const key = `${got.cwd}|${got.argv.join(" ")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = /dev[:-]qa/.test(got.argv.join(" ")) ? "qa-dev" : "dev";
    commands.push({
      id: `cmd-${commands.length + 1}`, argv: got.argv, cwd: got.cwd, source: r.source, kind,
      label: `${got.argv.join(" ")}${got.cwd === "." ? "" : ` (in ${got.cwd})`}${kind === "qa-dev" ? " (opens the debugging port for pictures)" : ""}`,
    });
  }
  commands.sort((a, b) => Number(a.kind === "qa-dev") - Number(b.kind === "qa-dev") || Number(a.cwd !== ".") - Number(b.cwd !== ".") || a.argv.length - b.argv.length);
  commands.forEach((c, i) => { c.id = `cmd-${i + 1}`; });
  return { commands, rejected: rejected.slice(0, 20) };
}

// ---------- the QA MCP address ----------

export function findQaMcp(docTexts: Map<string, string>): { url: string; source: string } | null {
  const re = /https?:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}\/[\w\-./]*/g;
  for (const [path, text] of docTexts) {
    if (!/\bmcp\b/i.test(text) || !/\bqa\b/i.test(`${path} ${text.slice(0, 2000)}`)) continue;
    for (const m of text.matchAll(re)) if (/mcp/i.test(m[0])) return { url: m[0].replace(/[.,;)]+$/, ""), source: path };
  }
  return null;
}

// ---------- who the app is on disk ----------

/** Bundle identifier and process names from a Tauri config and the Cargo package beside it. */
export function findAppIdentity(snap: RepoSnapshot, budget: { reads: number }): LearnedSystem["appIdentity"] {
  const names = new Set<string>();
  let identifier: string | undefined;
  let productName: string | undefined;
  let source: string | undefined;
  for (const path of snap.files.filter((f) => /(^|\/)tauri\.conf\.json$/.test(f) && !SKIP_DIR.test(f)).slice(0, 4)) {
    const text = snap.read(path);
    budget.reads++;
    if (!text) continue;
    try {
      const j = JSON.parse(text) as { identifier?: unknown; productName?: unknown; mainBinaryName?: unknown };
      if (!identifier && typeof j.identifier === "string") { identifier = j.identifier; source = path; }
      if (typeof j.productName === "string") { productName ??= j.productName; names.add(j.productName); }
      if (typeof j.mainBinaryName === "string") names.add(j.mainBinaryName);
    } catch { /* ignore */ }
    const dir = dirname(path);
    const cargo = snap.read(dir === "." ? "Cargo.toml" : `${dir}/Cargo.toml`);
    const pkg = cargo ? /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/.exec(cargo)?.[1] : undefined;
    if (pkg) names.add(pkg);
  }
  return { ...(identifier ? { identifier } : {}), ...(productName ? { productName } : {}), processNames: [...names], ...(source ? { source } : {}) };
}

// ---------- feature map and test ideas ----------

function buildFeatures(screens: LearnedScreen[], curated: LearnedFeature[]): LearnedFeature[] {
  const learned = screens.map((s): LearnedFeature => ({
    id: `screen-${slug(s.route)}`, title: titleCase(s.route.replace(/^#\//, "")), entryPoint: s.route, route: s.route,
    navigationSteps: [`Open ${s.route}`, "Read the controls on the screen", "Press the ordinary controls", "Read the console for new errors"],
    expectedResult: "The screen opens, its controls have names, nothing throws a console error and nothing overflows sideways.",
    words: s.words, sources: [s.source], origin: "learned",
  }));
  const ids = new Set(learned.map((f) => f.id));
  return [...learned, ...curated.filter((c) => !ids.has(c.id))];
}

function buildIdeas(features: LearnedFeature[], bundled: LearnedData[], flowIdeas: FlowIdea[]): TestIdea[] {
  const ideas: TestIdea[] = [];
  for (const f of features) {
    ideas.push({ id: `idea-${f.id}`, kind: "screen", title: `${f.title}: opens and works`, steps: f.navigationSteps, expected: f.expectedResult, featureId: f.id });
  }
  for (const d of bundled.slice(0, 10)) {
    for (const it of d.items.slice(0, 6)) {
      ideas.push({ id: `idea-data-${slug(d.file)}-${slug(it.id)}`, kind: "data", title: `"${it.label}" from ${basename(d.file)} is shown somewhere in the app`, steps: ["Visit each screen", "Look for the label in what the screen shows"], expected: `The words "${it.label}" appear on at least one screen.` });
    }
  }
  for (const fi of flowIdeas) ideas.push({ id: `idea-flow-${fi.flowId}`, kind: "flow", title: fi.title, steps: ["Run the flow from qa/lab-flows.json"], expected: "The flow finishes, or stops at an approval that was not pressed.", flowId: fi.flowId });
  return ideas.slice(0, MAX_TEST_IDEAS);
}

// ---------- the whole analysis (pure given a snapshot) ----------

export function analyzeRepo(snap: RepoSnapshot, cfg: Pick<GuardConfig, "root">, curatedMap: LearnedFeature[] = [], now: () => number = Date.now): LearnedSystem {
  const budget = { reads: 0 };
  const notes: string[] = [];
  const { docs, rules, texts } = learnDocs(snap, budget);
  const routes = findRoutes(snap, budget);
  const copy = findCopyWords(snap, budget);
  const screens = buildScreens(routes, copy);
  const bundled = findBundledData(snap, budget);
  const { commands, rejected } = findRunCommands(snap, texts, budget);
  const qaMcp = findQaMcp(texts);
  const appIdentity = findAppIdentity(snap, budget);
  if (budget.reads >= MAX_FILES_READ) notes.push(`Reading stopped at ${MAX_FILES_READ} files.`);
  if (!screens.length) notes.push("No screen list was found. Add a ROUTES-like list in a router file, or the lab can only use the screens the running app reports.");
  if (!commands.length) notes.push("No run command was found in the docs or package.json. A command must start with cargo, node, npm, npx, yarn or pnpm.");
  if (!qaMcp) notes.push("No QA MCP address was found in the docs. The lab will look for a saved MCP server of the app instead.");

  const corpus = [...texts.values()].join("\n").toLowerCase() + "\n" + copy.flatMap((c) => c.words).join("\n").toLowerCase();
  const flows = loadLabFlows(cfg.root, findScenariosDir(snap.repoPath));
  const flowIdeas: FlowIdea[] = flows.flows
    .map((f) => ({ flowId: f.id, title: f.title, matched: f.requires.filter((w) => corpus.includes(w.toLowerCase())), missing: f.requires.filter((w) => !corpus.includes(w.toLowerCase())) }))
    .filter((f) => f.missing.length === 0)
    .map(({ flowId, title, matched }) => ({ flowId, title, matched }));
  const features = buildFeatures(screens, curatedMap);
  const understanding = buildUnderstanding({ repoName: snap.repoName, docs, texts, rules, commands, qaMcp, screens, bundled, flowIdeas });
  return {
    schema: 2, repoKey: sha(snap.repoPath).slice(0, 12), repoName: snap.repoName, repoPath: snap.repoPath, commit: snap.commit, dirty: snap.dirty, dirtyHash: snap.dirtyHash,
    learnedAt: new Date(now()).toISOString(),
    counts: { trackedFiles: snap.files.length, filesRead: budget.reads, docs: docs.length, copyFiles: copy.length },
    docs, rules, screens, bundled, runCommands: commands, rejectedCommands: rejected, qaMcp, appIdentity, understanding, featureMap: features, testIdeas: buildIdeas(features, bundled, flowIdeas), flowIdeas, notes,
  };
}

/** REO's own curated feature map entries that fit this repo: at least one code anchor path exists in it. */
export function curatedFeatures(cfg: GuardConfig, snap: RepoSnapshot): LearnedFeature[] {
  return loadFeatureMap(cfg)
    .filter((f) => f.codeAnchors.some((a) => snap.files.some((p) => p.startsWith(a.replace(/\\/g, "/")))))
    .map((f): LearnedFeature => ({
      id: `curated-${slug(f.id)}`, title: f.title, entryPoint: f.entryPoint, navigationSteps: f.navigationSteps, expectedResult: f.expectedResult,
      words: [], sources: f.codeAnchors, origin: "curated",
    }));
}

// ---------- cache ----------

const cacheRoot = (dataDir: string): string => join(dataDir, "qa", "lab", "learn");
const cacheFile = (dataDir: string, s: { repoKey: string; commit: string; dirtyHash: string; dirty: boolean }): string =>
  join(cacheRoot(dataDir), s.repoKey, `${s.commit.slice(0, 12)}-${s.dirty ? s.dirtyHash : "clean"}.json`);

export function readLearnedCache(dataDir: string, s: { repoKey: string; commit: string; dirtyHash: string; dirty: boolean }): LearnedSystem | null {
  const file = cacheFile(dataDir, s);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as LearnedSystem;
    // A copy saved before the understanding existed is stale: learn again rather than show half a result.
    return parsed.schema === 2 && parsed.understanding && typeof parsed.understanding.whatItIs === "string" ? parsed : null;
  } catch {
    return null;
  }
}

/** Every cached result of one repo, newest first (for the panel's "learned at" list). */
export function listLearnedCache(dataDir: string, repoPath: string): { commit: string; dirty: boolean; learnedAt: string }[] {
  const dir = join(cacheRoot(dataDir), sha(resolve(repoPath)).slice(0, 12));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => {
    try {
      const l = JSON.parse(readFileSync(join(dir, f), "utf8")) as LearnedSystem;
      return [{ commit: l.commit, dirty: l.dirty, learnedAt: l.learnedAt }];
    } catch { return []; }
  }).sort((a, b) => b.learnedAt.localeCompare(a.learnedAt));
}

export async function learnRepo(cfg: GuardConfig, repoPath: string, opts: { force?: boolean; snapshot?: RepoSnapshot; now?: () => number } = {}): Promise<LearnedResult> {
  const snap = opts.snapshot ?? await readRepoSnapshot(repoPath);
  const key = { repoKey: sha(snap.repoPath).slice(0, 12), commit: snap.commit, dirtyHash: snap.dirtyHash, dirty: snap.dirty };
  if (!opts.force) {
    const hit = readLearnedCache(cfg.dataDir, key);
    if (hit) return { ...hit, cached: true };
  }
  const learned = analyzeRepo(snap, cfg, curatedFeatures(cfg, snap), opts.now);
  const file = cacheFile(cfg.dataDir, key);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(learned, null, 2), "utf8");
  return { ...learned, cached: false };
}
