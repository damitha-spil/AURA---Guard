# Code quality plan

Owner request, 2026-11-29: bring the software-quality practices list into REO. Coding and file reading: Haiku agents at medium effort. The main session plans, integrates and checks.

## View

REO already has review, refactor suggestions, SAST, secrets, CVEs, UI, API, accessibility and load checks, defects and change-impact analysis. It needs trustworthy measurements, history and one gate more than it needs more vendor tools.

Problems found by reading code:

- `qeMutationScore` never runs a mutant. It counts assertions, and gives 100% when there is nothing to measure.
- OSV findings are all recorded as "high", fixed in "latest".
- Checks on a missing repo return PASS or ok.
- The review health score and SHIP verdict ignore whether engines were skipped or failed.

## Rules

- Unknown is never a pass: each measure is measured, partial, not_measured or failed.
- Deterministic, read-only and local. REO never runs a reviewed repo's scripts, configs or tests.
- No new packages. Paths and names of private repos stay out of code and tests.
- No model creates a confirmed defect. Gates advise; they do not block merges.

## Phases

| Phase | Work | Files |
|---|---|---|
| 1A | Complexity, long functions, duplication | `engine/src/quality/metrics.ts` |
| 1B | Fix false results listed above, except the review verdict | `qe/tier0_suite.ts`, `qa/devsecops_suite.ts` |
| 1C | SBOM (CycloneDX), licences, coverage import (LCOV, Cobertura) | `engine/src/quality/{supply-chain,coverage}.ts` |
| 2A | Snapshot, history, quality gate, HTTP routes; review verdict counts skipped engines | `engine/src/quality/`, `server/`, `review/branch-review.ts` |
| 2B | Code Quality screen: measures, trend, gate, hotspots | `web/src/views/CodeQualityView.tsx`, `App.tsx` |
| 3 | Main session: typechecks, web build, tests, try on real repos | |

## Needs an owner decision (not built)

- Running ESLint, Clippy, dotnet or test suites: they execute code and configuration from the reviewed repo. Needs an ADR and a sandbox.
- Real mutation testing, for the same reason.
- Merge blocking, automatic fixes and dependency update pull requests: conflict with AGENTS.md.
- Production monitoring (Sentry and similar): REO would need access to outside data.

## Harness additions (owner's second brainstorm, 2026-11-29)

Keep the current Node engine, safe git runner, index, agent loop and MCP server. No Rust rewrite and no new folder layout: that would replace working parts without adding a capability. Add what is missing:

| Phase | Work | Files |
|---|---|---|
| 1D | Repository profile: languages, frameworks, package managers, build and test tools, CI, read from manifests without running them | `engine/src/quality/profile.ts` |
| 1E | One findings model: stable fingerprint, duplicate merging, lifecycle, recheck on the next scan, evidence and confidence kept apart from severity | `engine/src/quality/findings.ts` |
| 2A | also: save findings with each snapshot; a tool adapter contract (detect, plan, run, parse, cancel) over the scanners REO already calls | `engine/src/quality/` |
| 2B | also: repository profile and findings on the Code Quality screen | `web/src/views/CodeQualityView.tsx` |
| 4 | Review workflow that joins profile, scanners, change impact, AI review and findings in one report | after phase 3 |

A finding becomes "fixed" only when a later scan measured the same file with the same tool and version and did not find it. A skipped, failed or partial scan changes nothing.

Adapter classes: A reads text only; B runs a trusted tool on a snapshot without loading repository configuration; C executes repository code. A and B may be registered. C is listed but cannot run until the owner accepts an ADR.

More owner decisions (not built): class C tools (lint with repository config, build, tests, installs); preparing or applying patches in worktrees; cloning and any git write; Tree-sitter (needs a package and possibly a native module); support for projects other than Aura (AGENTS.md says one project).

## Screens (owner, 2026-11-29)

One sidebar entry, **Code Quality**, with sub-pages. It replaces the separate Code Review entry. The repo and branch picker is shared by all sub-pages.

| Sub-page | Content | Phase |
|---|---|---|
| Overview | Gate and reasons, what was not measured, trend, hotspots, repository profile | 2B |
| Code Review | The existing Code Review screen, moved here; verdict shows Incomplete when engines did not run | 2C |
| Refactor | Complex, long and duplicated code; existing refactor suggestions as diffs to read, never applied | 2C |
| Findings | All tools and AI reviewers in one list | 2B |
| Security & Dependencies | SAST, secrets, CVEs, licences, SBOM | 2B |
| Tests & Coverage | Imported coverage, test tools found, QA results link. Mutation shown as an estimate | 2B |

The old code-review view id keeps working and opens the Code Review sub-page. Agents building screens work one at a time because they share App.tsx. Small additions to Repositories, Home and Defects (2D) are proposed, not yet confirmed.
