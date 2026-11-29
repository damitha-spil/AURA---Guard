// Dependency lock files in, data out: a package list, a licence summary and a
// CycloneDX 1.5 SBOM. Pure: no filesystem, network, model or process. All input
// is untrusted, so every limit is a named constant with its reason beside it.

export type Ecosystem = "npm" | "cargo" | "nuget";

export type PackageEntry = {
  ecosystem: Ecosystem;
  name: string;
  version: string;
  licence: string | null;
  dev: boolean | null;
  source: string;
};

export type LockFileInput = { path: string; text: string };

export type PackagesStatus = "measured" | "partial" | "not_measured";

export type PackagesResult = {
  status: PackagesStatus;
  packages: PackageEntry[];
  notes: string[];
};

export type LicenceSummary = {
  known: number;
  unknown: number;
  byLicence: { licence: string; count: number }[];
  review: PackageEntry[];
};

export type CycloneDxLicence = { license: { name: string } } | { expression: string };

export type CycloneDxComponent = {
  type: "library";
  "bom-ref": string;
  group?: string;
  name: string;
  version: string;
  purl: string;
  scope?: "required" | "excluded";
  licenses?: CycloneDxLicence[];
};

export type CycloneDxBom = {
  bomFormat: "CycloneDX";
  specVersion: "1.5";
  serialNumber: string;
  version: 1;
  metadata: {
    timestamp: string;
    tools: { components: { type: "application"; name: string; version: string }[] };
  };
  components: CycloneDxComponent[];
};

// Most lock files read in one call. Reason: bounds the work for a repo with many lock files.
const MAX_LOCK_FILES = 32;
// Largest lock file read, in characters. Reason: a bigger file would use too much memory on a small PC.
const MAX_LOCK_CHARS = 20_000_000;
// Most distinct packages kept. Reason: bounds the SBOM and the review list.
const MAX_PACKAGES = 100_000;
// Longest package name. Reason: npm caps names at 214 characters.
const MAX_NAME_CHARS = 214;
// Longest version string. Reason: real versions are short; longer values are not versions.
const MAX_VERSION_CHARS = 128;
// Longest licence text kept; longer text counts as unknown. Reason: keeps SBOM fields small and the expression parser bounded.
const MAX_LICENCE_CHARS = 256;
// Deepest npm v1 nested dependency tree walked. Reason: stops runaway recursion on hostile input.
const MAX_TREE_DEPTH = 64;
// Most notes returned. Reason: keeps the report short.
const MAX_NOTES = 20;
const OVERFLOW_NOTE = "More notes were omitted to keep the report short.";

// Linear patterns only: no nested quantifiers, so no backtracking blow-up.
const NAME_PATTERN = /^[A-Za-z0-9@._~/+-]+$/;
const VERSION_PATTERN = /^[A-Za-z0-9._~+-]+$/;
const CARGO_FIELD = /^([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*"([^"\\]*)"$/;
const UUID_PATTERN = /^(?:urn:uuid:)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const SPDX_WORD = /^[A-Za-z0-9.+-]+$/;
const NODE_MODULES = "node_modules/";
const PROTO_KEY = "__proto__";
// Licence words that need a person to look. A substring match on upper-case text
// also covers LGPL and AGPL.
const REVIEW_MARKERS = ["GPL", "SSPL", "BUSL", "GENERAL PUBLIC", "BUSINESS SOURCE"];

type LockKind = Ecosystem | "unsupported";

type Collector = {
  source: string;
  packages: PackageEntry[];
  skipped: number;
  bad: number;
  capped: boolean;
  truncated: boolean;
};

type ParseOutcome = {
  ok: boolean;
  damaged: boolean;
  packages: PackageEntry[];
  notes: string[];
  skipped: number;
};

type Merged = {
  ecosystem: Ecosystem;
  name: string;
  version: string;
  sources: Set<string>;
  licences: Set<string>;
  devs: Set<boolean | null>;
};

