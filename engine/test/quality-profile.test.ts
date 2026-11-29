import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isManifestPath,
  MAX_EVIDENCE_PER_ITEM,
  MAX_MANIFEST_CHARS,
  readProfile,
  type ManifestText,
  type ProfileItem,
  type RepoProfile,
} from "../src/quality/profile.ts";

function profileOf(paths: string[], manifests: ManifestText[] = [], truncated = false): RepoProfile {
  return readProfile({ paths, manifests, truncated });
}

function namesOf(items: ProfileItem[]): string[] {
  return items.map((item) => item.name);
}

function itemNamed(items: ProfileItem[], name: string): ProfileItem | undefined {
  return items.find((item) => item.name === name);
}

test("no listed paths gives not_measured with empty lists", () => {
  const profile = profileOf([]);
  assert.equal(profile.status, "not_measured");
  assert.deepEqual(profile.languages, []);
  assert.deepEqual(profile.frameworks, []);
  assert.deepEqual(profile.projects, []);
  assert.ok(profile.notes.some((note) => note.includes("nothing was measured")));
});

test("paths that are all in dependency folders are not measured", () => {
  const profile = profileOf(["node_modules/react/index.js", "dist/app.js", "node_modules/vite.config.ts"]);
  assert.equal(profile.status, "not_measured");
  assert.deepEqual(profile.languages, []);
});

test("a package.json workspace with config files is measured and keeps script text out", () => {
  const paths = [
    "package.json",
    "packages/web/package.json",
    "vite.config.ts",
    "vitest.config.ts",
    "eslint.config.js",
    "pnpm-lock.yaml",
    ".github/workflows/ci.yml",
    "src/app.tsx",
    "src/util.ts",
    "src/main.js",
  ];
  const root = JSON.stringify({
    name: "example-app",
    packageManager: "pnpm@9.1.0",
    workspaces: ["packages/*"],
    scripts: { test: "echo secret-token-xyz" },
    dependencies: { react: "18.2.0", "@tauri-apps/api": "2" },
    devDependencies: { vitest: "1", eslint: "9", "@playwright/test": "1", vite: "5" },
  });
  const profile = profileOf(paths, [
    { path: "package.json", text: root },
    { path: "packages/web/package.json", text: '{"name":"web"}' },
  ]);

  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["React", "Tauri"]);
  assert.deepEqual(namesOf(profile.buildTools), ["Vite"]);
  assert.deepEqual(namesOf(profile.testTools), ["Playwright", "Vitest"]);
  assert.deepEqual(namesOf(profile.linters), ["ESLint"]);
  assert.deepEqual(namesOf(profile.packageManagers), ["npm", "pnpm"]);
  assert.deepEqual(itemNamed(profile.ci, "GitHub Actions")?.evidence, [".github/workflows/ci.yml"]);
  // Path-based evidence is recorded first, then manifest evidence, in listing order.
  assert.deepEqual(itemNamed(profile.testTools, "Vitest")?.evidence, ["vitest.config.ts", "package.json"]);
  assert.deepEqual(profile.projects, [
    { path: "package.json", kind: "npm-workspace-root" },
    { path: "packages/web/package.json", kind: "npm-package" },
  ]);
  assert.deepEqual(profile.languages, [
    { name: "TypeScript", files: 4 },
    { name: "JavaScript", files: 2 },
  ]);
  const serialized = JSON.stringify(profile);
  assert.equal(serialized.includes("secret-token-xyz"), false);
  assert.equal(serialized.includes("echo"), false);
});

test("a malformed package.json makes the profile partial and its deps are not counted", () => {
  const profile = profileOf(["package.json", "src/index.ts"], [
    { path: "package.json", text: '{"dependencies":{"react":"18"}' },
  ]);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.frameworks, []);
  assert.ok(profile.notes.some((note) => note.startsWith("package.json: is not valid JSON")));
});

test("a package.json whose dependencies are not an object is partial", () => {
  const profile = profileOf(["package.json"], [{ path: "package.json", text: '{"dependencies":[]}' }]);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.frameworks, []);
});

test("a __proto__ dependency key is ignored and does not reach the output", () => {
  const profile = profileOf(["package.json"], [
    { path: "package.json", text: '{"dependencies":{"__proto__":"1.0.0","react":"18"}}' },
  ]);
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["React"]);
  assert.equal(JSON.stringify(profile).includes("__proto__"), false);
});

