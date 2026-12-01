# AI handoff: AURA QA

> **Standing instruction for all future AIs:**
> Read this entire file and run `git status --short` before making any changes.
> **Every AI session MUST update `AI_HANDOFF.md`** after every meaningful implementation, test run, architectural decision, or blocker, and again before handing off or stopping. Record: what changed (exact file paths and symbols), exact commands and observed test/check results, what remains unverified (e.g., live UI visual proof), and the concrete next action. **Never record credentials, tokens, connection strings, or other secrets.**

---

## Docs updated to show the research report, 2026-11-30 (Claude Haiku 5.5, main session)

- **What:** Added a Research and Architecture section to README.md (at-a-glance table, jump-to-section table, link to the report); a report row in the README docs table; a Start Here section in docs/README.md; a pointer at the top of ARCHITECTURE.md and STATUS.md; a short docs/research/README.md index; an at-a-glance box and a numbered contents list at the top of docs/research/SPIL-REO-research-architecture.md. Documentation only; no code changed.
- **Checks:** every new link target checked to exist; anchors match the report headings. No private paths or secrets found in the report (grep). Not rendered in a browser.
- **Commit:** not committed.
- **Open:** F1 and F2 are still open and are stated in the README.

## Research architecture document for SPIL REO, 2026-11-30 (Claude Haiku 5.5, main session)

- **What:** The owner asked for a full research document: architecture, design, plans, findings, features, sections, tools and technologies, how each part works, the finished look, what is automated, areas covered, improvements, and a later plan to build a knowledge database from human QA work so that people stay only in the loop. The owner first pointed at shapes-service by mistake, then said SPIL REO. shapes-service was not changed.
- **Read so far:** AGENTS.md, AI_HANDOFF.md (headings), ARCHITECTURE.md, README.md, STATUS.md (first 150 lines), docs/adr, the engine folder tree, roles/, evals/, vault/, ai-log/2026/11.
- **Commit:** not committed. Working tree was clean at the start of this session.
- **Done:** wrote `docs/research/SPIL-REO-research-architecture.md` (architecture, memory, search, routing, learning and RSI, interfaces, automation, findings F1-F12, plans, human-in-the-loop knowledge plan, glossary, sources). Documentation only; no code changed.
- **Findings recorded, not fixed:** F1 lessons from chat "note" and thumbs-up become `verified` memory and enter prompts without owner approval (`engine/src/learning/self-learning.ts`, `engine/src/agents/runner.ts` around lines 500-501). F2 test counts conflict (STATUS 341 vs handoff 342); one observed `npm test` run showed at least two failing tests (`quality-hardening.test.ts` test 10, `chat-route.test.ts`); that run was interrupted, so there is no full count. F3 `evals/quiz/questions.json`, which `quiz/questions.ts` expects, is missing from the repo.
- **Checks:** none run for the doc; the owner said testing was not needed. The interrupted `npm test` may still be running in the background.
- **Commit:** not committed.
- **Next:** owner decides on F1 (approval gate for lessons) and on a full saved test run (F2). Full text is in the file above.
## Chat actions: REO's chat does what REO does, 2026-12-01 (Claude Code)

- **Bug cause:** `web/src/lib/chat-route.ts` `MISSION_WORDS` matched "qa " anywhere, so "can you QA something?" and "i havent told you to QA yet i just asked" started the REO Agent Swarm (`qa_crawl_desktop_app`, "No defects filed"). The engine's old QA intent (`chat/intent.ts`) also treated "can you QA it?" as a request.
- **What changed:** ADR 004 (`docs/adr/004-chat-actions.md`). `engine/src/chat/actions/`: `kind.ts` (question / instruction / follow-up / correction), `catalogue.ts` (built from actions, tools, agents, skills; answers "what can you do"), `plan.ts` (rules, then an optional model pick of an action id; proposals; missing input asked with choices), `run.ts` (QA Lab learn/run/stop/report/restore, scenarios list/run/rates, PR list/explain/diff, defects, tasks, notes, health, tools), `chat-card.ts` (result cards), `tool-host.ts` + `tools-*.ts` (files, documents, web, terminal, memory, skills, visual, clarify), `command-rules.ts` + `qa/command-rules.json` (blocked, read-only list, folder limit), `command-run.ts` (runs through `ProcessSupervisor`, audit log in `<data>/logs/commands-*.jsonl`). `server.ts` plans before it stores or starts anything and gates a confirmed proposal with `confirmGate`; `agent-loop.ts` has `use_tool` (approval card kind `tool_action`); `tools-routes.ts` serves `/api/tools/catalog`, `/api/tools/settings`, `/api/chat/capabilities`, `/api/chat/command/stop`. Web: `action-card.tsx`, `ToolsView.tsx` (page id `tools`), `chat-route.ts` (only an `@role` mention plus an instruction starts the swarm), `WorkspaceView.tsx` (uses `confirmedStream`, draws cards).
- **Rules to keep:** a question or complaint never starts work; anything that runs an app or a command is a proposal first; web tools and the terminal are off until the owner turns them on (`<data>/tool-settings.json`); registered repos are read only (writes go to `scratch/`, documents to `reports/files/`); the command blocklist is data and a company file only adds.
- **Checks:** engine tsc clean; `npm run web:build` passes; `npm test` 1014 of 1015 (`quality-hardening` test 10 fails and did before). New: `chat-actions-plan`, `-catalogue`, `-commands`, `-flow`, `-agent`, `chat-tools-files/documents/memory/skills/web/visual`. Changed tests: `chat-qa` ("Can you QA it" is now a question), `full-qa-server` (a proposal first), `chat-route` (also fixes the WorkspaceView regexp that was failing).
- **Not verified:** the running desktop window (cards, Tools page, 800/1100/1440, dark mode); a real PowerShell or Git Bash run; a real browser or network; a real QA Lab run on a real app; Word/Excel/PowerPoint opening the generated files.
- **Next (owner):** restart REO, open Tools, try "can you QA something?" (should answer and offer), "run git status in <repo>" with Terminal on, and "run the lab on <repo>" (proposal, then yes, then the confirm dialog).

## QA Lab: autonomous QA of a local repo, 2026-12-01 (Claude Code)

- **What:** New QA Lab (QA Lab > Autonomous lab). Plan: `docs/qa-lab-autonomous-qa.md`, ADR 003. Flow: understand the repo first (skill `understand-repo-first`, cached per commit) -> protect the app's data (copy with hashes, outside the repo) -> run the repo's dev command (allow-listed program, no shell, output streamed and masked) -> wait for the app's QA MCP -> safe-mode screen pass (Explorer with `skipRisky`) -> flows -> scenarios from the repo's own `<NAME>-scenarios/` folder -> stop the app and restore its data, verified by hash -> report (`<dataDir>/qa/lab/<runId>/`). Code in `engine/src/qa/lab/`, routes in `engine/src/server/qa-lab-routes.ts`, panel in `web/src/components/app/qa-lab-panel.tsx`.
- **Aura repo:** `AURA-scenarios/` created there (README and four made-up scenarios). It is the only thing written in that repo and it is not committed.
- **Checks:** engine tsc clean; all `engine/test/qa-lab-*.test.ts` pass (fakes only: temp git repo, fake process, fake MCP app, temp data folder, temp sqlite); `npm run web:build` passes; `git diff --check` clean. Full suite: 2 unrelated failures (`chat-route.test.ts`, `quality-hardening.test.ts` test 10); the `rsi.test.ts` type error was already there.
- **Not verified:** a real run against the running Aura (build, QA MCP, memory.db scoring, shape service, model switching, attach over the debugging port, the panel in the window). Attach is blocked without `npm run dev:qa`; layout at 800/1100/1440 and dark mode are listed as not covered.
- **Next (owner):** try "Learn the repo" on Aura in the panel, then a run in attach mode on a test copy before a start-and-restore run; answer the open questions at the end of the plan doc (file attach tool, network errors, flows location).
- **Shared type note:** `LearnedSystem` and `LabReport` are new (`engine/src/qa/lab/lab-types.ts`); nothing in `engine/src/types.ts` changed.

---

## Whole file and left-out files in the diff viewer, 2026-11-30 (Claude Code)

- Files marked "left out: the diff is too large" load their own changes when opened, and each file has a **Whole file** button (every line, changes marked). `engine/src/repos/repos.ts` (`rawDiff`/`diffView` take `only` and `whole`), `routes.ts` (`file`, `whole` query), `web/src/components/app/diff-view.tsx`, `web/src/views/ReposView.tsx`. Not committed until now.
- Checks: engine tsc clean, web build passed, repos tests 10/10; on a real file whole = 195 lines, changes only = 138. Not verified in the running app; the engine must be restarted.

## Diff viewer looks like GitHub, 2026-11-30 (Claude Code)

- `web/src/index.css`, `web/src/components/app/diff-view.tsx`, `web/src/lib/diff.ts`: stronger red and green rows with a coloured left bar, tinted line-number gutters, and the changed words picked out inside paired removed/added lines (`markWords`; pairs sharing under 30% stay whole). Works in stacked and side-by-side. Colours still follow the red/green or orange/blue setting. Not committed.
- Checks: `npm run web:build` passed; `markWords` tried on a sample patch (only the changed number marked). Not verified: how it looks in the running app, light and dark.

## "QA the Aura app" now starts Full QA, 2026-11-30 (Claude Code)

- **Cause:** `detectFullQa` needed a word such as "full", so the message went to the quick agent run (0s).
- **Changed:** `engine/src/chat/full-qa-intent.ts` also accepts "QA/test the <name> app"; one new test. Aura got the visible pointer and Console/Network panel. Not committed.
- **Note:** Full QA clicks every control, including risky ones (ADR 002).
- **Checks:** `full-qa.test.ts` 15/15; engine tsc clean; `web:build` passed; `git diff --check` clean.
- **Not verified:** a real run in the app.

## QA tools setup fixed, 2026-11-30 (Claude Code)

- **Bugs:** `qa-setup.ps1 -Only a,b` arrived as one string under `-File`, so with two or more tools nothing ran and it exited 0. `uv` was skipped when only a uv tool was picked. The dialog reset after the re-check, and "Done" was not verified.
- **Changed:** `scripts/qa-setup.ps1`, `web/src/components/app/tool-setup.tsx` (success from the fresh report, "Not installed" rows, "All good" in dialog and Health panel). Not committed.
- **Checks:** `-CheckOnly -Only "gitleaks,semgrep"` reported gitleaks, uv, semgrep; four winget pins found by `winget show`; `npm run web:build` passed; `engine/test/full-qa.test.ts` 14/14; `git diff --check` clean.
- **Not verified:** a real install and the dialog in the running window. Restart REO.

## Blank white window in the desktop app, 2026-11-30 (Claude Code)

- **Cause:** `@pdf-lib/fontkit` (root) and `three` (web) were listed but not installed on this PC, so the engine exited at start. `src-tauri/src/main.rs` then left the window on the Tauri static server (port 1430), which answers `/api/*` with HTML and status 200. `HomeView` read `sys.guardrails.readOnlyRepos` from it and crashed.
- **Changed:** ran `npm install` and `npm --prefix web install` (restored a line-ending-only `yarn.lock` change). `web/src/lib/api.ts`: new `readReply`; a non-JSON reply is now `ok: false` with a clear message. Not committed.
- **Checks:** before the install, `node bin/aura-guard.mjs ui --no-open` failed with `ERR_MODULE_NOT_FOUND`; after, it printed its running address. `npm run web:build` exit 0. `git diff --check` clean.
- **Not verified:** the restarted desktop window; `npm test`. `selenium-webdriver@4.54.0` warns that it wants Node 26.12.1 or later (installed: 26.10.0).
- **Next (owner):** stop `cargo tauri dev` and run it again. Idea: `main.rs` should show an error when the engine fails to start.

## Richer Pull Requests & Full-Page PR Detail (replacing side Sheet), 2026-11-30 (Antigravity)

- **What:** Finished the read-only Pull Requests upgrade across backend and frontend, completely removing `PullSheet` (all callers including `PullsView` and `ReposView` now open a full-page detail view inside the main content area with sidebar preserved and `Back to list` + `Escape` restoring list search, filters, and scroll position):
  - **Backend PR Insight & Analysis (`engine/src/prs/{model,issues,local,explain,insight,pr-diff,pr-routes}.ts`)**:
    - Mapped Azure DevOps (`mergeStatus`) & GitHub (`mergeable`/`mergeable_state`) conflict states, reviews, build/policy checks, unresolved Azure review threads, bounded cross-PR file overlap (`MAX_OVERLAP_PULLS = 8`), and read-only local fork overlap (`bothSidesChanged` using only `cat-file` + `diff`). Unknown/unreadable sources always report `"unknown"` and never `"clean"`/`"passing"`.
    - Deterministic offline issue analysis (`analyzeChanges`) on added lines with secret detection (values never returned) + path signals; truncated/skipped/binary diffs always mark `status: "partial"`.
    - Added on-demand single-file diff endpoint (`GET /api/pulls/:repoId/:number/file?path=...`, `pullFileDiff`) and explicit omitted-file counts (`totalFiles`, `patchesOmittedCount`, `omittedReason`) for large PRs (e.g. 285+ files).
    - Added `"Explain this PR"` (`GET /api/pulls/:repoId/:number/explain` deterministic summary + `POST /api/pulls/:repoId/:number/explain` requiring one-time `confirmToken` via `confirmGate`, secret blocking, masking, `auditOutgoing`, and `</pr-data>` neutralization).
  - **Frontend (`web/src/lib/pulls.ts`, `web/src/components/app/pull-list.tsx`, `web/src/components/app/pr-detail-view.tsx`, `web/src/components/app/pr-changes-panel.tsx`, `web/src/views/PullsView.tsx`, `web/src/views/ReposView.tsx`, `web/src/App.tsx`)**:
    - Enriched PR list rows with lazy/bounded cached `/signals` badges (conflict, checks, review, size, stale, needs attention) and quick attention filter pills + counts.
    - Built full-page `PrDetailView` (Overview + Explain this PR, Conflicts & checks, Issues with clickable file jumps, Changes workbench) with wide side-by-side file navigator (risk-ordered, folder tree, search, filters, `Viewed` ticks, 80-file paging, on-demand per-file diff loading) stacking cleanly at `800px`.
- **Checks:**
  - `npx tsc -p engine --noEmit`: exit 0.
  - `node --experimental-strip-types --test engine/test/pr-insight.test.ts engine/test/pr-detail.test.ts engine/test/prs.test.ts engine/test/pulls-api.test.ts engine/test/server.test.ts engine/test/web-safety.test.ts`: 47/47 passed.
  - `npm run web:build`: exit 0 (`PullsView-A-rYLx_k.js` built).
  - `git diff --check`: exit 0.
  - Visual check (Edge via `playwright-core` on temporary config/data with fake 285-file +21,600/-10,737 PR): verified `0` `[role="dialog"]` sheets, full-page layout & stacked layout at `1900px` and `800px`, truncation notice, and Back navigation (`pr-list-1900.png`, `pr-changes-1900.png`, `pr-changes-800.png` in scratch).
- **Not verified:** Real Azure DevOps / GitHub PR hosts (e.g. live PR `#7992`) and real AI model confirmation calls against live credentials.
- **Next:** Reload REO and test opening a real Azure DevOps PR (such as `#7992`) to verify host merge/policy/thread/large-diff fields against live data.

---

## Live Pages (`Aaryan-Kapoor/it` two-way interactive surfaces), 2026-11-30 (Antigravity)

- **What:** Implemented `Aaryan-Kapoor/it`-inspired two-way interactive Live Pages natively inside SPIL REO:
  - **Client SDK (`engine/src/live-pages/sdk.ts`)**: `buildLivePageSdkScript` & `renderSandboxedLivePageHtml` providing `window.It` / `window.ReoSurface` (`It.state`, `It.action`, `It.stage`, `It.commit`, `[data-it-bind]`, `[data-it-say]`, `it:fault` error capture, and 2s `/pulse` polling in `standalone` mode) with safe inline JSON escaping (`safeInlineJson`).
  - **Persistent Store (`engine/src/live-pages/store.ts`)**: Bounded store (`MAX_LIVE_PAGES = 100`, `MAX_LIVE_ACTIONS = 500`, `MAX_LIVE_DISPLAYS = 20`, `MAX_PAGE_HTML_BYTES = 256 * 1024`), built-in templates (`pr-review-board`, `qa-signoff`, `defect-triage`, `blank`), `maskDeep`/`maskOutgoing` secret masking, action queue with stale-revision conflict detection + `ackLiveAction`, and display pairing/locking/`agents_off` enforcement (`pushPageToDisplays`).
  - **HTTP & Standalone Routes (`engine/src/server/live-pages-routes.ts`, `engine/src/server/server.ts`)**: Mounted `/api/live-pages/*` (including `POST /api/live-pages/:id/open` to launch in system browser) and authenticated `GET /live/:id` returning standalone HTML with strict `Content-Security-Policy` (`frame-ancestors 'none'`).
  - **Agent & MCP Tools (`engine/src/tools/registry.ts`, `engine/src/tools/execute.ts`, `engine/src/mcp/server.ts`)**: Added `live_page_create`, `live_page_patch`, `live_page_say`, `live_page_actions`, and `live_page_ack` for `dev` and `qa` scopes (`mcp.test.ts` updated to `58` dev tools).
  - **Studio UI (`web/src/views/LivePagesView.tsx`, `web/src/App.tsx`)**: Added **Live Pages** to `SIDEBAR_NAV` (`live-pages`) as a pure-React studio (compliance with `web-safety.test.ts` — zero `<iframe>`, `srcDoc`, or `dangerouslySetInnerHTML`) with live `It.state` cards, quick `It.action` dispatch, `It.say` banner, HTML source editor, Paired Displays manager, Action Queue (`Ack` / `Fail` / `Send to Chat`), and **Open Interactive Page in Browser** button.
- **Checks:**
  - `npx tsc -p engine --noEmit`: exit 0.
  - `node --experimental-strip-types --test engine/test/live-pages.test.ts engine/test/mcp.test.ts engine/test/web-safety.test.ts engine/test/waves-all.test.ts engine/test/confirm.test.ts`: 21/21 passed.
  - `npm run web:build` (`tsc -b && vite build`): exit 0 (`LivePagesView` chunk built in 5.26s).
- **Not verified:** Live WebView2 UI interaction on the new **Live Pages** page and opening `/live/:id` in a live browser window.
- **Next:** Reload or restart SPIL REO and open **Live Pages** in the sidebar to create surfaces, patch `It.state`, pair displays, or launch `/live/:id` in the browser.

---

## Claude-style dark charcoal surface palette, 2026-11-30 (Antigravity)

- **What:** Updated `.dark` neutral surface tokens in `web/src/index.css` to match Claude's dark mode charcoal palette (`--background: #191919`, `--card`/`--popover`/`--sidebar: #1f1f1f`, `--muted: #242424`, `--secondary: #262626`, `--accent`/`--sidebar-accent: #2a2a2a`), leaving all accent colors, theme presets, light mode, and layout untouched.
- **Checks:** `npm run web:build` (`tsc -b && vite build`): exit 0 (5.96s).
- **Not verified:** Live WebView2 visual check after reloading SPIL REO.
- **Next:** Reload or restart SPIL REO to see the updated dark mode surfaces.

---

## Controlled Recursive Self-Improvement (RSI R1–R5), 2026-11-30 (Antigravity + Pro Subagents)

- **What:** Implemented the complete controlled RSI loop (R1–R5) strictly limited to **L1 (Knowledge: rules/notes/false-positive patterns)** and **L2 (Behaviour: prompts/skills/routing)** with human approval required for every promotion and rollback, and hard-blocked immutable safety boundaries (`NEVER_MUTATE_PREFIXES`: `mask/`, `safety/`, `keystore.ts`, `safe-git.ts`, `engine/src/rsi/`, `data/rsi/benchmark-holdout.json`):
  - **R1 Outcomes (`engine/src/rsi/outcomes.ts`)**: Records `accepted`, `rejected`, `false_positive`, `missed_bug`, and `reverted` outcomes linked to `versionId`, computes precision/FP rates, and clusters repeated failure patterns. Wired 1-click **Useful** / **False alarm** feedback buttons onto every finding card in `CodeReviewView.tsx`.
  - **R2 Benchmark (`engine/src/rsi/benchmark.ts`)**: Manages labeled `dev` cases and a **sealed `holdout` split** (`benchmark-holdout.json` — raw holdout snippets never exposed to AI proposers), with deterministic scoring (`scoreCasesDeterministic`).
  - **R3 Versions & 2-Stage Experiment Runner (`engine/src/rsi/experiments.ts`)**: SHA-256 content-hashed `RsiVersion` snapshots and a 2-stage `dev -> holdout` multi-run evaluator (`runRsiExperiment`, `evaluatePromotionRules`) enforcing fixed deterministic promotion rules (no AI judge alone).
  - **R4 Diagnosis, Proposals & Memory (`engine/src/rsi/proposals.ts`)**: Clusters repeated failures, proposes ONE focused L1/L2 change with line-by-line diff preview, writes approved artifacts strictly under `<dataDir>/rsi/active/`, and remembers what worked vs. what failed/rolled back so rejected ideas aren't retried.
  - **R5 Drift Watch & Rollback (`engine/src/rsi/drift.ts`)**: Detects post-promotion FP-rate regressions (`+10pp` over `>= 5` outcomes) and supports 1-click rollback to `parentVersionId`.
  - **HTTP API & Studio UI (`engine/src/server/rsi-routes.ts`, `web/src/views/ImprovementsView.tsx`, `web/src/App.tsx`)**: Mounted `/api/rsi/*` behind `server.ts` cookie/Host/Origin checks and added **Improvements** to `SIDEBAR_NAV` with 4 tabs (Proposals & Loop, Outcomes, Benchmark & Experiments, Drift & Memory).
- **Files:** `engine/src/rsi/{types,outcomes,benchmark,experiments,proposals,drift}.ts`, `engine/src/server/rsi-routes.ts`, `engine/src/server/server.ts`, `engine/test/rsi.test.ts`, `web/src/views/ImprovementsView.tsx`, `web/src/views/CodeReviewView.tsx`, `web/src/App.tsx`.
- **Checks:**
  - `node --experimental-strip-types --test engine/test/rsi.test.ts`: 3/3 passed (immutable path guards, full R1–R5 loop including sealed holdout & drift rollback, and authenticated `/api/rsi/*` HTTP routes).
  - `node --experimental-strip-types --test engine/test/web-safety.test.ts`: 4/4 passed.
  - `npm run web:build` (`tsc -b && vite build`): exit 0 (`ImprovementsView` chunk built cleanly).