export function readPackages(files: LockFileInput[]): PackagesResult {
  const notes: string[] = [];
  const all: PackageEntry[] = [];
  let recognised = 0;
  let read = 0;
  let failed = 0;
  let unsupported = 0;
  let damaged = 0;
  let omitted = 0;
  let skipped = 0;

  for (const file of files) {
    const label = baseName(file.path);
    const kind = lockKind(label);
    if (kind === null) continue;
    recognised++;
    if (recognised > MAX_LOCK_FILES) {
      omitted++;
      continue;
    }
    if (kind === "unsupported") {
      unsupported++;
      addNote(notes, `${label} is not supported yet, so its packages are not counted.`);
      continue;
    }
    if (typeof file.text !== "string" || file.text.length > MAX_LOCK_CHARS) {
      failed++;
      addNote(notes, `${label} is too large or not text, so it was not read.`);
      continue;
    }
    const outcome =
      kind === "npm" ? parseNpmLock(file.text, label)
        : kind === "cargo" ? parseCargoLock(file.text, label)
          : parseNugetLock(file.text, label);
    for (const note of outcome.notes) addNote(notes, note);
    skipped += outcome.skipped;
    if (!outcome.ok) {
      failed++;
      continue;
    }
    read++;
    if (outcome.damaged) damaged++;
    for (const pkg of outcome.packages) all.push(pkg);
  }

  if (recognised === 0) {
    addNote(notes, "No supported lock file was given.");
    return { status: "not_measured", packages: [], notes };
  }

  const merged = mergePackages(all);
  if (merged.capped) addNote(notes, `More than ${MAX_PACKAGES} packages were found; the extra ones are not listed.`);
  if (omitted > 0) addNote(notes, `Only the first ${MAX_LOCK_FILES} lock files were read.`);
  if (skipped > 0) addNote(notes, `${skipped} workspace, link or path entries were skipped; they are not packages from a registry.`);

  let status: PackagesStatus;
  if (unsupported > 0) status = "partial";
  else if (read === 0) status = "not_measured";
  else if (failed > 0 || damaged > 0 || omitted > 0 || merged.capped) status = "partial";
  else status = "measured";

  return { status, packages: merged.packages, notes };
}

export function licenceSummary(packages: PackageEntry[]): LicenceSummary {
  let known = 0;
  let unknown = 0;
  const counts = new Map<string, number>();
  const review: PackageEntry[] = [];
  for (const pkg of [...packages].sort(comparePackages)) {
    const licence = pkg.licence;
    if (licence === null || licence.trim() === "" || licence.length > MAX_LICENCE_CHARS) {
      unknown++;
      continue;
    }
    known++;
    counts.set(licence, (counts.get(licence) ?? 0) + 1);
    if (analyseLicence(licence).flagged) review.push(pkg);
  }
  const byLicence = [...counts]
    .map(([licence, count]) => ({ licence, count }))
    .sort((a, b) => b.count - a.count || compareText(a.licence, b.licence));
  return { known, unknown, byLicence, review };
}

export function toCycloneDx(packages: PackageEntry[], opts: { now: Date; serial: string }): CycloneDxBom {
  const time = opts.now.getTime();
  if (Number.isNaN(time)) throw new RangeError("now must be a valid date");
  const serialMatch = typeof opts.serial === "string" ? UUID_PATTERN.exec(opts.serial.trim()) : null;
  if (serialMatch === null) throw new RangeError("serial must be a UUID");
  const serialNumber = `urn:uuid:${(serialMatch[1] ?? "").toLowerCase()}`;

  const byPurl = new Map<string, CycloneDxComponent>();
  for (const pkg of [...packages].sort(comparePackages)) {
    if (!isValidPackage(pkg)) continue;
    const purl = purlFor(pkg);
    if (byPurl.has(purl)) continue;
    byPurl.set(purl, componentFor(pkg, purl));
  }

  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber,
    version: 1,
    metadata: {
      timestamp: new Date(time).toISOString(),
      tools: { components: [{ type: "application", name: "reo-quality", version: "1" }] },
    },
    components: [...byPurl.values()],
  };
}