test("Cargo.toml workspace with multi-line arrays and table-form deps is measured", () => {
  const cargo = [
    "[workspace]",
    "members = [",
    '  "crates/core",  # the core crate',
    '  "crates/cli",',
    "]",
    "",
    "[workspace.dependencies]",
    'tauri = "2"',
    'serde = "1"',
    "",
    "[dependencies.axum]",
    'version = "0.7"',
    "",
    "[dev-dependencies]",
    'proptest = "1"',
    "",
    "[workspace.lints.clippy]",
    'pedantic = "warn"',
  ].join("\n");
  const profile = profileOf(
    ["Cargo.toml", "Cargo.lock", "clippy.toml", "crates/core/Cargo.toml", "src/main.rs", "src/lib.rs"],
    [
      { path: "Cargo.toml", text: cargo },
      { path: "crates/core/Cargo.toml", text: '[package]\nname = "example-core"\n' },
    ],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["Axum", "Tauri"]);
  assert.deepEqual(namesOf(profile.testTools), ["proptest"]);
  assert.deepEqual(namesOf(profile.linters), ["Clippy"]);
  assert.deepEqual(itemNamed(profile.linters, "Clippy")?.evidence, ["clippy.toml", "Cargo.toml"]);
  assert.deepEqual(namesOf(profile.packageManagers), ["cargo"]);
  assert.deepEqual(profile.projects, [
    { path: "Cargo.toml", kind: "cargo-workspace-root" },
    { path: "crates/core/Cargo.toml", kind: "cargo-crate" },
  ]);
  assert.deepEqual(profile.languages, [
    { name: "Rust", files: 2 },
  ]);
});

test("an unclosed Cargo table header or array makes the profile partial", () => {
  const header = profileOf(["Cargo.toml"], [{ path: "Cargo.toml", text: "[dependencies\ntokio = 1" }]);
  assert.equal(header.status, "partial");
  const array = profileOf(["Cargo.toml"], [{ path: "Cargo.toml", text: "members = [\n  \"a\"," }]);
  assert.equal(array.status, "partial");
  assert.ok(array.notes.some((note) => note.includes("ends inside a value")));
});

test(".NET project, props file and solution are read with a linear scanner", () => {
  const csproj = [
    '<Project Sdk="Microsoft.NET.Sdk.Web">',
    "  <!-- comment -->",
    "  <ItemGroup>",
    '    <PackageReference Include="xunit" Version="2.9.0" />',
    '    <PackageReference Include="Microsoft.AspNetCore.OpenApi" />',
    "  </ItemGroup>",
    "</Project>",
  ].join("\n");
  const props = [
    "<Project>",
    "  <ItemGroup>",
    '    <PackageVersion Include="StyleCop.Analyzers" Version="1.2.0" />',
    "  </ItemGroup>",
    "</Project>",
  ].join("\n");
  const sln = [
    "Microsoft Visual Studio Solution File, Format Version 12.00",
    'Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Api", "src\\Api\\Api.csproj", "{1234}"',
    "EndProject",
  ].join("\n");
  const profile = profileOf(
    ["src/Api/Api.csproj", "Directory.Packages.props", "App.sln", "src/Api/Program.cs"],
    [
      { path: "src/Api/Api.csproj", text: csproj },
      { path: "Directory.Packages.props", text: props },
      { path: "App.sln", text: sln },
    ],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["ASP.NET Core"]);
  assert.deepEqual(namesOf(profile.testTools), ["xUnit"]);
  assert.deepEqual(namesOf(profile.linters), ["StyleCop"]);
  assert.deepEqual(namesOf(profile.buildTools), ["MSBuild"]);
  assert.deepEqual(namesOf(profile.packageManagers), ["NuGet"]);
  assert.deepEqual(profile.projects, [
    { path: "App.sln", kind: "dotnet-solution" },
    { path: "src/Api/Api.csproj", kind: "dotnet-project" },
  ]);
});

test("a solution lists project paths that are not in the listing", () => {
  const sln = 'Project("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Lib", "..\\Shared\\Lib.csproj", "{1}"';
  const profile = profileOf(["src/App/App.sln"], [{ path: "src/App/App.sln", text: sln }]);
  assert.equal(profile.status, "measured");
  assert.deepEqual(profile.projects, [
    { path: "src/App/App.sln", kind: "dotnet-solution" },
    { path: "src/Shared/Lib.csproj", kind: "dotnet-project" },
  ]);
});

