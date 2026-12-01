# QA Lab: autonomous QA of a local repo

Status: plan and build, 2026-12-01. Owner request: point REO at a local repo (any app, for example Aura) and
REO learns it, builds and runs it in dev mode, drives and checks its UI through the app's own QA MCP server,
runs sample flows with test fixtures, and writes one report.

Read with [ADR 002](adr/002-full-qa-real-clicks.md) (Full QA) and [ADR 003](adr/003-qa-lab-runs-the-app.md)
(this feature may start a program).

## What already exists (reused, not rebuilt)

| Need | Already in REO | Where |
|---|---|---|
| Talk to the app's QA MCP, with masking, time limits, Stop | `openBridge`, `RunStopped` | `engine/src/qa/full-qa-bridge.ts` |
| Parse `ui_snapshot`, classify risk, controls, a11y checks | `parseSnapshot`, `classifyRisk`, `dedupeControls`, `snapshotA11y` | `full-qa-types.ts`, `full-qa.ts` |
| Walk every route and the state graph, sign-in wait, budgets, flake check, hidden controls | `Explorer` | `full-qa-explore.ts` |
| Forbidden-action list and tiers | `loadForbidden`, `judgeActionByTier`, `qa/forbidden-actions.json` | `engine/src/qa/safety.ts` |
| Feature map file and loader | `qa/feature-map.json`, `loadFeatureMap` | `engine/src/qa/feature_map.ts` |
| Console errors | `ui_diagnostics` through `Explorer.newErrors` | Aura QA MCP |
| Run record, report markdown, defects | `saveFullQaRun`, `renderFullQaReport`, `upsertDefect` | `full-qa-store.ts`, `defects/` |
| Chat trigger and QA Lab card | `detectFullQa`, `FullQaCard`, `/api/qa/full/*` | `chat/`, `web/`, `server.ts` |
| One heavy job at a time, confirm gate, masking | `HeavyLock`, `confirmGate`, `maskOutgoing`/`maskDeep` | `server.ts`, `mask/` |
| Pause during builds | `busyProcesses`, `memoryPressure` | `engine/src/guard/resources.ts` |
| Read-only git | `safeGit` | `engine/src/repos/safe-git.ts` |

What did **not** exist: reading a repo's own docs and screens into a feature map, starting the app from REO,
a terminal view, a safe (never-press-risky) UI pass, flows with fixtures, and one combined lab report.
Full QA (ADR 002) deliberately presses risky controls. The lab does not.

## Architecture

```
 QA Lab > Autonomous lab (web/src/components/app/qa-lab-panel.tsx)
        |  NDJSON  /api/qa/lab/*   (engine/src/server/qa-lab-routes.ts)
        v
 runQaLab (engine/src/qa/lab/lab-run.ts)
   1 learn      lab-learn.ts      read repo, cache per commit        (no program runs)
   2 start      lab-process.ts    run the dev command, stream lines  (owner confirmed)
   3 connect    full-qa-bridge    probe the QA MCP until it answers
   4 screens    Explorer (safe)   routes, controls, console errors, pictures
   5 flows      lab-flows.ts      data-driven flows with fixtures, stop at approvals
   6 report     lab-report.ts     report.json + report.md + terminal.log
```

### Phase 0 and 1: understand the repo first, then learn it (deterministic)