- **Not verified:** Live WebView2 UI interaction on the new **Improvements** page.
- **Next:** Reload/restart SPIL REO, mark findings **Useful** or **False alarm** in **Code Review**, and open **Improvements** in the sidebar to run diagnoses, benchmarks, experiments, and approvals.

---

## Code quality: plan and agents started, 2026-11-29 (Claude, main session)

- **2C accepted** (335/335, build ok); pushed in c33044e by the owner's git user, not this session. **Running:** 2D (Haiku high), pull request screens (Sonnet).
- **New owner request:** better Pull request detail, conflicts and issues. Sonnet agent started beside 2C.
- **Engine bugs fixed** (wrong-branch status, partial save on cancel); tests and probes rerun. 2C running.
- **2B accepted** (build ok; 311/312, the one failure is LivePagesView.tsx from other work in this folder). **Running:** 2C (Haiku high) and two engine bug fixes (Sonnet).
- **Owner:** 2C and 2D go to Haiku agents, high effort, after 2B, one after the other.
- **Owner: finish it completely.** Order: 2B (running, Sonnet), 2C, 2D, phase 3. No commit or push.
- **2A accepted:** 342 of 342 tests pass. Known rule misses are in the ai-log. **Next:** 2B screen, waiting for Antigravity to finish with web/src/App.tsx.
- **2A round 2 verified (main session):** probes correct; 329 of 330 tests pass; offline scan of REO stable. Round 3 in progress (rule false positives). rsi.test.ts:128 type error belongs to the other tool's work.
- **What:** Plan in docs/plans/code-quality.md. Phase 1 coding in progress by Haiku agents (medium effort). Found: the mutation score runs no mutants; OSV severities are hard-coded; missing repos pass.
- **Checks:** code reading only. **Commit:** not committed.
- **Added:** the owner's harness brainstorm is merged into the plan; phases 1D (profile) and 1E (findings) started.
- **Decided (owner):** one Code Quality entry with sub-pages (Overview, Code Review, Refactor, and others in the plan). Code Review moves inside it. Not built yet.
- **1E:** first version of engine/src/quality/findings.ts delivered; sent back for three false-result cases. Not used by anything yet.
- **1B:** delivered; one test fails (gitleaks, waves-all Category 3). 1F in progress: callers that default to PASS, safe git, gitleaks gap. Owner decision open: semgrep and osv-scanner use the network.
- **1C:** supply-chain.ts and coverage.ts delivered; tests rerun by the main session, exit 0. SBOM not checked with a schema validator. Engine tsc fails for now on metrics.ts (1A, in progress).
- **1A:** metrics.ts delivered, 20 tests pass, but wrong on real code (functions with destructured parameters); sent back. Engine tsc now exit 0.
- **1D:** profile.ts delivered, 22 tests pass; sent back for Java support and for empty results that read as measured.
- **1E, second version:** 83 tests pass; a probe found cross-repo and conflicting-run false fixes and split duplicates. Sent back.
- **2026-11-30:** agents stopped at the usage limit and were resumed on the owner's request. Both tsc exit 0 on the unfinished work.
- **1D, second version:** 31 tests pass; right on real repos except that a local Java repo's Spring Boot test starter (108 test files) was missed. Sent back for that.
- **1E accepted** (98 tests and ten probes, rerun). **1F:** 63 of 63 affected and caller tests pass, test tsc exit 0 (rerun); last step in progress: osv-scanner --all-packages. **2A started** (snapshot, gate, routes, review verdict).
- **1D accepted:** 40 tests pass and real repos rerun.
- **1B and 1F accepted:** 62 of 62 tests pass with the external scanners off PATH. Real osv-scanner run not verified. Tests use whatever scanner is on PATH, so they can reach the network; make them hermetic in phase 3. cli-runner reports a killed scanner as exit 1 (agent's finding).
- **1A accepted, phase 1 complete:** TS/TSX matches the TypeScript parser on over 99.5% of functions in REO and Aura; Rust and C# unverified. Open question to the owner: add self-improvement steps R1 to R5 to the plan?
- **2A first version:** 278 tests pass, but probes proved false pass, false fixed and lost status. Sent back (16 items, see the 2026-11-30 ai-log). Do not use its results yet.
- **Next:** 2A, then the Code Quality screen. Earlier note: phase 1, then snapshot, gate and screen, then checks.

---

## Code Review Studio: Whole-Branch AI Review, CodeRabbit & Provider Auth Hub, 2026-11-29 (Antigravity)

- **What:** Added a dedicated **Code Review** section (`SIDEBAR_NAV` item `"code-review"` + `Code Review Branch` shortcut in `ReposView`) that reads any repo's current branch, working changes (`WORKTREE`), or any selected local/remote branch read-only via Git objects (`safeGit` `ls-tree`, `show`, `diff`) without switching checkout. Supports 3 modes (`whole-branch`, `branch-diff`, `focused-folder`), multi-pass AI codebase review using any plugged-in REO AI API key or subscription CLI (`createBrain` with `QSB_BRAIN`/`opts.model`, full `maskAll` + `auditOutgoing` + `unmask`), offline local suite (`reo-tier0-suite`: Tier-0 + AST + Architecture Boundaries + Dead Code + Dependency CVEs + OWASP SAST), and external providers (`CodeRabbit` CLI + REST API v1, `Semgrep`, `Snyk`, `SonarCloud`, `Codacy`, `DeepSource`, `Greptile`, `GitHub & Copilot CLI`). Added official real sign-in/sign-up flows (CLI OAuth browser logins `coderabbit auth login`, `snyk auth`, `semgrep login`, `gh auth login --web` / `copilot login`, plus strictly server-side allowlisted `OFFICIAL_REVIEW_AUTH_URLS` for sign-in, sign-up, and API key portals), OS DPAPI/Keychain encrypted key storage (`rev-<id>`), `confirmGate` protection before external cloud execution, saved review history (`data/code-reviews/`), read-only branch code viewer, 1-click defect filing, and `PDF`/`Word`/`Excel`/`CSV` export (`kind: "code-review"`).
- **Files:** `engine/src/repos/safe-git.ts` (`ls-tree` added to `READ_ONLY_COMMANDS`), `engine/src/brain/select.ts` (`opts.model` override), `engine/src/review/providers-hub.ts`, `engine/src/review/branch-review.ts`, `engine/src/server/code-review-routes.ts`, `engine/src/server/server.ts`, `engine/src/reports/export.ts`, `engine/test/code-review.test.ts`, `web/src/views/CodeReviewView.tsx`, `web/src/components/app/connector-icons.tsx`, `web/src/views/ReposView.tsx`, `web/src/App.tsx`.
- **Checks:**
  - `npx tsc -p engine --noEmit` -> exit 0.
  - `npx tsc -p engine/tsconfig.test.json --noEmit` -> exit 0.
  - `node --experimental-strip-types --test engine/test/code-review.test.ts engine/test/open-external.test.ts engine/test/repos-api.test.ts` -> 10/10 passed.
  - `npm run web:build` (`tsc -b && vite build`) -> exit 0.
- **Not verified:** Live WebView2/browser clicks, real CodeRabbit/Snyk/Semgrep/SonarCloud/Codacy/DeepSource/Greptile OAuth & API accounts against live vendor endpoints.
- **Next:** Reload or restart SPIL REO and open **Code Review** in the sidebar (or click **Code Review Branch** inside **Repositories**) to sign into CodeRabbit / review providers and run a branch review.

---

## Document card only when a file is asked for, 2026-11-29 (Claude Code)

- **What:** Chat answers in Workspace showed PDF and Word buttons on every reply, even for "hi buddy". Now a document card (title, "Document · PDF" / "Word", download button per format, like Claude's file card) appears under an answer only when the message before it asks for a file. Detection is on the user's own text: an export verb (give, make, create, export, download, save, send, write, generate, prepare, convert, turn, put) plus pdf, a Word phrase (docx, word document, in word, as a word file), or a generic document/file/download/export word, which gives both formats. Copy stays on every answer.
- **Files:** web/src/components/app/export-buttons.tsx (documentFormats, documentTitle, DocumentCard, AnswerDocument; ExportButtons kept for Runs and Defects), web/src/views/WorkspaceView.tsx (import; answer footer)
- **Commit:** not committed
- **Checks:** `npm run web:build`: built. Detection rules run in node on 12 sample messages, as expected (see ai-log 23:05 entry). Tests not run.
- **Not verified:** The card in the running app, its look, and the download.
- **Next:** Owner tries "give me this as a PDF" and "hi buddy" in the app.

---

## Operating playbook for REO, 2026-11-29 (Claude Code)

- **What:** Added docs/playbook.md: setup, daily routine, common jobs (ask, review, QA plan, Full QA, defects, approvals, checkpoints, QA Lab app connection), Full QA cautions, what REO will not do, checks before handing work on, logs, troubleshooting and who decides what. Linked it from docs/README.md.
- **Why:** The owner asked for a playbook for REO.
- **Files:** docs/playbook.md (new), docs/README.md, AI_HANDOFF.md, ai-log/2026/11/2026-11-29-damitha.md
- **Commit:** not committed
- **Checks:** Commands in the playbook were checked against `npm run guard -- help`. No code changed; no typecheck, build or tests run.
- **Not verified:** In-app locations and flows named in the playbook were taken from docs and notes, not clicked in the running app.
- **Next:** Owner reviews the playbook; fix what is wrong or missing, then commit with the rest of the work.

---

## Real PDF export, 2026-11-29 (Claude, Sonnet agent)

- **What:** PDF is now a real download next to Excel and Word: POST /api/export takes format "pdf" for the QA bug sheet, the defect report (all or one defect) and a chat answer. The engine writes a valid PDF (A4, wrapped text, pagination, "Page X of N", plain headings, each record as aligned label/value lines), masks all text first, saves a copy under .artifacts/exports and the screen shows the path. Markup is never interpreted: text is drawn as text. Buttons: "PDF" on Runs (bug sheet), Defects (list and per-defect sheet) and under chat answers. The old "Printable report" button is now "HTML report" (the branded HTML page that opens in a tab; kept because it is a different layout).
- **Added:** npm packages pdf-lib 1.17.1 and @pdf-lib/fontkit 1.1.1 (both MIT; pure JS; no native code; no install scripts; installed with npm install --ignore-scripts; their only dependencies are pako, tslib, @pdf-lib/standard-fonts, @pdf-lib/upng). Caution: both are old releases (2021 and 2022), little maintained; they are used only for writing and font subsetting. npm also touched yarn.lock. Font: Noto Sans Regular and Bold (Latin, Greek, Cyrillic; SIL OFL 1.1) in engine/fonts with OFL.txt and README.txt, about 1.2 MB in the repo, copied unchanged from npm package @expo-google-fonts/noto-sans 0.4.2. Each PDF embeds only the glyphs used (a test PDF with Cyrillic and Greek was about 19 KB).
- **Limits (said plainly):** A character the font has no glyph for is written as "?". Not covered: Sinhala, Tamil, Arabic, Hebrew, Indic scripts, CJK, emoji. Those need shaping or a much bigger font; adding one would be a separate font file plus fallback code in engine/src/util/pdf.ts.
- **Files:** engine/src/util/pdf.ts (new), engine/src/reports/export.ts (pdf format, now async), engine/src/server/server.ts (await), engine/fonts/*, engine/test/pdf-export.test.ts (new, not run), scripts/stage-desktop.mjs (engine/fonts allowed in the installer, .ttf skipped by the text privacy scan), web/src/components/app/export-buttons.tsx, web/src/views/{Defects,Runs,Workspace}View.tsx, engine/src/{tools,agents}/registry.ts (wording), package.json, package-lock.json, yarn.lock.
- **Checks:** `npx tsc -p engine --noEmit` exit 0; `npx tsc -p engine/tsconfig.test.json --noEmit` exit 0; `npm run web:build` built. No tests run. By a throwaway script (deleted), makePdf output was read back with unpdf (pdf.js): header %PDF-1.7 and %%EOF trailer present, 6 pages for a long input, text matched for accents, Cyrillic, Greek, backslashes, parentheses and literal <b> tags; export of a chat answer saved a .pdf under .artifacts/exports and read back.
- **Not verified:** The PDF was not opened in a PDF viewer or printed, so the look (spacing, column alignment) is unseen; the buttons in the running app; Adobe Reader acceptance; the installer staging with the new fonts folder; the bug-sheet and defect PDFs through the real endpoint (same code path as the answer, only the fields block differs). The secret mask did not flag a made-up all-same-letter token; it is the same mask the Word export uses.
- **Next:** Open one PDF of each kind and look at it; run `npm test`; decide whether Sinhala is needed (then bundle Noto Sans Sinhala and add shaping, or accept "?").

---

## Fixed-height app shell and non-scrolling Workspace empty state, 2026-11-29 (Antigravity)

- **What:** Locked the app shell (`html`, `body`, `#root`, `SidebarProvider`, `SidebarInset`) to `100dvh` with `overflow: clip` so `SidebarInset`'s desktop inset margins (`m-2`) never make the outer document taller than the window and scrollable. Replaced the empty-chat `ScrollArea` in `WorkspaceView` with a fitted flex container (`my-auto` centring, `overscroll-contain`, `overflow-y-auto` fallback only on ultra-short windows) and tightened empty-state spacing (`gap-4 sm:gap-5`, `py-4`, slightly more compact `ReoBot3D` stage `h-36 w-48 sm:h-40 sm:w-56`) so the welcome screen stays fixed without scrolling on standard viewports while active chats still scroll only inside the message list.
- **Files:** `web/src/index.css`, `web/src/App.tsx`, `web/src/views/WorkspaceView.tsx`
- **Checks:** `npm run web:build` (`tsc -b && vite build`): exit 0. `git diff --check`: run.
- **Not verified:** Live desktop/WebView2 visual check after reloading the running app.
- **Next:** Reload or restart SPIL REO to verify the fixed empty-chat Workspace view.

---

## Commit and push of chat, schedule, safety and export work, 2026-11-29 (Claude, main session)

- **Checks:** both `tsc` checks exit 0; `npm run web:build` built. **`npm test` not run.** Pattern scan of added lines found only example.com test addresses.
- **Next:** restart the engine, try the new screens, run `npm test`.
- **Open:** Full QA's own MCP connection does not send a saved credential; outside coding workers need an owner decision and an ADR. (PDF export now exists, see the entry at the top.)

---

## Phase D2 to D4: proposed step lists, restore points, MCP read tag and credential; D5 not built, 2026-11-29 (Claude, Sonnet agent)

- **What:** D2: a successful agent run whose every tool step was list_dir, read_file or find_text (at least two, nothing failed, nothing created) is turned into a step list by fixed rules, saved as proposed; it runs only after Approve under Repeated steps, where it can also be discarded. D3: a copy is kept before REO overwrites or deletes a generated skill, changes a note's status or rewrites memory; 50 kept; list and confirmed restore under QA Harness > Checkpoints; only REO's vault, generated-skills and memory folders. D4: each MCP tool can be marked read only by the owner (unmarked tools ask before every call), and an HTTP or SSE server can have a bearer token kept only in the encrypted key store, sent over https or to this computer only, with redirects refused, and dropped when the address changes. D5, outside coding workers: not built, on purpose; it conflicts with AGENTS.md and needs a separate owner decision and an ADR.
- **Files:** engine/src/steps/store.ts, engine/src/chat/{agent-loop,answer,memory}.ts, engine/src/safety/restore-points.ts, engine/src/agents/creations.ts, engine/src/rules/manage.ts, engine/src/plugins/mcp-hub.ts, engine/src/server/server.ts, web/src/components/app/{saved-steps,restore-points,mcp-access}.tsx, web/src/views/{Harness,Plugins}View.tsx, engine/test/restore-steps-mcp.test.ts
- **Decided:** No model distils procedures. Runs with git, defect or web steps give no proposal, because there is no exact repeatable line for them. Open: Full QA's own MCP connection (qa/full-qa.ts) does not send a saved credential.
- **Checks:** Both tsc checks exit 0. npm run web:build: built. git diff --check: only line-ending warnings. No inline style attribute or raw HTML in the new web files. Tests not run.
- **Not verified:** Everything in the running app; an authenticated MCP server; saving a token in the real Windows key store.

---

## Phase D1: Excel, Word and CSV downloads, 2026-11-29 (Claude, Sonnet agent)

- **What:** Added XLSX and DOCX writers using only node:zlib, and POST /api/export for the QA bug sheet (Excel, Word, CSV, on a run's panel), the defect report (Excel, Word, on Defects) and one chat answer (Word, under the answer). All text is masked; cells are text and formula starts are neutralised; a copy is saved under .artifacts/exports and the screen shows the path. No PDF writer in this phase (a real one was added later the same day, see the top entry); the HTML report stayed. Registry wording that claimed PDF export was corrected. No PPTX.
- **Files:** engine/src/util/ooxml.ts, engine/src/reports/export.ts, engine/src/server/server.ts, engine/src/{agents,tools}/registry.ts, web/src/components/app/export-buttons.tsx, web/src/views/{Defects,Runs,Workspace}View.tsx, engine/test/export.test.ts
- **Decided:** No PDF library at this point; superseded by the real PDF export entry.
- **Checks:** Both tsc checks exit 0. npm run web:build: built. docx() and xlsx() were each called once from node and returned bytes. Tests not run.
- **Not verified:** The files were not opened in Excel or Word; the buttons were not used in the running app.

---

## Phase D0: safety gaps closed, 2026-11-29 (Claude, Sonnet agent)

- **What:** Verified the audit's four findings in code, then fixed them. (a) The Teams payload now goes through the mask; a secret blocks the send. (b) csvCell (new util/csv.ts, the only CSV writer) puts an apostrophe before cells that start with =, +, -, @, tab or CR. (c) The engine now requires the owner's confirmation: a one-time token (5 minutes) bound to the action, arguments and destination, and a dialog showing what goes where. Covered: Composio, MCP hub calls of tools not marked read only, n8n, Teams, /api/reo/tools/run for any tool not read only, NotebookLM and knowledge-provider sends, app-MCP suite and autonomous runs. executeReoTool refuses unconfirmed actions for every other caller, so MCP callers and composite steps cannot self-approve; the MCP n8n tool and the typed /n8n trigger line now refuse. (d) Composite tools and agents REO makes on its own start as proposed and run only after Approve on the Agents page; existing ones keep their stored state and the page says so. Re-probing or re-pointing an MCP server drops read tags that no longer apply.
- **Files:** engine/src/safety/confirm.ts, engine/src/util/csv.ts, engine/src/{qa/defects,tools/execute,tools/native/chat,agents/creations,plugins/mcp-hub,mcp/server,server/server}.ts, web/src/lib/confirmed-post.ts, web/src/components/app/confirm-send.tsx, web/src/App.tsx, web/src/views/{Defects,Plugins,RepoLibrary,QaLab,Agents}View.tsx, engine/test/{confirm,swarm-learning}.test.ts
- **Decided:** Unknown tools need confirmation. A server's own read-only hint is not trusted; only the owner's tag counts. Limit: a program holding the app's own session cookie can ask for a token and answer it, because the engine cannot tell it from the window. Full QA started from chat keeps its own rule (ADR-002) and was not changed.
- **Checks:** Both tsc checks exit 0. npm run web:build: built (it reported 118 minutes once; cause not known). Tests not run. No existing test was found that calls a newly gated path; ones that could still be affected: swarm-learning.test.ts (assertion added), agent-loop.test.ts (role passes are narrower now), mcp.test.ts and n8n-integration.test.ts (tool lists and parsing only).
- **Not verified:** The dialog and every gated button in the running app; no real outbound send was made.

---

## Phase C: schedules and job limits (C2, C3); no PPTX export, 2026-11-29 (Claude, Sonnet agent)

- **What:** Plain-words schedules: type a phrase, see what REO understood, then save. Settings > Quality work > Schedules lists, pauses and deletes them. They run only while the engine runs (said on screen), skip missed times, install nothing in Windows, and can only run jobs that are in a fixed table and also pass the unattended read-only list. No model is called. Limits: per-schedule time limit and output cap, one scheduled run at a time through the engine's heavy-job lock, no overlap, failures and time-outs shown with the masked end of the output. Owner decision: no PowerPoint (PPTX) export; none was built and no button was added. Reading attached PPTX files is unchanged.
- **Files:** engine/src/schedule/{parse,scheduler}.ts, engine/src/server/server.ts, web/src/views/SchedulesView.tsx, web/src/App.tsx, engine/test/schedule.test.ts
- **Decided:** Command schedules only. Scheduled missions were not built, because every mission calls a model; so there is no switch to enable model use.
- **Checks:** Both tsc checks exit 0. npm run web:build: built. Tests not run.
- **Not verified:** A schedule firing in a running engine; the screen.

---

## Phase C: delegation rules and knowledge rules (C4, C1), 2026-11-29 (Claude, Sonnet agent)

- **What:** C4 fixed a real gap: a role pass got its role's whole read list even when the parent's tool set was narrower. It now gets only tools in both sets, never run_agent, ask_user or update_todos, and its prompt lists only those. Count caps already existed. C1: a memory close to a stored one is not saved until the owner confirms (Settings > Memory, Add anyway); a new proposed note that looks like an existing one is saved with a Possible duplicate line; requests asked 3 or more times are counted from saved chats (masked, no model) and offered as a saved prompt in the empty chat.
- **Files:** engine/src/chat/{agent-loop.ts (rolePassTools),repeats.ts,memory.ts}, engine/src/vault/{hygiene,new}.ts, engine/src/server/server.ts, web/src/components/app/{memory-settings,composer-extras}.tsx, web/src/views/WorkspaceView.tsx, engine/test/chat-ui-wiring.test.ts
- **Decided:** Flag rather than merge, so no text is ever lost without the owner. Repeats suggest a saved prompt only, because saved steps can only come from a passed QA run.
- **Checks:** Both tsc checks exit 0. npm run web:build: built. Tests not run.
- **Not verified:** Running app; the overlap thresholds on real data.

---

## Unfinished chat and UI items wired, 2026-11-29 (Claude, Sonnet agent)

- **What:** Added the skill picker (chip, cleared per chat), context estimate, to-do panel, clickable clarifying choices (also after reload), slow-reply notice, friendly step names with a Technical details switch, CSV/JSON preview and the question for an unclear attached file, the first-run checklist, and the Work items page under Settings > Quality work and the command palette. Engine: skill text is now masked before it is capped and a left-out skill is shown as a step; a todos stream event; a mission keeps its clarifying question. Already wired and left as they were: streaming delta, approval cards, created-item links, missions, memory settings, PR changes and work item links, reo-card cards with chart and diagram.
- **Files:** web/src/components/app/composer-extras.tsx, web/src/lib/slow-notice.ts, web/src/views/WorkspaceView.tsx, web/src/App.tsx, web/src/components/app/{execution-chain,chat-extras,attachments}.tsx, web/src/lib/{preview,step-labels}.ts, engine/src/roles/skills.ts (pickedSkillPrompt), engine/src/server/server.ts, engine/test/chat-ui-wiring.test.ts
- **Decided:** A clicked choice is always sent as a chat message: it can never start a command, swarm or creation, and choices written by the model are sent with mode ask so they cannot start Full QA or the QA agent.
- **Checks:** npx tsc -p engine --noEmit: exit 0. npx tsc -p engine/tsconfig.test.json --noEmit: exit 0. npm run web:build: built (chunk size warning only). Tests written, not run.
- **Not verified:** None of these were seen in the running app.

---

## Resuming the unfinished chat and UI items, 2026-11-29 (Claude, main session)

- **Audit:** engine `tsc --noEmit` exit 0 and `npm run web:build` built; tree was clean. Not imported anywhere: `web/src/lib/context-meter.ts`, `web/src/lib/preview.ts`, `web/src/lib/step-labels.ts`, `web/src/components/app/onboarding.tsx`, `web/src/views/WorkItemsView.tsx`. No skill picker or slow-request notice found. To-do list and clarify choices: engine side present, UI to be confirmed.
- **Next:** one Sonnet agent wires and builds these. Tests are not run (not cleared by the owner).

---

## Fixes after the first live Full QA run, 2026-11-29 (Claude)

- Owner's run fq-mx0xkfho-e24384: 433 passed, 4 failed. Fixed: "home" and "#/home" counted as two pages, which filled the route limit before the settings pages; sidebar and chat history were re-clicked (new `qa-focus.ts`: one sample per list, sidebar once per run); QA Lab autonomous never changed page and stopped at 25 steps (now walks pages, up to 150); sign-in now pauses for the owner and continues; Cua is found in its install folder when PATH is stale; CDP defaults to the dev:qa port.
- New `qa/defect-insight.ts` and `failure-insight.tsx`: plain explanation, rating, causes, code lines (read-only search), next steps; AI opinion only on request, masked. Tried on the saved run: found the real lines.
- **Not verified:** these fixes in a new live run; the sign-in pause in the live app; the failure panel's look; an AI answer from a real model.

---

## Cua client vs the real driver 0.68.0: findings, 2026-11-29 (Claude, cua agent)

- **Checked against the real driver** (`cua-driver describe <tool>` plus real `cua-driver mcp` calls over stdio, on a throwaway WinForms window I opened myself; the binary is `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`, not on PATH in Git Bash). No click or key went to Aura, REO, an editor or a browser.
- **The old client was wrong in these ways:** results come in `structuredContent` (the text part is a sentence, not JSON); `list_windows` gives `app_name`, integer `window_id`, `bounds`, `minimized`, `is_on_screen` (no process name, no elevation field); `get_window_state` returns Markdown unless `tree_format:"elements"`, rows use `label` and `frame {x,y,w,h}` (no `name`/`text`/`bounds`); `window_id` must be an integer and tokens look like `s00000001:3`; `set_window_frame` needs x, y, width, height and rejects `delivery_mode`; `scroll` takes `direction`/`by`/`amount` (no `delta_y`); keys are lower case (`return`, `escape`) with a `modifiers` array; `type_text` needs `pid` beside the token.
- **Dialogs:** an owned dialog shows up as its own row in `list_windows` (same pid, new window_id; no owner field) and is also nested in the owner's tree. Escape via `press_key` closed it, but the call returned an error ("Invalid window handle") because the key-up hit a destroyed window: confirm by reading the window list, not by the call result. A click that opens a modal dialog once blocked for over 20 s: treat a timeout as unknown and look for a dialog.
- **File picker:** found by an Edit "File name:" plus Button "Cancel". `type_text` with a token wrote the path (read back confirmed) but appends to existing text. `set_value` on that field fails (`option_not_found`).
- **Minimize/restore: not safe.** Clicking the title-bar Minimize works in the background, but Restore is refused (`window_minimized`) and `set_window_frame` refuses a minimized window; only `bring_to_front` would restore it, and that stays blocked. Not driven.
- **Click results** are mostly `effect: "unverifiable"`; never report a click as proven by that.
- A form I opened was closed or moved by someone else twice while I tested; not by me.

## Cua client fixed and native checks added, 2026-11-29 (Claude, cua agent)

- **Code:** `engine/src/qa/cua_client.ts` rewritten for the real 0.68.0 shapes (structuredContent, `tree_format:"elements"`, integer window ids, `app_name`, new `listWindows(pid)`, `scroll`, `setWindowFrame(..., at)`, no foreground delivery ever). New `engine/src/qa/cua_native.ts` (dialogs, file pickers, resize with restore, title-bar presence, optional Close). `full-qa-layers.ts` `cuaLayer` runs them and reports each as PASSED/FAILED/SKIPPED; `types.ts` got `cuaDriver.testClose`. No tool added to the allow-list. Fixed the missing `ForbiddenList` import in `app-mcp-qa.ts` (another session had added it too).
- **Tests:** new `engine/test/cua-real-shapes.test.ts` plus fixtures in `engine/test/fixtures/cua/`; old fakes in `cua-harness.test.ts` and `qa-hybrid-dsl.test.ts` moved to the real shape. Skill `qa-cua-driver` updated.
- **Checks:** `npx tsc -p engine --noEmit` and `-p engine/tsconfig.test.json` clean; `npm test` 492 pass, 1 fail (`web: no link or frame takes its address from data`, in web/, not mine); `git diff --check` clean (CRLF warnings only).
- **Real driver:** schemas, list_windows, get_window_state, click, type_text into a file picker, press_key Escape on a dialog, set_window_frame, minimize and refused restore, all on my own WinForms probe windows. **Mock/fixture only:** `cuaLayer` end to end, `handleNewDialogs`, `resizeCheck`, `titleBarCheck` code paths (replayed captures, never run live through the new code); the fixture-file-into-picker branch (typed in a manual probe, not through the new code); the `background_unavailable` mapping (never seen from the real driver); elevation (driver gives no field). Four fixtures (`click_*`, `list_windows_minimized`) were rewritten from output I saw, not saved raw.
- **Not done:** live Full QA run against a real app; scroll never called for real.

---

---

## Self-contained Windows installer, 2026-11-29 (Claude, packaging agent)

- **What:** `npm run desktop:bundle` = web build, `scripts/stage-desktop.mjs` (allow-listed copy into `src-tauri/bundle-stage/app`, pinned Node 24.22.3 from nodejs.org with SHA-256 checked twice into `bundle-stage/node`, `npm ci --omit=dev`, then a privacy check of every staged file), then `cargo tauri build --config src-tauri/tauri.bundle.conf.json` (NSIS, per user, embedded WebView2 bootstrapper). Bundle settings are in the separate config so `cargo check` and `tauri dev` are unchanged.
- **Installed layout:** `main.rs` uses `<exe dir>/node/node.exe` + `app/bin/reo-installed.mjs` when present (else the old dev path). `bin/reo-installed.mjs` seeds a per-user home (`%LOCALAPPDATA%\SPIL REO\home`, `engine/src/install/home.ts`: roles, plugin, qa lists, vault templates; edited files are kept), sets `QSB_ROOT`/`REO_INSTALLED`, puts the bundled Node first on PATH, and runs the CLI in-process. All writes (data, vault, logs, QA output, config) go to the home; the install folder is read only. Small engine edits: `mcp/server.ts` honours QSB_ROOT, `commands-daily.ts` uses GUARD_ROOT, `health.ts` web check, `tools.ts` keeps bundled Node on PATH after setup.
- **Git:** now installable in the Health setup flow (`scripts/qa-tools.json`, winget `Git.Git` 2.56.1, consent via the existing window). `qa-setup.ps1` no longer demands node/npm/git up front (also fixed a typo `enginesrc` that disabled the checkout test). `playwright-core` moved to dependencies (the engine imports it at run time).
- **Verified:** staged folder copied to a temp dir, started with the bundled Node, PATH of only Windows folders, temp REO_HOME: UI server started, `/api/ping` ok, `/api/health/tools` reports node 24.22.3 and git missing, home seeded, nothing written under the install copy. That process was stopped.
- **Not verified / gaps:** install on a clean PC or Windows Sandbox; read-only ACL on the install folder (only no-write observed); Git install through winget (not in Windows Sandbox: no winget); installer unsigned (SmartScreen warning); Claude Code plugin `mcp-launch` still needs a checkout; model CLIs (claude, agy) are not bundled; upgrade/uninstall leave the home folder.
- **Sandbox test:** copy the setup exe in, run it (SmartScreen: More info, Run anyway), start SPIL REO, confirm the window opens and Health lists git as missing; no repo, Node or Git are needed.

---

## Plan limits from the CLIs, and sign-in fixes, 2026-11-29 (Claude)

- From a second AI session the owner ran: `agy acp --login` is the Antigravity sign-in; `claude auth status` is used for sign-in state.
- New `engine/src/usage/cli-limits.ts`: reads limits with `claude -p /usage` and `agy -p /usage` (no model turn, no tokens, no credential files or private endpoints). This replaces that session's refresh probe, which sent a real model prompt, and corrects its claim that Antigravity reports no limits. Cached 60 s; Refresh reads again; a CLI that sends /usage to the model is not asked again until Refresh.
- **Checks:** a real read on this PC returned 2 Claude and 4 Antigravity windows (about 9 s). Test results are in the commit.
- **Not verified:** the Usage screen in the running app (restart REO first); other CLI versions or plans. Claude's /usage output is text and may change in a later version.

---

## Checks fixed before first push, 2026-11-29 (Claude, main session)

- Updated stale tests: the security agent is now "Cyber Security Agent"; the blocked-secret test now runs in agent and non-agent mode and checks the saved chat. Reworded a comment in `safe-text.tsx` that tripped `web-safety`. The fake AWS-style key in `full-qa-readonly.test.ts` is built at run time. Fixed two test type errors. CUA skills no longer say to run `cua-driver serve`.
- **Open:** Cua client has not been checked against cua-driver 0.68.0 results; native dialogs, file pickers, title bar and resize are not driven; installed build is not self-contained; no live Full QA run.

---

## QA tool setup for every developer, 2026-11-29 (Claude, main session)

- **What:** added `scripts/qa-setup.ps1`, pinned `scripts/qa-tools.json`, `docs/qa-setup.md`, `npm run qa:setup`. Ran the script on this PC.
- **Checks:** installed and version-checked gitleaks 8.30.1, hurl 8.1.0, k6 2.4.0, semgrep 1.187.0, schemathesis 4.34.4, nuclei 3.11.1, osv-scanner 2.7.1, msedgedriver 158.0.4370.45, cua-driver 0.68.0. `cua-driver doctor` ok; telemetry disabled; autostart not registered. First run failed on a wrong TLS type name (fixed). It also reported npm packages missing because selenium-webdriver and axe-core were not yet in package.json.
- **Not verified:** setup on a second, clean PC; Full QA using these tools. Full QA code is still in progress. Not committed.

---

## Full QA run, modern layers, tool setup (2026-11-29)

- **Owner decision (ADR `docs/adr/002-full-qa-real-clicks.md`):** Full QA clicks every control it finds in the named loopback dev app. `safety.ts` matching only orders (ordinary, risky, run-ending last) and flags; each risky click is listed. Models get no click tool; nothing added to `agent-loop.ts`; `AGENTS.md` has one added sentence.
- **Engine:** `engine/src/chat/full-qa-intent.ts` (pure detector); `engine/src/qa/full-qa.ts` (`runFullAppQa`, 11 phases, one run at a time), `full-qa-types.ts` (snapshot parser for structured and old text format, risk classifier), `full-qa-bridge.ts` (one masked MCP connection, Stop-in-app via `structuredContent.cancelled`), `full-qa-explore.ts` (state-graph walk, hidden controls, diagnostics, flake retry, run-ending last), `full-qa-layers.ts` (readiness list, Playwright widths, CDP deep checks, WebDriver, Cua, seeded monkey with shrinking), `full-qa-store.ts` (`data/qa/full/<runId>/result.json` + `report.md`, strict id), `selector-heal.ts`. `app-mcp-qa.ts`: thrown steps now file a defect, flaky status, healed selectors reported (suite not rewritten), shared connection and Stop; autonomous explore orders by risk. `plugins/mcp-hub.ts` exports `defaultConnect`. `harness_api.ts` `safeQaScreenshotPath` also serves `<dataDir>/qa/full/<runId>/shots/*`.
- **Chat route:** `server.ts` checks `detectFullQa` before `decideRoute` (skipped for mode ask, files, missions), takes the HeavyLock, streams `{type:"fullqa",event}`, stores a compacted result in `fullQa` on the message; `GET /api/qa/full`, `/api/qa/full/:id`.
- **Web:** `components/app/full-qa-card.tsx`, `lib/full-qa.ts`, wired in `WorkspaceView.tsx` (live and stored); QA Lab "Full QA (real clicks) in chat" button opens the chat with the request (the run starts when it is sent). `web-safety.test.ts` now allows the card's single `<img src>` (same-origin artifact path).
- **Tools/setup:** `npm` deps pinned `selenium-webdriver@4.54.0`, `axe-core@4.14.1` (lockfiles changed). `scripts/qa-setup.ps1` got `-Json`, `-Only`, npm only in a checkout; `scripts/qa-tools.json` got `catalog`. `engine/src/health/tools.ts`, `GET /api/health/tools`, `POST /api/health/setup`; web `tool-setup.tsx`, `views/HealthView.tsx` (sidebar "Health"), first-run consent window in `App.tsx`.
- **Tests:** `engine/test/full-qa.test.ts`, `full-qa-server.test.ts`, `health-tools.test.ts` (mocked; nothing installed or run for real).
- **Checks:** see the final report of this session; failures in `agent-loop.test.ts` (role passes), `server-stream.test.ts` (blocked secret) and `web-safety.test.ts` (safe-text `dangerouslySetInnerHTML`) were reproduced on an untouched `git archive HEAD` copy, so they pre-exist.
- **Packaging, honestly:** `src-tauri/tauri.conf.json` has `bundle.active=false` (no installer is built) and `src-tauri/src/main.rs` starts `node bin/aura-guard.mjs ui` from PATH, finding the repo by walking up from the exe. An installed build on a clean PC is NOT self-contained today (needs Node, repo files, node_modules, web/dist). Not changed: bundling Node and the engine needs a Tauri bundle build and test that this PC cannot run safely.
- **Not verified at runtime:** everything against a real app, WebView2, CDP, msedgedriver, Cua, axe in a live page, the setup script's installs, the card visually (light/dark, keyboard).
- **Next:** try on a throwaway dev app with the new Aura MCP tools; decide on packaging.

---

## Target App MCP & Selenium QA + Generative UI Workspace (2026-11-29)

- **What changed:**
  - `engine/src/qa/app-mcp-qa.ts`: Added Target App MCP & Selenium-style QA runner (`listAppQaSuites`, `upsertAppQaSuite`, `deleteAppQaSuite`, `runAppMcpQaSuite`, `autonomousAppMcpExplore`), mapping abstract human actions (`snapshot`, `navigate`, `click`, `type`, `press`, `assert_text`, `assert_visible`, `screenshot`, `wait`, `mcp_call`) to any connected Target App MCP server's tools, resolving selector aliases (`data-testid`, `aria-label`), and auto-logging failed assertions into `upsertDefect`.
  - `engine/src/tools/registry.ts`, `engine/src/tools/execute.ts`, `engine/src/mcp/server.ts`, `plugin/aura-guard/skills/qa-app-mcp-selenium/SKILL.md`: Added `qa_app_mcp_run_suite` and `qa_app_mcp_autonomous_explore` (`51` tools on `dev`/`qa` MCP scopes; `support` stays `2`) and documented the Target App MCP UI contract for upcoming `origin/feature/selenium-automate` instrumentation.
  - `engine/src/server/server.ts`: Added `/api/qa/app-mcp/suites`, `/api/qa/app-mcp/suites/:id`, `/api/qa/app-mcp/connect`, `/api/qa/app-mcp/run` (NDJSON progress stream), and `/api/qa/app-mcp/autonomous`.
  - `web/src/views/QaLabView.tsx`: Reorganized QA Lab into a 2-pane Studio with a **Target App MCP & Selenium** section (quick-connect MCP endpoint, discovered tools, Autonomous Human QA runner, interactive Selenium-style step & selector builder, and live step execution trace).
  - `web/src/components/app/execution-chain.tsx`, `web/src/lib/safe-text.ts`, `web/src/components/app/safe-text.tsx`, `web/src/views/WorkspaceView.tsx`, `web/src/components/app/reo-bot-3d.tsx`, `engine/src/chat/prompt.ts`, `engine/src/chat/agent-loop.ts`: Added minimalist `ExecutionChain` timeline, wired `<SafeText>` Generative UI rendering (`metrics`, `callout`, `quote`, `hr`, `table`, `diagram`, `checklist`, `keyvalue`, `status`, `progress`), kept the peeking 3D bot calmly seated (no flying when thinking, watches typing via `gazeX`), and removed glossy visor glare.
  - `engine/test/app-mcp-qa.test.ts` & `engine/test/mcp.test.ts`: Added mocked Target App MCP suite, defect auto-filing, and autonomous exploration tests; updated MCP `dev`/`qa` tool count assertion to `51`.
- **Checks:** `npx.cmd tsc -p engine --noEmit` (exit 0), `node --experimental-strip-types --test engine/test/app-mcp-qa.test.ts engine/test/mcp.test.ts engine/test/connectors.test.ts` (`7/7` passed), `npm.cmd run web:build` (`tsc -b && vite build`, 2602 modules, exit 0), `git diff --check` (exit 0).
- **Next:** Ready to move to `SPIL AURA` branch `origin/feature/selenium-automate` to add its dev-only localhost MCP port + `ui_snapshot`/`ui_click`/`ui_type`/`ui_assert_text`/`ui_screenshot` tools and `data-testid` / Selenium test suites.

---

## Community AI Knowledge & Model Providers Ecosystem (2026-11-28)

- **What changed:**
  - `engine/src/brain/providers.ts`: Added 7 HTTPS OpenAI-compatible community AI providers (`perplexity-api`, `together-api`, `fireworks-api`, `cerebras-api`, `huggingface-api`, `nvidia-api`, `ollama-cloud-api`) to `OPENAI_COMPAT`, automatically exposed in model settings and `AddProviderDialog`.
  - `engine/src/plugins/knowledge-providers.ts`: Built Community Knowledge & RAG Provider Hub (`COMMUNITY_KNOWLEDGE_PROVIDERS`) cataloging `Google NotebookLM`, `Open Notebook (OSS)`, `AnythingLLM`, `Dify Knowledge Base`, `RAGFlow Engine`, `Obsidian Local REST API`, `Outline / Team Wiki`, `Repomix / AI Context Bundle` (`buildRepomixAiBundle`), plus user-defined custom HTTP/Webhook bridges (`addCustomKnowledgeProvider`, `removeCustomKnowledgeProvider`) with encrypted keys (`createKeyStore`), URL validation, and secret masking (`maskOutgoing`/`maskDeep`).
  - `engine/src/server/server.ts`, `engine/src/tools/registry.ts`, `engine/src/tools/execute.ts`, `engine/src/mcp/server.ts`: Added `/api/knowledge-providers*` routes (`GET`, `/custom`, `/:id/config`, `/:id/key`, `/:id/export-bundle`, `/:id/sync`) and `knowledge_provider_sync` (`49` tools on `dev`/`qa` MCP scopes).
  - `web/src/components/app/connector-icons.tsx`, `web/src/views/PluginsView.tsx`, `web/src/views/RepoLibraryView.tsx`: Added custom brand SVG icons (`open-notebook`, `anythingllm`, `dify`, `ragflow`, `obsidian-rest`, `outline`, `repomix-bundle`), 4 community MCP presets (`Context7 Docs MCP`, `Repomix MCP`, `Memory Graph MCP`, `Sequential Thinking`), a searchable/filterable **Knowledge Hub** directory with plain-English "Best for" explanations and custom tool linker, and direct **Repomix Bundle** / multi-provider **Sync** controls inside **Repo Library**.
  - `engine/test/repo-library.test.ts` & `engine/test/mcp.test.ts`: Added Repomix bundle, Obsidian Local REST PUT sync, and custom webhook provider lifecycle tests; updated MCP `dev`/`qa` tool count assertion to `49`.
  - `src-tauri/build.rs` & rebuilt `src-tauri/target/debug/spil-reo-desktop.exe`: Added `cargo:rerun-if-changed` directives for `icons/icon.ico`/`icons/icon.png`, stopped locking instance (PID 3620), rebuilt `.exe` embedding the orange bot-face icon, and updated documentation (`README.md`, `ARCHITECTURE.md`, `STATUS.md`, `AGENTS.md`, `SPIL_REO_BLUEPRINT.md`, `docs/README.md`, `docs/brain-settings.md`).
- **Checks:** `npx.cmd tsc -p engine --noEmit` (exit 0), `node --experimental-strip-types --test engine/test/repo-library.test.ts engine/test/mcp.test.ts engine/test/connectors.test.ts engine/test/brain-providers.test.ts engine/test/brain-settings-api.test.ts` (`24/24` passed), `npm.cmd run web:build` (`tsc -b && vite build`, 2599 modules, exit 0), `cargo build --manifest-path src-tauri/Cargo.toml` (exit 0), `git diff --check` (exit 0).
- **Not verified:** Live network sync against external community hosts (`anythingllm`, `open-notebook`, `dify`, `obsidian-rest`, or newly added HTTPS model endpoints) in a browser session.

---

## Repo Knowledge Library & Google NotebookLM Connector (2026-11-28)

- **What changed:**
  - `engine/src/library/repo-library.ts`: Read-only multi-branch scanner (`scanRepoBranchToLibrary`, `listRepoLibrarySnapshots`, `getRepoLibrarySnapshot`, `deleteRepoLibrarySnapshot`, `compareRepoBranches`, `askRepoLibrary`) reading git objects via `git ls-tree`/`git show`/`git log`/`git diff` (never switches checkout) and indexing Markdown docs, code files, functions/classes/methods/routes symbols, features, and commits per branch with secret masking (`maskOutgoing`/`maskDeep`).
  - `engine/src/plugins/notebooklm.ts` & `engine/src/plugins/store.ts`: Added `notebooklm` plugin id + Google NotebookLM connector (`getNotebookLmStatus`, `notebookLmKeyStore`, `validateNotebookLmEndpoint`, `buildNotebookLmSourcePack`, `syncSnapshotToNotebookLm`).
  - `engine/src/tools/registry.ts`, `engine/src/tools/execute.ts`, `engine/src/mcp/server.ts`: Registered `repo_library_scan`, `repo_library_query`, `repo_branch_delta`, and `notebooklm_sync` (`48` tools on `dev`/`qa` MCP scopes; `support` stays `2`).
  - `engine/src/server/server.ts`: Added `/api/repo-library`, `/api/repo-library/scan` (NDJSON streaming progress), `/api/repo-library/diff`, `/api/repo-library/ask`, `/api/repo-library/export-notebooklm`, `/api/repo-library/:id`, and `/api/notebooklm/*` routes.
  - `web/src/views/RepoLibraryView.tsx`, `web/src/views/ReposView.tsx`, `web/src/views/PluginsView.tsx`, `web/src/components/app/connector-icons.tsx`, `web/src/App.tsx`: Built NotebookLM-style 3-pane **Repo Library** page (`Studio Guide`, `Ask Notebook` with clickable citations, `Features & Routes`, `Functions & Symbols`, `Commits`, `Branch Delta` compare, and Source Reader), added branch-switch detection + 1-click scan/open in `ReposView`, and added `NotebookLmLogo` + **Google NotebookLM** tab in `PluginsView`.
  - `engine/test/repo-library.test.ts` & `engine/test/mcp.test.ts`: Added read-only multi-branch scan, delta diff, grounded + AI Q&A, NotebookLM source pack & bridge sync tests, and updated MCP `dev`/`qa` tool count to `48`.
- **Checks:** `npx.cmd tsc -p engine --noEmit` (exit 0), `node --experimental-strip-types --test engine/test/repo-library.test.ts engine/test/mcp.test.ts engine/test/connectors.test.ts` (`8/8` passed), `npm.cmd run web:build` (`tsc -b && vite build`, 2599 modules, exit 0), `git diff --check` (exit 0). Earlier `engine/test/web-safety.test.ts` passed 3/4 checks; the static regex check flagged pre-existing comment text in untouched `web/src/components/app/safe-text.tsx`.
- **Not verified:** Live runtime API calls against a hosted NotebookLM Enterprise endpoint or visual browser rendering in live UI.

---

## Live Composio & External MCP Server Hub Connectors (2026-11-28)

- **What changed:**
  - `engine/src/plugins/composio.ts`: Implemented encrypted `COMPOSIO_API_KEY` storage (`createKeyStore`), `getComposioStatus`, `composioListConnections`, `composioListActions`, and `composioExecuteAction` (with `maskOutgoing` secret blocking and `maskDeep` output masking).
  - `engine/src/plugins/mcp-hub.ts`: Implemented dynamic external MCP client hub (`stdio`, `http`, `sse` via `@modelcontextprotocol/sdk/client/*`), rejecting shell binaries (`cmd`/`powershell`/`bash`), probing/caching `discoveredTools` in `plugins/mcp-servers.json`, exposing `listDiscoveredMcpTools` into `GET /api/reo/agents`, and running `callExternalMcpTool` with `maskOutgoing`.
  - `engine/src/tools/registry.ts`, `engine/src/tools/execute.ts`, `engine/src/mcp/server.ts`, `engine/src/server/server.ts`: Added `composio_list_connections`, `composio_execute_action`, `mcp_hub_call_tool` (`44` tools on `dev`/`qa` MCP scopes; `support` stays `2`), dynamic `mcp__<serverId>__<tool>` dispatch, and `/api/composio/*` + `/api/mcp-hub/*` routes.
  - `web/src/views/PluginsView.tsx`: Added **Composio (100+ Apps)** and **MCP Server Hub** tabs for key setup, connection/action inspection, adding stdio/HTTP/SSE MCP servers, and one-click tool discovery.
  - `engine/test/connectors.test.ts` & `engine/test/mcp.test.ts`: Added unit tests and updated MCP dev tool count (`44`).
- **Checks:** `npx.cmd tsc -p engine --noEmit` (exit 0), `node --experimental-strip-types --test engine/test/connectors.test.ts engine/test/mcp.test.ts engine/test/n8n-integration.test.ts engine/test/swarm-learning.test.ts` (14/14 passed), `npm run web:build` (exit 0), `git diff --check` (exit 0).
- **Not verified:** Live API calls to `backend.composio.dev` or a live external MCP server in the browser UI.

---
## Chat attachments, smarter chat, agent mode (2026-11-28)

Clean-room; the SPIL AURA repo was not opened. **No tests were run** (not cleared), no model was called, no commit. New dependency: `unpdf@2.2.3` (MIT, no dependencies, installed with `--ignore-scripts`; its optional peers `pdfjs-dist` and `@napi-rs/canvas` were NOT installed, so no native code). `package-lock.json` and, because npm touched it, `yarn.lock` changed.

- **Why unpdf, not a hand-written extractor:** PDF text lives in compressed, font-encoded content streams; a node:zlib-only extractor is not honestly reliable. unpdf bundles Mozilla pdf.js (text only, no canvas, no worker). pdfjs-dist itself is 37 MB with an optional native canvas. DOCX is done with `node:zlib` (zip central directory, capped output).
- **Attachments:** `engine/src/chat/attachments.ts` (store, extraction, caps: 10 MB/file, 5/message, 30 and 50 MB/chat, 200,000 extracted characters, 150 PDF pages, 20 s PDF timeout), `engine/src/server/attachment-routes.ts` (POST upload as raw `application/octet-stream` with `?name=`; GET file, GET `/text`, POST `/open`, DELETE; all under `/api/chats/:id/attachments`), hook in `server.ts`. Chat messages carry `attachments` metadata (`StoredAttachment` in `chat/store.ts`); old messages with the `[Attached resource: ...]` text render as a card that cannot be opened ("file was not kept"). Originals and extracted text are stored unmasked (local, git-ignored `data/`) so the file can be opened again; masking happens when text would go to a model. "Open file" uses `explorer.exe <path>` (win32) / `open` / `xdg-open`, argument array, only for ids in the store, and only for an allow-list of extensions (pdf, images, txt, md, csv, tsv, log, json, yaml, docx, xlsx, pptx, rtf; not html/svg/exe/hta/lnk/macro Office).
- **PDF viewing under the CSP:** not embedded. An iframe/embed would need the page's `frame-ancestors 'none'` and `X-Frame-Options: DENY` relaxed on the file route, and the web-safety test forbids `<iframe`. The viewer (`web/src/components/app/attachments.tsx`) shows the extracted text plus an "Open file" button. Pictures use an `<img>` of the same-origin file route (CSP `img-src 'self'`); the web-safety test now allows exactly that one dynamic `src`, whose address comes from `attachmentUrl()` (accepts two 16-hex ids only). CSP unchanged.
- **Prompt and rules** (`engine/src/chat/prompt.ts`, `answer.ts`, `open-answer.ts`): general-assistant rules (general knowledge allowed; project facts only from cited sources; UNAPPROVED and no-ERP-write kept; plain text only, no Markdown); product name and selected backend/model are in the system prompt; deterministic identity reply stays for exact short messages (it is skipped when files are attached). Notes only keeps the old strict rules and does not send files. Relevance rule: look up project sources only if the message has topic words (generic words such as "what/file/model/tell" do not count) and, with files attached, names the project; keep a hit only if it shares 2 topic words (1 if the question has one, or names the project). Only cited sources show as chips (before: all were shown when none was cited).
- **History/length:** history 6 -> 10 turns, 1,500 -> 2,500 characters per turn, newest first, at most 40% of the room left after rules/files/question; `ANSWER_MAX_TOKENS` 900 -> 3,000 (a ceiling: you pay only for tokens written; "Keep the answer short" became "as short as the question allows"). Trade-off: longer history, files and agent steps raise input tokens on every call (a plan or API bill; on a CLI plan, quota). Attached text is re-sent with each follow-up within a 10,000 (Antigravity) / 30,000 character budget. The old `stripInvented` also mangled code (`a[-1]`) and indentation; fixed.
- **Agent mode** (`engine/src/chat/agent-loop.ts`, hook `AnswerDeps.agent`, request field `agent`, default on; composer "Agent" toggle): strict JSON text protocol, read-only allow-list (see AGENTS.md), 8 tool steps (15 after a plan of 3+), 5 role passes ("sub-agents" = the selected model with a role prompt and a narrower tool set, one after another), 240 s, 6,000-character results, results masked (a result that fails the mask stops the run), invented tool or bad JSON gets one error then the loop is told to answer, stop button aborts between steps (a model call in flight finishes first: `complete` has no abort). Steps stream live; Show work now lists them while running and after reload (`trace` -> work).
- **Speed:** a one-line hint appears under the composer when the picked model's label contains low/lite/flash/mini/haiku/nano. **Token streaming is NOT done**: `brain` returns whole replies (Anthropic API and OpenAI-compatible could stream, Claude CLI stream-json could be read incrementally, Antigravity `-p` text output and OpenCode not verified). CLI start-up time is inside the model step's timing.
- **Not built (asked for, left out on purpose):** background missions and Missions list, per-machine memory ("remember ..."), creating follow-ups/notes/defect drafts from chat, approval cards. They need a design of their own (storage, caps, secrets refusal, UI); half-building them would be unsafe. No action outside REO's data exists, so nothing needs approval yet.
- **Tests (not run):** new `engine/test/attachments.test.ts`, `engine/test/agent-loop.test.ts`; edited `chat.test.ts` (no-source test now Notes only + new tests), `web-safety.test.ts` (one allowed `src`), `native-tools.test.ts` and `server-stream.test.ts` (send `agent: false` so they keep checking the plain pipeline). Expected risk: the real-PDF test (hand-written PDF; pdf.js should repair the xref), the 413 upload test (client may see a reset), and anything else that asked a chat question and counted model calls or step ids with the default agent mode on.
- **Checks seen:** `npx tsc -p engine --noEmit` exit 0; `npx tsc -p engine/tsconfig.test.json --noEmit` exit 0; `npm run web:build` passed (existing chunk-size warning).
- **Unverified:** everything at runtime: real PDF/DOCX extraction, upload from the browser, the viewer and card look (light/dark, keyboard), Open file on this PC, agent behaviour with real Antigravity/Claude output (JSON discipline of low-effort models is unknown), restart the engine to load the routes.
- **Next:** run the new tests when allowed; try a PDF, a scanned PDF and a DOCX in the app; decide on streaming (brain change) and on missions/memory/follow-through.

---


## REO Agent Swarm v2: 12 Specialist Agents, Live Swarm UI, Chat Steering, REO Creations & Self-Learning (2026-11-28)

- **What changed:**
  - `engine/src/agents/registry.ts`: Extended `AgentId` and `PREBUILT_AGENTS` with `a11y`, `perf`, `release`, `architect`, and `triage` (12 specialist agents total), added `defectSourceFor`, added `@custom-<slug>` detection, and upgraded `routeIntentToAgents` to apply learned keyword-routing weights.
  - `engine/src/agents/mission-control.ts`: Added active mission registry & live chat-in steering (`registerMission`, `postMissionMessage`, `abortMission`, `drainInbox`, `isAgentSkipped`) supporting `stop`/`abort`, `skip <agent>`, `@<agent>` hot-add, and masked notes fed to user-correction learning.
  - `engine/src/agents/runner.ts`: Refactored into modular `STEP_RUNNERS` with bounded concurrency (`MAX_PARALLEL_AGENTS = 3`), per-agent timeout enforcement (`maxTimeSeconds`), live `agent`/`chat`/`learned` NDJSON events, custom agent `allowedTools` guarding, and post-mission `recordMissionOutcome` + `maybeSelfCreate`.
  - `engine/src/agents/creations.ts` & `engine/src/roles/skills.ts`: Added REO-created `custom-<slug>` agents, `reo_<slug>` composite tool pipelines (`runCompositeTool` excluding `external_notify`), `data/generated-skills/*/SKILL.md` skills (`createdBy: "reo"`), deterministic `designFromDescription`, `/create` command in `tools/native/chat.ts` & `web/src/lib/slash.ts`, and autonomous `maybeSelfCreate` capped at `MAX_SELF_CREATED = 20`.
  - `engine/src/learning/self-learning.ts`: Added continuous `learning.json` store with keyword routing weights (+0.25 reward, 0.98 decay, 0..3 clamp), tool reliability stats, repeated patterns, `recordFeedback` (`up`/`down`), and `recordUserCorrection` promoting confirmed lessons into verified procedural `qa-memory`.
  - `engine/src/server/server.ts` & `engine/src/mcp/server.ts`: Added live mission control (`/api/reo/mission/:id/{message,stop,feedback}`, `/api/reo/missions/active`), creation CRUD (`/api/reo/create`, `/api/reo/custom-{agents,tools}/:id`, `/api/reo/generated-skills/:name`), learning routes (`/api/reo/learning*`), and `run_reo_composite_tool` (41 MCP tools on `dev`/`qa`; `support` stays isolated to 2).
  - `web/src/components/app/agent-swarm.tsx`, `web/src/views/WorkspaceView.tsx`, `web/src/views/AgentsView.tsx`, `web/src/views/HarnessView.tsx`: Added inline `AgentSwarm` live grid + activity feed + steering + thumbs feedback card in chat without locking the composer, "Created by REO" badges & "Create with REO" form in Agents, and the **Self-Learning** tab in QA Harness.
  - `plugin/aura-guard/skills/{qa-swarm-orchestration,qe-self-learning}/SKILL.md`, `engine/test/swarm-learning.test.ts`, & `engine/test/mcp.test.ts`: Added playbooks and full test coverage.
- **Not verified:** Live browser rendering of the inline `AgentSwarm` card, active chat-while-running flow, and **Self-Learning** tab in a live browser window.

---

## Wave 1–3 Full Suite Implementation: Browser/Visual/A11y, Tier 0 AST/Mutation, DevSecOps, API Fuzz/Hurl/k6, Observatory, Eval Lab & Skill Proposals (2026-11-28)

- **What changed:**
  - `engine/src/util/cli-runner.ts`: Safe zero-shell external CLI prober (`runOptionalCli`) and read-only repo file walker (`resolveTargetRepo`, `walkRepoSourceFiles`).
  - `engine/src/qa/visual_and_a11y.ts`: Implemented `qaA11yTreeSnapshot`, `qaVisionGroundScreen`, `qaVisualDiff`, `qaAxeAudit` (with SHA-256 defect ingestion), and `qaLighthouseBudget` (localhost CWV history).
  - `engine/src/qe/tier0_suite.ts`: Implemented `reviewAstGrep`, `qeDeadCodeScan`, `qeArchBoundaries`, and `qeMutationScore` (Tier 0 deterministic analysis with optional CLI integration + zero-install TS fallbacks).
  - `engine/src/qa/devsecops_suite.ts`: Implemented `secSemgrepScan` (OWASP SAST + SARIF v2.1.0 ingestion to `Defects`), `secGitleaksHistory` (read-only git commit secret audit with redaction), `secDependencyCves` (OSV/Trivy/lockfile CVE release gate returning `BLOCK_RELEASE`), and `secNucleiLocal` (localhost-only dynamic exposure probe).
  - `engine/src/qa/api_and_load.ts`: Implemented `apiSchemathesisFuzz`, `apiHurlRunner`, and `qaK6SmokeLoad` (hard-capped to localhost, max 10 VUs, max 10s, max 100 requests).
  - `engine/src/automation/observatory_and_evals.ts`: Implemented OpenTelemetry `MissionTrace`/`OtelSpan` storage (`recordMissionTrace`, `listMissionTraces`), Promptfoo-style `runModelBenchmark`/`listModelBenchmarks`, and Hermes/Goose `SkillProposal` loop (`proposeSkillImprovement`, `reviewSkillProposal`, `detectAndProposeFromDefects` — writes only `status: proposed` drafts to Vault `inbox/`).
  - `engine/src/tools/execute.ts`, `engine/src/tools/registry.ts`, `engine/src/agents/registry.ts`, `engine/src/agents/runner.ts`, `engine/src/mcp/server.ts`, `engine/src/server/server.ts`: Registered and wired all 16 new tools across registries, autonomous mission tracing, dev/qa MCP scopes (`40` tools; `support` remains isolated to `2` tools), and `/api/reo/{tools/run,traces,benchmarks,benchmarks/run,skill-proposals}` HTTP endpoints.
  - `plugin/aura-guard/skills/*/SKILL.md`: Added all 19 Wave 1–3 skill playbooks.
  - `web/src/views/HarnessView.tsx` & `web/src/views/QaLabView.tsx`: Added CSP-safe SVG **Observatory** trace waterfall tab, **Evaluation Lab** benchmark comparator tab, **Skill Proposals** human review tab, plus 4 interactive **QA Lab** runner tabs (`Visual & A11y`, `Tier 0 AST & Mutation`, `DevSecOps`, `Fuzz, Hurl & Load`).
  - `engine/test/waves-all.test.ts` & `engine/test/mcp.test.ts`: Added full automated coverage for Categories 1–6 and updated MCP dev tool count (`40`).
- **Not verified:** Live browser rendering inspection of the new `HarnessView` / `QaLabView` tabs or live native optional binaries (`sg`, `semgrep`, `gitleaks`, `osv-scanner`, `nuclei`, `k6`).

---

## Chat, search, shortcuts, resilience and diff reading (T3 Code review) (2026-11-28)

Ideas came from reading pingdotgg/t3code (MIT) as untrusted reference. **No code, names or assets were copied**, so there is no `THIRD_PARTY_NOTICES.md`. Nothing from it was run. No new dependency; CSP unchanged. **No tests were run** (not clearly allowed). No commit.

- **Chat history** (`web/src/components/app/chat-list.tsx`): search titles and message text, pin, rename, copy as Markdown, delete. Engine: `ChatStore.search` / `update`, `pinned` on `Chat` and `ChatSummary` (`chat/store.ts`); `GET /api/chats/search?q=`, `PATCH /api/chats/:id` (a name with a detected secret is refused).
- **Chat page** (`views/WorkspaceView.tsx`, `lib/chat.ts`, `components/app/chat-find.tsx`): find in chat with marks (plain React text), per-chat unsent drafts (memory only, never on disk), up/down arrow recall, Use again / Copy on own messages, 4,000-character meter, attached file text shortened to fit.
- **Fixed in the chat page:** a late reply could overwrite a message in another chat; Stop left "Working..." for good; Enter during a reply threw the typed text away; attachments over the engine's 4,000-character limit were refused; a failed chat create left "Working..."; 1-3 character chat titles showed as "New chat".
- **Saved prompts:** new `engine/src/chat/prompts.ts` (`data/prompts/prompts.json`, secrets refused, max 100), `GET/POST /api/prompts`, `DELETE /api/prompts/:id`; `components/app/saved-prompts.tsx` in the composer.
- **Command palette** (`App.tsx`): commands filter as you type (before, typing hid them), Settings tabs open directly, chat results open the chat. `CommandDialog` takes `shouldFilter`.
- **Keyboard:** `lib/keybindings.ts`, Settings > Keyboard (change, turn off, reset, clash check); help dialog shows the current keys.
- **Notifications:** Settings > Notifications, off by default, fixed text, only when the window is not in front (`lib/notify.ts`).
- **Resilience:** `components/app/error-boundary.tsx` around the app, each page, Workspace and the 3D bot; `lib/connection.ts` polls new `GET /api/ping` every 15 s, with an offline / not-paired banner and click-to-check in the sidebar (before: checked once at load).
- **Diffs** (`components/app/diff-view.tsx`, `lib/diff-review.ts`): path filter, Hide test files (by name only; new `hideTests` pref), copy path, Viewed marks that clear when the file's patch differs (turning Hide whitespace on or off changes the patch too). Files without patch text cannot be marked.
- **Checks:** `npm run web:build` passed on the final code (existing chunk-size warning for `three`). `npx tsc -p engine --noEmit` exit 0 after this work's engine changes; the final run exit 1 with one error, `engine/src/agents/runner.ts(353,16)` (`traceId`), in a file another session was editing at the same time; not touched. No new `dangerouslySetInnerHTML`, dynamic `href`/`src` or `window.open` (grep).
- **Concurrent edits:** another session was changing `server.ts`, `runner.ts`, the tool/agent/MCP registries and adding engine modules and skills.
- **Left out:** terminal, project scripts, agent adapters, git write actions, worktrees, PR comments/review submit, remote pairing, voice, browser preview, a tiptap editor, markdown rendering (no renderer by rule), a skill picker (a picked skill would change nothing in a chat answer), PR detail diffs (the list API gives no diff).
- **Not verified:** all tests, the new routes, and every new screen (nothing opened in a browser or Tauri). Whether WebView2 shows notifications is unknown (the test button reports it). Restart the engine to load the new routes.
- **Next:** run `npm test` when allowed; add tests for chat search/update, prompt secret refusal, `composeMessage` and `isTestFile`; check the screens live.

---

## Plan items 1-12: missing screens and wiring (2026-11-28)

Clean-room; the SPIL AURA repo was not opened. Item 13 is still design only. **No tests were run** (the owner's instruction on testing was unclear). No commit.

- **Defects page** (`web/src/views/DefectsView.tsx`, new `components/app/daily-digest.tsx`): times seen, first/last seen, history, Acknowledge / Remove acknowledgement, Mark resolved, `resolved` board column and filter, Daily digest tab. Sample records are listed with a "Sample data" mark but left out of stats, the chart, PDF export and Teams. `HomeView.tsx` charts drop samples; `charts.tsx` counts `resolved`; `ActivityView.tsx` marks samples.
- **Engine, defects:** `DEFECT_STATUSES`; `PATCH /api/defects/:id` refuses unknown status (400); status changes set/clear `resolvedAt`; digest "still open" no longer includes `fixed`; `/api/defects/report` and `/notify-teams` use real records only (400 if every chosen id is a sample or unknown).
- **Lessons:** new owner-triggered `POST /api/notes/lessons` (`suggestLessonsForRepos`, one cap of 10 across repos, proposed notes only, no model). Button on Knowledge > Inbox board.
- **Inbox bug fixed:** Knowledge, Activity and the notifications popover read `items`/`notes`, but `/api/inbox` returns `groups`, so they showed nothing. New `web/src/lib/inbox.ts`.
- **Note hygiene:** Knowledge > Note checks tab (`components/app/note-checks.tsx`), read-only.
- **Review rounds and split:** the app's repository review now counts rounds too (`noteReviewRound`, `data/reviews/<repo>/rounds.json`, one round per distinct diff per base commit, same cap of 3; separate from the CLI count, which counts saved `.md` reports). Result has `round` and `reportViews`. Past the cap only blockers show. Fixed: a capped saved report still listed non-blockers in the appendix. CLI `review` prints the round line and the owner/reviewer groups. App review is grouped the same way.
- **Report views:** Simple/Technical toggle (`components/app/report-view.tsx`) in the repo review, QA run detail and digest.
- **Repeated steps:** "Save as repeated steps" on a passed run; `components/app/saved-steps.tsx` on QA Runs (Check only = dry run; Run steps asks to confirm).
- **Follow-ups:** new page `web/src/views/FollowupsView.tsx` (follow-ups and per-chat tasks), added to the sidebar in `App.tsx`.
- **Checks:** `npm run web:build` (`tsc -b && vite build`) passed; Vite warned about a chunk over 500 kB (`three`). `npx tsc -p engine --noEmit` exit 1 with 2 errors, both in `engine/src/plugins/n8n.ts` (lines 81 and 100), a file another session was adding at the same time; not touched. No errors in other engine files. The test tsconfig was not checked.
- **Concurrent edits:** another session added n8n work (including edits to `server.ts` and `runner.ts`) during this one.
- **Not verified:** all tests, every new route, and every new screen (not opened in a browser). The running engine needs a restart to load the new routes; until then the rebuilt app's new buttons will get errors.
- **Next:** fix the two `n8n.ts` type errors, run `npm test` when allowed, add tests for the new route, repo review rounds and the sample filters, then check the screens live.

---

## Phase 3 items 10-12: repeated steps, follow-ups, report views (2026-11-28)

Clean-room from the plan text; the SPIL AURA repo was not opened. Implement-only session: **no tests, build or typecheck were run.** Item 13 (helper agents) is a design section only in `docs/plans/qa-qe-phases.md`; no runtime.

- **10 Repeated steps** (new `engine/src/steps/store.ts`): `data/steps/steps.json`. `stepsFromRun` (only a run whose `run.status` is `passed`) makes `/read repo/path` steps for changed files. `ALLOWED_ACTIONS` = `/ls /read /find /system /time`; `checkStep` refuses anything else (and multi-line args). `replayStepList` runs through `runToolLine` only; no model call (`modelCalls: 0`). Routes: `GET /api/steps`, `POST /api/steps` ({runId, name?}), `POST /api/steps/:id/replay` (dry run unless body `{"run": true}`).
- **11 Follow-ups and tasks** (new `engine/src/followups/store.ts`): `data/followups/followups.json` and `tasks.json`. Text containing a detected secret is refused (400), so none is stored; `maskedFollowup` gives the masked copy for model use (not wired to any model call). Routes: `GET/POST /api/followups`, `PATCH /api/followups/:id`, plus `GET/POST /api/tasks?session=`, `PATCH /api/tasks/:id`.
- **12 Report views** (new `engine/src/reports/views.ts`): `ReportModel`, `renderReport`, `parseView` (default simple). `?view=simple|technical` adds a `report` field to `GET /api/qa/run`, `GET /api/defects/digest` and `POST /api/repos/:id/review` (also in the stream result event). Existing response fields are unchanged.
- **Other files changed:** `engine/src/server/server.ts`, `engine/src/repos/routes.ts`, `docs/plans/qa-qe-phases.md` (statuses, item 13 design).
- **Not verified (nothing was run):** type correctness, all routes, existing tests (a test checking exact JSON of those three routes may now see the extra `report` field), `stepsFromRun` path form against `/read`, and the web UI (not touched; does not show any of this).
- **Next:** `npx tsc -p engine --noEmit`, `npm test`, add tests for replay refusal, secret refusal and both views.

---

## Phase 2 items 5-9: repeat bugs, review rounds, note hygiene, lessons, sample guard (2026-11-28)

Clean-room from the plan text (`docs/plans/qa-qe-phases.md`); the SPIL AURA repo was not opened. Implement-only session: **no tests, build or typecheck were run.**

- **5 Repeat bugs** (`engine/src/defects/store.ts`): a returning fingerprint keeps one record, adds 1 to `recurrenceCount`, raises severity one step (cap critical; incoming severity/status never lower it) and reopens a `fixed`/`resolved` record. New fields: `recurrenceCount`, `firstSeen`, `lastSeen`, `acknowledged`, `acknowledgedAt`, `resolvedAt`, `history[]` (append only). `acknowledged` is separate from `status`. New status `resolved`. `updateDefectStatus` takes `acknowledged` and `resolved`. `buildDailyDigest(records, date)` gives plain text: new, recurring, acknowledged and still open. Routes in `server/server.ts`: `GET /api/defects/digest?date=YYYY-MM-DD`; `PATCH /api/defects/:id` accepts `acknowledged` and `resolved`. Old records without the new fields are treated as count 1.
- **6 Review rounds** (`engine/src/review/report.ts`): `MAX_REVIEW_ROUNDS = 3` (`writeReviewReport` 4th arg overrides). Round = earlier reports in the same repo folder with the same base sha, plus this one. Past the cap only blockers are listed. Comments are split "For the owner to fix" (blocker, risk) and "For the reviewer to judge" (suggestion) via `splitFindings`. `PLAIN_REPORT_RULE` and `plainText()` keep finding text on one line, cut at 240 characters. The model prompt in `reviewer.ts` was not changed.
- **7 Note hygiene** (new `engine/src/vault/hygiene.ts`, route `GET /api/notes/hygiene`, read-only): look-alikes when shared words / words of the smaller note >= `DUPLICATE_OVERLAP_THRESHOLD` (0.8), notes under 8 distinct words skipped, max 200 pairs; outdated when `reviewed` (else `created`) is more than 60 days old. Deprecated notes skipped. The vault has no "updated" field, so age uses those two dates.
- **8 Lessons** (new `engine/src/vault/lessons.ts`): `suggestLessons(vaultDir, repoPath)` / `proposeLessonNotes(vaultDir, turns)` pick owner turns with rule wording (never, always, must, don't, ...), mask them, and write with `newNote()` so they are `status: proposed` `choice` notes. Dedupe by `lesson-hash` comment, max 10 per run, 14-day window. Not wired to any route or command; never approves.
- **9 Sample guard**: `upsertDefect` input takes `sample` or `fixture`; such records get `sample: true` and a separate fingerprint space (never merge with real ones). `listProductionDefects` drops them; used by the digest and `/api/reo/system` `defectsCount`. `GET /api/defects` still lists everything (sample flag visible); `POST /api/defects` accepts `sample`/`fixture`. Only the defect store has this; QA run records, notes and other stores are not flagged.
- **Not verified (nothing was run):** type correctness, any behaviour above, existing tests (a test that checks `upsertDefect` overwriting severity, or exact report text, may now fail), the web UI (does not show recurrence, acknowledged, resolved or the digest; `resolved` is a new status value the UI may not know). `report.ts` round counting reads the first line of existing `.md` reports.
- **Next:** run `npx tsc -p engine --noEmit` and `npm test`, add tests for recurrence, digest, hygiene, lessons and the round cap.

---

## Proof scope, system health, unattended daily run, desktop-test blocks (2026-11-28)

Clean-room from written descriptions; the SPIL AURA repo was not opened.

- **Proof scope:** `qa/evidence_scope.ts` (`classifyChange`, `evaluateEvidence`; app / service / docs-tool / unknown; complete / incomplete / blocked). `qa/evidence.ts` `runEvidence` adds `evidenceScope` to the packet and `evidence` to `GET /api/qa/run`. `prs/manager.ts` (`evidenceScope`, `required` now from the scope), `repos/review.ts` (`evidence`), `review/report.ts`, `commands-review.ts`, `Review.changedPaths`. UI `components/app/proof-panel.tsx` in the repo review and QA run detail. Optional `.artifacts/qa/<runId>/proof.json`: `environment`, `interaction{source,steps}`, `screenshots[{source,width,path}]`, `video{source}`, `serviceReadback{source:"real-service",request,result,readback}`, `checkOutput{command,output}`, `noAppPathReason`. PR readiness and code review credit no proof (nothing is tied to a commit). The packet's "Environment" line is now labelled policy, not verified.
- **Health:** `health/health.ts` (`runHealth`, 12 s per check, parallel, fixed text only, index opened read-only), `GET /api/health`, `aura-guard health [--json]` (`cli/commands-health.ts`), Settings > System health.
- **Daily:** new steps `health`, `qa-backend`, `qa-pr-readiness` in `roles/daily.json`. `--unattended` or no terminal: only the commands in `UNATTENDED` (`commands-daily.ts`) run; model steps (diary) and anything else are skipped with a reason. Child stdin is closed. `bin/schedule-daily.ps1` passes `--unattended`. No task installed. The chat `/daily` has no terminal, so it also skips the diary.
- **Desktop safety (behaviour change):** `cuaDriver.allowedApps` is now required and matched on the exact program name (before: optional, substring, window title counted). More shells, terminals, IDEs and script hosts; REO's own window/process; elevated or unverifiable windows refused. Cua tool allowlist; only navigation keys plus Enter in a real search field. Crawler: NaN `maxActions` removed the cap (fixed), re-judges before each click. `win-uia-crawler.ps1`: requires window handle and program name, rechecks program/elevation/title, exact unique control name (before: substring, any window of the PID). A root without `qa/forbidden-actions.json` now gets the shipped list (before: empty). `attachAura` skips pages titled SPIL REO. `qa-hybrid-dsl.test.ts` now sets `allowedApps`.
- **Cannot be enforced:** a shell inside an allowed app (embedded terminal, browser tab, renamed program; the lists go by name); allowing a browser allows all its non-REO windows; the cua-driver backend reports no elevation unless it sends `elevated`; Playwright/CDP has no process or elevation check; Enter and navigation keys go to whatever has focus; a window can change between the check and the click; the user's own `cuaDriver.command` / `CUA_DRIVER_CMD` chooses the driver binary; running the PowerShell script by hand has a shorter deny list and no allowlist.
- **Proof limits:** REO cannot tell whether an attached app used mock data, watch the video, or verify anything a person writes in proof.json. Path rules can misplace a file (unplaced = service).
- **Checks:** `npm run typecheck` pass. `npm run web:build` pass (the final build printed a chunk-size warning; it appeared after the concurrent 3D bot work below, cause not checked). `bin/schedule-daily.ps1` was edited but not run: the permission check denied even the print-only dry run. `npm test`: 391 tests, 390 pass, 0 fail, 1 skipped (55 files; 11 new in `evidence-health-safety.test.ts`). `git diff --check` clean apart from CRLF notices. cargo check not run (no Rust change).
- **Live:** own engine on a free port with a temp root (copied roles/qa, new config and data), throwing model call, faked launcher, headless Edge: Add repository picker passed (start places, missing-folder error, list, look inside, Backspace, taken id, add, temp config written, "Already added"); proof panels in review and run detail; health section; 0 model calls, 0 page errors, only the expected 404/409; user config hash unchanged. `daily --unattended` in a temp copy (prs/mine steps skipped by flag): diary refused; index refused by the resource guard, health and stale failed as expected there. `health` against the real config: ok/warn only (index behind for one repo; desktop tests off, no allowed app). UIA script on a probe Edge window: 10 windows listed, none unknown; handle/shell/program refusals worked; one real click on "Orders" reached the page; partial name "Order" refused. Not run: cua-driver, an elevated window, the Tauri window, a real scheduled task.
- **Concurrent edits:** while this ran, something else changed `web/package.json`, `web/package-lock.json`, `web/vite.config.ts`, `web/src/views/WorkspaceView.tsx` and added `web/src/components/app/reo-bot-3d.tsx`. Not touched by this work.
- **Next:** owner adds `cuaDriver.allowedApps` to the local config before desktop tests; restart the engine to load this code.

---

## n8n Automation Integration, Tools & Skills (2026-11-28)

- **What changed:**
  - `engine/src/plugins/n8n.ts`: Added n8n integration (`validateN8nEndpoint`, encrypted `N8N_API_KEY` via `createKeyStore`, `n8nListWorkflows`, `n8nListExecutions`, `n8nTriggerWebhook` gated by `maskOutgoing`, and `buildN8nQaEventPayload`).
  - `engine/src/plugins/store.ts` & `engine/src/tools/registry.ts`: Added `"n8n"` plugin (`n8n Automation`) and `n8n_list_workflows`, `n8n_list_executions`, `n8n_trigger_webhook` to `BUILTIN_TOOLS`.
  - `engine/src/agents/registry.ts` & `engine/src/agents/runner.ts`: Wired n8n skills/tools to `qa`, `qe`, and `report`, added `n8n`/`webhook` routing pattern, and added `step-n8n` to autonomous missions.
  - `plugin/aura-guard/skills/qa-n8n-automation/SKILL.md` & `qe-n8n-triage/SKILL.md`: Added autonomous n8n automation and execution triage skills.
  - `engine/src/tools/native/chat.ts`, `web/src/lib/slash.ts`, & `engine/src/mcp/server.ts`: Added `/n8n` chat command (`status`, `workflows`, `executions`, `trigger`) and registered the 3 n8n tools on `dev`/`qa` MCP scopes (`support` remains 2 tools).
  - `engine/src/server/server.ts` & `web/src/views/PluginsView.tsx`: Added `/api/n8n/{status,key,workflows,executions,trigger}` and the **n8n Automation** UI tab in Plugins.
  - `engine/test/n8n-integration.test.ts` & `engine/test/mcp.test.ts`: Added unit tests (including masking-gate blocking on planted secrets) and updated MCP tool count assertion (`24`).
- **Checks:** `npx.cmd tsc -p engine --noEmit`, `node --experimental-strip-types --test engine/test/n8n-integration.test.ts engine/test/mcp.test.ts engine/test/reo-platform.test.ts`, `npm run web:build`, and `git diff --check` (see below).
- **Not verified:** Live calls against a running local/remote n8n server and live UI interaction on the Plugins -> n8n Automation tab.

---

## Documentation Organization & Architecture Refresh (2026-11-28)

- **What changed:**
  - Created `docs/README.md` indexing all root Markdown documents, `docs/` technical guides, ADRs, and phase plans.
  - Updated `README.md`, `ARCHITECTURE.md`, and `STATUS.md` to reflect SPIL REO as built (`web/` React 19 + shadcn/ui + Three.js frontend, Tauri 2 shell, multi-provider CLI subscription sign-in, 3-column model picker, file attachments, and the Hermes-inspired QA Harness with configurable profiles, 3-layer QA memory, triggers, checkpoints, and Quality Gate).
- **Checks:** `git diff --check` (see below).

---

## Hermes-Inspired Autonomous QA Harness (2026-11-28)

- **What changed:**
  - `engine/src/agents/profiles.ts`: Configurable per-agent profiles (`systemPrompt`, `modelOverride`, `maxToolCalls`, `maxTimeSeconds`, `enabled`) with named safety bounds (`MAX_TOOL_CALLS_LIMIT = 50`, `MAX_TIME_SECONDS_LIMIT = 600`, `MAX_SYSTEM_PROMPT_CHARS = 4000`) persisted in `agent-profiles.json`.
  - `engine/src/memory/qa-memory.ts`: 3-layer persistent QA memory (`project`, `execution`, `procedural`) separating `hypothesis` entries from `verified` facts (`verifyMemory` promotion, `recallMemory` token scoring with verified boost).
  - `engine/src/automation/harness.ts`: Pre-seeded & customizable QA automation triggers (`schedule`, `on_commit`, `on_pull_request`, `on_test_failure`, `on_security_alert`, `on_release_candidate`), execution checkpoints (`baseline` / `completed`), and deterministic Quality Gate (`PASS` / `NEEDS_REVIEW` / `BLOCK_RELEASE`).
  - `engine/src/agents/runner.ts` & `engine/src/server/server.ts`: Missions now honor enabled agent profiles, recall memory, record baseline/completed checkpoints, log defect findings as `hypothesis` execution memory, emit `verdict` events, and expose `/api/reo/agents/:id`, `/api/reo/memory*`, `/api/reo/automation*`, and `/api/reo/checkpoints`.
  - `web/src/views/HarnessView.tsx` & `web/src/App.tsx`: Added the **QA Harness** page (Memory Explorer, Automation & Triggers, Checkpoints) to the sidebar.
  - `engine/test/hermes-harness.test.ts`: Unit tests for profiles, 3-layer memory, automation triggers, checkpoints, and quality gate verdicts.
- **Checks:** `npx.cmd tsc -p engine --noEmit`, `node --experimental-strip-types --test engine/test/hermes-harness.test.ts`, `npm run web:build`, and `git diff --check` (see below).
- **Not verified:** live UI interactions on the new QA Harness page or full `npm test` run.

---

## Workspace 3-Column Provider/Model Picker & File Attachments (2026-11-28)

- **What changed (`web/` only):**
  - `web/src/components/app/chat-model-picker.tsx`: Created `ChatModelPicker` with a pill trigger (`ProviderIcon` + active model label) and a 3-column popover (left provider icon rail + Favorites `★` persisted in `localStorage`, middle searchable model list with star pins and `Ctrl+1..9` badges, right Thinking Level selector `Low` / `Medium` / `High` / `Extra` matching model variants).
  - `web/src/views/WorkspaceView.tsx`: Replaced the old `Command` model picker with `ChatModelPicker`, and added file/resource uploading via a `Paperclip` button and drag-and-drop (`MAX_ATTACHMENTS = 5`, `MAX_ATTACHMENT_CHARS = 12_000`), removable attachment chips above the textarea, and `[Attached resource: ...]` prompt prepending on submit.
- **Checks:** `npm run web:build` and `git diff --check` (see below).
- **Not verified:** live UI layout, drag-and-drop file selection, and Favorites/Thinking Level switching in a running app.

---

## Providers Settings & 3-Step Official Sign-In Wizard (2026-11-28)

- **What changed:**
  - `engine/src/server/providers.ts`: Added `POST /api/providers/:id/signin` (`SIGNIN_ARGS` for `antigravity-cli`, `claude-cli`, `opencode-cli`) which resolves the CLI binary path and spawns `<cli> auth login` detached with an argument list (`child.unref()`), forgetting the cached provider status.
  - `web/src/components/app/add-provider-dialog.tsx`: Created `ProviderIcon`, `officialSignInLabel`, and the 3-step `AddProviderDialog` wizard (`Provider` → `Identity` → `Config`) supporting one-click official CLI sign-in (`Continue with Google` / `Continue with Claude` / `Sign in with OpenCode`) as well as manual CLI/API key setup.
  - `web/src/components/app/providers-settings.tsx`: Integrated `AddProviderDialog` and `ProviderIcon`, added an **Account** row for CLI subscription sign-in / account switching, enriched subscription status labels, and added a filterable **Models** list per provider.
- **Checks:** `npm run web:build`, `npx.cmd tsc -p engine --noEmit`, `node --experimental-strip-types --test engine/test/providers-api.test.ts`, and `git diff --check` (see below).
- **Not verified:** live OAuth/CLI browser sign-in flow and visual layout of the dialog/settings in the running desktop window.

---

## Brand Subtitle Update (2026-11-28)

- **What changed:** Replaced `"Review · Evaluate · Optimize"` / `"REVIEW · EVALUATE · OPTIMIZE"` with `"A Multi-Agent Quality Engineering & Software Assurance Platform."` in `engine/src/brand.ts` (`PRODUCT_MOTTO`), `engine/src/server/server.ts` (`PAIR_PAGE`), `engine/src/defects/store.ts` (`generateDefectReportHtml`), and `engine/src/plugins/store.ts` (`buildTeamsDefectPayload`). In `web/src/App.tsx`, shortened the sidebar header subtitle to a single-line `"Multi-Agent QE & Assurance"` with the full description in `title`.
- **Checks:** `npm run web:build`, `npx.cmd tsc -p engine --noEmit`, and `git diff --check` (see below).
- **Not verified:** live visual check of the wrapped sidebar subtitle in expanded and icon-collapsed states.

---

## Interactive 3D Animated Bot in Workspace Empty State (2026-11-28)

- **What changed (`web/` only):**
  - Added `three` and `@types/three` in `web/package.json` and isolated `three` into its own lazy-loaded Vite chunk in `web/vite.config.ts` (`manualChunks`).
  - Rewrote `web/src/components/app/reo-bot-3d.tsx` (`ReoBot3D`, default + named export) as a vibrant polished golden-yellow floating 3D robot using `NeutralToneMapping`, high-contrast 3-point + warm amber bounce lighting, reduced IBL washout (`envMapIntensity: 0.42`), deep pitch-navy screen with subtle blue OLED radial glow + glowing white eyes (`CanvasTexture`), plus `mood` acting styles (`idle`, `typing`, `thinking` with animated 3-dot gaze + head tilt + arm wiggle, and `happy` crescent smiles).
  - Integrated `ReoBot3D` via `React.lazy` + `React.Suspense` into `web/src/views/WorkspaceView.tsx` empty-state hero (pointer-tracking-only, with `presetGaze` on preset button hover) and mounted a mini peeking/flying `ReoBot3D` above the docked composer in active chats (`messages.length > 0`) animated with `motion/react` spring physics (`AnimatePresence` + `motion.div`), including a small `"Thinking..."` thought-cloud bubble while `busy` is true and a brief `"happy"` hop when a reply completes.
- **Checks:** `npm run web:build`, `npx.cmd tsc -p engine --noEmit`, and `git diff --check` pass cleanly (see below).
- **Not verified:** live visual appearance and pointer tracking in a running browser or Tauri WebView2 window.
- **Next:** start the app (`npm run ui` or `npm run desktop`) and visually verify the 3D bot on the Workspace empty state in both dark and light themes.

---

## Verification pass: tests, security coverage, smoke, PR links (2026-11-28)

- **Checks:** `npm run typecheck` and `npm run web:build` pass. `npm test`: 380 tests, 379 pass, 0 fail, 1 skipped (local question file). `git diff --check` clean apart from CRLF notices. cargo check not run (no Rust change).
- **Fixed in code:** Ctrl+K palette crashed the app (`CommandDialog` in `ui/command.tsx` lacked `<Command>`); Agents page called missing `/api/qa/skills` (now `/api/skills`); removed `ChartStyle` from `ui/chart.tsx` (CSP always blocked it); `index.css` now covers the blocked dialog scroll-lock and Select scrollbar styles; `MODEL_ID_RE` also refuses `..`, `//` and a trailing `/`.
- **PR links:** wry 0.57.4 ignores `window.open` when no new-window handler is set (`main.rs` sets none). New `POST /api/open-external` (`repos/routes.ts` `externalUrl`, `browserCommand`): https on dev.azure.com, *.visualstudio.com or github.com, rundll32/open/xdg-open with an argument list. `pull-list.tsx` uses it.
- **Tests:** updated `brain-settings-api` (apiKeys, new backends, memory stores for every provider, per-provider key routes), `brain-settings` (120 characters, path cases), `brain-cli` (env type). New: `brain-providers`, `open-external`, `web-safety`.
- **Smoke:** own server on a free port, temp copy of data/vault/roles, model calls throwing, browser launch faked; headless Edge over all pages and settings sections. Greeting reply worked with no model call.
- **Open:** Defects Export PDF popup is unstyled (the blob inherits `style-src 'self'`) and, from the wry source, does nothing in the desktop window; the saved HTML path is still reported. Fixing it needs an owner decision (CSP hash or opening the saved file). Sonner, ScrollArea, Select and scroll-lock styles still log CSP violations. Not verified: Tauri window, real browser launch, real provider or model calls.

---

## Engine: chat fix, native tools, old UI removed, usage, pull requests, repos, providers (2026-11-28)

- **Chat:** fixed replies for greetings/model questions (`chat/identity.ts`); without an index questions go to the selected model with a no-index prompt and a note (`chat/open-answer.ts`). `guard.config.local.json` created; index built with `npm run guard -- index --force` (the guard saw the idle `cargo tauri dev` session; no rustc was running): spil-aura 291 commits, 163 files; erp-mcp 30 commits, 43 files; both repos unchanged.
- **Native tools** (`tools/native/`): /web /fetch /browse /ls /read /find /system /processes /time and `webSearch: true`. Real runs: system, processes and browser render worked; keyless web search failed here (DuckDuckGo bot check, Bing unrelated results).
- **Old `ui/` deleted** with the five `engine/test/ui-*.test.ts` files and `ui-stub-server.ts`. Server tests moved to `server-stream.test.ts`. The server serves only `web/dist` and shows a self-reloading page when it is missing. The old safe-renderer and inbox-card tests were removed; `web/` has no equivalent tests.
- **New APIs:** `/api/usage`, `/api/usage/limits` (`usage/`, `roles/ai-pricing.json`), `/api/pulls`, `/api/repos...`, `/api/source-control` (`repos/`, `prs/pulls.ts`), `/api/providers` (`server/providers.ts`). AGENTS.md lists the allowed read-only git commands. Real PR list worked for both repos with the saved Git sign-in.
- **Tests:** `node --experimental-strip-types --test` on the brain, chat, server, review, API and new test files: 174 of 176 pass. The 2 failures (`brain-settings-api` expects no `apiKeys`; `brain-settings` expects an 80-character model id limit) and the `brain-cli.test.ts` type errors come from the earlier uncommitted provider work. `npx tsc -p engine --noEmit` passes. Full `npm test` was not run.
- **Not verified:** nothing checked in the running app (restart it to load this code). API rate-limit headers, OpenRouter limits and GitHub PRs were only tested with fakes.
- **Next:** owner decision on any repo or PR write actions (none are implemented); run full `npm test`.

---


**web/ CSP note (2026-11-27):** `style-src 'self'` blocks runtime `<style>` tags. Do not rely on shadcn `--color-*` chart vars; pass `var(--chart-N)` directly. Black bars fixed this way; ScrollArea scrollbar hiding and Sonner CSS moved into index.css. Build passes; not verified in the app. Other injected styles (e.g. dialog scroll lock) are unchecked.

---

## shadcn/ui redesign of web/ (2026-11-27)

- **What changed (web/ only):** Rebuilt the whole frontend on the official shadcn/ui CLI components (new-york style, neutral base, own indigo accent in oklch, light + dark via `.dark`). `components.json` added. CLI components in `web/src/components/ui/` (sidebar, button, card, badge, input, textarea, select, switch, tabs, table, sheet, dialog, dropdown-menu, separator, scroll-area, tooltip, skeleton, sonner, command, label, alert, avatar, breadcrumb, collapsible, checkbox, alert-dialog, chart, progress, popover). Old hand-made ui files and `message.tsx` removed. Added deps: radix-ui, cmdk, sonner, next-themes (only used by the CLI sonner file), recharts (via chart), class-variance-authority, tw-animate-css, motion.
- **Shell (`src/App.tsx`):** sidebar-07 style collapsible icon sidebar (8 nav items, engine status from `/api/project`, System/Light/Dark dropdown that keeps the `color-scheme` localStorage key), header with trigger, breadcrumb, search, New Chat, inbox badge. Ctrl+K command palette: go-to, actions (new chat, QA/security presets, theme, shortcuts) and `/api/search` hits (open in a Sheet via `/api/doc`). `?` opens a shortcuts dialog. Page fade via `motion` with `MotionConfig reducedMotion="user"`. Workspace stays mounted once opened, so chat state survives view switches.
- **Views (`src/views/*`):** Home dashboard (stat cards from `/api/reo/system`, ask box, quick actions, guardrails; fake bar chart and "100% masking gate" removed), Workspace (chat list, ScrollArea chat, Execution Canvas as side panel at 1280px+ and Sheet below; "Show work" now hides plan/tool steps), QA Lab (results rendered as tables/cards with a Raw toggle, not raw JSON), Defects (stat cards, severity chart, table + kanban board tabs, Dialogs, detail Sheet), Agents, Plugins (Save keeps current enabled value), Knowledge, Settings. Shared helpers in `src/components/app/page.tsx`. `src/lib/api.ts` unchanged; same endpoints and payloads.
- **Engine:** no engine, ui/ or src-tauri changes. No new routes.
- **Checks:** `npm run build` in `web/` (tsc -b + vite build): 0 errors; dist/index.html has no inline script/style. `git diff --check`: no whitespace errors (only CRLF warnings).
- **Not verified:** nothing was viewed in a running app or browser. No visual check at 800/1100/1440 px, no dark-mode check, no live endpoint calls, no CSP check in the Tauri window (Radix/sonner/sidebar style use should be CSSOM-only). Chart rendering and the motion page transition are untested at runtime. The bundle is about 1.1 MB (no code splitting yet).
- **Next action:** run `npm run web:build` / the desktop app, click through all 8 views at the three widths in both themes, then decide on code splitting. Owner: next assistant or Damitha.
- **Round 2 (2026-11-27, same section):**
  - New pages: Activity (merged timeline of defects, QA runs, chats and inbox with filters; `src/views/ActivityView.tsx`) and QA Runs (`RunsView.tsx`: sortable table from `/api/qa/runs`, run detail in a resizable right panel or Sheet from `/api/qa/run?id=`, step timeline with counting durations). Agent detail page with tools, skills and a run flow (`AgentsView.tsx`).
  - Home: four charts (defects over time by severity, defects by status, QA runs over time, vault notes by status) in `components/app/charts.tsx`, count-up stat cards and staggered cards (`components/app/motion.tsx`).
  - Defects: TanStack Table v8 (sort, pagination) and a kanban board where dragging a card PATCHes its status. Knowledge: sortable notes table and an inbox board (drag Proposed to Approved or Dismissed, posts to `/api/notes/:id/status`). Notifications popover in the header from `/api/inbox` with Approve and Dismiss.
  - Shell: sidebar `variant="inset"` at 17rem, Workspace Execution Canvas uses shadcn resizable, Settings uses a vertical settings nav with label/value rows and a Danger zone (AlertDialog). Skeleton sheen is CSS in `index.css`, off for reduced motion. Empty states use an icon tile.
  - Code splitting: every view is `React.lazy`, plus `manualChunks` in `vite.config.ts`. The chunk-size warning is gone (largest chunk about 404 kB).
  - Notes: `resizable.tsx` from the CLI imported `cn` from a package named "cn"; I changed that one import to `@/lib/utils`. Pinned `@tanstack/react-table@8.21.3` (the unpinned install pulled an alpha v9). No engine changes, no new routes.
  - Checks: `npm run build` in `web/` passes with no warnings. Still not viewed in a running app; drag and drop, the resizable panels, run detail data shapes (case and defect fields are rendered defensively) and all responsive widths are unverified.
- **Round 3 (2026-11-27, same section): Maia preset.**
  - Ran `npx shadcn@latest init --preset b2op2b03k --base radix --force --reinstall --yes` in `web/`. The CLI accepted the preset: `components.json` now has style `radix-maia`, neutral base, lucide icons; `src/index.css` got the green theme (primary about oklch(0.527 0.154 150), green chart-1..5), `--radius-2xl/3xl/4xl`, and Inter via `@import "@fontsource-variable/inter"` (bundled locally, no Google Fonts). All installed `ui/*` components were reinstalled in the Maia style (pill buttons and badges, rounded cards). The old indigo accent and the skeleton sheen CSS were overwritten and are gone.
  - CLI side effects fixed by hand: the CLI re-added a bogus `cn` npm package, rewrote `src/lib/utils.ts` as a re-export from it, and made ui files import `cn` from it. I restored `utils.ts` (clsx + tailwind-merge), changed every ui file import back to `@/lib/utils`, and uninstalled `cn`. Re-running the CLI will redo this; fix again after any `shadcn add` or `init`.
  - Restyled: stat tiles (`StatCard`) are rounded-2xl muted blocks with small uppercase labels and large bold numbers; Home is a masonry (CSS columns) card grid with icon-square list rows and one full-width primary CTA per card; chart bars have rounded tops; page background behind the inset panel is `bg-muted`; table wrappers use rounded-2xl.
  - Not verified: no visual comparison against the ui.shadcn.com/create screenshot, no run in the app, no dark-mode or width checks. Other views (Defects, Runs, Settings) inherit the Maia components and tiles but were not individually re-laid-out as masonry grids.
  - Checks: `npm run build` in `web/` passes with no warnings.
- **Round 4 (2026-11-27, same section): Maia card style on every page.** Added `IconRow` and `Tile` to `web/src/components/app/page.tsx`. Activity is now a card of icon-square rows with a right-aligned tag; QA Lab, Agents, Plugins use stacked full-width pill buttons; Agent detail lists tools as icon rows; Runs detail uses stat tiles and thicker green progress bars, and the runs table sits in a card; Defects, Knowledge notes and the team table sit in cards; Knowledge reports are icon rows; Settings repo and stat blocks are muted rounded-2xl tiles; Workspace bubbles and composer use large rounded corners. No shadcn init/add was run, so no `cn` package came back. `npm run build` passes with no warnings. Not viewed in a running app; Workspace, Defects and Settings were adjusted lightly rather than rebuilt as masonry grids.
- **Round 5 (2026-11-27, same section): colour themes, model picker, fixes.**
  - Themes: `[data-theme]` blocks appended to `web/src/index.css` for neutral, blue, violet, orange, rose, red, yellow and amber (green is the default, no attribute), each with light and `.dark` variants of primary, ring, chart-1..5 and sidebar-primary, plus `[data-radius]` none/small/default/large. Colours are my approximations of shadcn's theme colours (same hue family, generated ramp for charts), not copied values. `web/public/theme-init.js` now also sets `data-theme` and `data-radius` from localStorage keys `color-theme` and `radius` before paint. `web/src/lib/themes.ts` holds the lists and try/catch storage helpers.
  - UI: Settings > General has swatch cards with a check and a corner-radius choice; the sidebar Theme menu has a Colour submenu; Ctrl+K has "Change theme: <colour>" items. Swatches preview a colour by setting `data-theme` on a small element.
  - Settings > AI backend: model picker is now a searchable Command in a Popover, grouped by family (Gemini versions grouped by first three words, others by first word), with label, note and a check on the selected model; in-use backend first; trigger is `w-full min-w-0` with truncate so it no longer overflows. Still `PUT /api/brain {models:{id:model}}`; a custom model id not in the catalogue shows as "(custom)".
  - Workspace chat list: titles truncate with ellipsis and show relative time; CSS in `index.css` stops Radix ScrollArea's display:table wrapper from breaking truncation; the main content area now uses ScrollArea.
  - Checks: `npm run build` passes with no warnings. Not viewed in a running app: theme colours in both modes, family grouping with the real 21-model catalogue, and the ScrollArea change are unchecked.
- **Round 6 (2026-11-27, same section): Workspace rebuilt chat-app style.** `web/src/views/WorkspaceView.tsx` rewritten; the separate 240px chat column is gone. Chat history and a New chat button now render into the main app sidebar through React portals (`headSlot` and `listSlot` divs added in `App.tsx`, shown only while Workspace is active and hidden in icon mode). History is grouped Today / Yesterday / Previous 7 days / Older, single-line truncated titles ("New chat" when the title is 3 characters or fewer), relative time swapped for a delete button on hover, delete asks for confirmation (AlertDialog). Empty state: greeting "What should we check today?", centred composer, four suggestion cards with icons; after the first message the composer docks at the bottom. The header bar is removed; the Execution Canvas toggle is an icon button (route notice shows as a small badge). Composer: auto-growing textarea, searchable model list (kept the existing cross-backend `switchModel`, saves via `PUT /api/brain`), Show work and Notes only as toggle chips, `@` agent menu from `/api/reo/agents`, round send/stop button, hint line. Messages: user bubble right, assistant full width with avatar, Copy on hover, source chips, collapsible "Worked for Ns · N steps" (steps captured from the mission tool events; hidden when Show work is off). `index.css` now sets `scrollbar-width: thin` globally to remove native scrollbar arrows. `model-picker.tsx` is shared with Settings; `familyOf` is exported. No shadcn init/add (the Toggle component was not installed, so chips are Buttons with `aria-pressed`). `npm run build` passes. Not viewed in a running app: portal placement inside the sidebar, scrollbar styling in WebView2, the @ menu, and the worked-for collapsible are unverified.

---


## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---

## Lauren Poteto Rules & Windows UIA Desktop App Crawler (2026-11-26)

- **`lauren-poteto-rules` Integration (`plugin/aura-guard/skills/lauren-poteto-rules/SKILL.md`, `qa/feature-map.json`, `engine/src/qa/feature_map.ts`, `engine/src/qe/constraints.ts`):**
  - Extracted all 8 engineering & verification rules from `unicodef1wn/lauren-poteto-rules` into a dedicated skill.
  - Added `loadFeatureMap`, `findFeatureEntry`, and `verifyClaimEvidence` (`appearance`, `interaction`, `performance`, `api`) in `feature_map.ts`.
  - Added `recommendDurableConstraint` (smallest effective mechanism: `architecture` → `mechanical_check` → `vault_rule` → `skill`) and `evaluateSkillEffectiveness` in `constraints.ts`.
- **Open-Source Windows UIA & Multi-Backend Desktop Crawler (`bin/win-uia-crawler.ps1`, `engine/src/qa/desktop_crawler.ts`):**
  - Built a zero-install Windows UIA crawler (`bin/win-uia-crawler.ps1` using .NET `UIAutomationClient` + `UIAutomationTypes`) supporting `list-windows`, `inspect-tree`, `click` (`InvokePattern`/`SelectionItemPattern`/`TogglePattern`/`ExpandCollapsePattern`), `type` (`ValuePattern`), and window `screenshot`.
  - Created `probeDesktopCrawlers`, `createWindowsUiaTransport`, and `crawlDesktopApp` enforcing `selectTargetWindow` (denylist + `allowedApps`) and `judgeActionByTier` before every click/type, plus drafting declarative `JourneyDsl` flows.
- **Wiring & Verification:**
  - Added HTTP routes (`GET /api/qa/crawlers`, `POST /api/qa/crawl`, `GET /api/qa/features`, `POST /api/qe/constraint`), 3 MCP tools (`qa_crawl_desktop_app`, `qa_feature_map`, `qe_recommend_constraint` — 21 tools total on `dev`/`qa`, `support` strictly 2 tools), CLI subcommands (`qa crawl`, `qa features`), and Test Lab `Crawl Desktop UI` button.
  - `npx.cmd tsc -p engine --noEmit` (0 errors), `npm.cmd run typecheck` (0 errors), `npm.cmd test` (**364 / 364 passed across 46 test files**, including `crawler-poteto.test.ts`), `git diff --check` clean.

---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---

## AURA Sentinel Platform: 5 QA + QE + DevSecOps Pillars & Rebrand (2026-11-26)

- **Platform Rebrand (`engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`):** Renamed display brand to **AURA Sentinel** (`Sentinel`, monogram `AS`), keeping `aura-guard` CLI/MCP/plugin identifiers backwards-compatible.
- **Pillar 1 — QE Commit Trajectory & Churn Engine (`engine/src/qe/trajectory.ts`):** Added `analyzeCommitTrajectory` detecting fixup/wip churn hotspots, mid-branch pivot leftovers, scope atomicity drift, and cross-author file overlaps (author names hashed).
- **Pillar 2 — Swagger / OpenAPI Contract & Endpoint Engine (`engine/src/qa/openapi.ts`):** Added `parseOpenApiSpec`, `generateApiTestCases`, and `runOpenApiChecks` (hard-locked to `allowedHosts` local test URLs, safe read-only execution).
- **Pillar 3 — Safe Adversarial Security Probes & Network Telemetry (`engine/src/qa/security_probes.ts`, `engine/src/qa/oracles.ts`, `engine/src/qa/driver.ts`):** Added `runSecurityProbes` (SQLi canary, XSS reflection, path traversal, oversized body DoS cap, security headers, secret leaks; local-only) plus `NetworkEvent` / `checkNetworkTraffic` and passive Playwright `response` / `requestfailed` listeners.
- **Pillar 4 — Defect Fingerprinting & Bug Sheets (`engine/src/qa/defects.ts`):** Added `fingerprintDefect` and `buildBugSheet` exporting deduplicated JSON/Markdown/CSV Bug Sheets, developer ticket drafts, and PR warning blocks under `.artifacts/qa/<runId>/`.
- **Pillar 5 — Structural Code Refinement & KB Drift (`engine/src/qe/refine.ts`):** Added `analyzeRefinementAndKbDrift` detecting large changes, deep nesting, duplicate logic, magic numbers, stale Vault anchors, and undocumented added modules.
- **Wiring & Tests:** Added HTTP routes (`/api/qe/trajectory`, `/api/qe/refine`, `/api/qa/bug-sheet`, `/api/qa/openapi`, `/api/qa/security-probes`), 4 MCP tools (`qe_commit_trajectory`, `qe_code_refine_drift`, `qa_bug_sheet`, `qa_security_probes` — 18 tools total on `dev`/`qa`, `support` strictly 2 tools), CLI subcommands (`qa bugs|openapi|security`, `qe trajectory|refine`), and Control Room UI panels.
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `npm.cmd run typecheck` (0 errors), `npm.cmd test` (**362 / 362 passed across 45 test files**, including `qe-devsecops-pillars.test.ts`), `git diff --check` clean.

---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---

## Agentic QA Control Room, Hybrid Driver, Oracles, PR Manager & Wise Advisor (2026-11-26)

- **Repo Boundary:** All implementation below was done strictly inside `D:\AURA - Guard` (uncommitted); `d:\SPIL AURA` was not modified.
- **1. Tiered Safety & Cua Enhancements (`qa/forbidden-actions.json`, `engine/src/qa/safety.ts`, `engine/src/qa/cua_client.ts`):**
  - Added `SafetyTier` (`0 | 1 | 2`), `tier1SafeNames`, `tier2HardBlockedNames`, `tier2BlockedScreens`, `extendForbidden` hard-block protections, and `judgeActionByTier` so local sandbox interactions (e.g. `New chat`, chat `Send`) are allowed in Tier 1 while ERP writes and messaging sends remain Tier 2 hard-blocked.
  - Added `CuaBounds` normalization (`normalizeBounds`) and `CuaClient.setWindowFrame(pid, windowId, width, height)` in `delivery_mode: "background"` with frame dimension bounds (`320..3840` x `240..2160`).
- **2. Deterministic Oracles, Rubric Judge, Trajectory Eval, Triage & PR Evidence (`engine/src/qa/oracles.ts`, `engine/src/qa/judge.ts`, `engine/src/qa/evidence.ts`):**
  - `oracles.ts`: Implemented 5 zero-token oracles (`checkResponsiveLayout`, `checkConsoleAndRuntime`, `checkFormSemantics`, `checkProtocolAndPrivacyLeaks`, pure-JS PNG `comparePngBuffers`, and `runAllOracles`).
  - `judge.ts`: Implemented `evaluateWithRubric` (4 rubrics, outgoing text masked via `maskOutgoing`, deterministic fallback when offline), `evaluateTrajectory`, `applyTriageDecision` (`real_bug` -> proposed `vault/inbox/incident-qa-triage-*.md` + PR comment; `update_baseline` -> `.artifacts/qa/baselines/`; `flaky_hint` -> `data/qa/hints.json`), and `loadQaHints`.
  - `evidence.ts`: Implemented `buildPrEvidencePacket` writing redacted `.artifacts/qa/<runId>/pr-evidence.{md,json}`.
- **3. Unified Hybrid Driver, Declarative DSL, Live Controls, Recorder, Explorer & Backend QA (`engine/src/qa/{driver,dsl,recorder,explorer,backend_qa}.ts`):**
  - `driver.ts`: Implemented `AuraDriver` + `createHybridDriver` bridging `CuaClient` (background UIA + `PrintWindow` + `setWindowFrame`) and Playwright CDP (ARIA snapshots, layout/form/console telemetry).
  - `dsl.ts`: Implemented Zod-validated `JourneyDsl` (`parseJourneyDsl`, `executeJourneyDsl`) and `LiveSessionController` (`pause`, `resume`, `stepOver`, `injectHint`, `abort`, `getSnapshot`).
  - `recorder.ts`: Implemented `draftJourneyFromRecording` converting manual events into `qa-steps` proposals in `vault/inbox/`.
  - `explorer.ts`: Implemented bounded `exploreScreen` (`MAX_EXPLORE_STEPS = 15`).
  - `backend_qa.ts`: Implemented `runBackendQaSuite` verifying MCP `support` isolation, QA tool contracts, vault secret safety, QA safety policy, index/graph counts, and `cua-driver` health.
- **4. Upgraded Code Reviewer, PR Manager & Wise Advisor (`roles/review-rules.json`, `engine/src/review/{tier0,reviewer}.ts`, `engine/src/prs/manager.ts`, `engine/src/chat/advisor.ts`):**
  - Added 4 defect-class line rules (`form-button-missing-type`, `swallowed-catch-block`, `rust-ignored-result-let`, `hardcoded-sql-connstring`) and wired active exported/vault pattern rules (`checkActivePatternRules`, `loadTier0ActiveChecks`) into `runTier0` and `reviewChange`.
  - Created `buildPrReadinessReport` (`engine/src/prs/manager.ts`) and `adviseDeveloper` (`engine/src/chat/advisor.ts`).
- **5. Server APIs, MCP Tools, CLI & Plugin Skills (`engine/src/server/server.ts`, `engine/src/mcp/server.ts`, `engine/src/cli/{commands-qa,main}.ts`, `engine/src/roles/skills.ts`, `plugin/aura-guard/skills/`):**
  - Added 10 server routes: `/api/qa/live/status`, `/api/qa/live/control`, `/api/qa/triage`, `/api/qa/evidence`, `/api/qa/pr-readiness`, `/api/qa/backend-check`, `/api/qa/record/draft`, `/api/advisor`, `/api/skills`, and `/api/skill`.
  - Built dynamic Skill Registry (`engine/src/roles/skills.ts`: `listSkills`, `getSkill`, `inferSkillCategory`) scanning 32 modular skills (`10` Security `sec-*`, `12` QA `qa-*`, `6` QE `qe-*`, `4` Core).
  - Registered 7 new read-only/advisory MCP tools on `dev` and `qa` scopes (`qa_plan_for_diff`, `qa_get_evidence_packet`, `qa_check_driver_health`, `pr_readiness_report`, `advise_architecture`, `list_skills`, `get_skill`), keeping `support` strictly at `search_knowledge` + `get_doc`.
  - Added CLI subcommands (`qa evidence`, `qa backend`, `qa explore`, `qa pr-readiness`, `advise`) and 29 new plugin skills (`sec-audit-master`, `sec-auth-access`, `sec-api-input`, `sec-db-secrets`, `sec-desktop-frontend`, `sec-mobile`, `sec-supplychain-infra`, `sec-business-logic`, `sec-logging-perf`, `sec-threat-model`, `qa-diff`, `qa-evidence`, `qa-explore`, `qa-record`, `qa-triage`, `qa-swagger-api`, `qa-ui-telemetry`, `qa-bug-sheet`, `qa-test-generator`, `qa-regression-select`, `qa-accessibility-responsive`, `qa-adversarial-probes`, `qe-commit-trajectory`, `qe-code-refine`, `qe-flaky-triage`, `qe-contract-drift`, `qe-kb-drift`, `qe-release-gate`, `pr-advisor`).
- **6. Interactive QA Control Room UI (`ui/qa-harness.js`, `ui/qa-harness-view.js`, `ui/qa-harness.css`):**
  - Added `buildResponsiveMatrix`, `buildOracleSummary`, `formatSafetyBadge`; wired Live Control Strip, Responsive 800/1100/1440 Matrix, 1-Click Triage Bar, PR Evidence export, Record & Draft Journey, Backend & MCP QA trigger, Oracles/Rubrics scorecard, PR Readiness & Wise Advisor panel (strict CSP, zero inline styles).
- **7. Verification & Observed Results:**
  - `npx.cmd tsc -p engine --noEmit`: **Passed (0 errors)**.
  - `npm.cmd run typecheck` (`tsc -p engine --noEmit && tsc -p engine/tsconfig.test.json`): **Passed (0 errors)**.
  - `npm.cmd test`: **Passed — 358 / 358 tests across 44 test files** (0 failed, 0 skipped), including `qa-hybrid-dsl.test.ts`, `qa-oracles-judge-evidence.test.ts`, `pr-advisor-review.test.ts`, and `skills-catalog.test.ts`.
  - `git diff --check`: **Clean**.
- **Unverified:**
  - Live visual rendering of the updated QA Harness Control Room inside `npm run ui` across all 4 themes and widths.
  - End-to-end live execution of `createHybridDriver` / `executeJourneyDsl` / `exploreScreen` against a running `d:\SPIL AURA` window with `cua-driver` or WebView2 CDP.
- **Next Action:** Start `npm run ui` in `D:\AURA - Guard`, verify the QA Harness Control Room visually, and run one live background check (`qa backend` and `qa explore home`) against a running Aura test instance on the Cobalt database.

---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---

## Agentic QA Harness UI, Backend API & Cua Driver Plan (2026-11-23)

- **Cua Driver Background QA Integration (`engine/src/qa/cua_client.ts`, `engine/src/qa/cua_harness.ts`, `engine/src/qa/runner.ts`, `engine/src/types.ts`, `engine/src/config.ts`, `engine/src/qa/harness_api.ts`, `engine/src/server/server.ts`, `ui/qa-harness-view.js`):**
  - Implemented `CuaClient` (`@modelcontextprotocol/sdk` stdio MCP client for `cua-driver mcp`) with `CUA_CALL_TIMEOUT_MS = 15_000`, `probeCuaDriver`, and hard tool blocking (`kill_app`, `bring_to_front`, `get_desktop_state`, `launch_app`).
  - Implemented `cua_harness.ts` (`judgeTargetWindow`, `selectTargetWindow`, `createCuaStepContext`) enforcing `delivery_mode: "background"`, process denylist (`BUILTIN_DENY_PROCESSES` + `cuaDriver.denyApps`), allowlist (`cuaDriver.allowedApps`), and pre-action `qa/safety.ts` (`judgeElement`, `isCommitKey`, `isEnterKey`) checks on UIA `element_token`s.
  - Added `runJourneyWithCua` in `engine/src/qa/runner.ts` saving background screenshots into `.artifacts/qa/<runId>/` and `GET /api/qa/driver` (`cuaDriverStatus`) surfaced in the **QA Harness** UI.
  - Added `engine/test/cua-harness.test.ts`.
- **Active Repo & Branch:** `D:\AURA - Guard` on branch `master` (all changes below are uncommitted).
- **Repo Boundary Rule:** Do **not** modify `D:\SPIL AURA` unless the user explicitly asks to switch there. (A read-only research & design document `Cua Driver design plan.md` was written in `D:\SPIL AURA` earlier in the session; all code implementation was done strictly in `D:\AURA - Guard`.)

### 1. What Was Built in `D:\AURA - Guard`

#### A. Read-Only QA Harness Backend (`engine/src/qa/harness_api.ts`, `engine/src/server/server.ts`)
- **`engine/src/qa/harness_api.ts`:**
  - `listQaRuns(cfg)`: Scans `data/qa/runs/*.json` (capped at `MAX_QA_RUNS = 100`), computes per-run `Scorecard` (`totalCases`, `p0Count`/`p1Count`/`p2Count`, `safetyChecked`/`safetyPassed`, `defectsCount`, `passRate`, and deterministic `releaseGate`: `"pass" | "warn" | "block"`), and aggregates KPIs (`totalRuns`, `executedRuns`, `passRate`, `totalDefects`, `avgSeconds`, `modelRuns`).
  - `getQaRun(cfg, id)`: Validates `id` (`^[a-zA-Z0-9_-]{3,80}$`), loads the `QaResult`, builds `WaterfallSpan[]` (`buildSpans`) across pipeline stages (`root`, `context`, `design`, `safety`, `report`, `runner`), and collects verified defect screenshots.
  - `compareQaRuns(cfg, baseId, headId)`: Computes `RunComparison` (case/P0/defect/duration/passRate deltas, added/removed cases, added/resolved defects).
  - `listQaSuite(cfg)`: Aggregates `vault/journeys/*.md` (`loadJourneys`), `roles/qa-case-templates.json` (`loadTemplates`), and recent run cases.
  - `listGovernanceAndCost(cfg)`: Reads `qa/forbidden-actions.json` (`loadForbidden`) and `data/logs/egress-*.jsonl` (capped at `MAX_AUDIT_RECORDS = 150`; hashes/counts/models only, never secret values).
  - `safeQaScreenshotPath(cfg, rawPath)`: Path-jailed image resolver strictly under `<root>/.artifacts/qa/` (rejects symlinks, traversal, non-images, and files > `MAX_ARTIFACT_BYTES = 10 MB`).
- **`engine/src/server/server.ts`:**
  - Registered `/qa-harness.js`, `/qa-harness-view.js`, and `/qa-harness.css` in `STATIC_FILES`.
  - Added routes: `GET /api/qa/runs`, `GET /api/qa/run?id=...`, `GET /api/qa/compare?base=...&head=...`, `GET /api/qa/suite`, `GET /api/qa/governance`, and `GET /api/qa/artifact?path=...`.

#### B. Upgraded Existing UI + New QA Harness Workspace (`ui/`)
- **Strict CSP & Theme Rules Followed:** Zero inline `style=` attributes or `.style.` mutations, `textContent` / `createElement` / `createElementNS` only (no `innerHTML` on server/model data), zero external CDNs, and full 4-theme compatibility via `themes.css` custom properties. SVG is used for waterfall bars, the multi-agent workflow DAG, and the regression trend chart.
- **`ui/steps.js`:** Added `stepKindLabel(kind)` and `computeWaterfall(steps)` for proportional timing bars.
- **`ui/qa.js` & `ui/qa-view.js`:** Added `computeScorecard(qa)` and `groupDefects(defects)`. Chat QA cards now render an inline **Release Gate & Scorecard** banner and an **"Open in QA Harness"** button.
- **`ui/qa-harness.js` (pure, DOM-free):** Exports `HARNESS_TABS`, `GATE_INFO`, `buildWaterfallSpans`, `buildWorkflowGraph`, `buildReplayFrames`, `filterSuiteCases`, and `regressionSeries`.
- **`ui/qa-harness-view.js` & `ui/qa-harness.css`:** Redesigned as a Linear + LangSmith + Postman + Playwright desktop engineering workstation mounted under `#tab-qa` / `#view-qa`:
  - **3 Major Workspaces (`1`/`2`/`3`):** `Agent Observability` (Overview, Agent Runs, Workflows, Replay & Artifacts), `Test Lab` (Test Suites, Journey Specs), `Evaluation Lab` (Evaluations, Run Comparison, Governance & Audit).
  - **IDE 4-Zone Split Workbench:** Top workspace/command toolbar + Postman-style closable **Multi-Tab Execution Bar**; CSS-resizable Left Rail (workspace nav, Pipeline Agents status, recent runs); Center Canvas (KPIs, Release Gate, interactive SVG Workflow DAG & Execution Waterfall, Test Explorer, Run Comparison, Playwright/Cua Action Replay, Regression SVG); Right **Span / Syntax-Colored JSON / Safety Inspector** (`I` to toggle); Bottom dockable **Execution Logs / Artifacts / Cua Driver Console** (`J` to toggle).
  - **Command Palette (`Ctrl+Shift+K`):** Instant search/jump across workspaces, views, runs, and test cases.

#### C. Tests Added
- `engine/test/qa-harness-api.test.ts`: Tests `listQaRuns`, `getQaRun`, `compareQaRuns`, `listQaSuite`, `listGovernanceAndCost`, `computeScorecard`, and `safeQaScreenshotPath` path-traversal rejection.
- `engine/test/ui-qa-harness.test.ts`: Tests `ui/qa.js` scorecard/defect grouping, `ui/steps.js` waterfall calculation, and `ui/qa-harness.js` graph/replay/filter/trend helpers.

### 2. Research Completed (Not Yet Implemented in Code)
- **Cua Driver (`trycua/cua` → `libs/cua-driver`) Integration Design:** Researched Windows UIA/`PostMessage`/`PrintWindow`/CDP background delivery, `element_token` snapshots, `cursor-overlay`, and mapped gaps against `D:\SPIL AURA`. Design saved at `D:\SPIL AURA\Cua Driver design plan.md` (awaiting owner go-ahead before touching `D:\SPIL AURA`).

### 3. Verification & Current Status
- `npx tsc -p engine --noEmit`: **Passed** (0 errors).
- `npm test`: **Passed** — **345 / 345 tests** across 39 test files (including CSP inline-style checks and both new QA Harness test files).
- `git diff --check`: **Clean**.
- **Unverified:** Live visual rendering and interactive clicks inside `npm run ui` with real `data/qa/runs/*.json` and `.artifacts/qa/` screenshots across all 4 themes and responsive widths.
- **Next Action:** Start `npm run ui` in `D:\AURA - Guard`, inspect the **QA Harness** tab visually across all 5 sub-views, then proceed to Phase 2 (LLM-as-Judge rubric evaluation panel, per-step token/cost telemetry, and interactive pause/inject-instruction controls).

---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---


## Current state (2026-11-20, end of first build session)

- **Stage:** Phase 0 done, most of Phase 1 built. Nothing committed since the
  owner's first commit `ae56a11 project architecture`.
- **Repo:** `D:\AURA - Guard`, branch `master`, remote `origin` on GitHub
  (created by the owner). All new work is uncommitted.
- **Decisions:** recorded in [docs/adr/001-foundations.md](docs/adr/001-foundations.md)
  (TypeScript on Node 26, `node:sqlite`, this PC first, own model client, Aura
  and ERP-MCP first, words-only search in Phase 1). The owner said "build this";
  the recommended defaults were taken and can still be changed.
- **Built by four Sonnet agents, integrated and checked by the main session.**

## What exists

| Part | Files | State |
|---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---|---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---|---

## 100% React + Vite + Tailwind CSS v4 + shadcn/ui Frontend Replacement & Antigravity CLI Subscription (2026-11-27)

- **Brand-New `web/` Frontend (`web/src/`, `web/dist/`):**
  - Replaced the old `ui/` frontend with a complete React + Vite + Tailwind CSS v4 + shadcn/ui component system (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `ResponsiveTable`, `Sheet`, `Message`, `Bubble`).
  - Built all 8 views (`HomeView`, `WorkspaceView`, `QaLabView`, `DefectsView`, `AgentsView`, `PluginsView`, `KnowledgeView`, `SettingsView`) with Light/Dark/System theme switching (`public/theme-init.js` + `<meta name="color-scheme">` + zero inline scripts/styles for strict CSP).
  - Updated `DEFAULT_UI_DIR` in `engine/src/server/server.ts` to serve `web/dist` (plus `/theme-init.js` and `/assets/*`), `src-tauri/tauri.conf.json` (`frontendDist: "../web/dist"`), and `package.json` (`web:build`, `ui`, `desktop`, `desktop:build`).
- **Antigravity CLI Subscription Backend (`engine/src/brain/`):**
  - Added `"antigravity-cli"` (`agy -p --output-format text --disable-slash-commands --mode plan`) to `backends.ts`, `models.ts`, `settings.ts`, `select.ts`, `roles/models.json`, `server/brain.ts`, and `SettingsView`.

---

## SPIL REO Platform Buildout: Multi-Agent Orchestrator, Defects/PDF, Plugins & Clean UI (2026-11-27)

- **Rebrand & Landing/Workspace/How-It-Works Split:**
  - Rebranded across `engine/src/brand.ts`, `ui/brand.js`, `ui/index.html`, `src-tauri/` (`spil-reo-desktop`, `com.spil.reo`), `defects.ts`, `server.ts`, `README.md`, and tests to **SPIL REO** (*Review · Evaluate · Optimize — Autonomous Engineering Intelligence, Powered by SPIL Labs*).
  - `src-tauri/src/main.rs` boots directly to the Chat workspace (`/?t=<token>`); `#view-overview` shows the clean cosmic Landing page, and `#view-how` is a dedicated **How REO Works** page; removed `#mascot` robot and clutter cards from the empty chat view.
- **Core Platform Modules (`engine/src/agents/registry.ts`, `tools/registry.ts`, `defects/store.ts`, `plugins/store.ts`):**
  - Prebuilt 7-agent roster (`qa`, `qe`, `review`, `security`, `api`, `knowledge`, `report`) + `routeIntentToAgents` (Landing knowledge vs. Workspace automation handoff).
  - Permission-tiered Tool Library (`BUILTIN_TOOLS`, 17 tools) + persistent Defect Store with SHA-256 deduplication, HTML/PDF report export (`.artifacts/reports/`), Plugins Hub (`composio`, `ms-teams`, `azure-devops`, `github`, `mcp-hub`), and MS Teams Team Directory + MessageCard payload builder.
- **UI Pages & Server API (`ui/reo-pages.js`, `ui/reo-pages.css`, `ui/index.html`, `ui/app.js`, `engine/src/server/server.ts`):**
  - Added **Defects**, **Agents & Skills**, and **Plugins** views with CSP-strict DOM rendering and wired REST routes (`/api/reo/agents`, `/api/reo/route`, `/api/defects*`, `/api/plugins*`, `/api/team*`).
- **Verification:** `npx.cmd tsc -p engine --noEmit` (0 errors), `node --experimental-strip-types --test engine/test/reo-platform.test.ts` (**3/3 passed**), `git diff --check` clean.

---

## Tauri 2 Native Desktop App & Documentation Restructure (2026-11-26)

- **Tauri 2 Desktop Shell (`src-tauri/`):**
  - Scaffolded `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/icons/icon.ico`, and `src-tauri/src/main.rs`.
  - `main.rs` spawns `node bin/aura-guard.mjs ui --no-open` hidden (`CREATE_NO_WINDOW`), reads `http://127.0.0.1:<port>/?t=<token>` from stdout, navigates the `main` WebviewWindow, and kills the child Node process on window close/exit.
  - Added `"desktop"` (`cargo tauri dev --manifest-path src-tauri/Cargo.toml`) and `"desktop:build"` (`cargo tauri build --manifest-path src-tauri/Cargo.toml`) to `package.json`.
  - Verified: `cargo check --manifest-path src-tauri/Cargo.toml` (`CARGO_BUILD_JOBS=1`) -> Passed (0 errors).
- **Documentation Restructure (`README.md`, `STATUS.md`, `AGENTS.md`):**
  - Updated product name to **AURA Sentinel**, documented Tauri 2 run/build commands, and added the Tech Stack & Architecture summary.

---|
| Shared types, config, SQLite schema (v2, adds `note_type`) | `engine/src/types.ts`, `config.ts`, `index/db.ts` | done |
| Vault: note format, checker, loading, new notes | `engine/src/vault/*`, `engine/src/index/notes.ts` | done |
| 12 seed notes from Aura's AGENTS.md and software-factory guide | `vault/**` | `proposed`, **not reviewed by the owner** |
| Git ingest (commits, docs), history, co-change, stale notes | `engine/src/ingest/*`, `engine/src/index/{history,cochange,stale}.ts` | done |
| Search (FTS5, safe queries, stop words, audience and stale filters) | `engine/src/index/search.ts` | done |
| Masking, egress audit log | `engine/src/mask/*`, `evals/masking/cases.jsonl` (187 cases) | done, **being tuned** (see blockers) |
| Resource guard | `engine/src/guard/resources.ts` | done |
| MCP server (scopes dev / qa / support) | `engine/src/mcp/server.ts`, `.mcp.json.example` | done |
| CLI | `engine/src/cli/main.ts`, `copy.ts` | done |
| Working rules for this repo | `AGENTS.md` | done |

## Evidence (commands run in this session)

- `npx tsc -p engine --noEmit`: clean.
- `npm test`: 37 tests, 37 pass, 0 fail.
- `git diff --check`: clean.
- `npm run guard -- index` (real run, this PC): 12 notes; spil-aura 228
  commits and 145 docs; erp-mcp 26 commits and 43 docs; about 5 s. A second
  run added 0 new commits.
- `ask why does the AI never get an ERP create tool` → first hit
  `rule-ai-has-no-erp-create-tool`. `ask how is a job routed to a helper` →
  first hit `rule-desk-routing-by-sign`.
- `ask desk routing --audience customer_support` → nothing (correct: no
  support notes exist).
- MCP over stdio: `initialize` then `tools/call list_rules` returned the 8
  rule notes.
- `stale`: none (no anchor has a `verified_sha` yet). `check`: vault fine.

## Masking tuning (Sonnet agent, checked by main session)

- Real-code scan of 1,156 Aura files: blocked files went from 149 (13%) to 22
  (1.9%). Gate intact: block 93/93, replace 27/27, clean false positives
  0/118. Cases file now has 238 cases.
- Main fixes: `pat` no longer matches `path`/`pattern`; UI labels and key names
  (`tokenPlaceholder`, `input_tokens` ...) are not secrets; SVG paths, Tailwind
  classes, import paths, model ids and integrity hashes are not random secrets;
  obviously fake keys in tests are skipped. New gap closed: letters-only
  passwords in connection strings (`Password=Welcome;`) are now blocked.
- Trade-off to review: the "obviously fake key" rule (`looksFake`,
  `looksFakeKey` in `detectors.ts`) would let a real key with an `abcdef` or
  `123456` run through.
- **Owner to check:** a few key-shaped strings in Aura's own source (locations
  kept out of this public repo; ask the assistant to re-run the scan). Probably
  test fixtures; not judged safe by Guard.
- The Aura folder was switched to `another feature branch` during
  this session (not by Guard), so later scans see a different file set.

## Graph direction fix (main session)

- `get_blast_radius` / `graph blast` now lists code that **depends on** a file
  (incoming edges; graphify edges point from user to used). The first version
  followed outgoing edges, and `walk` had no incoming-only mode. Fixed in
  `engine/src/index/graph.ts`; tests in `engine/test/graph.test.ts` now pin the
  direction. Real run on `desk/router.rs` lists `desk/chat_order.rs` and
  `src-tauri/src/desk_cmds.rs`.

## Checks after all agents (main session)

- `npx tsc -p engine --noEmit`: clean. `npm test`: 44 tests, 44 pass.
  `git diff --check`: clean.

## Known problems

1. `npm run guard -- ask "..."` breaks in Git Bash (npm.cmd re-quotes through
   cmd). Use `node --experimental-strip-types engine/src/cli/main.ts ask ...`.
2. Re-running `index` reports the total file-doc count, not only changes.
3. Tests are not typechecked (`engine/tsconfig.json` includes only `src`).
4. Merge commits record no files.
5. Graphify finds no nodes in JSON files (e.g. `desk.json`); the graph is a
   snapshot, not refreshed by `index` yet.
6. Obsidian desktop has not opened the vault yet.

## Not built yet

- Paid-model client behind the masking step (no role calls a model yet).
- `explain_symbol`; automatic graphify refresh inside `index`.
- Meaning search (sqlite-vec plus embeddings).
- The quiz (owner writes questions in `evals/quiz/`).
- Session and PR-comment mining, the Scribe, the control screen.

## Rules that hold

- Guard only reads other repos (read-only git commands). It never commits,
  merges or writes to an ERP.
- No secrets in the vault, the index, logs or outgoing calls.
- Shared QA SQL Server: Cobalt database only.
- Support knowledge ships inside Aura after review; Aura never queries Guard.
- Do not commit or push unless the owner asks.

## Next action

- **Assistant (when asked):** fix the npm quoting problem, run graphify from
  `index`, then build the paid-model client behind masking and the Scribe.
- **Owner:** review the 12 seed notes and mark the good ones `active`; check
  the key-shaped masking hits; write the first quiz questions; say whether to
  commit.

## Graphify and Obsidian (2026-11-20, graphify-obsidian agent)

- **graphify** = PyPI `graphifyy` 0.9.113 (CLI `graphify`), github.com/graphify-labs/graphify, Apache-2.0 / MIT. Installed only in `.venv/` (git-ignored). Python 3.14.7 used.
- Ran `graphify update <export> --no-cluster` with `GRAPHIFY_BACKEND=none` (local tree-sitter AST, no LLM). Nothing sent externally. Export: `git archive HEAD` of `D:\SPIL AURA` into `data/graphify/src-spil-aura/` (not a worktree). Output: `data/graphify/spil-aura/graph.json` (23.6 MB, 21,109 nodes, 55,843 links, about 45 s). Git-ignored.
- Format used by the importer: node-link JSON, `nodes[]` {id, label, file_type, source_file} and `links[]` {source, target, relation}.
- `engine/src/index/graph.ts`: `graph_nodes`, `graph_edges`, `importGraphify`, `neighbours` (both directions, depth 1-2), `blastRadius` (now incoming, 2 hops; same-file nodes left out). Caps: `MAX_GRAPH_DEPTH = 2`, `MAX_GRAPH_ROWS = 200`.
- Wired: CLI `graph import|blast`, MCP `get_blast_radius` (dev and qa only; dev/qa tool count now 7), test `engine/test/graph.test.ts` (5 tests).
- Obsidian: `vault/.obsidian/` (app, templates, core-plugins), `vault/_templates/` (7 types), loader skips `_templates`, test `engine/test/vault-templates.test.ts` (2 tests). Graphify data is not written into the vault.
- Checks: `npx.cmd tsc -p engine --noEmit` clean; `npm.cmd test` 44 pass, 0 fail (once the mask agent's tests were green). `git diff --check` clean.
- Not verified: Obsidian desktop app opening the vault (no GUI run). Obsidian export (`graphify export obsidian`) exists but is not used by design.
- Direction later switched to incoming edges by the main session (see "Graph direction fix").

## Push fix (main session)

- First push was rejected by GitHub push protection: the synthetic masking
  cases (`evals/masking/cases.jsonl`) held fake keys in real key formats.
- Fix: the cases are now generated at test time by
  `evals/masking/generate.mjs` from a fixed seed (the original generator, plus
  `extra-cases.template.jsonl` where random tokens are `{{rand:...}}`
  placeholders). `cases.jsonl` is git-ignored; run the generator to inspect it.
  The first 187 generated cases are byte-identical to the old file; 238 total;
  the gate is unchanged. GitHub's "allow secret" links were not used.

## Deeper layer (2026-11-20, three Sonnet agents + main session)

- Built: `engine/src/brain/client.ts` (Claude client behind masking),
  `engine/src/roles/scribe*.ts` + `roles/scribe.yaml`, `engine/src/sessions/*`
  (session mining), `bin/aura-guard.mjs`, `bin/run-tests.mjs`,
  `engine/src/graph/refresh.ts`, `engine/tsconfig.test.json`.
- Main session wired `diary` and `mine` into `EXTRA_COMMANDS` in
  `engine/src/cli/main.ts`, made choice-note titles neutral (owner words only
  in the body), regenerated the 9 inbox notes, fixed the `mine` summary counts.
- Evidence: `npm run typecheck` clean; `npm test` 12 files, 65 pass.
  `mine` real run: 14 sessions, 405 owner messages, 73 candidates, 0 blocked,
  9 written; re-run wrote 0 (dedupe). `diary` without a key prints the plain
  "not set" message; a no-commit date writes nothing. `graph refresh
  spil-aura`: 21,109 nodes / 55,843 edges in 58 s; second run skipped.
- Not verified: any real Claude API call (no key in this environment); Scribe
  prompt quality; mining recall.
- The hardening agent ran `git stash` + `pop` by accident; checked afterwards:
  no stash left, all new files present.
- agent-qa (vostride) researched read-only: FSL license, web/mobile only;
  adopt ideas (journeys as files, lesson retirement, evidence per run), no code.
- Next: owner sets `ANTHROPIC_API_KEY` and runs `npm run guard -- diary`;
  owner reviews `vault/inbox/` choice notes and the 12 seed notes; then build
  journeys + QA Planner in shadow mode. Not committed; owner decides.

## Claude Code plugin (2026-11-20, main session)

- Guard repo is now a plugin marketplace: `.claude-plugin/marketplace.json`
  (`spil-aura-tools`) → `plugin/aura-guard/` (plugin.json with `guard_home`
  user setting, `.mcp.json`, `bin/mcp-launch.mjs`, `hooks/hooks.json` +
  `hooks/log-commit.mjs`, skills `ask-guard` and `ai-log`).
- Aura (`feature/QA-Agent`, uncommitted): `.claude/settings.json` registers the
  marketplace from GitHub and enables `aura-guard@spil-aura-tools`.
- Evidence: `claude plugin validate . --strict` and on `plugin/aura-guard`:
  passed. Commit hook tested in a temp repo: one entry, no duplicate on rerun,
  ignores non-commit commands and bad input. MCP launcher: missing folder →
  plain message, exit 1; with Guard folder → 7 tools listed.
- Not verified: a real install through `/plugin`, the trust prompt, and the
  hook firing inside a live Claude Code session; PostToolUse `tool_response`
  fields not used on purpose (hook checks HEAD instead).
- Parallel work: a Sonnet agent is porting Aura FineTune's subscription-CLI
  brain (Claude Code / other plan CLIs instead of an API key) into
  `engine/src/brain/`.

## Subscription brain (2026-11-20, Sonnet agent + main session)

- Ported from Aura `aura/stable/FineTune` (read via `git show`, no checkout):
  `engine/src/brain/backends.ts` (`anthropic-api`, `claude-cli`),
  `engine/src/brain/select.ts` (`createBrain` picks a backend: config
  `brain.backend` auto|anthropic-api|claude-cli, env `AURA_GUARD_BRAIN`;
  auto = API key if set, else Claude Code on the user's plan).
- Claude Code runs as a text-only model: `--tools ""`, `--disallowedTools ...`,
  `--permission-mode dontAsk`, `--strict-mcp-config`, `--setting-sources ""`,
  `--disable-slash-commands`, `--no-session-persistence`; prompt on stdin; empty
  temp cwd; API key env removed so the plan is used. A run whose init event
  lists any tool or MCP server is rejected. Masking + audit apply as for the API.
- Left out: Codex, Antigravity, Cursor (cannot be locked to no tools); `.cmd`
  npm shims (would need a shell).
- New commands: `brain status`, `brain test`; `diary` prints the backend used.
- Evidence: `brain status` → claude-cli available (2.1.327), no API key.
  `brain test` → ok, about 2.9 s. Real `diary 2026-11-20` written through
  claude-cli. Main session fixed the doubled id (`diary-diary-...` →
  `diary-2026-11-20`) in `vault/new.ts` and renamed the note.
  `npm run typecheck` clean; `npm test` 72 pass.
- Not verified: logged-out behaviour, `.cmd`-only installs, real `claude.exe`
  timeout kill.

## Chat app (2026-11-20, Sonnet agent + main session)

- `npm run ui` / `node bin/aura-guard.mjs ui [--port N] [--no-open]`: local
  server on 127.0.0.1 (random port, per-launch token → HttpOnly SameSite=Strict
  cookie; Host/Origin checks; strict CSP; body cap; static allowlist) opened in
  an Edge/Chrome `--app` window with its own profile (`data/ui-profile/`); the
  server stops when the window closes. Files: `engine/src/server/*`,
  `engine/src/chat/*`, `engine/src/cli/commands-ui.ts`, `ui/*`,
  `bin/create-shortcut.ps1` (Desktop shortcut; tested only with `-OutDir`).
- Answers: search → one model call (Claude plan) → citations kept only if they
  are real sources; proposed notes labelled UNAPPROVED; "I don't know" when
  nothing matches. Slash commands are an allowlist run as child processes
  (never a shell; `--force` refused; one heavy command at a time).
- Evidence: 20 new tests (135 total at the time). Real answers through
  claude-cli (about 4 s each), correct citation, honest "I don't know" on an
  off-topic question. Headless screenshots at 800 and 1440 px looked at; no
  overflow or console errors. Real app window opened and server stopped on
  close. Main session merged `uiCommands` into `main.ts` and checked the real
  command: 401 without cookie, 403 wrong Host, 302 token page, status JSON ok.
- Known: off-topic questions still show loose keyword chips; the token is
  visible in the Edge command line to other local processes; Chrome fallback
  and the shortcut's launch are untested; index was stale (12 notes vs 29 in
  the vault) until `index` is re-run.

## End of day 2026-11-20: whole system built (main session + Sonnet/Haiku agents)

- Read STATUS.md first: it has the full picture, measured results and open
  questions. This section lists what to do next.
- Built and merged into the CLI: ui, review, refactor, replay, qa, prs, quiz,
  rules, logcheck, support, daily (see `help`). 201 tests in 25 files pass;
  `npm run typecheck` clean; vault check clean (32 notes); index current.
- Honest state: the reviewer has NO measured defect-finding ability (replay on
  15 past fixes: 0 of 210 later-fixed lines, 3 model runs, 1 finding, 0
  matches). Noise was cut (rule-compliance reported separately, top-5 cap,
  unwrap-in-rust off by default). Keep it in shadow mode.
- Aura's 12 PRs have 0 human review comments (122 system threads), so PR mining
  has no data.
- QA has never run live. To run: start Aura from a shell with
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`, set
  `AURA_CDP_URL=http://127.0.0.1:9222`, then `qa status`, `qa run
  journey-orders-list`.
- Owner actions waiting: review the 50 draft quiz questions
  (`evals/quiz/questions.json`), approve or dismiss the inbox in the chat window
  (`npm run ui` > Inbox), confirm the key-shaped strings in Aura listed earlier,
  decide on committing and pushing (Guard first, so the plugin link works),
  optionally `powershell -File bin\schedule-daily.ps1 -Install`.
- Known small issues: off-topic chat questions show loose source chips; the chat
  token is visible on the Edge command line; `rules export` is not read by the
  reviewer yet; `replay` excludes the co-change rule; `new-css-file` flagged 5
  files in replay that were not examined.
- Nothing is committed since `95abf04`. Aura repo (`feature/QA-Agent`)
  uncommitted: `ai-log/`, `AGENTS.md` rule, `AI_HANDOFF.md` note,
  `.claude/settings.json`.

## Chat window redesign (2026-11-20, Sonnet agent + main session)

- Themes in `ui/themes.css` (generated colour sets) and `ui/styles.css`
  (structure), marks in `ui/marks.js`, early apply in `ui/theme.js`. Default is
  **Noir**. Each theme changes layout, message shape, typography, mark, motion,
  work-steps default and empty state; Inbox and Reports follow the theme.
- Streaming: `POST /api/chats/:id/ask` with `Accept: application/x-ndjson`
  emits `step` events then `answer` or `error`; `POST /api/command` can stream
  `started`/`output`/`done`; without the header the old JSON replies remain.
- Feedback: `POST /api/feedback` appends ids, rating and a masked short note.
- Evidence: 214 tests (13 new); screenshots in `.artifacts/ui/v2-*` looked at
  by the agent and by the main session (Noir answer view, Aurora thinking view);
  one real question through the Claude plan took 3.7 s; real app window opened
  with the new icon and title.
- Not verified in a browser: keyboard shortcuts, picker focus order, pulsing
  dots on a running chat, Regenerate and the thumbs-down prompt. Pulse is the
  weakest theme (plain sources/actions; inbox badge overlaps the collapsed
  icon). Contrast checked for 8 colour sets; Aurora measured against
  approximated opaque backgrounds. `themes.css` reduced-motion block comes from
  a script that is not in the repo.

## Departments, capture, extension and rename (2026-11-20, main session + Sonnet agents)

- Product renamed to **SPIL AURA QA Bot** in all user-facing text. Identifiers stay
  (`aura-guard`, `AURA_GUARD_*` with `QSB_*` aliases, plugin id, extension id) until the GitHub repo is
  renamed. To finish the rename: rename the GitHub repo (Settings > General), then
  `git remote set-url origin <new url>`, update the marketplace repo in Aura's
  `.claude/settings.json` and in `README.md`, then rename the folder (close VS Code first).
- Built: departments engine and API (`engine/src/departments/*`, isolation tests), landing page,
  overview, department page and wizard (`ui/depts.js` and friends), capture engine
  (`engine/src/capture/*`, `capture` and `answer` commands), VS Code extension (`extension/`).
- Local data (git-ignored): `data/departments/registry.json` (the real departments),
  `data/departments/seed.json` (the starting set; `dept seed` reads it). The repo only has
  `departments.example.json` and `departments.seed.example.json` with generic names.
- Evidence: root `npm test` 271 pass (29 files); extension `npm test` 22 pass; typechecks clean;
  end-to-end capture check (see STATUS.md section 11); a fresh-clone test is run before every push.
- Fixed in this session: extension `repoKey` did not match the engine (trailing slash, runs of
  symbols); real department names, paths and staff names were hard-coded in a seed and in tests and
  were moved to local data or replaced with generic names.
- Not verified: the extension in a real VS Code window; Index now from the dashboard against the real
  `/api/command`; 409 etag conflict UI live; the other three themes against the real server.
- Owner actions: make the GitHub repo private; install the extension to try it
  (`code --install-extension <vsix>`), delete the stray empty folder `D:\tmp`; tell the team before
  rolling out capture.

## Fix: false "looks like a secret" on a normal question (2026-11-20)

- Symptom: asking "hi what do you know about aura" showed "Your message looks like it contains a
  secret (HIGH_ENTROPY x2)". Cause: the masking step checks the whole prompt, and two retrieved
  proposed rule notes have ids like `pattern-cochange-0829e6e17ce2` (words plus a 12-character hex
  tail), which the entropy detector read as random keys. The message wrongly blamed the user.
- Fixes: (1) `engine/src/mask/detectors.ts` treats lower-case words plus a 6-16 character hex tail as
  an identifier (named key formats are still caught by their own detectors; masking gate still 100%,
  0 false positives in 121 clean cases, 3 new clean cases for these id shapes). (2)
  `engine/src/chat/answer.ts` masks each retrieved source on its own: a source that looks like it holds a
  secret is left out and named in the "found" step detail, instead of failing the whole question.
  (3) When a block is not caused by the question (for example an earlier chat message) the message
  says "Something in this chat ... looked like a secret".
- Evidence: 3 new tests in `engine/test/chat-withhold.test.ts`; full suite 274 pass; the exact question
  now answers through the Claude plan in 11.6 s with citations. Restart the app (`npm run ui`) to get it.
- Not committed.

## Departments removed; SPIL AURA QA Bot (2026-11-20, main session + Sonnet agents)

- The multi-department design described in the sections above was REMOVED on the owner's request
  (engine, server, CLI and UI). The bot is one project, SPIL Aura, and opens straight into chat.
  Treat any earlier text about departments, `dept`, a landing page or a registry as history.
- Product name: **SPIL AURA QA Bot** (short "AURA QA"). Identifiers unchanged: `aura-guard`
  command, `AURA_GUARD_*` env vars (with `QSB_*` aliases), plugin id `aura-guard`, extension id
  `aura-guard-companion`.
- Local config (git-ignored): `guard.config.local.json` lists the repos: spil-aura, pdf-svg-parser,
  shapes-core, a local Java repo, erp-mcp (edit to trim). Old department data was moved aside to
  `data/_departments-removed-2026-11-20/` (indexes, two test chats, QA test artifacts): delete it when
  you like. Vault, index and chats are the same files as before.
- Repo rename checklist: rename the GitHub repo (suggested `spil-aura-qa-bot`) in Settings, then
  `git remote set-url origin <new url>`, update the marketplace repo in Aura's `.claude/settings.json`
  and in `README.md`, then rename the folder (close VS Code first). Then rename the `aura-guard`
  identifiers together.
- Evidence: see the test and real-run numbers in the commit message and STATUS.md section 11.

## 2026-11-26 UI redesign: Sentinel light and dark themes (owner: UI agent)

- Changed (all under `ui/`, plus three tests): `themes.css` is now the single token file (light default,
  `[data-mode="dark"]`, and `[data-mode="system"]` following the OS). `theme.js` keeps one layout style (`noir`),
  default mode `light`; old stored styles migrate to `noir`, unknown modes to `light`. `styles.css` lost the dead
  dots/pulse/aurora rule lines (also in `qa.css`, `settings.css`) and gained a redesign layer at the end (pill nav,
  card sidebar footer, hero banner, KPI cards, rounded cards). Hard-coded colours in all CSS outside `themes.css`
  were replaced by tokens (including `qa-harness.css`, owner work: colours only, plus a block that stacks the
  rail and inspector below 1100 px). `index.html`: tagline, sidebar theme toggle (`#theme-toggle`). `app.js`: toggle
  logic, Style picker removed from Appearance, Theme card in Settings, KPI cards built from the real index counts.
- Tests updated (pure styling): `ui-agent.test.ts` (styles/prefs), `ui-project.test.ts` (contrast now checked for light
  and dark token sets).
- Checks: `npm run typecheck` clean; `npm test` 364 pass, 0 fail. Screenshots (UI served by the test stub, so data is
  sample data) in `.artifacts/redesign/` for chat, inbox, reports, qa, settings, light and dark, 1440 and 800 px; no
  horizontal overflow reported at either width.
- Unverified: 1100 px screenshots, the real (non-stub) server, the Ctrl+K search field, and the QA harness with real runs.
- Omitted for lack of real data: sparklines and deltas on KPI cards, the notifications bell, a global search field
  (Ctrl+K already means New chat), the orchestration flow and knowledge-base list outside the QA harness.

## 2026-11-26 UI redesign v2: Overview home, plico-ui component language (owner: UI agent)

- Owner rejected v1. v2 changes: new `ui/overview.js` + `ui/overview.css` (Overview home: greeting hero, 4 KPI cards with
  sparklines from real data, memory pipeline, recent QA runs, recent activity, knowledge base, repositories, quick actions).
  The app now opens on Overview; Chat is its own page. Sidebar has Workspace / Knowledge / Quality groups, a status card and
  a user/version footer. A global bar has search (Ctrl+Shift+F; Ctrl+K and Ctrl+/ were already taken) over chats and
  notes/commits/files, an engine connection dot and an inbox bell.
- New read-only endpoints (`engine/src/server/overview.ts`, wired in `server.ts`): `GET /api/overview` (commits per day for 30
  days, recent commits/notes, note types, inbox groups, QA runs and pass-rate series) and `GET /api/search?q=` (internal_dev
  audience, 8 hits). `GET /api/status` now also returns `version`. Tests: `engine/test/overview-api.test.ts`; the stub server
  serves sample versions of both for screenshots and UI tests. `/overview.js` and `/overview.css` are on the server's allow list.
- Palettes (`ui/themes.css`): light = white cards on cool grey, slate text, violet #5b3df5, dark = deep navy with violet glow.
  Button, card, composer, segmented-control and motion styles are ported from plico-ui (MIT, (c) 2026 Plico UI contributors;
  attribution is in the CSS comments). No React or Tailwind added.
- QA Harness: controls restyled; below 1100 px the rail, centre, inspector and log drawer stack in one scrolling column, so the
  drawer no longer overlaps content at 800 px.
- Tests changed: `ui-project.test.ts` (helper opens Overview then Chat; new Overview test; contrast test now checks accent
  button text and soft status backgrounds), `ui-agent.test.ts` (from v1). Checks: `npm run typecheck` clean; `npm test` 367 pass, 0 fail.
- Screenshots: `.artifacts/redesign-v2/` (overview, chat, inbox, reports, qa, settings; light and dark; 1440, 1100, 800), taken
  against the stub server, so numbers are sample data. No horizontal overflow reported.
- Unverified: real server with a real index; Mobbin/Refero etc. were not fetched; the QA harness with real runs.

## 2026-11-26 UI redesign v3: landing home, pairing fix, icon, process wave, chat page, three-pane review (owner: UI agent)

- Error fix. Root cause: the desktop shell (src-tauri/src/main.rs, owner change) opens `/landing.html?t=<token>`, but the server
  only turned `?t=` into the cookie for the path `/`, so the landing request had no cookie and got `{"error":"Open Guard from its own
  window."}`. Fixed in `engine/src/server/server.ts`: `?t=` pairs on `/` and `/landing.html` (302 to `/`); a wrong or old token or a
  stale cookie no longer returns JSON to a page navigation: it gets a friendly HTML page with an Open Guard button (`/pair`, which
  pairs only on a same-origin user click via Sec-Fetch headers); typing the address (Sec-Fetch-Site: none) pairs directly; `/api` and
  fetch calls still get JSON 401. Host, Origin, loopback and SameSite=Strict cookie checks are unchanged; added frame-ancestors
  none and X-Frame-Options DENY. The launch token is now stable (`data/launch-token`, git-ignored) so a window or bookmark that
  outlives a restart still pairs. Tests: `engine/test/pairing.test.ts`. Note: `ui/landing.html` (owner file, untracked) is not
  served as its own page; `/landing.html` redirects to the app home. Its inline styles would be blocked by the CSP.
- Home is now a full-width landing hero (no sidebar): glow sky, real composer in the hero (the same `#composer` is moved between
  hero and Chat page), source chips from real counts, big stat blocks, the process wave (`ui/process.js`, reusable via
  `buildProcess` and `guardProcessSteps`), then the Overview panels. The chat history column shows on the Chat page only; the top-right
  gear menu reaches New chat, Project status, Appearance, Model and keys. New icon: `ui/favicon.svg`, PNGs, `.ico`, also copied to
  `src-tauri/icons/icon.ico`. Chat empty state: headline, quick pills, three real-data cards, tabbed suggestions, full-body robot
  (`#robot-sym`, states is-happy, is-wave, is-thinking). Inbox and Reports: three-pane folders / list / reading pane.
- Found changed outside this task: `ui/themes.css` light and dark palettes were rewritten to emerald / zinc (not by me). My new
  tokens are kept; hero sky colours are still blue. Decide whether to align them.
- Checks and screenshots: see the final report; screenshots are in `.artifacts/redesign-v3/`.

**2026-11-27:** Added docs/qa-tool-summary.md (docs only). Private notes are local in ignored data/. Full engine test run still not completed.

## web/ UI round (2026-11-28)

- New app icon used in chat, greeting, sidebar and Home (`web/src/components/app/brand.tsx`); icon links, `tauri.conf.json` `bundle.icon`, shortcut `IconLocation`.
- Chat: tool slash lines go to `/ask`, command-runner lines to `/api/command` (`web/src/lib/slash.ts`), slash menu, Web search chip.
- New: Appearance settings (`lib/appearance.ts`, `public/theme-init.js`), Usage, Pull requests, Repositories + diff viewer, Settings > Providers (replaces AI backend and Danger zone), Source control, Diffs & pull requests.
- Checks: `npm run web:build` passes. Headless Edge on `web/dist` with the app CSP and mocked API data: pages render, no JS errors; screenshots reviewed for part of the screens only. Not run against the real engine or in the Tauri window; no Rust build.
- CSP: the headless run reports blocked runtime `<style>` tags from bundled libraries (also on first load).
- Unverified: `window.open` in the Tauri window (Open in browser); `/api/providers` was not in the engine yet when checked. `ui/` and `engine/` not edited.

- Add repository picker: `web/src/components/app/add-repo.tsx` replaces the old dialog; new `GET /api/repos/browse` (`engine/src/repos/browse.ts`, test `engine/test/repos-browse.test.ts`, one route line in `repos/routes.ts`). Browse and repos-api tests 10/10, engine typecheck clean, `npm run web:build` passes. Picker checked in headless Edge with mocked data only.