test("DOCTYPE, mismatched tags and unclosed tags are refused and make the profile partial", () => {
  const doctype = profileOf(["Bad.csproj"], [
    { path: "Bad.csproj", text: '<!DOCTYPE Project [<!ENTITY x "y">]><Project Sdk="Microsoft.NET.Sdk.Web"/>' },
  ]);
  assert.equal(doctype.status, "partial");
  assert.deepEqual(doctype.frameworks, []);
  assert.ok(doctype.notes.some((note) => note.includes("DOCTYPE")));

  const mismatched = profileOf(["Bad.csproj"], [
    { path: "Bad.csproj", text: '<Project><PackageReference Include="xunit"></Project>' },
  ]);
  assert.equal(mismatched.status, "partial");
  assert.deepEqual(mismatched.testTools, []);

  const unclosed = profileOf(["Bad.csproj"], [{ path: "Bad.csproj", text: '<Project><ItemGroup>' }]);
  assert.equal(unclosed.status, "partial");
});

test("pyproject.toml with extras, optional groups and a backend is measured", () => {
  const pyproject = [
    "[build-system]",
    'requires = ["setuptools>=68"]',
    'build-backend = "setuptools.build_meta"',
    "",
    "[project]",
    'name = "example-service"',
    "dependencies = [",
    '  "django>=5.0",',
    '  "requests[security]>=2.31",   # brackets inside a string',
    '  "Flask_Login",',
    "]",
    "",
    "[project.optional-dependencies]",
    'dev = ["pytest>=8", "ruff"]',
    "",
    "[tool.ruff]",
    "line-length = 100",
  ].join("\n");
  const profile = profileOf(
    ["pyproject.toml", "src/app/main.py", "tests/test_main.py"],
    [{ path: "pyproject.toml", text: pyproject }],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["Django"]);
  assert.deepEqual(namesOf(profile.testTools), ["pytest"]);
  assert.deepEqual(namesOf(profile.linters), ["Ruff"]);
  assert.deepEqual(namesOf(profile.buildTools), ["setuptools"]);
  assert.deepEqual(profile.projects, [{ path: "pyproject.toml", kind: "python-project" }]);
  assert.deepEqual(profile.languages, [{ name: "Python", files: 2 }]);
});

test("an unclosed pyproject dependency array makes the profile partial", () => {
  const profile = profileOf(["pyproject.toml"], [
    { path: "pyproject.toml", text: '[project]\ndependencies = [\n"django"' },
  ]);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.frameworks, []);
});

test("requirements files give pip and their packages", () => {
  const profile = profileOf(["requirements.txt", "requirements-dev.txt"], [
    { path: "requirements.txt", text: "# core\nFastAPI>=0.110\n-r other.txt\n" },
    { path: "requirements-dev.txt", text: "flake8\npytest\n" },
  ]);
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["FastAPI"]);
  assert.deepEqual(namesOf(profile.linters), ["flake8"]);
  assert.deepEqual(namesOf(profile.testTools), ["pytest"]);
  assert.deepEqual(namesOf(profile.packageManagers), ["pip"]);
});

test("tauri.conf.json is a Tauri project and framework", () => {
  const profile = profileOf(["src-tauri/tauri.conf.json"], [
    { path: "src-tauri/tauri.conf.json", text: '{"productName":"example-app"}' },
  ]);
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["Tauri"]);
  assert.deepEqual(profile.projects, [{ path: "src-tauri/tauri.conf.json", kind: "tauri-config" }]);
});

test("a listed manifest without text makes the profile partial", () => {
  const profile = profileOf(["package.json", "src/a.ts"]);
  assert.equal(profile.status, "partial");
  assert.ok(profile.notes.some((note) => note.includes("text was not supplied")));
});

test("a truncated listing makes the profile partial but keeps what was found", () => {
  const profile = profileOf(["package.json", "src/a.ts"], [{ path: "package.json", text: '{"dependencies":{"react":"18"}}' }], true);
  assert.equal(profile.status, "partial");
  assert.deepEqual(namesOf(profile.frameworks), ["React"]);
  assert.ok(profile.notes.some((note) => note.includes("truncated")));
});

test("non-string paths are skipped and make the profile partial", () => {
  const paths = [null, "src/a.ts"] as unknown as string[];
  const profile = profileOf(paths);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.languages, [{ name: "TypeScript", files: 1 }]);
});

