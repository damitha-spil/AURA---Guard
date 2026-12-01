# Working in SPIL AURA QA Bot

Read [AI_HANDOFF.md](AI_HANDOFF.md) and run `git status --short` before
changing anything. Keep the handoff current after every meaningful change,
test, decision or blocker, and before stopping. Never record secrets.

Do not commit or push unless the owner asks.

## What Guard may and may not do

- Guard **reads** other repositories (Aura, ERP-MCP and others). It only runs
  read-only git commands there: `log`, `show`, `ls-files`, `rev-parse`,
  `rev-list`, `cat-file`, `ls-tree`, `diff`, `status`, `for-each-ref`, `config` (reading
  only: `--get`, `--null --get-regexp`) and `remote get-url`; the review code also
  uses `merge-base` and `blame`. It never clones, fetches, pulls, checks out,
  resets, commits, merges, pushes, changes branches or worktrees, or writes in them,
  and it never comments or votes on a pull request. Repos the user loads in the app
  go through `engine/src/repos/safe-git.ts`, which runs with `--no-optional-locks`
  and with hooks, fsmonitor, external diff, textconv and filters switched off.
- **Models get no direct tools.** A model (API or CLI) is only ever text in, text out; a CLI is run with
  its own tools switched off. In chat's Agent mode (default on, "Agent" toggle) a model may *ask* in a strict
  JSON text format for one tool; REO validates the request, runs it itself, masks and caps the result, marks
  it untrusted, and asks again (max 8 tool steps, 15 after a visible plan of 3+ steps, 5 role passes, time and
  size caps, cancellable). Only the allow-listed READ-ONLY tools in `engine/src/chat/agent-loop.ts` exist:
  search notes, read a note, list/read/find files (secret files refused, values redacted), git log/branches/diff
  (hardened runner), web search/fetch (only when Web search is on), defects, QA runs, health, pull request list.
  There is no git write, PR comment, ERP, desktop-click or notification tool, and no write or shell tool that a model can run on its own. (The owner-requested Full QA run, ADR-002, and the QA Lab, ADR-003, which may start a repo's dev command and restores the app's data afterwards, are started by REO code from a confirmed request, never by a model. ADR-004: the chat classifies a message first, so a question or a complaint never starts work; files, documents, web, terminal, memory, skills, chart and clarify tools are REO code behind the Tools page switches. Web and the terminal are off until the owner turns them on, registered repos stay read only, and anything that changes data or runs a command shows the exact action and runs only after the person confirms; the blocked-command list is data in `qa/command-rules.json`.) Adding one needs the
  owner's separate decision and an ADR. "Sub-agents" are role passes of the same selected model, run one after
  another, never separate programs.
- Guard **suggests**. It never commits, merges or writes to an ERP.
- Every outgoing paid-model call goes through `engine/src/mask/`. A call with a
  detected secret is not sent.
- Notes written by Guard start as `status: proposed`. Only the owner makes a
  note `active`.
- Support knowledge (`audience: customer_support`) is drafted here and shipped
  inside Aura after human review. Aura never queries Guard live.
- On the shared QA SQL Server, use only the Cobalt database.

- **One project.** This bot works on SPIL Aura only: one config, one vault, one index, one chat
  folder. Repo paths, folder paths and names are company facts: they live in local config
  (`guard.config.local.json`, git-ignored), never in code, tests, docs or git. Use generic
  names in tests and examples.
- **The vault and anything derived from private repos or chats stays out of git.**
  This repo is public: only code, generic docs, templates and fixtures are pushed.
- **Developer activity capture.** Only the VS Code extension writes the capture spool, and
  only after the developer's consent. The engine reads the spool and returns DRAFT
  ai-log entries; the extension appends a draft to the developer's own `ai-log/` only
  after the developer reviews a diff and confirms. The engine itself never writes into
  another repo.

## Layout