**Skill "understand-repo-first"** (`plugin/aura-guard/skills/understand-repo-first/SKILL.md`, REO's own skill
mechanism) makes this the first step of every QA run, for any repo, with nothing specific to one app. REO reads the
repo's README, instruction files, handoff notes, `docs/`, ADRs, `SKILL.md` files and `ai-log`, and writes a short
understanding: what the app is, how to run it, its rules and safety limits, its main features and flows
(`buildUnderstanding` in `lab-understand.ts`, built by fixed rules from the repo's own words). The rest of the run
uses it: the run command and QA address, the screens it must visit, the flows offered, and the limits shown to the
owner in the confirm dialog before anything starts. It is the first section of the report and of the lab panel.
Cached with the learn result, per commit.

`learnRepo(repoPath)` reads the repo through `git ls-files` (tracked files and new files that are not ignored, so a README written an hour ago counts) plus plain file reads. It never writes, never runs
a repo script, and refuses secret-looking files (`.env`, keys, certificates). Content is masked before it is
stored. It finds:

- **Docs:** `*.md` (AGENTS, CLAUDE, README, handoff, `docs/`, `SKILL.md`, ai-log). Title, headings and the rule
  lines (must, never, do not, always).
- **Screens:** string lists named like routes, pages, tabs or sections in router files, `path:` entries and
  `#/` links. Words for each screen come from `copy.*` files in the matching folder.
- **Bundled data:** JSON arrays of `{id, label|name}` under folders that look like bundled data, for example job
  types and helper signs.
- **Run commands:** commands in the repo's docs and `package.json` scripts. Only a program on a short allow list
  (cargo, node, npm, npx, yarn, pnpm) is accepted, and an npm script is resolved to the program it runs, so no
  shell is ever used.
- **QA MCP address:** `http://127.0.0.1:<port>/<path>` found near "QA" and "MCP" in docs and sources.
- **Feature map and test ideas:** one entry per screen (open it, no console errors, controls have names, words
  appear), merged with the curated `qa/feature-map.json` entries whose code anchors exist in the repo, plus
  flow ideas from keywords (attach a file, shapes, order, approval).

The result is cached at `<dataDir>/qa/lab/learn/<repo key>/<commit>-<dirty hash>.json`. An unchanged commit with
an unchanged working tree is read from cache. REO shows it in the lab panel. An optional plain-language summary
by a model is a separate request that goes through the confirm gate and masking.

### Phase 2: build and run

`ProcessSupervisor` starts one confirmed command (`execFile`-style argument list, no shell, own process tree)
in the repo folder with secret-like environment variables removed. It splits output into lines, masks each
line, keeps the last 2,000 lines, writes `terminal.log`, and reports states: `starting`, `building`, `ready`,
`rebuilding`, `error` (compile errors, panics), `crashed` (exit while running), `stopped`. Ready means a log
marker **and** the QA MCP answering `initialize`; a marker alone is not ready. Stop kills the whole process
tree (`taskkill /T` on Windows). Markers are a product default in `qa/lab-markers.json`, which a company can
extend in `qa/lab-markers.local.json`.

Memory safety: the run is refused while a configured busy process (cargo, rustc and so on) is already running
or memory is low, and the lab takes the one heavy-job lock, so no Full QA, review or test run overlaps it. The
child gets `CARGO_BUILD_JOBS=1` unless the owner set it.

### Phase 3: drive and check the UI

The lab opens a bridge to the QA MCP and runs the existing `Explorer` in **safe mode** (new option `skipRisky`):
ordinary controls are pressed, typed into with sample text and cleared; anything `classifyRisk` calls risky or
run-ending, any hidden control that would need `force`, passwords, file inputs, external links and drop-downs
are listed as "not pressed" with the reason, never clicked. Per screen: reached or not, controls found and
used, console errors since the last look (`ui_diagnostics`), duplicate ids, controls without a name, and the
words learned from `copy.ts` (a miss is "unverified", not a failure). A picture is saved on failures when the
app can give pixels.

### Phase 4: real flows with fixtures

Flows are data (`qa/lab-flows.json`), not code: a list of steps (`navigate`, `click`, `type`, `attach`,
`wait_text`, `assert_text`, `assert_visible`, `stop_at_approval`). Fixtures (a sample order PDF, an email and
a text order, all invented) are generated into `qa/fixtures/generated/`. Every click goes through
`judgeActionByTier` (tier 1, the chat Send button is allowed, every ERP save, send, confirm and delete name is
hard-blocked). Each step is followed by a look at the screen; if a control that would approve or write to an
ERP appears, the flow ends with **"reached approval, not approved"**, which counts as success for that flow.
The attach step needs a way to put a file in a file input. The Aura QA MCP has no such tool, so the lab uses
the debugging port (`npm run dev:qa`) when it is open and otherwise marks the step **blocked** with the exact
fix. A blocked flow is never "passed".

### Phase 5: report

One `LabReport`: verdict, learned summary, process timeline (state changes with times), terminal errors and
panics, per-screen results, per-flow results with each step, console errors, findings with pictures, what
was not covered and why, risky controls that were deliberately not pressed. Saved under
`<dataDir>/qa/lab/<runId>/` as `report.json`, `report.md`, `terminal.log`, `shots/`. Failed screens and flows
become defects (deduplicated by the existing store). Shown in the lab panel.

## Safety rules

1. Started only by the owner in the QA Lab (a button that needs the confirm step). No model, schedule or chat
   message starts it. Models get no tool for it (AGENTS.md rule unchanged).
2. Reads are read-only; the lab never writes into the target repo. Build output goes where the app's own build
   puts it (the repo's `target`/`dist`, ignored by git), which is what running the app means.
3. Only loopback addresses for the QA MCP. The command must be on the program allow list and run without a
   shell. Environment variables that look like secrets are not passed on.
4. Every outgoing model call, log line and stored text passes the mask step. A secret in a log line is
   replaced by a marker.
5. Safe mode never presses a risky or forbidden control. `qa/forbidden-actions.json` and its local extension
   are authoritative. Approval prompts that would write to an ERP stop the flow; nothing is approved.
6. Sample data only: fixtures are invented; no real customer files are attached.
7. One run at a time; Stop ends the run, kills the app's process tree and writes a report from what was seen.
8. REO's own window is never controlled (the existing `OWN_WINDOW_TITLE` rule).

## What is new

`engine/src/qa/lab/` (`lab-types`, `lab-learn`, `lab-process`, `lab-flows`, `lab-fixtures`, `lab-report`,
`lab-run`), `engine/src/qa/lab/lab-understand.ts`, `engine/src/server/qa-lab-routes.ts`, `qa/lab-markers.json`, `qa/lab-flows.json`,
`plugin/aura-guard/skills/understand-repo-first/SKILL.md`,
`web/src/lib/qa-lab.ts`, `web/src/components/app/qa-lab-panel.tsx`, one option on `Explorer`, ADR 003,
tests under `engine/test/qa-lab-*.test.ts`.

## Not covered by tests (needs a live run)

Real `cargo tauri dev` output, the real Aura window, real MCP timing, and the attach step through the debugging
port. Tests use a fake process, a fake MCP app and a temporary git repo. See the handoff for what was run.

## Open questions for the owner

1. **File attach.** The Aura QA MCP cannot set a file on a file input. Add a dev-only `ui_set_files` tool in
   Aura (limited to a fixtures folder), or accept the debugging-port route (`npm run dev:qa`)?
2. **Network errors.** The MCP has console, window and promise errors only (`ui_diagnostics`). Add a `network`
   source (failed fetch and IPC calls) to that tool?
3. **Pictures.** `ui_screenshot` returns metadata only. The lab saves pixels only with the debugging port open.
   Should `dev:qa` be the lab's default command?
4. **Test settings.** Which Aura test setting makes order drafts safe to save (a draft-only ERP)? Until it is
   named, every ERP save stays hard-blocked.
5. **Flows location.** `qa/lab-flows.json` still holds three generic chat flows that name the chat's Send button. Should they move to the app's scenarios folder too (`flows.json` there is already read and merged)?
6. **Full QA versus the lab.** Should the chat phrase "QA the Aura app" keep starting Full QA (clicks
   everything), or offer the safe lab run first?

## Added scope (owner, same day): scenarios, ground truth, and leaving the app as it was

### B. Leave the app exactly as it was (hard requirement, built first of the additions)

`engine/src/qa/lab/lab-restore.ts`. The app's data folder is found from the repo, not hard-coded: the Tauri
`identifier` in `tauri.conf.json` gives `%APPDATA%\<identifier>` on Windows (overridable in the run request).
The WebView2 profile folder that holds UI preferences sits inside it (`EBWebView`) or beside it
(`%LOCALAPPDATA%\<identifier>`); both are included when they exist.

1. **Before the run, with the app stopped:** the lab refuses to start if the app's process is running, then copies
   the whole folder into `<dataDir>/qa/lab/<runId>/before/` (outside the repo, git-ignored, never uploaded) and
   records a SHA-256 for every file. Secret stores (`secrets*`, `*.enc*`, key files) are copied as opaque bytes:
   never decrypted, parsed, logged or shown; only their hash and size appear in the manifest.
2. **After the run (finally-style, also on crash, error or Stop):** stop the app, then put the folder back: delete
   files the run created, replace changed files, put back deleted ones, remove folders the run created. Every file
   is hashed again and compared with the manifest. The report says "restored and verified" or lists each
   difference. A failed restore keeps the snapshot.
3. **Interrupted run:** a `restore-pending.json` marker is written before the app starts and removed only after a
   verified restore. The panel shows a "Restore app to before QA" button whenever a marker exists
   (`POST /api/qa/lab/restore`), which works even after REO itself was restarted.
4. **Side effects a file copy cannot undo** are listed in the report as residue (sessions opened in a shape
   service, files written under the user's Documents reports folder, drafts in a QA database), with a safe delete
   only for files the run itself created in known report folders; everything else is residue.
5. Tests use a temporary fake data folder: snapshot, change/add/delete, restore, hashes equal; restore after a
   simulated crash; restore refuses to run while the process is alive; secret files are never read as text.

### A. Scenarios and ground truth (scenarios live in the target repo; code in `engine/src/qa/lab/scenario-*.ts`)

1. **Scenario library, owned by the app under test.** Scenarios live in the target repo, in a folder at its root
   named `<NAME>-scenarios/` (for Aura: `AURA-scenarios/`, with its own README that explains the format), or in a
   folder the owner names for a run. REO finds it by that convention (`findScenariosDir`); no app name is in REO's
   code, and REO ships no scenarios. REO keeps only the format (`scenario-types.ts`), the validator and the loader
   (`scenario-library.ts`). One JSON file per scenario, made-up companies only. Fields: input (prompt wordings, a
   fixture file or a generated order), expected facts (a line is a shape with sizes, panel counts), expected and
   forbidden tools, stop point (an ERP approval prompt: stop, never approve), read-only flag. The same folder may
   hold `flows.json` (more QA Lab flows) and `fixtures/` (input files, copied into REO's upload folder before they
   are attached). REO never writes into that folder.
2. **Ground truth that does not trust the AI's words:** (a) `scenario-truth.ts` compares what Aura shows (card and
   table cells read through the QA MCP) with the expected facts and, when a shape service address is configured,
   with that service's own read-only `match_shape` / `verify_shapes` answers (only those two tool names, never a
   create tool); (b) `chat-record.ts` opens Aura's `memory.db` **read-only** (`node:sqlite`, `readOnly: true`,
   from a copy, never the live file), reads `messages` (tool_calls, tool_call_id, content; large content from
   `blobs`, deflate), and scores tool calls: right tool, argument types (a list sent as text is a fail), number of
   calls, error results (401, refused), and any create tool during a read-only scenario is a fail;
   (c) an optional QA-database draft readback is config-driven (a command/URL in settings, never in code) and is
   skipped with a reason when not configured.