test("a manifest over the size limit is not parsed and makes the profile partial", () => {
  const profile = profileOf(["package.json"], [
    { path: "package.json", text: "x".repeat(MAX_MANIFEST_CHARS + 1) },
  ]);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.frameworks, []);
  assert.ok(profile.notes.some((note) => note.includes("larger than the reading limit")));
});

test("evidence lists are capped", () => {
  const paths: string[] = [];
  for (let n = 1; n <= MAX_EVIDENCE_PER_ITEM + 10; n++) paths.push(`.github/workflows/job-${n}.yml`);
  const profile = profileOf(paths);
  const github = itemNamed(profile.ci, "GitHub Actions");
  assert.equal(github?.evidence.length, MAX_EVIDENCE_PER_ITEM);
});

test("dependency folders do not count toward languages or tools", () => {
  const profile = profileOf(
    ["package.json", "node_modules/react/index.js", "dist/app.js", "src/a.ts", "node_modules/vite.config.ts"],
    [{ path: "package.json", text: "{}" }],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(profile.languages, [{ name: "TypeScript", files: 1 }]);
  assert.deepEqual(profile.buildTools, []);
});

const POM_TEXT = [
  "<project>",
  "  <parent>",
  "    <groupId>org.springframework.boot</groupId>",
  "    <artifactId>spring-boot-starter-parent</artifactId>",
  "    <version>3.2.0</version>",
  "  </parent>",
  "  <dependencies>",
  "    <dependency>",
  "      <groupId>org.junit.jupiter</groupId>",
  "      <artifactId>junit-jupiter</artifactId>",
  "      <scope>test</scope>",
  "    </dependency>",
  "    <dependency><groupId>org.mockito</groupId><artifactId>mockito-core</artifactId></dependency>",
  "  </dependencies>",
  "  <build>",
  "    <plugins>",
  "      <plugin><artifactId>maven-checkstyle-plugin</artifactId></plugin>",
  "      <plugin><groupId>com.github.spotbugs</groupId><artifactId>spotbugs-maven-plugin</artifactId></plugin>",
  "      <plugin><groupId>net.sourceforge.pmd</groupId><artifactId>maven-pmd-plugin</artifactId></plugin>",
  "      <plugin><groupId>com.diffplug.spotless</groupId><artifactId>spotless-maven-plugin</artifactId></plugin>",
  "    </plugins>",
  "  </build>",
  "</project>",
].join("\n");

test("pom.xml gives Maven, Spring, JUnit, Mockito and the static-analysis tools", () => {
  const profile = profileOf(
    ["pom.xml", "mvnw", "src/main/java/com/example/App.java", "src/test/java/com/example/AppTest.java"],
    [{ path: "pom.xml", text: POM_TEXT }],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["Spring"]);
  assert.deepEqual(namesOf(profile.testTools), ["JUnit", "Mockito"]);
  assert.deepEqual(namesOf(profile.linters), ["Checkstyle", "PMD", "SpotBugs", "Spotless"]);
  assert.deepEqual(namesOf(profile.packageManagers), ["Maven"]);
  assert.deepEqual(namesOf(profile.buildTools), ["Maven", "Maven wrapper"]);
  assert.deepEqual(profile.projects, [{ path: "pom.xml", kind: "maven-project" }]);
  assert.deepEqual(profile.languages, [{ name: "Java", files: 2 }]);
});

test("a malformed pom.xml is partial", () => {
  const profile = profileOf(["pom.xml"], [{ path: "pom.xml", text: "<project><dependencies><dependency></dependencies></project>" }]);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.frameworks, []);
});

test("Gradle Kotlin DSL and Groovy coordinates are read approximately, never evaluated", () => {
  const kts = [
    "plugins {",
    '  id("org.springframework.boot") version "3.2.0"',
    '  id("com.diffplug.spotless") version "6.25.0"',
    "}",
    "dependencies {",
    '  implementation("org.springframework:spring-core:6.1.0")',
    '  testImplementation("org.junit.jupiter:junit-jupiter:5.10.0")',
    "  testImplementation 'org.mockito:mockito-core:5.7.0'",
    '  implementation("${dynamicGroup}:not-read:1.0")',
    "}",
  ].join("\n");
  const profile = profileOf(
    ["build.gradle.kts", "gradlew", "src/main/kotlin/App.kt"],
    [{ path: "build.gradle.kts", text: kts }],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.frameworks), ["Spring"]);
  assert.deepEqual(namesOf(profile.testTools), ["JUnit", "Mockito"]);
  assert.deepEqual(namesOf(profile.linters), ["Spotless"]);
  assert.deepEqual(namesOf(profile.packageManagers), ["Gradle"]);
  assert.deepEqual(namesOf(profile.buildTools), ["Gradle", "Gradle wrapper"]);
  // build.gradle.kts is a Kotlin script, so it counts with App.kt.
  assert.deepEqual(profile.languages, [{ name: "Kotlin", files: 2 }]);
  assert.ok(profile.notes.some((note) => note.includes("read approximately")));
});

