// SPIL REO: repository profile (code-quality plan, phase 1D).
//
// Pure: no filesystem, no processes, no network, no model. The caller lists the
// repository's paths and reads the manifests that isManifestPath() accepts. This
// module only parses the text it is given and never runs anything from it.
//
// Evidence means a file or a declared dependency shows that a tool is set up.
// It never shows that the tool is installed, runs, or passes.

/** Limits on untrusted input. Each one bounds work or output size. */
export const MAX_INPUT_PATHS = 100_000; // reason: a huge listing must not stall a request; the rest is reported as partial
export const MAX_PATH_LENGTH = 1024; // reason: real repository paths are shorter; longer ones are not used
export const MAX_MANIFESTS = 500; // reason: more manifests than this means the caller's listing is wrong or hostile
export const MAX_MANIFEST_CHARS = 1_048_576; // reason: 1 MiB; real manifests are far smaller, bigger text is refused unparsed
export const MAX_MANIFEST_LINES = 20_000; // reason: bounds the line-based TOML, requirements and .sln readers
export const MAX_TOML_VALUE_CHARS = 65_536; // reason: bounds one multi-line TOML value such as a long dependency array
export const MAX_DEPENDENCIES_PER_MANIFEST = 5_000; // reason: bounds the work done on one hostile manifest
export const MAX_NAME_CHARS = 128; // reason: longest package or crate name considered; longer names are ignored
export const MAX_XML_ELEMENTS = 20_000; // reason: bounds the project-file scanner
export const MAX_XML_DEPTH = 64; // reason: real project files are shallow; deeper nesting is refused
export const MAX_XML_ATTRS = 32; // reason: only Include and Sdk are read; the rest is skipped
export const MAX_XML_ATTR_VALUE_CHARS = 512; // reason: the attribute values read here are short names
export const MAX_EVIDENCE_PER_ITEM = 20; // reason: keeps output bounded; a few paths are enough to show presence
export const MAX_ITEMS_PER_CATEGORY = 200; // reason: caps each list in the output
export const MAX_PROJECTS = 500; // reason: caps the project list in the output
export const MAX_NOTES = 50; // reason: keeps the notes readable
export const MAX_XML_TEXT_CHARS = 256; // reason: groupId and artifactId are short; longer element text is not needed
export const MAX_GRADLE_VALUES_PER_LINE = 16; // reason: bounds quoted-string scanning on one build-file line
export const MAX_GRADLE_VALUES = 20_000; // reason: bounds total work on one hostile build file

/** Folders whose files are generated, installed or vendored. Counting them would describe dependencies, not the repository. */
const SKIPPED_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  "bin",
  "obj",
  ".next",
  "coverage",
  ".artifacts",
  "vendor",
]);

/** Names of files whose text is read. Config files that are only recognised by name are not listed here. */
const MANIFEST_NAMES = new Set(["package.json", "cargo.toml", "pyproject.toml", "tauri.conf.json", "directory.packages.props", "pom.xml"]);

/** Gradle build and settings files. Read approximately: only quoted coordinate strings are used. */
const GRADLE_FILES = new Set(["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"]);

/** Parent elements whose groupId and artifactId children name a tool (dependency, plugin, parent). */
const POM_COORDINATE_PARENTS = new Set(["dependency", "plugin", "parent"]);

/**
 * Test-tool labels that run tests, per ecosystem. A label counts only for the
 * ecosystem it belongs to, so a runner in one language does not hide test files
 * in another. Libraries that are not runners (axe-core, Selenium WebDriver,
 * Playwright core, Spring Boot Test) are not listed.
 */
const RUNNERS_BY_ECOSYSTEM = new Map<string, Set<string>>([
  ["node", new Set(["Vitest", "Jest", "Playwright", "Cypress", "Mocha", "Karma"])],
  ["jvm", new Set(["JUnit", "TestNG"])],
  ["python", new Set(["pytest"])],
  ["dotnet", new Set(["xUnit", "NUnit", "MSTest", ".NET test SDK"])],
  ["cargo", new Set(["rstest"])],
  ["go", new Set<string>()],
]);

/** Node test-file suffixes, matched by name only. */
const NODE_TEST_SUFFIXES = ["ts", "tsx", "js", "jsx", "mjs"].flatMap((ext) => [`.test.${ext}`, `.spec.${ext}`]);

const TEST_RUNNER_UNKNOWN = "Test files found, runner not identified";

/**
 * Languages that have no package manifest of their own. Languages not listed
 * here (CSS, HTML, SQL, shell, PowerShell) never make a profile partial.
 */
const LANGUAGE_ECOSYSTEM = new Map<string, string>([
  ["TypeScript", "node"],
  ["JavaScript", "node"],
  ["Vue", "node"],
  ["Svelte", "node"],
  ["Rust", "cargo"],
  ["C#", "dotnet"],
  ["F#", "dotnet"],
  ["Visual Basic", "dotnet"],
  ["Python", "python"],
  ["Java", "jvm"],
  ["Kotlin", "jvm"],
  ["Go", "go"],
  ["Ruby", "ruby"],
  ["PHP", "php"],
  ["Swift", "swift"],
  ["C", "native"],
  ["C++", "native"],
]);

/** Package-manager names that may appear before "@" in package.json "packageManager". */
const NPM_PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/** Dependency table names in Cargo.toml. */
const CARGO_DEP_SECTIONS = new Set(["dependencies", "dev-dependencies", "build-dependencies"]);

/** Dependency table names in pyproject.toml (PEP 621 uses project.dependencies and is handled separately). */
const PYTHON_DEP_SECTIONS = new Set(["dependencies", "dev-dependencies"]);

const LANGUAGE_BY_EXTENSION = new Map<string, string>([
  [".ts", "TypeScript"],
  [".tsx", "TypeScript"],
  [".mts", "TypeScript"],
  [".cts", "TypeScript"],
  [".js", "JavaScript"],
  [".jsx", "JavaScript"],
  [".mjs", "JavaScript"],
  [".cjs", "JavaScript"],
  [".rs", "Rust"],
  [".cs", "C#"],
  [".fs", "F#"],
  [".vb", "Visual Basic"],
  [".py", "Python"],
  [".go", "Go"],
  [".java", "Java"],
  [".kt", "Kotlin"],
  [".kts", "Kotlin"],
  [".swift", "Swift"],
  [".rb", "Ruby"],
  [".php", "PHP"],
  [".c", "C"],
  [".h", "C"],
  [".cpp", "C++"],
  [".cc", "C++"],
  [".cxx", "C++"],
  [".hpp", "C++"],
  [".ps1", "PowerShell"],
  [".psm1", "PowerShell"],
  [".sh", "Shell"],
  [".sql", "SQL"],
  [".html", "HTML"],
  [".css", "CSS"],
  [".scss", "SCSS"],
  [".vue", "Vue"],
  [".svelte", "Svelte"],
]);