// ---------- lock file parsers ----------

function lockKind(label: string): LockKind | null {
  if (label === "package-lock.json" || label === "npm-shrinkwrap.json") return "npm";
  if (label === "Cargo.lock") return "cargo";
  if (label === "packages.lock.json") return "nuget";
  if (label === "yarn.lock" || label === "pnpm-lock.yaml") return "unsupported";
  return null;
}

function parseNpmLock(text: string, label: string): ParseOutcome {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return failedOutcome(label, "is not valid JSON");
  }
  if (!isRecord(root)) return failedOutcome(label, "is not a lock file object");
  const collector = newCollector(label);
  const version = root["lockfileVersion"];
  if (version === 1) {
    walkNpmV1(root["dependencies"], 0, collector);
  } else if (version === 2 || version === 3) {
    const packages = root["packages"];
    if (!isRecord(packages)) return failedOutcome(label, "has no packages object");
    walkNpmV2(packages, collector);
  } else {
    return failedOutcome(label, "has an unsupported lockfileVersion");
  }
  return finish(collector);
}

// npm v1 nests dependencies under "dependencies". `dev: true` marks dev-only packages;
// a missing flag means a production package.
function walkNpmV1(deps: unknown, depth: number, collector: Collector): void {
  if (!isRecord(deps)) return;
  if (depth > MAX_TREE_DEPTH) {
    collector.truncated = true;
    return;
  }
  for (const name of Object.keys(deps)) {
    if (name === PROTO_KEY) {
      collector.bad++;
      continue;
    }
    const node = deps[name];
    if (!isRecord(node)) {
      collector.bad++;
      continue;
    }
    addNpm(collector, name, node["version"], null, node["dev"] === true);
    walkNpmV1(node["dependencies"], depth + 1, collector);
  }
}

// npm v2 and v3 list every installed package under "packages", keyed by install path.
function walkNpmV2(packages: Record<string, unknown>, collector: Collector): void {
  for (const key of Object.keys(packages)) {
    if (key === "") continue; // the project itself
    if (key === PROTO_KEY) {
      collector.bad++;
      continue;
    }
    const node = packages[key];
    if (!isRecord(node)) {
      collector.bad++;
      continue;
    }
    if (node["link"] === true) {
      collector.skipped++;
      continue;
    }
    const at = key.lastIndexOf(NODE_MODULES);
    if (at === -1) {
      // Workspace members and path dependencies live outside node_modules.
      collector.skipped++;
      continue;
    }
    const name = key.slice(at + NODE_MODULES.length);
    addNpm(collector, name, node["version"], licenceOf(node["license"]), node["dev"] === true);
  }
}

function addNpm(collector: Collector, name: string, version: unknown, licence: string | null, dev: boolean): void {
  addRaw(collector, "npm", name, version, licence, dev);
}

function parseCargoLock(text: string, label: string): ParseOutcome {
  const collector = newCollector(label);
  const blocks: Map<string, string>[] = [];
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "[[package]]") {
      current = new Map<string, string>();
      blocks.push(current);
      continue;
    }
    if (line.startsWith("[")) {
      current = null;
      continue;
    }
    if (current === null) continue;
    const match = CARGO_FIELD.exec(line);
    if (match !== null) current.set(match[1] ?? "", match[2] ?? "");
  }
  for (const block of blocks) {
    // Crates without a source are the workspace's own crates or path dependencies.
    if (!block.has("source")) {
      collector.skipped++;
      continue;
    }
    addRaw(collector, "cargo", block.get("name"), block.get("version"), null, null);
  }
  return finish(collector);
}

