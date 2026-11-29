# SPIL REO playbook

Written for: SPIL Labs engineers and QA staff who run SPIL REO on their own PC, and the owner who decides what it may do.

This playbook says how to set REO up, what to do day to day, what each common job looks like, and which lines REO never crosses. For design detail see [ARCHITECTURE.md](../ARCHITECTURE.md). For the rules that code changes must follow see [AGENTS.md](../AGENTS.md).

---

## 1. The rules that hold everywhere

1. **REO advises; people decide.** REO reads repositories, runs local checks and proposes findings, patches, rules and notes. It never commits, merges, pushes, or writes to an ERP.
2. **Outbound actions need the owner's yes.** Sending to Teams, n8n, a connected app, NotebookLM or a knowledge provider, and any other tool that is not read-only, shows a confirmation dialog first. The engine enforces this; a model cannot approve its own action.
3. **Models get text in and text out only.** A model may ask for one read-only tool in a strict format. REO checks the request, runs the tool itself, masks the result, and asks again. There is no shell, write, git-write, PR-comment, ERP or click tool for a model.
4. **Every paid-model call is masked first.** A call with a detected secret is not sent. The audit log keeps a hash, not the secret.
5. **Generated notes and skills start as `proposed`.** Only the owner makes one `active`.
6. **Full QA presses real buttons.** Run it only against a dev or test copy of the app and test accounts (see section 5).
7. **Secrets stay out of files.** Provider keys live in the OS-encrypted key store. Never paste a key, token or connection string into chat, notes, the handoff or git.
8. **Private material stays out of git.** The vault, the index (`data/`), logs, exports and the Full QA results are local. Per-machine paths go in `guard.config.local.json`, which is git-ignored.

---

## 2. First-time setup (once per PC)

1. Install Git, Node.js 24 or later, and (for the desktop app) Rust and the Tauri CLI, if you build it yourself.
2. In the REO checkout run:
   ```bash
   npm install
   npm run guard -- index       # reads the vault and configured repos (~5 s)
   ```
3. Copy `guard.config.example.json` to `guard.config.local.json` and set the repo paths for this PC. Do not commit it.
4. Choose a model backend. `npm run guard -- brain status` shows what is available; `brain key set` stores an API key in the encrypted store if you use the API. Run `npm run guard -- brain test` for one small round trip.
5. Open the app:
   - Desktop: `npm run desktop` (dev) or install the built NSIS package from `npm run desktop:bundle`.
   - Browser window: `npm run ui`.
6. Open **Health** in the sidebar. Check Node, Git, WebView2 and the QA tools. For QA tooling, run `npm run qa:setup` (or **Install missing** on Health) and read section 5 first. Setup downloads only after you press Install in the consent window.
7. Run `npm run guard -- health` for a text report of providers, repos, index, desktop driver and key store.

**Done when:** Health shows the required tools as installed, `brain test` succeeds, and the index lists your repos.

---

## 3. Daily routine

| When | Do | Where |
|---|---|---|
| Start of day | Open REO, check Health, glance at open defects | Health, Defects |
| After pulling changes into a repo | Re-index the changed repo, or everything | `npm run guard -- index` (add `--force` to rebuild) |
| Before handing work to someone | Review the diff (section 4.2), run the checks in section 7 | Terminal, checks |
| End of day | Run the routine, then read the draft diary note | `npm run guard -- daily` |

`npm run guard -- daily` runs index, mine, log check, QA checks, stale-note check and the diary draft. Run unattended (or with no terminal), it runs only the read-only steps. Skip steps with `--skip a,b`, and use `--no-model` to avoid model calls.

Schedules (Settings > Quality work > Schedules) run only while the engine is running, skip missed times, and can run only fixed command jobs that are also read-only when unattended. No scheduled mission calls a model.

---

## 4. Common jobs

### 4.1 Ask the knowledge a question

1. In Workspace, type the question. Use `--notes-only` from the CLI to answer from the vault alone.
2. Check the sources REO cites. An answer with no source is a guess.
3. If the answer is wrong or missing, write the correction as a note. It starts as `proposed`; review it in the vault, then mark it `active` yourself.

CLI: `npm run guard -- ask "..."` or `npm run guard -- answer "..." --json`.

### 4.2 Review a change

1. Choose the repo and the base and head refs (or the branch).
2. Run the review: `npm run guard -- review <repo> --base <ref> --head <ref>` (add `--no-model` for the fixed checks only).
3. Read the findings. REO reports and posts nothing.
4. Fix what is real yourself, then review again. Treat "no findings" as "nothing found by these checks", not as proof.

For a repo-wide read-only study, use **Repo Library** on the branch: architecture briefing, symbol search, branch deltas and Repomix or NotebookLM exports (secret-masked).

### 4.3 Plan QA for a change