export type ProfileStatus = "measured" | "partial" | "not_measured";
export type ProfileCategory = "frameworks" | "packageManagers" | "buildTools" | "testTools" | "linters" | "ci";
export type ProfileProjectKind =
  | "npm-package"
  | "npm-workspace-root"
  | "cargo-crate"
  | "cargo-workspace-root"
  | "dotnet-project"
  | "dotnet-solution"
  | "python-project"
  | "maven-project"
  | "gradle-project"
  | "tauri-config";

export interface ProfileItem {
  name: string;
  evidence: string[];
}

export interface ProfileLanguage {
  name: string;
  /** Number of listed files with this language's extension. */
  files: number;
}

export interface ProfileProject {
  path: string;
  kind: ProfileProjectKind;
}

export interface ManifestText {
  path: string;
  text: string;
}

export interface ProfileInput {
  paths: string[];
  manifests: ManifestText[];
  /** True when the caller's file listing was cut short. */
  truncated: boolean;
}

export interface RepoProfile {
  status: ProfileStatus;
  languages: ProfileLanguage[];
  frameworks: ProfileItem[];
  packageManagers: ProfileItem[];
  buildTools: ProfileItem[];
  testTools: ProfileItem[];
  linters: ProfileItem[];
  ci: ProfileItem[];
  projects: ProfileProject[];
  notes: string[];
}

/**
 * Tells the caller which listed files to read. Only these files need text in
 * readProfile(); other files are recognised from their names alone.
 */
export function isManifestPath(path: string): boolean {
  const normalized = normalizePath(path);
  if (normalized === "" || normalized.length > MAX_PATH_LENGTH || isSkipped(normalized)) return false;
  const base = basename(normalized).toLowerCase();
  return (
    MANIFEST_NAMES.has(base) ||
    GRADLE_FILES.has(base) ||
    base.endsWith(".csproj") ||
    base.endsWith(".sln") ||
    isRequirementsFile(base)
  );
}

/**
 * Builds a profile from listed paths and manifest text. Never throws on bad
 * input: problems become notes and a "partial" status.
 */
export function readProfile(input: ProfileInput): RepoProfile {
  const findings = newFindings();
  addNote(findings, "Evidence shows a file or a declared dependency. Nothing was installed, run or checked.");

  if (input.truncated === true) {
    addNote(findings, "The file list was truncated, so some files may be missing.");
    findings.partial = true;
  }

  const paths: unknown[] = Array.isArray(input.paths) ? input.paths : [];
  const seen = new Set<string>();
  const manifestPaths: string[] = [];
  let usable = 0;
  let unusable = 0;
  for (let index = 0; index < paths.length; index++) {
    if (index >= MAX_INPUT_PATHS) {
      addNote(findings, `Only the first ${MAX_INPUT_PATHS} listed paths were read.`);
      findings.partial = true;
      break;
    }
    const raw = paths[index];
    const path = typeof raw === "string" ? normalizePath(raw) : "";
    if (path === "" || path.length > MAX_PATH_LENGTH) {
      unusable++;
      continue;
    }
    if (seen.has(path) || isSkipped(path)) continue;
    seen.add(path);
    usable++;
    countLanguage(findings, path);
    detectByPath(findings, path);
    if (isManifestPath(path)) manifestPaths.push(path);
  }

  if (unusable > 0) {
    addNote(findings, `${unusable} listed path(s) were not usable and were skipped.`);
    findings.partial = true;
  }
  if (usable === 0) {
    addNote(findings, "No files were listed, so nothing was measured.");
    return finish(findings, "not_measured");
  }
  if (findings.languages.size === 0) addNote(findings, "No known source-language files were found.");

  const manifests: unknown[] = Array.isArray(input.manifests) ? input.manifests : [];
  if (manifests.length > MAX_MANIFESTS) {
    addNote(findings, `Only the first ${MAX_MANIFESTS} manifests were read.`);
    findings.partial = true;
  }
  const texts = new Map<string, string>();
  let unusableManifests = 0;
  for (let index = 0; index < Math.min(manifests.length, MAX_MANIFESTS); index++) {
    const entry = manifests[index];
    if (!isRecord(entry) || typeof entry.path !== "string" || typeof entry.text !== "string") {
      unusableManifests++;
      continue;
    }
    const path = normalizePath(entry.path);
    if (isManifestPath(path) && !texts.has(path)) texts.set(path, entry.text);
  }
  if (unusableManifests > 0) {
    addNote(findings, `${unusableManifests} manifest entry(ies) had the wrong shape and were skipped.`);
    findings.partial = true;
  }

  for (const path of manifestPaths) {
    const text = texts.get(path);
    if (text === undefined) {
      manifestProblem(findings, path, "was listed but its text was not supplied, so it was not read");
      continue;
    }
    readManifest(findings, path, text);
  }

  checkManifestCoverage(findings);
  applyTestRunnerFallback(findings);
  return finish(findings, findings.partial ? "partial" : "measured");
}

// ---------------------------------------------------------------------------
// Shared types and helpers
// ---------------------------------------------------------------------------

type Result<T> = { ok: true; value: T } | { ok: false; reason: string };

function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

function bad(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

type Bucket = Map<string, string[]>;

interface ToolHit {
  category: ProfileCategory;
  label: string;
}

interface Findings {
  buckets: Record<ProfileCategory, Bucket>;
  languages: Map<string, number>;
  projects: Map<string, ProfileProjectKind>;
  /** Ecosystem keys (see ECOSYSTEM_MARKERS) whose marker file is in the listing. */
  ecosystems: Set<string>;
  /** Test files found by name, grouped by ecosystem; kept for the runner-unknown note. */
  testFiles: Map<string, string[]>;
  notes: string[];
  notesDropped: number;
  partial: boolean;
}

function hit(category: ProfileCategory, label: string): ToolHit {
  return { category, label };
}

function newFindings(): Findings {
  return {
    buckets: {
      frameworks: new Map(),
      packageManagers: new Map(),
      buildTools: new Map(),
      testTools: new Map(),
      linters: new Map(),
      ci: new Map(),
    },
    languages: new Map(),
    projects: new Map(),
    ecosystems: new Set(),
    testFiles: new Map(),
    notes: [],
    notesDropped: 0,
    partial: false,
  };
}

function addNote(findings: Findings, text: string): void {
  if (findings.notes.length >= MAX_NOTES) {
    findings.notesDropped++;
    return;
  }
  findings.notes.push(text);
}

/** A manifest that could not be fully read. The text is a fixed phrase; file contents are never echoed. */
function manifestProblem(findings: Findings, path: string, reason: string): void {
  addNote(findings, `${path}: ${reason}.`);
  findings.partial = true;
}

/** Keeps the first `limit` items and reports the rest as partial. */
function capped<T>(items: T[], limit: number, findings: Findings, path: string): T[] {
  if (items.length <= limit) return items;
  manifestProblem(findings, path, "has more entries than the reading limit, so the rest was not read");
  return items.slice(0, limit);
}

function addEvidence(bucket: Bucket, name: string, path: string): void {
  const list = bucket.get(name);
  if (list === undefined) {
    bucket.set(name, [path]);
    return;
  }
  if (list.length < MAX_EVIDENCE_PER_ITEM && !list.includes(path)) list.push(path);
}

function addTool(findings: Findings, tool: ToolHit, path: string): void {
  addEvidence(findings.buckets[tool.category], tool.label, path);
}

function setProject(findings: Findings, path: string, kind: ProfileProjectKind): void {
  findings.projects.set(path, kind);
}

function addProjectIfAbsent(findings: Findings, path: string, kind: ProfileProjectKind): void {
  if (!findings.projects.has(path)) findings.projects.set(path, kind);
}

function countLanguage(findings: Findings, path: string): void {
  const base = basename(path);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return;
  const language = LANGUAGE_BY_EXTENSION.get(base.slice(dot).toLowerCase());
  if (language === undefined) return;
  findings.languages.set(language, (findings.languages.get(language) ?? 0) + 1);
}

function normalizePath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "");
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function isSkipped(path: string): boolean {
  for (const segment of path.split("/")) {
    if (SKIPPED_SEGMENTS.has(segment)) return true;
  }
  return false;
}

