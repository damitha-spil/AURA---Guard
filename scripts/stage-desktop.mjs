// Builds src-tauri/bundle-stage/, the files the Windows installer ships: app/ (engine, shipped
// defaults, built web app, production node_modules) and node/ (a pinned official Node runtime).
//
// This repo's working folder also holds private data (data/, logs/, the vault, local config), so only
// the files named by RULES are copied, and the result is checked against the same rules before use.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The runtime that ships. The hash is pinned here and also compared with nodejs.org's SHASUMS256.txt. */
export const NODE_VERSION = "24.22.3";
export const NODE_ZIP_SHA256 = "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const stage = join(root, "src-tauri", "bundle-stage");
const app = join(stage, "app");
const cache = join(root, "src-tauri", "bundle-cache");

const exactly = (...names) => (p) => names.includes(p);

/**
 * The allow-list. `from: "git"` takes tracked files only, so a local file dropped into the folder is
 * never shipped. `"code"` also takes new, not ignored source files, so a build before a commit works.
 */
export const RULES = [
  { dir: "engine/src", from: "code", allow: (p) => p.endsWith(".ts") },
  { dir: "engine/fonts", from: "git", allow: (p) => /\.(ttf|txt)$/.test(p) },
  { dir: "roles", from: "git", allow: (p) => /\.(json|yaml)$/.test(p) },
  { dir: "plugin", from: "git", allow: (p) => /\.(json|md|mjs)$/.test(p) },
  { dir: "vault", from: "git", allow: (p) => /^vault\/(README\.md|_templates\/[^/]+\.md|\.obsidian\/(app|core-plugins|templates)\.json|support\/forbidden-terms\.json)$/.test(p) },
  { dir: "bin", from: "named", allow: exactly("bin/aura-guard.mjs", "bin/reo-installed.mjs", "bin/win-uia-crawler.ps1") },
  { dir: "qa", from: "named", allow: exactly("qa/feature-map.json", "qa/forbidden-actions.json", "qa/helpers/aura.ts") },
  { dir: "scripts", from: "named", allow: exactly("scripts/qa-setup.ps1", "scripts/qa-tools.json") },
  { dir: ".", from: "named", allow: exactly("guard.config.example.json", "package.json", "package-lock.json") },
  { dir: "web/dist", from: "built", allow: (p) => /\.(html|js|css|ico|png|svg|woff2)$/.test(p) },
];

/** Never shipped, whatever a rule says. */
export const FORBIDDEN = /(^|\/)(data|logs|\.git|\.artifacts|\.venv|ai-log|test|tests)(\/|$)|\.local\.|(^|\/)\.env|\.(db|db-wal|db-shm|log|pem|key|pfx)$/i;

export function allowed(path) {
  if (FORBIDDEN.test(path)) return false;
  return RULES.some((r) => (r.dir === "." ? !path.includes("/") : path.startsWith(`${r.dir}/`)) && r.allow(path));
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
}
const posix = (base, file) => relative(base, file).replace(/\\/g, "/");

function gitFiles(dir, withNew) {
  const args = ["ls-files", "-z", "--cached", ...(withNew ? ["--others", "--exclude-standard"] : []), "--", dir];
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
}

function sources(rule) {
  if (rule.from === "git" || rule.from === "code") return gitFiles(rule.dir, rule.from === "code");
  if (rule.dir === ".") return ["guard.config.example.json", "package.json", "package-lock.json"];
  const base = join(root, rule.dir);
  if (!existsSync(base)) throw new Error(`${rule.dir} is missing.${rule.from === "built" ? " Run npm run web:build first." : ""}`);
  return filesUnder(base).map((f) => posix(root, f));
}