3. **Prompt evals:** a scenario carries many wordings; each run scores tool used, right shape, no invented sizes,
   preview shown, table form. The pass rate is stored per run and compared with the last run.
4. **Model matrix:** the same scenarios per chat model. Switching Aura's model goes through its UI/QA MCP and is
   restored afterwards by part B (the config is in the snapshot). The runner supports it as a list of model names
   and a switch hook; the real switch flow depends on Aura's settings screen and was not run live.
5. **Generated orders:** `scenario-generate.ts` builds sample order PDFs from a shape table with random valid
   sizes (seeded), written or drawn variants and deliberate traps (missing size, look-alike shapes, drawing and
   text that disagree), each with a known answer file.
6. **UI checks:** progress line, previews, table cells, editing sizes, console errors, overflow at 800/1100/1440,
   dark mode, screenshots on failure. These need the app's pixels and layout, so they are scenario steps that
   are marked blocked when the QA MCP cannot provide them (viewport resize and theme switch are not MCP tools).
7. **Watching the run:** the terminal findings (panics, timeouts, usage-limit text) and an optional app log file
   path (from the learned repo or settings) are scanned during the run and reported with timings.
8. **Quick and full sets:** each scenario has a `set` (`quick`/`full`); the report diffs against the previous
   run of the same repo (new failures, fixed, unchanged).