test("a large Java tree with no build file is partial and names Java", () => {
  const paths: string[] = [];
  for (let n = 0; n < 300; n++) paths.push(`src/main/java/example/Class${n}.java`);
  const profile = profileOf(paths);
  assert.equal(profile.status, "partial");
  assert.deepEqual(profile.languages, [{ name: "Java", files: 300 }]);
  assert.ok(profile.notes.some((note) => note.startsWith("Java files were found") && note.includes("pom.xml")));
});

test("markup, styles, SQL and shell files need no manifest", () => {
  const profile = profileOf(["site/index.html", "site/style.css", "db/schema.sql", "scripts/run.sh"]);
  assert.equal(profile.status, "measured");
  assert.equal(profile.notes.some((note) => note.includes("files were found")), false);
});

test("TypeScript files without a package.json are partial and name the language", () => {
  const profile = profileOf(["src/a.ts"]);
  assert.equal(profile.status, "partial");
  assert.ok(profile.notes.some((note) => note.startsWith("TypeScript files were found") && note.includes("package.json")));
});

test("Node test files with no declared runner are reported as runner not identified", () => {
  const profile = profileOf(
    ["package.json", "src/math.ts", "src/math.test.ts", "src/util.test.mjs"],
    [{ path: "package.json", text: '{"scripts":{"test":"node --test"}}' }],
  );
  assert.equal(profile.status, "measured");
  assert.deepEqual(profile.testTools, [
    {
      name: "Test files found, runner not identified",
      evidence: ["src/math.test.ts", "src/util.test.mjs"],
    },
  ]);
});

test("a declared runner suppresses the runner-not-identified note", () => {
  const profile = profileOf(
    ["package.json", "src/math.test.ts"],
    [{ path: "package.json", text: '{"devDependencies":{"vitest":"1"}}' }],
  );
  assert.deepEqual(namesOf(profile.testTools), ["Vitest"]);
});

test("playwright-core, selenium-webdriver and axe-core are recognised; axe-core is not a runner", () => {
  const profile = profileOf(
    ["package.json", "tests/page.test.js"],
    [
      {
        path: "package.json",
        text: '{"devDependencies":{"playwright-core":"1","selenium-webdriver":"4","axe-core":"4"}}',
      },
    ],
  );
  // Code-unit order: uppercase labels sort before lowercase "axe-core".
  assert.deepEqual(namesOf(profile.testTools), [
    "Playwright (core library)",
    "Selenium WebDriver",
    "Test files found, runner not identified",
    "axe-core",
  ]);
});

test("spring-boot-starter-test gives Spring Boot Test and does not claim JUnit", () => {
  const pom = [
    "<project>",
    "  <dependencies>",
    "    <dependency>",
    "      <groupId>org.springframework.boot</groupId>",
    "      <artifactId>spring-boot-starter-test</artifactId>",
    "      <scope>test</scope>",
    "    </dependency>",
    "  </dependencies>",
    "</project>",
  ].join("\n");
  const profile = profileOf(["pom.xml"], [{ path: "pom.xml", text: pom }]);
  assert.equal(profile.status, "measured");
  assert.deepEqual(namesOf(profile.testTools), ["Spring Boot Test"]);
  assert.deepEqual(namesOf(profile.frameworks), ["Spring"]);
});

test("spring-boot-starter-test in Gradle gives Spring Boot Test", () => {
  const gradle = 'dependencies {\n  testImplementation("org.springframework.boot:spring-boot-starter-test")\n}\n';
  const profile = profileOf(["build.gradle"], [{ path: "build.gradle", text: gradle }]);
  assert.deepEqual(namesOf(profile.testTools), ["Spring Boot Test"]);
});

test("Java test files under src/test or named *Test/*Tests have no declared runner", () => {
  const profile = profileOf(
    ["pom.xml", "src/test/java/example/OrderServiceTest.java", "src/test/java/example/Helpers.java", "src/main/java/example/App.java"],
    [{ path: "pom.xml", text: "<project></project>" }],
  );
  assert.deepEqual(profile.testTools, [
    {
      name: "Test files found, runner not identified",
      evidence: ["src/test/java/example/OrderServiceTest.java", "src/test/java/example/Helpers.java"],
    },
  ]);
});