function isRequirementsFile(base: string): boolean {
  return base.startsWith("requirements") && base.endsWith(".txt");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toItems(bucket: Bucket): ProfileItem[] {
  return [...bucket]
    .map(([name, evidence]) => ({ name, evidence: evidence.slice(0, MAX_EVIDENCE_PER_ITEM) }))
    .sort((a, b) => compareText(a.name, b.name))
    .slice(0, MAX_ITEMS_PER_CATEGORY);
}

function finish(findings: Findings, status: ProfileStatus): RepoProfile {
  const projects = [...findings.projects]
    .map(([path, kind]) => ({ path, kind }))
    .sort((a, b) => compareText(a.path, b.path));
  if (projects.length > MAX_PROJECTS) addNote(findings, `${projects.length - MAX_PROJECTS} more projects were not listed.`);
  if (findings.notesDropped > 0) findings.notes.push(`${findings.notesDropped} more notes were not listed.`);
  return {
    status,
    languages: [...findings.languages]
      .map(([name, files]) => ({ name, files }))
      .sort((a, b) => b.files - a.files || compareText(a.name, b.name)),
    frameworks: toItems(findings.buckets.frameworks),
    packageManagers: toItems(findings.buckets.packageManagers),
    buildTools: toItems(findings.buckets.buildTools),
    testTools: toItems(findings.buckets.testTools),
    linters: toItems(findings.buckets.linters),
    ci: toItems(findings.buckets.ci),
    projects: projects.slice(0, MAX_PROJECTS),
    notes: findings.notes,
  };
}

// ---------------------------------------------------------------------------
// Catalogues: names we recognise. Output uses these labels, never raw input.
// ---------------------------------------------------------------------------

const NPM_TOOLS = new Map<string, ToolHit>([
  ["react", hit("frameworks", "React")],
  ["next", hit("frameworks", "Next.js")],
  ["vue", hit("frameworks", "Vue")],
  ["nuxt", hit("frameworks", "Nuxt")],
  ["svelte", hit("frameworks", "Svelte")],
  ["@angular/core", hit("frameworks", "Angular")],
  ["express", hit("frameworks", "Express")],
  ["fastify", hit("frameworks", "Fastify")],
  ["@nestjs/core", hit("frameworks", "NestJS")],
  ["@remix-run/react", hit("frameworks", "Remix")],
  ["electron", hit("frameworks", "Electron")],
  ["@tauri-apps/api", hit("frameworks", "Tauri")],
  ["tailwindcss", hit("frameworks", "Tailwind CSS")],
  ["vite", hit("buildTools", "Vite")],
  ["webpack", hit("buildTools", "webpack")],
  ["rollup", hit("buildTools", "Rollup")],
  ["esbuild", hit("buildTools", "esbuild")],
  ["@tauri-apps/cli", hit("buildTools", "Tauri CLI")],
  ["turbo", hit("buildTools", "Turborepo")],
  ["nx", hit("buildTools", "Nx")],
  ["vitest", hit("testTools", "Vitest")],
  ["jest", hit("testTools", "Jest")],
  ["@playwright/test", hit("testTools", "Playwright")],
  ["playwright", hit("testTools", "Playwright")],
  ["playwright-core", hit("testTools", "Playwright (core library)")],
  ["selenium-webdriver", hit("testTools", "Selenium WebDriver")],
  ["axe-core", hit("testTools", "axe-core")],
  ["cypress", hit("testTools", "Cypress")],
  ["mocha", hit("testTools", "Mocha")],
  ["eslint", hit("linters", "ESLint")],
  ["@biomejs/biome", hit("linters", "Biome")],
  ["prettier", hit("linters", "Prettier")],
  ["stylelint", hit("linters", "Stylelint")],
]);

const CARGO_TOOLS = new Map<string, ToolHit>([
  ["tauri", hit("frameworks", "Tauri")],
  ["tauri-build", hit("buildTools", "Tauri build")],
  ["axum", hit("frameworks", "Axum")],
  ["actix-web", hit("frameworks", "Actix Web")],
  ["rocket", hit("frameworks", "Rocket")],
  ["warp", hit("frameworks", "Warp")],
  ["leptos", hit("frameworks", "Leptos")],
  ["yew", hit("frameworks", "Yew")],
  ["bevy", hit("frameworks", "Bevy")],
  ["eframe", hit("frameworks", "egui")],
  ["proptest", hit("testTools", "proptest")],
  ["criterion", hit("testTools", "Criterion")],
  ["rstest", hit("testTools", "rstest")],
]);

const PYTHON_TOOLS = new Map<string, ToolHit>([
  ["django", hit("frameworks", "Django")],
  ["flask", hit("frameworks", "Flask")],
  ["fastapi", hit("frameworks", "FastAPI")],
  ["pytest", hit("testTools", "pytest")],
  ["hypothesis", hit("testTools", "Hypothesis")],
  ["ruff", hit("linters", "Ruff")],
  ["flake8", hit("linters", "flake8")],
  ["mypy", hit("linters", "mypy")],
  ["black", hit("linters", "Black")],
  ["pylint", hit("linters", "Pylint")],
]);

/** Build backends named in pyproject.toml, matched by substring of the backend string. */
const PYTHON_BACKENDS: ReadonlyArray<readonly [string, string]> = [
  ["setuptools", "setuptools"],
  ["hatchling", "Hatch"],
  ["poetry.core", "Poetry"],
  ["flit_core", "Flit"],
  ["maturin", "maturin"],
];

/** NuGet ids: exact match, or prefix match where the id is a family of packages. */
const NUGET_TOOLS: ReadonlyArray<{ id: string; prefix: boolean; tool: ToolHit }> = [
  { id: "microsoft.aspnetcore.", prefix: true, tool: hit("frameworks", "ASP.NET Core") },
  { id: "microsoft.entityframeworkcore", prefix: true, tool: hit("frameworks", "Entity Framework Core") },
  { id: "xunit", prefix: true, tool: hit("testTools", "xUnit") },
  { id: "nunit", prefix: false, tool: hit("testTools", "NUnit") },
  { id: "mstest.testframework", prefix: false, tool: hit("testTools", "MSTest") },
  { id: "microsoft.net.test.sdk", prefix: false, tool: hit("testTools", ".NET test SDK") },
  { id: "stylecop.analyzers", prefix: true, tool: hit("linters", "StyleCop") },
  { id: "microsoft.codeanalysis.netanalyzers", prefix: false, tool: hit("linters", ".NET analyzers") },
];

function nugetTool(lowerName: string): ToolHit | undefined {
  for (const entry of NUGET_TOOLS) {
    if (entry.prefix ? lowerName.startsWith(entry.id) : lowerName === entry.id) return entry.tool;
  }
  return undefined;
}

interface PathRule {
  test: (base: string, padded: string) => boolean;
  tool: ToolHit;
}

/** Recognised by file name alone. `base` is lower-case; `padded` is "/" + the path, for folder checks. */
const PATH_RULES: ReadonlyArray<PathRule> = [
  { test: (b) => b === "package.json", tool: hit("packageManagers", "npm") },
  { test: (b) => b === "package-lock.json", tool: hit("packageManagers", "npm") },
  { test: (b) => b === "yarn.lock", tool: hit("packageManagers", "yarn") },
  { test: (b) => b === "pnpm-lock.yaml", tool: hit("packageManagers", "pnpm") },
  { test: (b) => b === "bun.lock" || b === "bun.lockb", tool: hit("packageManagers", "bun") },
  { test: (b) => b === "cargo.toml" || b === "cargo.lock", tool: hit("packageManagers", "cargo") },
  { test: (b) => b === "poetry.lock", tool: hit("packageManagers", "poetry") },
  { test: (b) => b === "uv.lock", tool: hit("packageManagers", "uv") },
  { test: (b) => b === "pipfile.lock", tool: hit("packageManagers", "pipenv") },
  { test: (b) => isRequirementsFile(b), tool: hit("packageManagers", "pip") },
  {
    test: (b) => b === "packages.lock.json" || b === "directory.packages.props" || b.endsWith(".csproj"),
    tool: hit("packageManagers", "NuGet"),
  },
  { test: (b) => b === "pom.xml", tool: hit("packageManagers", "Maven") },
  { test: (b) => b === "pom.xml", tool: hit("buildTools", "Maven") },
  { test: (b) => GRADLE_FILES.has(b), tool: hit("packageManagers", "Gradle") },
  { test: (b) => GRADLE_FILES.has(b), tool: hit("buildTools", "Gradle") },
  { test: (b) => b === "mvnw" || b === "mvnw.cmd", tool: hit("buildTools", "Maven wrapper") },
  { test: (b) => b === "gradlew" || b === "gradlew.bat", tool: hit("buildTools", "Gradle wrapper") },
  { test: (b) => b === "checkstyle.xml", tool: hit("linters", "Checkstyle") },
  { test: (b) => b === "go.mod", tool: hit("packageManagers", "Go modules") },
  { test: (b) => b === "gemfile" || b === "gemfile.lock", tool: hit("packageManagers", "Bundler") },
  { test: (b) => b === "composer.lock", tool: hit("packageManagers", "Composer") },
  { test: (b) => b.startsWith("vite.config."), tool: hit("buildTools", "Vite") },
  { test: (b) => b.startsWith("webpack.config."), tool: hit("buildTools", "webpack") },
  { test: (b) => b.startsWith("rollup.config."), tool: hit("buildTools", "Rollup") },
  { test: (b) => b === "turbo.json", tool: hit("buildTools", "Turborepo") },
  { test: (b) => b === "nx.json", tool: hit("buildTools", "Nx") },
  { test: (b) => b === "makefile", tool: hit("buildTools", "Make") },
  { test: (b) => b === "tsconfig.json" || b.startsWith("tsconfig."), tool: hit("buildTools", "TypeScript compiler") },
  { test: (b) => b.endsWith(".csproj") || b.endsWith(".sln"), tool: hit("buildTools", "MSBuild") },
  { test: (b) => b.startsWith("vitest.config.") || b.startsWith("vitest.workspace."), tool: hit("testTools", "Vitest") },
  { test: (b) => b.startsWith("jest.config."), tool: hit("testTools", "Jest") },
  { test: (b) => b.startsWith("playwright.config."), tool: hit("testTools", "Playwright") },
  { test: (b) => b.startsWith("cypress.config."), tool: hit("testTools", "Cypress") },
  { test: (b) => b === "pytest.ini", tool: hit("testTools", "pytest") },
  { test: (b) => b.startsWith("karma.conf."), tool: hit("testTools", "Karma") },
  {
    test: (b) => b.startsWith("eslint.config.") || b === ".eslintrc" || b.startsWith(".eslintrc."),
    tool: hit("linters", "ESLint"),
  },
  { test: (b) => b === "biome.json" || b === "biome.jsonc", tool: hit("linters", "Biome") },
  {
    test: (b) => b.startsWith("prettier.config.") || b === ".prettierrc" || b.startsWith(".prettierrc."),
    tool: hit("linters", "Prettier"),
  },
  { test: (b) => b === ".editorconfig", tool: hit("linters", "EditorConfig") },
  { test: (b) => b === "ruff.toml" || b === ".ruff.toml", tool: hit("linters", "Ruff") },
  { test: (b) => b === "clippy.toml" || b === ".clippy.toml", tool: hit("linters", "Clippy") },
  { test: (b) => b === "mypy.ini", tool: hit("linters", "mypy") },
  { test: (b) => b === "tauri.conf.json", tool: hit("frameworks", "Tauri") },
  {
    test: (b, p) => p.includes("/.github/workflows/") && (b.endsWith(".yml") || b.endsWith(".yaml")),
    tool: hit("ci", "GitHub Actions"),
  },
  {
    test: (b, p) =>
      b === "azure-pipelines.yml" ||
      b === "azure-pipelines.yaml" ||
      p.includes("/azure-pipelines/") ||
      p.includes("/.azure/pipelines/"),
    tool: hit("ci", "Azure Pipelines"),
  },
  { test: (b) => b === ".gitlab-ci.yml", tool: hit("ci", "GitLab CI") },
  { test: (b) => b === "jenkinsfile", tool: hit("ci", "Jenkins") },
  { test: (b, p) => p.includes("/.circleci/") && (b.endsWith(".yml") || b.endsWith(".yaml")), tool: hit("ci", "CircleCI") },
  { test: (b) => b === "bitbucket-pipelines.yml", tool: hit("ci", "Bitbucket Pipelines") },
  { test: (b) => b === ".travis.yml", tool: hit("ci", "Travis CI") },
];

interface ProjectRule {
  test: (base: string) => boolean;
  kind: ProfileProjectKind;
}

const PROJECT_RULES: ReadonlyArray<ProjectRule> = [
  { test: (b) => b === "package.json", kind: "npm-package" },
  { test: (b) => b === "cargo.toml", kind: "cargo-crate" },
  { test: (b) => b === "pyproject.toml", kind: "python-project" },
  { test: (b) => b.endsWith(".csproj"), kind: "dotnet-project" },
  { test: (b) => b.endsWith(".sln"), kind: "dotnet-solution" },
  { test: (b) => b === "tauri.conf.json", kind: "tauri-config" },
  { test: (b) => b === "pom.xml", kind: "maven-project" },
  { test: (b) => GRADLE_FILES.has(b), kind: "gradle-project" },
];

interface EcosystemMarker {
  ecosystem: string;
  label: string;
  test: (base: string) => boolean;
}

/** Files that show a language's package ecosystem is present in the listing. */
const ECOSYSTEM_MARKERS: ReadonlyArray<EcosystemMarker> = [
  { ecosystem: "node", label: "package.json", test: (b) => b === "package.json" },
  { ecosystem: "cargo", label: "Cargo.toml", test: (b) => b === "cargo.toml" },
  {
    ecosystem: "dotnet",
    label: "a .NET project or solution file",
    test: (b) =>
      b.endsWith(".csproj") || b.endsWith(".fsproj") || b.endsWith(".vbproj") || b.endsWith(".sln") || b === "directory.packages.props",
  },
  {
    ecosystem: "python",
    label: "pyproject.toml, setup.py, Pipfile or a requirements file",
    test: (b) => b === "pyproject.toml" || b === "setup.py" || b === "pipfile" || isRequirementsFile(b),
  },
  { ecosystem: "jvm", label: "pom.xml or a Gradle build file", test: (b) => b === "pom.xml" || GRADLE_FILES.has(b) },
  { ecosystem: "go", label: "go.mod", test: (b) => b === "go.mod" },
  { ecosystem: "ruby", label: "Gemfile", test: (b) => b === "gemfile" },
  { ecosystem: "php", label: "composer.json", test: (b) => b === "composer.json" },
  { ecosystem: "swift", label: "Package.swift", test: (b) => b === "package.swift" },
  {
    ecosystem: "native",
    label: "CMakeLists.txt, Makefile, meson.build or configure.ac",
    test: (b) => b === "cmakelists.txt" || b === "makefile" || b === "meson.build" || b === "configure.ac",
  },
];

/** Names are compared in lower case with "_" as "-" (crate names treat them alike). */
function normalizeCrateName(name: string): string {
  return name.toLowerCase().split("_").join("-");
}

/** PEP 503 style: lower case, runs of "." and "_" become "-". */
function normalizePythonName(name: string): string {
  return name.toLowerCase().split("_").join("-").split(".").join("-");
}

// ---------------------------------------------------------------------------
// Detection from names
// ---------------------------------------------------------------------------

function detectByPath(findings: Findings, path: string): void {
  const base = basename(path).toLowerCase();
  const padded = `/${path}`;
  for (const rule of PATH_RULES) {
    if (rule.test(base, padded)) addTool(findings, rule.tool, path);
  }
  for (const rule of PROJECT_RULES) {
    if (rule.test(base)) {
      setProject(findings, path, rule.kind);
      break;
    }
  }
  for (const marker of ECOSYSTEM_MARKERS) {
    if (marker.test(base)) findings.ecosystems.add(marker.ecosystem);
  }
  const testEcosystem = testFileEcosystem(path);
  if (testEcosystem !== undefined) {
    const list = findings.testFiles.get(testEcosystem) ?? [];
    if (list.length < MAX_EVIDENCE_PER_ITEM) list.push(path);
    findings.testFiles.set(testEcosystem, list);
  }
}

/**
 * The ecosystem a test file belongs to, from its name and folder only. Files are
 * never read, and scripts are never read. Undefined when the file is not a test file.
 * Java and C# names are matched in their own case (AppTest.java, OrderTests.cs).
 */
function testFileEcosystem(path: string): string | undefined {
  const original = basename(path);
  const base = original.toLowerCase();
  const padded = `/${path}`;
  if (NODE_TEST_SUFFIXES.some((suffix) => base.endsWith(suffix))) return "node";
  if (base.endsWith("_test.go")) return "go";
  if (base.endsWith(".py") && (base.startsWith("test_") || base.endsWith("_test.py"))) return "python";
  if (original.endsWith("Tests.cs")) return "dotnet";
  if (base.endsWith(".rs") && padded.includes("/tests/")) return "cargo";
  if (base.endsWith(".java") || base.endsWith(".kt")) {
    if (padded.includes("/src/test/") || /(Test|Tests)\.(java|kt)$/.test(original)) return "jvm";
  }
  return undefined;
}

/** Run after every manifest is read: a language with files but no ecosystem marker makes the profile partial. */
function checkManifestCoverage(findings: Findings): void {
  for (const language of findings.languages.keys()) {
    const ecosystem = LANGUAGE_ECOSYSTEM.get(language);
    if (ecosystem === undefined || findings.ecosystems.has(ecosystem)) continue;
    const label = ECOSYSTEM_MARKERS.find((marker) => marker.ecosystem === ecosystem)?.label ?? ecosystem;
    addNote(findings, `${language} files were found, but no ${label} was listed, so the tool lists may be incomplete.`);
    findings.partial = true;
  }
}

/**
 * For each ecosystem with test files found by name, the note is added unless a
 * runner for that same ecosystem is declared. The test files are evidence only.
 */
function applyTestRunnerFallback(findings: Findings): void {
  const declared = [...findings.buckets.testTools.keys()];
  for (const [ecosystem, files] of findings.testFiles) {
    const runners = RUNNERS_BY_ECOSYSTEM.get(ecosystem) ?? new Set<string>();
    if (declared.some((label) => runners.has(label))) continue;
    for (const path of files) addEvidence(findings.buckets.testTools, TEST_RUNNER_UNKNOWN, path);
  }
}

function readManifest(findings: Findings, path: string, text: string): void {
  if (text.length > MAX_MANIFEST_CHARS) {
    manifestProblem(findings, path, "is larger than the reading limit, so it was not read");
    return;
  }
  const base = basename(path).toLowerCase();
  if (base === "package.json") {
    readPackageJson(findings, path, text);
  } else if (base === "cargo.toml") {
    const doc = parseTomlLite(text);
    if (doc.ok) readCargo(findings, path, doc.value);
    else manifestProblem(findings, path, doc.reason);
  } else if (base === "pyproject.toml") {
    const doc = parseTomlLite(text);
    if (doc.ok) readPyproject(findings, path, doc.value);
    else manifestProblem(findings, path, doc.reason);
  } else if (base.endsWith(".sln")) {
    readSolution(findings, path, text);
  } else if (base.endsWith(".csproj") || base === "directory.packages.props") {
    readDotnetProject(findings, path, text);
  } else if (isRequirementsFile(base)) {
    readRequirements(findings, path, text);
  } else if (base === "tauri.conf.json") {
    const doc = parseObject(text);
    if (!doc.ok) manifestProblem(findings, path, doc.reason);
  } else if (base === "pom.xml") {
    readPom(findings, path, text);
  } else if (GRADLE_FILES.has(base)) {
    readGradle(findings, path, text);
  }
}

function parseObject(text: string): Result<Record<string, unknown>> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return bad("is not valid JSON");
  }
  return isRecord(value) ? ok(value) : bad("is not a JSON object");
}