## Build status (2026-12-01)

| Part | State |
|---|---|
| 1 Learn (`lab-learn.ts`) | built, tested on a temporary git repo; not run on the real Aura repo |
| 2 Run (`lab-process.ts`) | built, tested with a fake child and one real node child; real `cargo tauri dev` not run |
| 3 Screens (`Explorer` safe mode) | built, tested against a fake app |
| 4 Flows (`lab-flows.ts`, `qa/lab-flows.json`, fixtures) | built, tested against a fake app; attach needs the debugging port (otherwise blocked) |
| 5 Report (`lab-report.ts`, panel) | built; web build passes; not looked at in the running window |
| B Restore (`lab-restore.ts`) | built, tested with a fake data folder, a simulated crash, a Stop and a failed restore |
| 0 Understand first (`lab-understand.ts`, skill) | built; run read-only on the real Aura repo (1,500 files, about 0.5 s) and the result read by eye; its run commands, QA address, app identity, screens, data files and flows were found |
| A Scenarios (`scenario-*.ts`, `chat-record.ts`; scenario files live in the target repo, `AURA-scenarios/` for Aura) | library, generator, chat-record reader (schema taken from Aura's source), scoring, evals and diff built and tested with fakes; the real `memory.db`, shape service and model switching were not run |

Known gaps, all reported as "not covered" in a run and never as passed:

- Model matrix: the runner takes a model list and a `switchModel` hook. REO does not ship the hook, because
  switching models means driving Aura's settings screen, which needs its real controls. Without the hook a
  model other than the current one is listed as not covered.
- UI checks at 800/1100/1440 px and dark mode need resize and theme control; the app's QA MCP has neither.
  Full QA's layout layer does it over the debugging port. Wiring it into the lab is the next step
  (`LabDeps.layoutCheck`).
- Shape-service truth needs the service's real `match_shape` / `verify_shapes` argument shape; scenarios carry
  an optional `expect.truth` list the Aura developers fill in.
- Watching `aura.log` (A7): the terminal is watched live and its panics, errors and crashes are in the report.
  A separate log file is not read yet.
- A QA database draft readback (A2c) is not built; it needs a configured, read-only command.