function parseNugetLock(text: string, label: string): ParseOutcome {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return failedOutcome(label, "is not valid JSON");
  }
  if (!isRecord(root)) return failedOutcome(label, "is not a lock file object");
  const frameworks = root["dependencies"];
  if (!isRecord(frameworks)) return failedOutcome(label, "has no dependencies object");
  const collector = newCollector(label);
  for (const framework of Object.keys(frameworks)) {
    if (framework === PROTO_KEY) continue;
    const group = frameworks[framework];
    if (!isRecord(group)) {
      collector.bad++;
      continue;
    }
    for (const name of Object.keys(group)) {
      if (name === PROTO_KEY) continue;
      const entry = group[name];
      if (!isRecord(entry)) {
        collector.bad++;
        continue;
      }
      // "Project" entries are the solution's own projects, not registry packages.
      if (entry["type"] === "Project") {
        collector.skipped++;
        continue;
      }
      addRaw(collector, "nuget", name, entry["resolved"], null, null);
    }
  }
  return finish(collector);
}

// ---------- shared helpers ----------

function newCollector(source: string): Collector {
  return { source, packages: [], skipped: 0, bad: 0, capped: false, truncated: false };
}

function addRaw(
  collector: Collector,
  ecosystem: Ecosystem,
  name: unknown,
  version: unknown,
  licence: string | null,
  dev: boolean | null,
): void {
  if (
    typeof name !== "string" || typeof version !== "string" ||
    name.length === 0 || version.length === 0 ||
    name.length > MAX_NAME_CHARS || version.length > MAX_VERSION_CHARS
  ) {
    collector.bad++;
    return;
  }
  // git, URL, file and path specs carry a colon, a slash or a leading dot.
  if (/[:/\\]/.test(version) || version.startsWith(".")) {
    collector.skipped++;
    return;
  }
  if (!NAME_PATTERN.test(name) || !VERSION_PATTERN.test(version) || (ecosystem === "npm" && !isNpmName(name))) {
    collector.bad++;
    return;
  }
  if (collector.packages.length >= MAX_PACKAGES) {
    collector.capped = true;
    return;
  }
  collector.packages.push({
    ecosystem,
    name,
    version,
    licence: cleanLicence(licence),
    dev,
    source: collector.source,
  });
}

function finish(collector: Collector): ParseOutcome {
  const notes: string[] = [];
  if (collector.bad > 0) notes.push(`${collector.source}: ${collector.bad} entries were malformed and skipped.`);
  if (collector.truncated) notes.push(`${collector.source}: the dependency tree is nested deeper than ${MAX_TREE_DEPTH}; deeper entries were not read.`);
  if (collector.capped) notes.push(`${collector.source}: more than ${MAX_PACKAGES} entries; the extra ones were not read.`);
  return {
    ok: true,
    damaged: collector.bad > 0 || collector.truncated || collector.capped,
    packages: collector.packages,
    notes,
    skipped: collector.skipped,
  };
}

function failedOutcome(label: string, why: string): ParseOutcome {
  return {
    ok: false,
    damaged: false,
    packages: [],
    notes: [`${label} ${why}, so it was not read.`],
    skipped: 0,
  };
}