test("a declared JUnit runner suppresses the Java note", () => {
  const pom = "<project><dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId></dependency></dependencies></project>";
  const profile = profileOf(["pom.xml", "src/test/java/example/AppTest.java"], [{ path: "pom.xml", text: pom }]);
  assert.deepEqual(namesOf(profile.testTools), ["JUnit"]);
});

test("Python test_*.py and *_test.py have no declared runner unless pytest is declared", () => {
  const bare = profileOf(
    ["pyproject.toml", "test_api.py", "models_test.py", "app.py"],
    [{ path: "pyproject.toml", text: '[project]\nname = "example"\n' }],
  );
  assert.deepEqual(bare.testTools, [
    { name: "Test files found, runner not identified", evidence: ["test_api.py", "models_test.py"] },
  ]);
  const withPytest = profileOf(
    ["pyproject.toml", "test_api.py"],
    [{ path: "pyproject.toml", text: '[tool.pytest.ini_options]\naddopts = "-q"\n' }],
  );
  assert.deepEqual(namesOf(withPytest.testTools), ["pytest"]);
});

test("Go *_test.go files and C# *Tests.cs files are detected with no runner declared", () => {
  const go = profileOf(["go.mod", "pkg/store_test.go", "pkg/store.go"]);
  assert.deepEqual(go.testTools, [{ name: "Test files found, runner not identified", evidence: ["pkg/store_test.go"] }]);
  const cs = profileOf(
    ["src/Api/Api.csproj", "tests/OrderTests.cs", "src/Api/Order.cs"],
    [{ path: "src/Api/Api.csproj", text: '<Project Sdk="Microsoft.NET.Sdk"></Project>' }],
  );
  assert.deepEqual(cs.testTools, [{ name: "Test files found, runner not identified", evidence: ["tests/OrderTests.cs"] }]);
});

test("Rust files under tests/ are detected with no runner declared", () => {
  const profile = profileOf(
    ["Cargo.toml", "tests/api.rs", "src/lib.rs"],
    [{ path: "Cargo.toml", text: '[package]\nname = "example"\n' }],
  );
  assert.deepEqual(profile.testTools, [{ name: "Test files found, runner not identified", evidence: ["tests/api.rs"] }]);
});

test("Node .test and .spec files with ts, tsx, js, jsx and mjs are detected; other names are not", () => {
  const profile = profileOf(
    ["package.json", "src/a.spec.tsx", "src/b.spec.jsx", "src/c.test.js", "src/latest.ts", "src/testing.ts"],
    [{ path: "package.json", text: "{}" }],
  );
  assert.deepEqual(profile.testTools, [
    {
      name: "Test files found, runner not identified",
      evidence: ["src/a.spec.tsx", "src/b.spec.jsx", "src/c.test.js"],
    },
  ]);
});

test("a declared runner for one ecosystem does not suppress the note for another", () => {
  const profile = profileOf(
    ["package.json", "src/a.test.ts", "pyproject.toml", "tests_py/test_api.py"],
    [
      { path: "package.json", text: '{"devDependencies":{"vitest":"1"}}' },
      { path: "pyproject.toml", text: '[project]\nname = "example"\n' },
    ],
  );
  assert.deepEqual(profile.testTools, [
    { name: "Test files found, runner not identified", evidence: ["tests_py/test_api.py"] },
    { name: "Vitest", evidence: ["package.json"] },
  ]);
});

test("isManifestPath accepts the files whose text is parsed and rejects the rest", () => {
  for (const path of [
    "package.json",
    "apps/web/package.json",
    "src/Api/Api.csproj",
    "App.sln",
    "Directory.Packages.props",
    "requirements-dev.txt",
    "pyproject.toml",
    "tauri.conf.json",
    "src-tauri\\Cargo.toml",
    "pom.xml",
    "services/api/pom.xml",
    "build.gradle.kts",
    "settings.gradle",
  ]) {
    assert.equal(isManifestPath(path), true, path);
  }
  for (const path of [
    "node_modules/example/package.json",
    "src/index.ts",
    "vite.config.ts",
    "requirements.md",
    "package-lock.json",
    "",
  ]) {
    assert.equal(isManifestPath(path), false, path);
  }
});