// ---------------------------------------------------------------------------
// package.json
// ---------------------------------------------------------------------------

function readPackageJson(findings: Findings, path: string, text: string): void {
  const parsed = parseObject(text);
  if (!parsed.ok) {
    manifestProblem(findings, path, parsed.reason);
    return;
  }
  const root = parsed.value;
  const names: string[] = [];
  for (const key of ["dependencies", "devDependencies"] as const) {
    const section = root[key];
    if (section === undefined) continue;
    if (!isRecord(section)) {
      manifestProblem(findings, path, `has a ${key} entry that is not an object`);
      continue;
    }
    // Only key names are read. Values (versions) and "scripts" are never used or echoed.
    for (const name of capped(Object.keys(section), MAX_DEPENDENCIES_PER_MANIFEST, findings, path)) names.push(name);
  }
  for (const name of names) {
    // JSON.parse keeps a "__proto__" key as plain data. It is not a package, so it is skipped.
    if (name === "__proto__" || name.length > MAX_NAME_CHARS) continue;
    const tool = NPM_TOOLS.get(name);
    if (tool !== undefined) addTool(findings, tool, path);
  }
  if (root["workspaces"] !== undefined) setProject(findings, path, "npm-workspace-root");
  const packageManager = root["packageManager"];
  if (typeof packageManager === "string") {
    const name = (packageManager.split("@")[0] ?? "").toLowerCase();
    if (NPM_PACKAGE_MANAGERS.has(name)) addEvidence(findings.buckets.packageManagers, name, path);
  }
}

