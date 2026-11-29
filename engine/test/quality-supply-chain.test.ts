import { test } from "node:test";
import assert from "node:assert/strict";
import {
  licenceSummary,
  readPackages,
  toCycloneDx,
  type PackageEntry,
} from "../src/quality/supply-chain.ts";

const SERIAL = "3f8a2c1e-5b7d-4e9a-8c0f-1a2b3c4d5e6f";
const NOW = new Date("2026-01-02T03:04:05.000Z");

function npmV3(packages: Record<string, unknown>): string {
  return JSON.stringify({ name: "sample-app", lockfileVersion: 3, packages });
}

function entry(overrides: Partial<PackageEntry> & { name: string; version: string }): PackageEntry {
  return {
    ecosystem: "npm",
    licence: null,
    dev: null,
    source: "package-lock.json",
    ...overrides,
  };
}

test("npm v3 lock: root, links, workspaces and path entries are skipped", () => {
  const text = npmV3({
    "": { name: "sample-app", version: "1.0.0" },
    "node_modules/acme-widget": { version: "2.1.0", license: "MIT" },
    "node_modules/@acme/core": { version: "0.4.2", license: "Apache-2.0", dev: true },
    "node_modules/acme-widget/node_modules/tiny-util": { version: "1.0.3", license: { type: "ISC" } },
    "node_modules/local-link": { version: "1.0.0", link: true },
    "packages/inner-tool": { version: "0.0.1" },
    "node_modules/from-file": { version: "file:../elsewhere" },
  });
  const result = readPackages([{ path: "C:\\work\\sample-app\\package-lock.json", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(
    result.packages.map((p) => `${p.name}@${p.version}`),
    ["@acme/core@0.4.2", "acme-widget@2.1.0", "tiny-util@1.0.3"],
  );
  const scoped = result.packages.find((p) => p.name === "@acme/core");
  assert.equal(scoped?.dev, true);
  assert.equal(scoped?.licence, "Apache-2.0");
  assert.equal(result.packages.find((p) => p.name === "acme-widget")?.dev, false);
  assert.equal(result.packages.find((p) => p.name === "tiny-util")?.licence, "ISC");
  // The owner's folder is never shown: sources are the bare file name.
  for (const pkg of result.packages) assert.equal(pkg.source, "package-lock.json");
  assert.ok(result.notes.some((n) => n.includes("skipped")));
});

test("npm v2 lock with a licence array joins the parts with AND", () => {
  const text = JSON.stringify({
    lockfileVersion: 2,
    packages: { "node_modules/dual-list": { version: "3.0.0", license: ["MIT", "GPL-2.0-only"] } },
  });
  const result = readPackages([{ path: "package-lock.json", text }]);
  assert.equal(result.status, "measured");
  assert.equal(result.packages[0]?.licence, "MIT AND GPL-2.0-only");
  assert.equal(licenceSummary(result.packages).review.length, 1, "an AND with a GPL part is flagged");
});

test("npm v1 lock: nested dependencies are read and file specs are skipped", () => {
  const text = JSON.stringify({
    name: "sample-app",
    lockfileVersion: 1,
    dependencies: {
      "acme-widget": {
        version: "2.1.0",
        dependencies: {
          "tiny-util": { version: "1.0.3" },
        },
      },
      "dev-helper": { version: "0.9.0", dev: true },
      "vendored": { version: "file:vendor/vendored" },
    },
  });
  const result = readPackages([{ path: "package-lock.json", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(
    result.packages.map((p) => `${p.name}@${p.version}:${String(p.dev)}`),
    ["acme-widget@2.1.0:false", "dev-helper@0.9.0:true", "tiny-util@1.0.3:false"],
  );
  assert.ok(result.packages.every((p) => p.licence === null));
});

test("npm lock with a __proto__ key counts it as damaged and does not pollute prototypes", () => {
  const text = '{"lockfileVersion":3,"packages":{"node_modules/acme-widget":{"version":"1.0.0"},'
    + '"__proto__":{"version":"9.9.9"}}}';
  const result = readPackages([{ path: "package-lock.json", text }]);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.packages.map((p) => p.name), ["acme-widget"]);
  assert.equal(({} as Record<string, unknown>)["version"], undefined);
});

test("npm v1 lock with a __proto__ key counts it as damaged", () => {
  const text = '{"lockfileVersion":1,"dependencies":{"acme-widget":{"version":"1.0.0"},'
    + '"__proto__":{"version":"9.9.9"}}}';
  const result = readPackages([{ path: "package-lock.json", text }]);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.packages.map((p) => p.name), ["acme-widget"]);
});

test("npm lock nested deeper than the limit is partial, not measured", () => {
  let node: Record<string, unknown> = { version: "1.0.0" };
  for (let i = 0; i < 80; i++) node = { version: "1.0.0", dependencies: { [`level-${i}`]: node } };
  const text = JSON.stringify({ lockfileVersion: 1, dependencies: { root: node } });
  const result = readPackages([{ path: "package-lock.json", text }]);
  assert.equal(result.status, "partial");
  assert.ok(result.notes.some((n) => n.includes("nested deeper")));
});

test("Cargo.lock: registry crates are read, path crates are skipped, licence unknown", () => {
  const text = [
    "# This file is generated",
    "version = 3",
    "",
    "[[package]]",
    'name = "sample-app"',
    'version = "0.1.0"',
    "",
    "[[package]]",
    'name = "sample-crate"',
    'version = "1.4.2"',
    'source = "registry+https://github.com/rust-lang/crates.io-index"',
    'checksum = "abc123"',
    "dependencies = [",
    ' "sample-helper",',
    "]",
    "",
    "[[package]]",
    'name = "sample-helper"',
    'version = "0.3.0"',
    'source = "registry+https://github.com/rust-lang/crates.io-index"',
    "",
    "[[package]]",
    'name = "local-path-crate"',
    'version = "0.2.0"',
    "",
  ].join("\r\n");
  const result = readPackages([{ path: "Cargo.lock", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(
    result.packages.map((p) => `${p.ecosystem}:${p.name}@${p.version}`),
    ["cargo:sample-crate@1.4.2", "cargo:sample-helper@0.3.0"],
  );
  assert.ok(result.packages.every((p) => p.licence === null && p.dev === null));
  assert.ok(result.packages.every((p) => p.source === "Cargo.lock"));
});

test("NuGet packages.lock.json: project entries skipped, frameworks merged", () => {
  const text = JSON.stringify({
    version: 1,
    dependencies: {
      "net8.0": {
        "Acme.Json": { type: "Direct", requested: "[13.0.1, )", resolved: "13.0.1" },
        "Acme.Core": { type: "Transitive", resolved: "2.2.0" },
        "Acme.Local": { type: "Project" },
      },
      "net6.0": {
        "Acme.Json": { type: "Direct", resolved: "13.0.1" },
      },
    },
  });
  const result = readPackages([{ path: "packages.lock.json", text }]);
  assert.equal(result.status, "measured");
  assert.deepEqual(
    result.packages.map((p) => `${p.ecosystem}:${p.name}@${p.version}`),
    ["nuget:Acme.Core@2.2.0", "nuget:Acme.Json@13.0.1"],
  );
  assert.ok(result.packages.every((p) => p.licence === null && p.dev === null));
});

test("yarn.lock or pnpm lock is unsupported, so the result is partial", () => {
  const npm = npmV3({ "node_modules/acme-widget": { version: "2.1.0" } });
  const withYarn = readPackages([
    { path: "package-lock.json", text: npm },
    { path: "yarn.lock", text: "# yarn lockfile v1\n" },
  ]);
  assert.equal(withYarn.status, "partial");
  assert.equal(withYarn.packages.length, 1);
  assert.ok(withYarn.notes.some((n) => n.includes("yarn.lock is not supported")));

  const onlyPnpm = readPackages([{ path: "pnpm-lock.yaml", text: "lockfileVersion: 9" }]);
  assert.equal(onlyPnpm.status, "partial");
  assert.equal(onlyPnpm.packages.length, 0);
});

test("malformed lock: not_measured alone, partial beside a good lock", () => {
  const broken = readPackages([{ path: "Cargo.lock", text: "" }]);
  assert.equal(broken.status, "measured", "an empty Cargo.lock is a valid empty project");
  assert.equal(broken.packages.length, 0);

  const notJson = readPackages([{ path: "package-lock.json", text: "{ not json" }]);
  assert.equal(notJson.status, "not_measured");
  assert.equal(notJson.packages.length, 0);
  assert.ok(notJson.notes.some((n) => n.includes("not valid JSON")));

  const badVersion = readPackages([{ path: "package-lock.json", text: '{"lockfileVersion":99}' }]);
  assert.equal(badVersion.status, "not_measured");

  const good = npmV3({ "node_modules/acme-widget": { version: "2.1.0" } });
  const mixed = readPackages([
    { path: "package-lock.json", text: good },
    { path: "packages.lock.json", text: "{ broken" },
  ]);
  assert.equal(mixed.status, "partial");
  assert.equal(mixed.packages.length, 1);
});

test("a damaged entry inside a valid lock makes the result partial", () => {
  const text = npmV3({
    "node_modules/acme-widget": { version: "2.1.0" },
    "node_modules/bad-entry": "not an object",
  });
  const result = readPackages([{ path: "package-lock.json", text }]);
  assert.equal(result.status, "partial");
  assert.equal(result.packages.length, 1);
});

test("no supported lock file: not_measured with no packages", () => {
  const none = readPackages([]);
  assert.equal(none.status, "not_measured");
  assert.deepEqual(none.packages, []);
  const unrelated = readPackages([{ path: "README.md", text: "# hello" }]);
  assert.equal(unrelated.status, "not_measured");
});

test("the same package in two lock files is listed once with both sources", () => {
  const first = npmV3({ "node_modules/acme-widget": { version: "2.1.0", license: "MIT", dev: true } });
  const second = npmV3({ "node_modules/acme-widget": { version: "2.1.0", license: "MIT" } });
  const result = readPackages([
    { path: "app/package-lock.json", text: first },
    { path: "tools/package-lock.json", text: second },
  ]);
  assert.equal(result.status, "measured");
  assert.equal(result.packages.length, 1);
  const pkg = result.packages[0];
  assert.equal(pkg?.dev, false, "production in any lock means production");
  assert.equal(pkg?.licence, "MIT");
  assert.equal(pkg?.source, "package-lock.json");
});

test("the same package with conflicting licences keeps both, joined with AND", () => {
  const first = npmV3({ "node_modules/acme-widget": { version: "2.1.0", license: "MIT" } });
  const second = npmV3({ "node_modules/acme-widget": { version: "2.1.0", license: "GPL-3.0-only" } });
  const result = readPackages([
    { path: "a/package-lock.json", text: first },
    { path: "b/package-lock.json", text: second },
  ]);
  assert.equal(result.packages[0]?.licence, "GPL-3.0-only AND MIT");
});

test("licence summary: known, unknown, counts and review of copyleft licences", () => {
  const packages: PackageEntry[] = [
    entry({ name: "a-permissive", version: "1.0.0", licence: "MIT" }),
    entry({ name: "b-permissive", version: "1.0.0", licence: "MIT" }),
    entry({ name: "c-gpl", version: "1.0.0", licence: "GPL-3.0-only" }),
    entry({ name: "d-lgpl", version: "1.0.0", licence: "LGPL-2.1-or-later" }),
    entry({ name: "e-agpl", version: "1.0.0", licence: "AGPL-3.0-only" }),
    entry({ name: "f-sspl", version: "1.0.0", licence: "SSPL-1.0" }),
    entry({ name: "g-busl", version: "1.0.0", licence: "BUSL-1.1" }),
    entry({ name: "h-unknown", version: "1.0.0", licence: null }),
  ];
  const summary = licenceSummary(packages);
  assert.equal(summary.known, 7);
  assert.equal(summary.unknown, 1);
  assert.equal(summary.byLicence[0]?.licence, "MIT");
  assert.equal(summary.byLicence[0]?.count, 2);
  assert.deepEqual(
    summary.review.map((p) => p.name),
    ["c-gpl", "d-lgpl", "e-agpl", "f-sspl", "g-busl"],
  );
});

test("licence summary: SPDX OR with a permissive choice is not flagged, AND is", () => {
  const cases: [string, boolean][] = [
    ["MIT OR GPL-2.0-only", false],
    ["GPL-2.0-only OR MIT", false],
    ["Apache-2.0 OR GPL-3.0-only", false],
    ["(MIT OR Apache-2.0) AND GPL-3.0-only", true],
    ["MIT AND GPL-2.0-only", true],
    ["GPL-2.0-only OR LGPL-2.1-only", true],
    ["(GPL-2.0-only OR LGPL-2.1-only) AND MIT", true],
    ["GPL-2.0-only WITH Classpath-exception-2.0", true],
    ["Apache-2.0 WITH LLVM-exception", false],
    ["MIT or Apache-2.0", false],
    ["Apache-2.0 AND (MIT OR BSD-3-Clause)", false],
    ["MIT OR (GPL-3.0-only AND", true],
  ];
  for (const [licence, flagged] of cases) {
    const summary = licenceSummary([entry({ name: "sample", version: "1.0.0", licence })]);
    assert.equal(summary.review.length === 1, flagged, `licence "${licence}"`);
  }
});

test("licence summary: Cargo and NuGet packages without licences are unknown, never OK", () => {
  const summary = licenceSummary([
    entry({ ecosystem: "cargo", name: "sample-crate", version: "1.0.0", source: "Cargo.lock" }),
    entry({ ecosystem: "nuget", name: "Acme.Json", version: "13.0.1", source: "packages.lock.json" }),
  ]);
  assert.equal(summary.known, 0);
  assert.equal(summary.unknown, 2);
  assert.deepEqual(summary.byLicence, []);
  assert.deepEqual(summary.review, []);
});

test("CycloneDX: valid 1.5 envelope, deterministic order, scoped purl encoded", () => {
  const packages: PackageEntry[] = [
    entry({ name: "zeta-lib", version: "1.0.0", licence: "MIT", dev: false }),
    entry({ name: "@acme/core", version: "1.0.0+build.1", licence: "Apache-2.0", dev: true }),
    entry({ ecosystem: "cargo", name: "sample-crate", version: "1.4.2", source: "Cargo.lock" }),
    entry({ ecosystem: "nuget", name: "Acme.Json", version: "13.0.1", source: "packages.lock.json" }),
  ];
  const bom = toCycloneDx(packages, { now: NOW, serial: SERIAL });
  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.5");
  assert.equal(bom.version, 1);
  assert.equal(bom.serialNumber, `urn:uuid:${SERIAL}`);
  assert.equal(bom.metadata.timestamp, "2026-01-02T03:04:05.000Z");

  const purls = bom.components.map((c) => c.purl);
  assert.deepEqual(purls, [
    "pkg:cargo/sample-crate@1.4.2",
    "pkg:npm/%40acme/core@1.0.0%2Bbuild.1",
    "pkg:npm/zeta-lib@1.0.0",
    "pkg:nuget/Acme.Json@13.0.1",
  ]);

  const scoped = bom.components.find((c) => c.name === "core");
  assert.equal(scoped?.group, "@acme");
  assert.equal(scoped?.scope, "excluded");
  assert.deepEqual(scoped?.licenses, [{ license: { name: "Apache-2.0" } }]);
  assert.equal(scoped?.["bom-ref"], scoped?.purl);
  assert.equal(bom.components.find((c) => c.name === "zeta-lib")?.scope, "required");
  assert.equal(bom.components.find((c) => c.name === "sample-crate")?.licenses, undefined);
});

test("CycloneDX: an SPDX expression is written as an expression", () => {
  const bom = toCycloneDx(
    [entry({ name: "dual-pkg", version: "2.0.0", licence: "MIT or GPL-2.0-only" })],
    { now: NOW, serial: SERIAL },
  );
  assert.deepEqual(bom.components[0]?.licenses, [{ expression: "MIT OR GPL-2.0-only" }]);
});

test("CycloneDX: output is the same whatever the input order", () => {
  const a = entry({ name: "alpha-pkg", version: "1.0.0", licence: "MIT" });
  const b = entry({ name: "beta-pkg", version: "1.0.0", licence: "ISC" });
  const one = JSON.stringify(toCycloneDx([a, b], { now: NOW, serial: SERIAL }));
  const two = JSON.stringify(toCycloneDx([b, a], { now: NOW, serial: SERIAL }));
  assert.equal(one, two);
});

test("CycloneDX: duplicate packages appear once", () => {
  const bom = toCycloneDx(
    [entry({ name: "alpha-pkg", version: "1.0.0" }), entry({ name: "alpha-pkg", version: "1.0.0" })],
    { now: NOW, serial: SERIAL },
  );
  assert.equal(bom.components.length, 1);
});

test("CycloneDX: invalid serial or date is refused", () => {
  assert.throws(() => toCycloneDx([], { now: NOW, serial: "not-a-uuid" }), RangeError);
  assert.throws(() => toCycloneDx([], { now: new Date("nope"), serial: SERIAL }), RangeError);
  const bare = toCycloneDx([], { now: NOW, serial: SERIAL.toUpperCase() });
  assert.equal(bare.serialNumber, `urn:uuid:${SERIAL}`);
});

test("CycloneDX: no folder paths or input file names leak into the output", () => {
  const text = npmV3({ "node_modules/acme-widget": { version: "2.1.0", license: "MIT" } });
  const result = readPackages([{ path: "D:\\Private\\Client Repo\\package-lock.json", text }]);
  const bom = toCycloneDx(result.packages, { now: NOW, serial: SERIAL });
  const json = JSON.stringify(bom);
  assert.ok(!json.includes("Private"));
  assert.ok(!json.includes("Client Repo"));
  assert.ok(!json.includes("D:"));
  assert.ok(!json.includes("package-lock.json"));
});