function mergePackages(all: PackageEntry[]): { packages: PackageEntry[]; capped: boolean } {
  const byKey = new Map<string, Merged>();
  let capped = false;
  for (const pkg of all) {
    const key = `${pkg.ecosystem}\u0000${pkg.name}\u0000${pkg.version}`;
    let merged = byKey.get(key);
    if (merged === undefined) {
      if (byKey.size >= MAX_PACKAGES) {
        capped = true;
        continue;
      }
      merged = {
        ecosystem: pkg.ecosystem,
        name: pkg.name,
        version: pkg.version,
        sources: new Set<string>(),
        licences: new Set<string>(),
        devs: new Set<boolean | null>(),
      };
      byKey.set(key, merged);
    }
    merged.sources.add(pkg.source);
    if (pkg.licence !== null) merged.licences.add(pkg.licence);
    merged.devs.add(pkg.dev);
  }
  const packages: PackageEntry[] = [];
  for (const merged of byKey.values()) {
    // Two lock files that disagree on a licence keep both, joined with AND, so a
    // restrictive one is still flagged for review.
    const licence = merged.licences.size === 0 ? null : [...merged.licences].sort(compareText).join(" AND ");
    // A package that is production in any lock file is production.
    const dev = merged.devs.has(false) ? false : merged.devs.has(true) ? true : null;
    packages.push({
      ecosystem: merged.ecosystem,
      name: merged.name,
      version: merged.version,
      licence,
      dev,
      source: [...merged.sources].sort(compareText).join(", "),
    });
  }
  packages.sort(comparePackages);
  return { packages, capped };
}

function addNote(notes: string[], text: string): void {
  if (notes.length < MAX_NOTES) {
    notes.push(text);
    return;
  }
  notes[MAX_NOTES - 1] = OVERFLOW_NOTE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function baseName(path: unknown): string {
  if (typeof path !== "string") return "";
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(slash + 1);
}

function isNpmName(name: string): boolean {
  const parts = name.split("/");
  if (parts.length === 1) return parts[0] !== "" && !name.startsWith("@");
  if (parts.length === 2) {
    const scope = parts[0] ?? "";
    return scope.length > 1 && scope.startsWith("@") && (parts[1] ?? "") !== "";
  }
  return false;
}

function licenceOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (isRecord(value) && typeof value["type"] === "string") return value["type"];
  if (Array.isArray(value)) {
    // Older lock files list several licences. They are joined with AND so any
    // restrictive one is flagged for review.
    const parts = value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
    return parts.length === 0 ? null : parts.join(" AND ");
  }
  return null;
}

function cleanLicence(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > MAX_LICENCE_CHARS) return null;
  return trimmed;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePackages(a: PackageEntry, b: PackageEntry): number {
  return compareText(a.ecosystem, b.ecosystem) || compareText(a.name, b.name) || compareText(a.version, b.version);
}

// ---------- licence expressions ----------

type Analysis = { valid: boolean; flagged: boolean };

// Reads an SPDX-style expression (AND, OR, WITH, parentheses). An OR needs every
// choice to be restrictive before it is flagged; an AND is flagged when any part is.
// Text that does not parse is flagged by a plain keyword check, so it is never
// passed as OK.
function analyseLicence(text: string): Analysis {
  const tokens = tokenise(text);
  const state = { pos: 0 };
  try {
    if (tokens.length === 0) throw new SyntaxError("empty licence");
    const flagged = parseOr(tokens, state);
    if (state.pos !== tokens.length) throw new SyntaxError("trailing tokens");
    return { valid: true, flagged };
  } catch {
    return { valid: false, flagged: flaggedText(text) };
  }
}

function tokenise(text: string): string[] {
  const out: string[] = [];
  let word = "";
  for (const ch of text) {
    if (ch === "(" || ch === ")" || /\s/.test(ch)) {
      if (word !== "") {
        out.push(word);
        word = "";
      }
      if (ch === "(" || ch === ")") out.push(ch);
    } else {
      word += ch;
    }
  }
  if (word !== "") out.push(word);
  return out;
}

function isOperator(token: string): boolean {
  const upper = token.toUpperCase();
  return upper === "AND" || upper === "OR" || upper === "WITH";
}

function parseOr(tokens: string[], state: { pos: number }): boolean {
  let all = parseAnd(tokens, state);
  while (operatorAt(tokens, state.pos) === "OR") {
    state.pos++;
    const next = parseAnd(tokens, state);
    all = all && next;
  }
  return all;
}