// ---------------------------------------------------------------------------
// Cargo.toml and pyproject.toml (small line-based TOML reader)
// ---------------------------------------------------------------------------

interface TomlEntry {
  section: string;
  key: string;
  /** Quoted strings found in the value, in order. */
  strings: string[];
}

interface TomlDoc {
  sections: Set<string>;
  entries: TomlEntry[];
}

interface ValueScan {
  buf: string;
  pos: number;
  depth: number;
  quote: string;
  start: number;
  strings: string[];
  started: boolean;
}

function newScan(buf: string): ValueScan {
  return { buf, pos: 0, depth: 0, quote: "", start: 0, strings: [], started: false };
}

/**
 * Scans a TOML value from where the last call stopped. Brackets inside strings
 * (extras such as "requests[security]") do not count. Linear in the value length.
 */
function scanValue(scan: ValueScan): "complete" | "incomplete" | "error" {
  const buf = scan.buf;
  let i = scan.pos;
  while (i < buf.length) {
    const ch = buf.charAt(i);
    if (scan.quote !== "") {
      if (scan.quote.length === 3) {
        if (buf.startsWith(scan.quote, i)) {
          scan.strings.push(buf.slice(scan.start, i));
          scan.quote = "";
          i += 3;
          continue;
        }
      } else if (ch === "\\" && scan.quote === '"') {
        i += 2;
        continue;
      } else if (ch === scan.quote) {
        scan.strings.push(buf.slice(scan.start, i));
        scan.quote = "";
        i++;
        continue;
      }
      i++;
      continue;
    }
    if (ch === "#") {
      const newline = buf.indexOf("\n", i);
      i = newline < 0 ? buf.length : newline;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = ch + ch + ch;
      scan.quote = buf.startsWith(triple, i) ? triple : ch;
      scan.start = i + scan.quote.length;
      i = scan.start;
      scan.started = true;
      continue;
    }
    if (ch === "[" || ch === "{") {
      scan.depth++;
      scan.started = true;
    } else if (ch === "]" || ch === "}") {
      scan.depth--;
      if (scan.depth < 0) return "error";
      scan.started = true;
    } else if (ch.trim() !== "") {
      scan.started = true;
    }
    i++;
  }
  scan.pos = i;
  if (scan.quote !== "" || scan.depth > 0) return "incomplete";
  return scan.started ? "complete" : "error";
}