/** Strings from this PC that must not appear in a shipped file: its user folder and configured repo paths. */
function privateStrings() {
  const out = [homedir()];
  const local = join(root, "guard.config.local.json");
  if (existsSync(local)) {
    const example = readFileSync(join(root, "guard.config.example.json"), "utf8").toLowerCase();
    const cfg = JSON.parse(readFileSync(local, "utf8"));
    for (const p of [...(cfg.repos ?? []).map((r) => r.path), ...(cfg.docSources ?? []).map((d) => d.path)]) {
      if (typeof p === "string" && p.length > 6 && !example.includes(p.toLowerCase().replace(/\\/g, "/"))) out.push(p);
    }
  }
  const norm = (s) => s.toLowerCase().replace(/\\+/g, "/");
  return { norm, list: out.map(norm) };
}

/** Throws unless every staged file (node_modules apart) is on the allow-list and holds nothing from this PC. */
export function checkStage(dir) {
  const bad = [];
  const { norm, list } = privateStrings();
  let count = 0;
  for (const file of filesUnder(dir)) {
    const path = posix(dir, file);
    if (path.startsWith("node_modules/")) {
      if (/(^|\/)\.git(\/|$)|guard\.config\.local|(^|\/)\.env$|(^|\/)\.npmrc$/.test(path)) bad.push(`${path}: not allowed`);
      continue;
    }
    count++;
    if (!allowed(path)) bad.push(`${path}: not on the allow-list`);
    else if (!/\.(png|ico|woff2|ttf)$/.test(path)) {
      const text = norm(readFileSync(file, "utf8"));
      if (list.some((s) => text.includes(s))) bad.push(`${path}: holds a folder path from this PC`);
    }
  }
  if (bad.length) throw new Error(`The staged app failed the privacy check:\n  ${bad.join("\n  ")}`);
  return count;
}

async function download(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

async function stageNode() {
  const name = `node-v${NODE_VERSION}-win-x64`;
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  mkdirSync(cache, { recursive: true });
  const zip = join(cache, `${name}.zip`);
  if (!existsSync(zip) || sha256(readFileSync(zip)) !== NODE_ZIP_SHA256) {
    console.log(`Downloading ${base}/${name}.zip`);
    const sums = (await download(`${base}/SHASUMS256.txt`)).toString("utf8");
    const published = sums.split("\n").map((l) => l.trim().split(/\s+/)).find((l) => l[1] === `${name}.zip`)?.[0];
    if (published !== NODE_ZIP_SHA256) throw new Error("The pinned Node hash does not match nodejs.org's SHASUMS256.txt.");
    const bytes = await download(`${base}/${name}.zip`);
    if (sha256(bytes) !== NODE_ZIP_SHA256) throw new Error("The Node download failed its checksum.");
    writeFileSync(zip, bytes);
  }
  const out = join(cache, "unzipped");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // Windows' own tar reads zip files. Only the runtime and its licence are taken out.
  const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-xf", zip, "-C", out, `${name}/node.exe`, `${name}/LICENSE`]);
  mkdirSync(join(stage, "node"), { recursive: true });
  for (const f of ["node.exe", "LICENSE"]) copyFileSync(join(out, name, f), join(stage, "node", f));
  rmSync(out, { recursive: true, force: true });
}

async function main() {
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });
  for (const rule of RULES) {
    for (const path of sources(rule)) {
      if (!allowed(path) || !existsSync(join(root, path))) continue;
      mkdirSync(dirname(join(app, path)), { recursive: true });
      copyFileSync(join(root, path), join(app, path));
    }
  }
  await stageNode();

  // Production packages only, exactly as the lock file says, with no package scripts run.
  const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  execFileSync(process.execPath, [npmCli, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: app, stdio: "inherit" });

  const count = checkStage(app);
  const size = filesUnder(stage).reduce((n, f) => n + statSync(f).size, 0);
  console.log(`Staged ${count} app files plus production node_modules and Node ${NODE_VERSION}: ${(size / 1048576).toFixed(0)} MB. Privacy check passed.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    // A half or failed stage must not be bundled by a later command.
    rmSync(stage, { recursive: true, force: true });
    console.error(e.message);
    process.exit(1);
  });
}