| Folder | What |
|---|---|
| `engine/src/ingest/` | read repos: commits, docs |
| `engine/src/index/` | SQLite index (disposable), search, history, co-change, stale notes |
| `engine/src/library/` | **Repo Knowledge Library**: read-only multi-branch scanner, symbol/route/doc/commit indexer, branch-switch deltas, grounded Q&A |
| `engine/src/plugins/` | **Plugins & Connectors**: Composio (100+ OAuth apps), External MCP Hub (stdio/HTTP/SSE), Google NotebookLM, Community Knowledge Hub (`Open Notebook`, `AnythingLLM`, `Dify`, `RAGFlow`, `Obsidian REST`, `Outline`, `Repomix`, custom webhooks), n8n, MS Teams |
| `engine/src/vault/` | note format, loading, checking, new notes |
| `engine/src/mask/` | secret blocking, masking, egress audit |
| `engine/src/guard/` | resource guard (pause during builds) |
| `engine/src/mcp/` | read-only / scoped MCP server (`49` dev/qa tools, `2` support tools) |
| `engine/src/cli/` | `aura-guard` command line; words in `copy.ts` |
| `engine/src/capture/` | read the capture spool, draft ai-log entries |
| `engine/src/{agents,automation,learning,memory}/` | 12 specialist agents, parallel swarm, self-learning routing, automation harness, 3-layer QA memory, REO-created custom creations |
| `engine/src/qa/lab/` | **QA Lab** (docs/qa-lab-autonomous-qa.md): learn a repo, run its dev command, safe UI pass, flows, scenarios, app-data snapshot and restore |
| `engine/src/chat/actions/` | **Chat actions** (docs/adr/004-chat-actions.md): message kind (`kind.ts`), capability catalogue, planner, executors, result cards, the tool groups (`tools-*.ts`, `tool-host.ts`), command rules and runner |
| `engine/src/{review,qa,qe,prs,quiz,rules,logcheck,support,defects,followups,reports,steps,tools}/` | roles, QA/DevSecOps, QE brain, defect tracking, tools registry, and reporting |
| `engine/src/{chat,server,brain,repos}/` | HTTP/NDJSON API server, multi-provider brain (`OPENAI_COMPAT` + CLIs), read-only safe git runner |
| `web/` | the app (React 19, Vite, Tailwind v4, shadcn/ui, Three.js; built to `web/dist`; CSP-strict: no inline `style={{}}` in views) |
| `src-tauri/` | Tauri 2 (Rust + WebView2) native desktop shell (`build.rs` watches `icons/icon.ico`) |
| `bin/` | `aura-guard.mjs` CLI/UI entry + `win-uia-crawler.ps1` |
| `extension/` | VS Code companion extension (own package) |
| `plugin/` | Claude Code plugin |
| `vault/` | Obsidian vault: the source of truth |
| `roles/` | role config files |
| `evals/` | quiz, masking cases, PR replay |
| `docs/adr/` | decision records |

The index in `data/` is never committed; delete it and run
`npm run guard -- index` to rebuild.

## Rules for code

- TypeScript run directly by Node (`--experimental-strip-types`): `.ts`
  extensions in imports; no enums, namespaces or parameter properties.
- SQLite through `node:sqlite` only. No native modules without an ADR.
- Shared types live in `engine/src/types.ts`. Change them with a note in the
  handoff.
- No hard-coded paths, servers, company or customer names. Per-machine settings
  go in `guard.config.local.json` (ignored by git).
- Safety limits are named constants with a comment saying why.
- Run git and other programs with `execFile` and an argument list, never a
  shell string (paths have spaces on this PC).

## Checks

Stop heavy builds first; this PC runs out of memory.

```
npx tsc -p engine --noEmit
npm test
cargo check --manifest-path src-tauri/Cargo.toml   # with CARGO_BUILD_JOBS=1
git diff --check
```

The masking test must catch 100% of planted secrets. Do not relax it to make it
pass.