function stripQuotes(text: string): string {
  return text.replace(/["']/g, "");
}

/** Reads table headers, key = value pairs and multi-line arrays. Returns a fixed-phrase reason on failure. */
function parseTomlLite(text: string): Result<TomlDoc> {
  const lines = text.split("\n");
  if (lines.length > MAX_MANIFEST_LINES) return bad("is larger than the reading limit, so it was not read");
  const doc: TomlDoc = { sections: new Set<string>(), entries: [] };
  let section = "";
  let pending: { key: string; scan: ValueScan } | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (pending !== null) {
      pending.scan.buf += `\n${line}`;
      if (pending.scan.buf.length > MAX_TOML_VALUE_CHARS) return bad("has a value that is larger than the reading limit");
      const state = scanValue(pending.scan);
      if (state === "error") return bad("has a value that is not valid");
      if (state === "complete") {
        doc.entries.push({ section, key: pending.key, strings: pending.scan.strings });
        pending = null;
      }
      continue;
    }
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const close = line.indexOf("]");
      if (close < 0) return bad("has a table header that is not closed");
      section = stripQuotes(line.slice(line.startsWith("[[") ? 2 : 1, close)).trim();
      doc.sections.add(section);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) return bad("has a line that is not a table header or key = value");
    const key = stripQuotes(line.slice(0, eq).trim());
    const scan = newScan(line.slice(eq + 1));
    const state = scanValue(scan);
    if (state === "error") return bad("has a value that is not valid");
    if (state === "complete") doc.entries.push({ section, key, strings: scan.strings });
    else pending = { key, scan };
  }
  if (pending !== null) return bad("ends inside a value");
  return ok(doc);
}

function lastPart(section: string): string {
  return section.slice(section.lastIndexOf(".") + 1);
}

function readCargo(findings: Findings, path: string, doc: TomlDoc): void {
  if (doc.sections.has("workspace")) setProject(findings, path, "cargo-workspace-root");
  if (doc.sections.has("lints.clippy") || doc.sections.has("workspace.lints.clippy")) {
    addEvidence(findings.buckets.linters, "Clippy", path);
  }
  // Table form, for example [dependencies.serde]: the crate name is the last part of the header.
  for (const name of doc.sections) {
    const parts = name.split(".");
    if (parts.length >= 2 && CARGO_DEP_SECTIONS.has(parts[parts.length - 2] ?? "")) {
      applyCrate(findings, parts[parts.length - 1] ?? "", path);
    }
  }
  for (const entry of capped(doc.entries, MAX_DEPENDENCIES_PER_MANIFEST, findings, path)) {
    if (CARGO_DEP_SECTIONS.has(lastPart(entry.section))) applyCrate(findings, entry.key, path);
  }
}

function applyCrate(findings: Findings, rawName: string, path: string): void {
  const name = normalizeCrateName(rawName);
  if (name === "" || name.length > MAX_NAME_CHARS) return;
  const tool = CARGO_TOOLS.get(name);
  if (tool !== undefined) addTool(findings, tool, path);
}