function parseAnd(tokens: string[], state: { pos: number }): boolean {
  let any = parseAtom(tokens, state);
  while (operatorAt(tokens, state.pos) === "AND") {
    state.pos++;
    const next = parseAtom(tokens, state);
    any = any || next;
  }
  return any;
}

function parseAtom(tokens: string[], state: { pos: number }): boolean {
  const token = tokens[state.pos];
  if (token === undefined) throw new SyntaxError("unexpected end");
  if (token === "(") {
    state.pos++;
    const inner = parseOr(tokens, state);
    if (tokens[state.pos] !== ")") throw new SyntaxError("missing )");
    state.pos++;
    return inner;
  }
  if (token === ")" || isOperator(token)) throw new SyntaxError("unexpected operator");
  state.pos++;
  if (operatorAt(tokens, state.pos) === "WITH") {
    state.pos++;
    const exception = tokens[state.pos];
    if (exception === undefined || exception === "(" || exception === ")" || isOperator(exception)) {
      throw new SyntaxError("WITH needs an exception");
    }
    state.pos++;
  }
  return flaggedText(token);
}

function operatorAt(tokens: string[], pos: number): string | null {
  const token = tokens[pos];
  if (token === undefined) return null;
  const upper = token.toUpperCase();
  return upper === "AND" || upper === "OR" || upper === "WITH" ? upper : null;
}

function flaggedText(text: string): boolean {
  const upper = text.toUpperCase();
  return REVIEW_MARKERS.some((marker) => upper.includes(marker));
}

function licenceEntry(text: string): CycloneDxLicence {
  const analysis = analyseLicence(text);
  const tokens = tokenise(text);
  const words = tokens.filter((token) => token !== "(" && token !== ")" && !isOperator(token));
  const spdxWords = words.length > 0 && words.every((word) => SPDX_WORD.test(word));
  if (analysis.valid && spdxWords && words.length > 1) {
    // SPDX operators must be upper case.
    const normalised = tokens.map((token) => (isOperator(token) ? token.toUpperCase() : token)).join(" ");
    return { expression: normalised };
  }
  return { license: { name: text } };
}

// ---------- CycloneDX helpers ----------

function isValidPackage(pkg: PackageEntry): boolean {
  if (pkg.ecosystem !== "npm" && pkg.ecosystem !== "cargo" && pkg.ecosystem !== "nuget") return false;
  if (typeof pkg.name !== "string" || typeof pkg.version !== "string") return false;
  if (!NAME_PATTERN.test(pkg.name) || !VERSION_PATTERN.test(pkg.version)) return false;
  return pkg.ecosystem !== "npm" || isNpmName(pkg.name);
}

// Package URL (purl): each part is percent-encoded. A scoped npm name keeps its
// scope as the namespace, with "@" encoded as %40.
function purlFor(pkg: PackageEntry): string {
  const version = encodeURIComponent(pkg.version);
  if (pkg.ecosystem === "npm") {
    const parts = pkg.name.split("/");
    const path = parts.map((part) => encodeURIComponent(part)).join("/");
    return `pkg:npm/${path}@${version}`;
  }
  return `pkg:${pkg.ecosystem}/${encodeURIComponent(pkg.name)}@${version}`;
}

function componentFor(pkg: PackageEntry, purl: string): CycloneDxComponent {
  const parts = pkg.name.split("/");
  const scoped = pkg.ecosystem === "npm" && parts.length === 2;
  const component: CycloneDxComponent = {
    type: "library",
    "bom-ref": purl,
    name: scoped ? (parts[1] ?? pkg.name) : pkg.name,
    version: pkg.version,
    purl,
  };
  if (scoped) component.group = parts[0] ?? "";
  if (pkg.dev !== null) component.scope = pkg.dev ? "excluded" : "required";
  if (pkg.licence !== null && pkg.licence.trim() !== "" && pkg.licence.length <= MAX_LICENCE_CHARS) {
    component.licenses = [licenceEntry(pkg.licence.trim())];
  }
  return component;
}