1. Run `npm run guard -- qa plan <repo> --base <ref> --head <ref>` to see which journeys the change affects, ranked.
2. For a feature or PR in plain words, use `npm run guard -- qa agent "<request>"`. It is read-only.
3. Generate a Playwright spec for a journey with `qa generate <journey-id>`, then run `qa check <spec>` before any run. A spec is never run unchecked.
4. Run against a running app with `qa run <spec|journey-id>` (needs `AURA_CDP_URL` set locally to the app's debug address).

### 4.4 Run a Full QA pass (owner-requested)

Only the owner's explicit request starts this, either "do full QA test on <app>" in chat or the **Full QA** button in QA Lab. It is never scheduled. Follow section 5 before pressing it.

### 4.5 Triage defects

1. Open **Defects**. Defects are de-duplicated by hash; use Table, Board or Digest views.
2. Set severity and owner, and link the run or screenshot that shows the problem.
3. Export the defect report as Excel, Word, PDF or HTML from the panel. Every export is masked and saved under `.artifacts/exports`. Formula-looking cells are neutralised.
4. To send the report to Teams or another connector, use the send button and confirm the dialog. Check what goes where before you confirm.

### 4.6 Review what REO proposed

- **Agents page:** agents and composite tools REO made start as `proposed`. Approve or discard them there. An existing one keeps its stored state.
- **Repeated steps:** a successful run made only of list, read and find steps can be saved as a proposed step list. It runs only after Approve.
- **Rules:** files that change together become checks only after you approve them (`npm run guard -- rules propose|list|show|approve|dismiss|export`).

### 4.7 Undo a generated change

REO keeps a copy before it overwrites or deletes a generated skill, changes a note's status, or rewrites memory (50 kept). Open **QA Harness > Checkpoints** and restore the copy from there. Restores are confirmed.

### 4.8 Connect a running app (QA Lab)

1. In the app's own repo, start its QA mode (for Aura: `npm run dev:qa` in that repo, not in REO). This opens a local WebView2 debug port. Any program on this PC can control the app while it is open.
2. In REO open **QA Lab > Target App MCP**, enter the app's local MCP address and choose **Connect & Discover**. Do this once per developer.
3. Mark each MCP tool as read only only if you have checked what it does. Unmarked tools ask before every call. A server's own read-only hint is not trusted.
4. If a server needs a bearer token, it is stored only in the encrypted key store and sent only over https or to this computer.

---

## 5. Full QA: read this before you press it

Full QA clicks every control it finds, including Save, Send, Delete, Approve and Sign out. The clicks are real.

- Use a **dev or test** copy of the app, a local or test database, and test messaging and email accounts only.
- Start it only from an explicit request. Watch the card that says what the run may change.
- Stop with the Stop button in REO or the Stop control inside the app.
- Read the risky-click list in the report. It is the audit trail of what may have changed or been sent.
- Results, traces and screenshots stay under `data/`, and are never sent to a model.

Setup (Windows): `npm run qa:setup`, or `npm run qa:setup -- -CheckOnly` to see what is missing. Versions are pinned in `scripts/qa-tools.json`. Run setup again after a WebView2 update, because the Edge driver must match it. A missing tool makes its tests show as skipped. Antivirus may flag nuclei.

---

## 6. What REO will not do

If a request needs one of these, the answer is "not in REO", or a separate decision by the owner with an ADR:

- Commit, push, merge, or change branches or worktrees in a repo it reads. Repos are read with a hardened, read-only git runner.
- Comment on or vote on a pull request.
- Write to an ERP endpoint.
- Run a shell, write files in another repo, or let a model click in an app.
- Start coding workers or outside agents that change code.
- Create PowerPoint (PPTX) output. (Decision recorded in the handoff.)
- Make a PDF with non-Latin scripts beyond Latin, Greek and Cyrillic. Those characters show as "?" in PDFs. Use Word or HTML for them until a font and shaping code are added.

---

## 7. Checks before you hand work on

Run the checks that match the change. Stop heavy builds first; some PCs run out of memory.

```bash
npx tsc -p engine --noEmit
npx tsc -p engine/tsconfig.test.json --noEmit   # or: npm run typecheck
npm run web:build                               # if web/ changed
npm test                                        # engine test suite
git diff --check
```

Notes:

- The masking test must catch every planted secret. Do not relax it to make it pass.
- A passing test run is not proof that the app works. Say which checks ran, which did not, and what was only read, not run.
- Do not claim the desktop or running-app behaviour was seen unless someone looked at it.

---

## 8. Handoff and logs

- Log every meaningful step in `AI_HANDOFF.md` (newest entry at the top) and in your own `ai-log/YYYY/MM/YYYY-MM-DD-<name>.md`. Record what changed (file paths), the exact commands and their results, what is not verified, and the next action.
- Never record secrets, tokens, connection strings or customer data.
- Do not commit or push unless the owner asks. A push to a development branch is still outward-facing.

---

## 9. Troubleshooting

| Symptom | Check |
|---|---|
| Model calls fail | `brain status`, then `brain test`. Look for a masked-secret block in the audit log. |
| Search or answers look stale | `npm run guard -- status`, then `index --force`. |
| A repo does not appear | Its path in `guard.config.local.json`; then `index`. |
| Full QA tests show as skipped | Health: a missing tool. Run `qa:setup`. |
| Edge driver errors after an update | Run `qa:setup` again to match the new WebView2. |
| A button is missing or disabled | It may be waiting for owner confirmation or an approval (Agents page, Repeated steps). |
| Build hangs or is slow | Stop other builds (`cargo`, `tsc`, `vite`); the resource guard pauses indexing during builds. |
| Unsure what REO did | Check the Runs page, the export or report log, and the checkpoint list. |

---

## 10. Who decides what

| Decision | Who |
|---|---|
| Turn on a new outbound connector or write-capable tool | Owner, with an ADR |
| Make a note or skill `active` | Owner |
| Approve a proposed agent, step list or rule | Owner (or the person the owner names) |
| Start a Full QA run | Owner, on an explicit request |
| Commit, push, merge | The engineer, when the owner asks |
| Change this playbook | Anyone, through a reviewed change |