function readPyproject(findings: Findings, path: string, doc: TomlDoc): void {
  const sections = doc.sections;
  if (sections.has("tool.poetry")) addEvidence(findings.buckets.packageManagers, "poetry", path);
  if (sections.has("tool.uv")) addEvidence(findings.buckets.packageManagers, "uv", path);
  if (sections.has("tool.pytest.ini_options")) addEvidence(findings.buckets.testTools, "pytest", path);
  if (sections.has("tool.mypy")) addEvidence(findings.buckets.linters, "mypy", path);
  if (sections.has("tool.black")) addEvidence(findings.buckets.linters, "Black", path);
  if ([...sections].some((name) => name === "tool.ruff" || name.startsWith("tool.ruff."))) {
    addEvidence(findings.buckets.linters, "Ruff", path);
  }
  for (const entry of capped(doc.entries, MAX_DEPENDENCIES_PER_MANIFEST, findings, path)) {
    if (
      (entry.section === "project" && entry.key === "dependencies") ||
      entry.section === "project.optional-dependencies" ||
      entry.section === "dependency-groups"
    ) {
      for (const spec of entry.strings) applyPython(findings, pep508Name(spec), path);
    } else if (entry.section === "build-system" && entry.key === "build-backend") {
      const backend = entry.strings[0] ?? "";
      for (const [needle, label] of PYTHON_BACKENDS) {
        if (backend.includes(needle)) addEvidence(findings.buckets.buildTools, label, path);
      }
    } else if (PYTHON_DEP_SECTIONS.has(lastPart(entry.section)) && entry.key !== "python") {
      applyPython(findings, entry.key, path);
    }
  }
}

function isNameChar(ch: string): boolean {
  return /^[A-Za-z0-9._-]$/.test(ch);
}

/** The project name at the start of a PEP 508 requirement such as "requests[security]>=2". */
function pep508Name(spec: string): string {
  const text = spec.trim();
  let end = 0;
  while (end < text.length && isNameChar(text.charAt(end))) end++;
  return normalizePythonName(text.slice(0, end));
}

function applyPython(findings: Findings, name: string, path: string): void {
  if (name === "" || name.length > MAX_NAME_CHARS) return;
  const tool = PYTHON_TOOLS.get(name);
  if (tool !== undefined) addTool(findings, tool, path);
}

function readRequirements(findings: Findings, path: string, text: string): void {
  const lines = text.split("\n");
  for (const raw of capped(lines, MAX_MANIFEST_LINES, findings, path)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("-")) continue;
    applyPython(findings, pep508Name(line), path);
  }
}

// ---------------------------------------------------------------------------
// .NET: *.csproj, Directory.Packages.props (linear scanner) and *.sln (line reader)
// ---------------------------------------------------------------------------

interface XmlTag {
  name: string;
  attrs: Map<string, string>;
}

interface XmlElement extends XmlTag {
  /** Index of the enclosing element in the scanned list, or -1 at the top level. */
  parent: number;
  /** Direct text of this element (text of child elements is not included), trimmed and capped. */
  text: string;
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

/** Index of the ">" that closes a tag, skipping quoted attribute values. -1 if none. */
function findTagEnd(text: string, from: number): number {
  let quote = "";
  for (let i = from; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quote !== "") {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function parseTagBody(body: string): Result<XmlTag> {
  const n = body.length;
  let i = 0;
  while (i < n && !isSpace(body.charAt(i)) && body.charAt(i) !== "/") i++;
  const name = body.slice(0, i);
  if (name === "") return bad("has an empty tag name");
  const attrs = new Map<string, string>();
  for (;;) {
    while (i < n && isSpace(body.charAt(i))) i++;
    if (i >= n || body.charAt(i) === "/") break;
    const nameStart = i;
    while (i < n && body.charAt(i) !== "=" && !isSpace(body.charAt(i))) i++;
    const attrName = body.slice(nameStart, i);
    while (i < n && isSpace(body.charAt(i))) i++;
    if (body.charAt(i) !== "=") return bad("has an attribute without a value");
    i++;
    while (i < n && isSpace(body.charAt(i))) i++;
    const quote = body.charAt(i);
    if (quote !== '"' && quote !== "'") return bad("has an attribute value that is not quoted");
    const close = body.indexOf(quote, i + 1);
    if (close < 0) return bad("has an attribute value that is not closed");
    const value = body.slice(i + 1, close);
    i = close + 1;
    if (attrName === "") return bad("has an empty attribute name");
    if (attrs.size < MAX_XML_ATTRS && value.length <= MAX_XML_ATTR_VALUE_CHARS) attrs.set(attrName, value);
  }
  return ok({ name, attrs });
}

/**
 * Linear XML scanner for project files. It keeps element names and attributes only.
 * Declarations such as DOCTYPE are refused, so entities are never expanded and
 * attribute values are used as raw text.
 */
/** Adds text to the innermost open element, up to the cap. Whitespace-only text is ignored. */
function captureText(elements: XmlElement[], stack: number[], between: string): void {
  const top = stack[stack.length - 1];
  if (top === undefined) return;
  const element = elements[top];
  const trimmed = between.trim();
  if (element === undefined || trimmed === "" || element.text.length >= MAX_XML_TEXT_CHARS) return;
  element.text = (element.text + trimmed).slice(0, MAX_XML_TEXT_CHARS);
}

function scanXml(text: string): Result<XmlElement[]> {
  const elements: XmlElement[] = [];
  const stack: number[] = [];
  let i = 0;
  for (;;) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    captureText(elements, stack, text.slice(i, lt));
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) return bad("has a comment that is not closed");
      i = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) return bad("has a CDATA section that is not closed");
      i = end + 3;
      continue;
    }
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) return bad("has a processing instruction that is not closed");
      i = end + 2;
      continue;
    }
    if (text.startsWith("<!", lt)) return bad("has a declaration such as DOCTYPE, which is not supported");
    const gt = findTagEnd(text, lt + 1);
    if (gt < 0) return bad("has a tag that is not closed");
    const body = text.slice(lt + 1, gt);
    i = gt + 1;
    if (body.startsWith("/")) {
      const openIndex = stack.pop();
      const open = openIndex === undefined ? undefined : elements[openIndex];
      if (open === undefined || open.name !== body.slice(1).trim()) return bad("has a closing tag that does not match");
      continue;
    }
    const parsed = parseTagBody(body);
    if (!parsed.ok) return bad(parsed.reason);
    if (elements.length >= MAX_XML_ELEMENTS) return bad("has more elements than the reading limit");
    const parent = stack[stack.length - 1] ?? -1;
    elements.push({ name: parsed.value.name, attrs: parsed.value.attrs, parent, text: "" });
    if (!body.endsWith("/")) {
      stack.push(elements.length - 1);
      if (stack.length > MAX_XML_DEPTH) return bad("is nested more deeply than the reading limit");
    }
  }
  if (stack.length > 0) return bad("has an element that is not closed");
  return ok(elements);
}

function readDotnetProject(findings: Findings, path: string, text: string): void {
  const scanned = scanXml(text);
  if (!scanned.ok) {
    manifestProblem(findings, path, `is not well-formed XML and ${scanned.reason}`);
    return;
  }
  for (const element of capped(scanned.value, MAX_XML_ELEMENTS, findings, path)) {
    if (element.name === "Project") {
      if (element.attrs.get("Sdk") === "Microsoft.NET.Sdk.Web") addEvidence(findings.buckets.frameworks, "ASP.NET Core", path);
    } else if (element.name === "PackageReference" || element.name === "PackageVersion") {
      const include = element.attrs.get("Include");
      if (include === undefined || include.length > MAX_NAME_CHARS) continue;
      const tool = nugetTool(include.toLowerCase());
      if (tool !== undefined) addTool(findings, tool, path);
    }
  }
}

/** Returns the quoted strings in a line, at most `limit` of them. */
function quotedStrings(line: string, limit: number): string[] {
  const out: string[] = [];
  let from = 0;
  while (out.length < limit) {
    const open = line.indexOf('"', from);
    if (open < 0) break;
    const close = line.indexOf('"', open + 1);
    if (close < 0) break;
    out.push(line.slice(open + 1, close));
    from = close + 1;
  }
  return out;
}

/** Resolves a relative path such as "..\\Lib\\Lib.csproj" against a folder. Null if it leaves the repository. */
function joinRelative(dir: string, rel: string): string | null {
  const parts = dir === "" ? [] : dir.split("/");
  for (const segment of rel.replace(/\\/g, "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.length === 0 ? null : parts.join("/");
}

function readSolution(findings: Findings, path: string, text: string): void {
  const lines = text.split("\n");
  for (const raw of capped(lines, MAX_MANIFEST_LINES, findings, path)) {
    const line = raw.trim();
    if (!line.startsWith("Project(")) continue;
    // Project("{type}") = "Name", "relative\\path.csproj", "{guid}": the path is the third quoted string.
    const quoted = quotedStrings(line, 3);
    const rel = quoted[2];
    if (rel === undefined) continue;
    const lower = rel.toLowerCase();
    if (!(lower.endsWith(".csproj") || lower.endsWith(".fsproj") || lower.endsWith(".vbproj"))) continue;
    const full = joinRelative(dirname(path), rel);
    if (full !== null && full.length <= MAX_PATH_LENGTH) addProjectIfAbsent(findings, full, "dotnet-project");
  }
}

// ---------------------------------------------------------------------------
// Java and Kotlin: pom.xml (linear XML scanner) and Gradle (approximate)
// ---------------------------------------------------------------------------

/**
 * Tools for a Maven or Gradle coordinate. Group and artifact are lower-case; group may be "" for a bare plugin artifact.
 * A coordinate can name more than one tool. spring-boot-starter-test is Spring Boot Test only: JUnit and
 * Mockito come to the project transitively and are not claimed from it.
 */
function javaTools(group: string, artifact: string): ToolHit[] {
  const tools: ToolHit[] = [];
  if (group.startsWith("org.springframework")) tools.push(hit("frameworks", "Spring"));
  if (group === "org.springframework.boot" && artifact === "spring-boot-starter-test") {
    tools.push(hit("testTools", "Spring Boot Test"));
  }
  if (group === "junit" || group.startsWith("org.junit")) tools.push(hit("testTools", "JUnit"));
  if (group.startsWith("org.testng")) tools.push(hit("testTools", "TestNG"));
  if (group.startsWith("org.mockito")) tools.push(hit("testTools", "Mockito"));
  if ((group === "com.puppycrawl.tools" && artifact === "checkstyle") || artifact === "maven-checkstyle-plugin") {
    tools.push(hit("linters", "Checkstyle"));
  }
  if (group.startsWith("com.github.spotbugs") || artifact === "spotbugs-maven-plugin") tools.push(hit("linters", "SpotBugs"));
  if (group.startsWith("net.sourceforge.pmd") || artifact === "maven-pmd-plugin") tools.push(hit("linters", "PMD"));
  if (group.startsWith("com.diffplug.spotless") || artifact === "spotless-maven-plugin") tools.push(hit("linters", "Spotless"));
  return tools;
}

function readPom(findings: Findings, path: string, text: string): void {
  const scanned = scanXml(text);
  if (!scanned.ok) {
    manifestProblem(findings, path, `is not well-formed XML and ${scanned.reason}`);
    return;
  }
  const elements = scanned.value;
  const childrenOf = new Map<number, XmlElement[]>();
  for (const element of elements) {
    if (element.parent < 0) continue;
    const list = childrenOf.get(element.parent);
    if (list === undefined) childrenOf.set(element.parent, [element]);
    else list.push(element);
  }
  elements.forEach((element, index) => {
    if (!POM_COORDINATE_PARENTS.has(element.name)) return;
    const children = childrenOf.get(index) ?? [];
    const group = children.find((child) => child.name === "groupId")?.text.toLowerCase() ?? "";
    const artifact = children.find((child) => child.name === "artifactId")?.text.toLowerCase() ?? "";
    for (const tool of javaTools(group, artifact)) addTool(findings, tool, path);
  });
}

/** Quoted strings on one line, single or double quoted, at most MAX_GRADLE_VALUES_PER_LINE. */
function quotedValues(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length && out.length < MAX_GRADLE_VALUES_PER_LINE) {
    const ch = line.charAt(i);
    if (ch !== '"' && ch !== "'") {
      i++;
      continue;
    }
    const close = line.indexOf(ch, i + 1);
    if (close < 0) break;
    out.push(line.slice(i + 1, close));
    i = close + 1;
  }
  return out;
}

/** A group or artifact token: only characters that cannot be Gradle expressions. */
function isCoordinate(token: string): boolean {
  if (token === "" || token.length > MAX_NAME_CHARS) return false;
  for (const ch of token) {
    if (!isNameChar(ch)) return false;
  }
  return true;
}

/** "group:artifact[:version]" or a plugin id such as "com.diffplug.spotless". Never evaluated. */
function gradleTools(value: string): ToolHit[] {
  const parts = value.split(":");
  if (parts.length === 1) {
    // A bare word does not identify a tool; a dotted plugin id does.
    return value.includes(".") && isCoordinate(value) ? javaTools(value.toLowerCase(), "") : [];
  }
  if (parts.length > 4) return [];
  const group = parts[0] ?? "";
  const artifact = parts[1] ?? "";
  if (!isCoordinate(group) || !isCoordinate(artifact)) return [];
  return javaTools(group.toLowerCase(), artifact.toLowerCase());
}

function readGradle(findings: Findings, path: string, text: string): void {
  addNote(findings, `${path}: Gradle files are read approximately. Only quoted group:artifact strings are used; nothing is evaluated.`);
  let values = 0;
  for (const raw of capped(text.split("\n"), MAX_MANIFEST_LINES, findings, path)) {
    for (const value of quotedValues(raw)) {
      values++;
      if (values > MAX_GRADLE_VALUES) {
        manifestProblem(findings, path, "has more quoted strings than the reading limit, so the rest was not read");
        return;
      }
      for (const tool of gradleTools(value)) addTool(findings, tool, path);
    }
  }
}
