# SPIL REO: Research, Architecture, Design, Plans and Findings

Snapshot date: 2026-11-30. Repository: SPIL REO (package name `aura-guard`, version 0.1.0), branch `development`.
Written for: engineers and owners who need to understand what SPIL REO is, how it works, what is measured, what is not proven, and how humans stay in the loop.
Sources: the repository itself (ARCHITECTURE.md, STATUS.md, README.md, AGENTS.md, AI_HANDOFF.md, IMPLEMENTATION_PLAN.md, THINKING.md, docs/adr/*, and the engine source files named below).

Terms used in this document:
- **Aura**: the product SPIL REO works on. A Windows desktop app (Tauri 2 + Rust + React) installed at glass fabricators. It reads orders and saves them to the ERP through an MCP server.
- **REO**: SPIL REO, the internal engineering and QA assistant described here. It was earlier named Guard (`aura-guard`); both names appear in the code.
- **Owner**: the person who approves what REO learns and what becomes a rule.

---

## At a glance

| | |
|---|---|
| **What it is** | A local, read-only, advisory QA and engineering assistant for SPIL Aura |
| **Built with** | TypeScript on Node 24+, Tauri 2, React 19, SQLite (`node:sqlite`, FTS5), Obsidian vault |
| **Agents** | 12 built-in specialists, plus REO-created custom agents, tools and skills |
| **Tools** | 82 permission-tiered tools; 49 MCP tools on dev/qa scopes, 2 on support scope |
| **Memory** | Git-versioned vault (the truth) · 3-layer QA memory · disposable SQLite index |
| **Safety** | Never commits, merges, posts to PRs, or writes to an ERP. Secrets block every model call |
| **Measured** | Masking test set 100% (238 synthetic cases). Reviewer defect-finding not yet proven |
| **Maturity** | About 75% built; much less proven (see section 12) |
| **Open issues** | F1 lesson auto-promotion without approval; F2 conflicting test counts |

## Contents

1. [Executive summary](#1-executive-summary)
2. [Principles](#2-principles)
3. [Architecture](#3-architecture)
4. [Memory model](#4-memory-model)
5. [Search](#5-search)
6. [Pattern learning and rules](#6-pattern-learning-and-rules)
7. [Model routing, masking and resource guard](#7-model-routing-masking-and-resource-guard)
8. [Roles and agents](#8-roles-and-agents)
9. [Learning, self-improvement and the human loop](#9-learning-self-improvement-and-the-human-loop)
10. [Interfaces](#10-interfaces)
11. [What is automated and what is not](#11-what-is-automated-and-what-is-not)
12. [Findings](#12-findings-verified-in-code-or-measured-with-sources)
13. [Plans](#13-plans)
14. [Training a knowledge base from human QA work](#14-plan-for-training-a-knowledge-base-from-human-qa-work-with-humans-only-in-the-loop)
15. [Constraints](#15-constraints-any-change-must-respect)
16. [Glossary](#16-glossary)
17. [Sources in the repository](#17-sources-in-the-repository)
18. [Verification notes](#18-verification-notes-for-this-document)

---

## 1. Executive summary

SPIL REO is a local, read-only, advisory engineering intelligence and QA platform for Aura. It:

1. Reads Aura's (and ERP-MCP's) git history, docs and handoff logs, and builds a searchable knowledge base in an Obsidian vault plus a disposable SQLite index.
2. Answers questions with citations, through a desktop app, a web UI, a CLI, and a Model Context Protocol (MCP) server.
3. Runs specialist agents (QA, QE, review, security, API, accessibility, performance, release, architect, triage, knowledge, report) that call read-only tools, and drives live QA runs against a running Aura app.
4. Proposes rules, notes and learned behaviour. A human owner approves before anything becomes active.

**Core rule:** REO never commits, merges, posts to pull requests, or writes to an ERP. It suggests. People decide and commit.

**Status at snapshot (honest):** about 75% of the planned build exists, but much less is proven. The reviewer has no measured defect-finding ability yet. QA has never run live against Aura (per STATUS.md). No local model is installed. No meaning (embedding) search exists yet.

---

## 2. Principles (agreed design rules)

| # | Principle | Meaning in practice |
|---|---|---|
| 1 | Memory first, training later | Build checked knowledge now. A paid model reasons. Fine-tune a small local model only after 300 to 500 approved examples exist. |
| 2 | People approve what becomes a rule | REO proposes; the owner approves. Nothing should become active silently. (See finding F1 in section 9: this is not fully true today.) |
| 3 | Read-only and advisory | No commit, merge, PR comment, vote, or blocking of merges until measured results earn it. |
| 4 | Simple checks before AI checks | Anything a fixed check can prove is done by a fixed check. The model is kept for judgment. |
| 5 | No secrets leave the machine | Every outgoing model call passes a local masking step. A detected secret stops the call. |
| 6 | Respect the PC | The PC runs out of memory. Background indexing and local models pause while Rust, Node or MSBuild builds run. |
| 7 | Support knowledge ships inside Aura | REO drafts customer-support knowledge; people review; it ships in Aura's repo. Aura never queries REO live. |
| 8 | One project | REO works only on SPIL Aura and the repositories it depends on. Repo paths and company facts live in local config, not in code or git. |

Source: ARCHITECTURE.md section 2; STATUS.md section 2; AGENTS.md.

---

## 3. Architecture

### 3.1 Layers (from ARCHITECTURE.md section 3, as built)

```
INTERFACES   Tauri 2 desktop shell + React 19 web app (web/)
             CLI (aura-guard ...) · MCP server (stdio) · Claude Code plugin · VS Code extension
HARNESS      12 specialist agents + REO-created custom agents, tools and skills
             3-layer QA memory · automation triggers · checkpoints · quality gate verdicts
BRAIN        Official CLI subscriptions (Antigravity, Claude, OpenCode)
             + Anthropic API + 15 HTTPS OpenAI-compatible providers
             (CLI brains are text-only: no tools, empty temp folder). Always behind masking.
KNOWLEDGE    Repo Knowledge Library · FTS5 word search · history · co-change · stale notes
             code graph (graphify, local AST) · blast radius
CONNECTORS   Composio · External MCP Hub · n8n · MS Teams · Google NotebookLM · Open Notebook
             AnythingLLM · Dify · RAGFlow · Obsidian REST · Outline · Repomix · custom webhooks
MEMORY       Obsidian vault (truth, git-versioned) · 3-layer QA memory · SQLite index (disposable)
INGEST       Aura and ERP-MCP git history and docs (read-only) · Claude Code sessions ·
             Azure DevOps and GitHub PR threads (read-only GET) · AI activity log
```

### 3.2 Key runtime pieces

| Piece | Location | What it does |
|---|---|---|
| Engine | `engine/src/` | TypeScript run directly by Node 24+ (`--experimental-strip-types`, no build step). About 23,600 lines across the modules below. |
| Web app | `web/` | React 19, Vite, Tailwind CSS v4, shadcn/ui, Three.js (animated REO bot), motion. Strict CSP. Built to `web/dist`. |
| Desktop shell | `src-tauri/` | Tauri 2 (Rust + WebView2). Starts the Node engine as a managed child process (`node bin/aura-guard.mjs ui --no-open`). |
| Vault | `vault/` | Obsidian vault. Source of truth. Note folders: rules, adr, patterns, domain, diary, choices, incidents, journeys, support (inbox, templates). |
| Roles | `roles/` | YAML/JSON role configs: scribe, reviewer, refactor, qa-planner, qa-agent, capture-summarizer, daily, models, pricing, review-rules. |
| Evals | `evals/` | Masking test-case generator (`evals/masking/generate.mjs`). See finding F4 about the quiz file. |
| QA specs | `qa/` | Playwright helpers, `forbidden-actions.json`, generated specs. |
| Plugin | `plugin/aura-guard/` | Claude Code plugin with skills (`ask-guard`, `ai-log`, QA skills) and a commit hook. |
| Extension | `extension/` | VS Code companion (opt-in activity capture). |
| Data | `data/` (git-ignored) | `guard.db` (SQLite index), `learning.json`, `chats/`, `defects/`, `checkpoints.json`, `usage.jsonl`, `settings.json`, `qa/`, `rsi/` (when present). Never committed. |

### 3.3 Engine modules (from `engine/src/`, file counts at snapshot)

| Module | Files | Purpose |
|---|---|---|
| `qa/` | 47 | QA runs: planner, journeys, runner, Full QA layers, safety checks, visual and accessibility checks, DevSecOps suite, API and load, Cua client, selector healing, reports. |
| `prs/` | 18 | Pull-request reading (Azure DevOps and GitHub, read-only GET), PR mining, PR screens. |
| `brain/` | 11 | Multi-provider model layer: CLI backends, HTTP providers, key handling. |
| `chat/` | 21 | Chat sessions, prompt budget, agent loop, attachments, feedback, rules for answers. |
| `review/` | 11 | Code review: fixed checks, model review, whole-branch review, CodeRabbit and provider integration. |
| `quality/` | 11 | Quality findings, gate verdicts, coverage, supply-chain checks, adapters, store. |
| `server/` | 13 | Local HTTP/NDJSON API with cookie token, Host and Origin checks, CSP. Includes RSI routes. |
| `agents/` | 5 | Agent registry, runner (parallel swarm, learning hooks), REO-created custom agents. |
| `rsi/` | 6 | Controlled self-improvement: outcomes, benchmark, experiments, proposals, drift. |
| `learning/` | 1 | Self-learning store: routing weights, tool stats, lessons, feedback. |
| `memory/` | 1 | 3-layer QA memory (`qa-memory.ts`). |
| `mask/` | 3 | Secret detection, masking, egress audit. |
| `safety/` | 2 | Confirmation rules and restore points. |
| `index/` | 7 | SQLite index, FTS5 search, history, co-change, stale notes. |
| `library/` | 1 | Repo Knowledge Library (read-only branch scanning, grounded Q&A). |
| `plugins/` | 6 | Composio, External MCP Hub, NotebookLM, community knowledge hub, n8n, Teams. |
| `mcp/` | 1 | MCP server (stdio). |
| `cli/` | 11 | `aura-guard` command implementation. |
| `quiz/` | 3 | Knowledge quiz: question format, runner, scoring. |
| `rules/` | 5 | Rule proposals and management (co-change mining, approval, export). |
| `vault/` | 6 | Note format, loading, checking, creating notes. |
| `ingest/` | 3 | Reading git commits and docs. |
| `capture/` | 3 | Reads the developer capture spool; drafts ai-log entries. |
| `defects/` | 1 | Defect store (SHA-256 deduplicated). |
| `reports/` | 2 | PDF and report generation. |
| `automation/` | 2 | Automation harness, triggers. |
| `schedule/`, `sessions/`, `steps/`, `tools/`, `usage/`, `health/`, `repos/`, `roles/`, `support/`, `logcheck/`, `followups/`, `guard/`, `graph/`, `qe/`, `util/`, `install/`, `live-pages/` | 1 to 9 each | Supporting modules (scheduling, session mining, step tracking, tool registry, usage limits, health checks, safe git runner, role loading, support drafts, AI-log checks, follow-ups, resource guard, code graph, QE, utilities, installer, live pages). |

### 3.4 Data flow (how a question is answered)

1. The user asks in the web app, CLI, or MCP client.
2. The server checks the cookie token, Host and Origin, then passes the prompt to the orchestrator.
3. The orchestrator routes the prompt to agents. Routing uses keyword weights that are learned from thumbs-up and thumbs-down feedback (`learning/self-learning.ts`, `getLearnedRouting`).
4. Memory and lessons are recalled (`agents/runner.ts` lines around 500 to 501: `recallMemory` returns up to 5 entries, `recallLessons` returns up to 3).
5. The prompt is masked (`mask/mask.ts`). A detected secret stops the call and writes a hash-only audit line.
6. The model answers as text. In agent mode the model may *ask* for one read-only tool in a strict JSON format. REO validates the request, runs the tool itself, masks and caps the result, marks it untrusted, and asks again (maximum 8 steps, 15 after a plan of 3 or more steps, 5 role passes).
7. Sources are cited. Proposed notes are labelled unapproved. If nothing is known, the answer says so.

Source: AGENTS.md ("Models get no direct tools"), ARCHITECTURE.md section 7.2, `engine/src/chat/agent-loop.ts`.

---

## 4. Memory model

### 4.1 Vault is the truth

Every curated item is a Markdown note in `vault/` with frontmatter. The indexer rejects notes that do not match the format. SQLite is only an index: deleting it and rebuilding (`npm run guard -- index`, about 5 seconds for the Aura repo) loses nothing.

Note frontmatter fields: `id`, `type` (adr | rule | pattern | incident | domain | diary | choice | journey), `status` (proposed | shadow | active | stale | deprecated), `audience` (internal_dev | qa_internal | customer_support), `source` (owner-answer | commit | pr-comment | session | evidence), `code_anchors` (repo, path, optional symbol and verified commit), `created`, `reviewed`.

### 4.2 Stale notes

On each new commit the indexer compares changed files and symbols with each note's `code_anchors`. A changed anchor marks the note `stale`, and it goes to the owner's inbox. A stale note is never used as an active rule.

### 4.3 Audiences

| Audience | Who may see it |
|---|---|
| internal_dev | Developer roles: code, history, decisions |
| qa_internal | QA planner |
| customer_support | Checked, product-level knowledge only. No code, no internal bugs, no history. |

Each MCP consumer gets its own scope and token. The `support` scope exposes only `search_knowledge` and `get_doc`, filtered to notes tagged `customer_support`.

### 4.4 Three-layer QA memory (`engine/src/memory/qa-memory.ts`)

- Layers: `project`, `execution`, `procedural`.
- Confidence: `verified` or `hypothesis`. New entries default to `hypothesis` unless `verified` is given.
- Stored in `<dataDir>/qa-memory.json`, capped at 500 entries (`MAX_MEMORY_ENTRIES`).
- `recallMemory` ranks by token overlap and gives verified entries a boost over hypotheses.
- The file header states: "Hypotheses are stored separately from verified facts and never auto-promoted." (See finding F1: the learning module does promote lessons into this store as `verified`.)

### 4.5 Choice records

The most useful learning signal is what the owner rejected. A choice record holds `context`, `rejected`, `chosen`, `why`, `source` (session, commit, PR comment), and `status` (approved). Early on, the three most relevant approved records are given to a role as examples. Later, 300 to 500 approved records become the training set for a small local model (ARCHITECTURE.md section 4.5). Current state: about 11 proposed examples exist, none approved for training (STATUS.md section 2).

---

## 5. Search

One SQLite file (WAL mode) with four indexes. Results merge by reciprocal rank fusion.

| Index | Built with | Status | Answers |
|---|---|---|---|
| Words | FTS5 (`node:sqlite`) | Built and working | exact names, error text, config keys |
| Meaning | sqlite-vec + small embedding model | **Not built** (deferred: no local model runtime, memory tight) | "how do we handle the reader failing?" |
| Code graph | Tree-sitter + graphify (local, Python venv) | Built (opt-in refresh) | "what depends on this function?" |
| Co-change | git history | Built | files that change together, across repos |

Measured: retrieval recall@5 on 50 draft quiz questions was 90.5% against a 90% gate (STATUS.md). Those questions were drafted by an AI from the same notes, so the result is flattering until the owner reviews them.

---

## 6. Pattern learning and rules

Lifecycle: `observed → proposed → shadow → active → (stale | deprecated)`.

- The pattern miner (`engine/src/rules/mine.ts`, `propose.ts`) proposes rules, for example "when `desk.json` changes, `copy.ts` and the desk test change too".
- The owner approves or dismisses in the control screen or with `rules approve|dismiss`.
- Fixed-shape rules (co-change, forbidden imports, missing fields, naming) are intended to become Tier 0 checks.
- Judgment rules (architecture, boundaries, wording) stay as notes the model reads.
- Current state: 2 co-change rules proposed (4 commits of evidence each, described as weak). `rules export` writes them, but the reviewer does not read them yet (STATUS.md section 7).

---

## 7. Model routing, masking and resource guard

### 7.1 Tiers

| Tier | What | Used for | Status |
|---|---|---|---|
| 0 | Fixed checks (Tree-sitter queries, JSON schema, diff rules, the masking gate) | anything with a provable answer | Partly built |
| 1 | Small local model (1 to 4B) via llama.cpp or Ollama, loaded on demand | sorting, triage, offline answers | **Not installed** |
| 2 | Paid model via CLI subscription or API | review, explanation, test plans | Built |

Tier 2 choice is still listed as OPEN in ARCHITECTURE.md section 14 (own client vs Aura's provider layer). ADR-001 decided: Guard's own small client behind masking.

### 7.2 Masking (`engine/src/mask/`)

1. Detect secrets: patterns, high-randomness strings, connection strings, tokens. Detected secrets **block** the call; nothing is sent.
2. Replace sensitive names (customers, servers, internal addresses, schema names) with stable placeholders such as `CUSTOMER_01`.
3. Write a local audit line: hash and counts only. Never the payload.
4. Later: restore real names in answers locally.

Hard gate: masking must catch 100% of planted secrets in the test set (238 synthetic cases at snapshot). Measured on 1,156 real Aura files: false blocks fell from 13% to 1.9%. Known trade-off: obviously fake-looking keys are let through.

### 7.3 Resource guard (`engine/src/guard/`)

Before indexing or starting a local model, check for `cargo`, `rustc`, `msbuild`, and `node` builds and memory pressure. If busy, wait. Unload a local model after a few idle minutes. Re-index only what changed (content hash).

---

## 8. Roles and agents

### 8.1 Roles (ARCHITECTURE.md section 8)

| Role | Trigger | Tools | Limits | Output |
|---|---|---|---|---|
| Scribe | end of day, after merge | git diff, session reader, vault draft | never writes active notes; at most 3 questions a day | diary draft, proposed notes, stale alerts |
| Code Reviewer | PR, or `aura-guard review` | diff, code graph, rules, Tier 0 checks | read-only; at most 5 comments per PR; no style nitpicks | blocker / risk / suggestion with a suggested patch |
| QA Planner | PR ready for test, release | code graph, evidence history, read-only QA data | no ERP writes | ranked test plan, edge cases, test stubs |
| Support writer | on request | `customer_support` notes | no code or history | support docs drafted for Aura's repo, reviewed by people |

### 8.2 Specialist agents (UI and README)

12 built-in specialists: `@qa` (UI and desktop crawl), `@qe` (trajectory and blast radius), `@review` (static and semantic diff), `@security` (OWASP and local probes), `@api` (OpenAPI and contract tests), `@a11y`, `@perf`, `@release`, `@architect`, `@triage`, `@knowledge` (vault Q&A and Scribe), `@report` (dedup, PDF, Teams). "Sub-agents" are role passes of the same selected model, run one after another, not separate programs.

### 8.3 Tools and skills

- 82 permission-tiered tools in the registry (README). All tools are read-only or advisory except the owner-requested Full QA run, which REO code starts from an explicit request, never a model.
- 60+ `SKILL.md` playbooks.
- Allow-listed read-only agent tools (`engine/src/chat/agent-loop.ts`): search notes, read a note, list/read/find files (secret files refused, values redacted), git log/branches/diff (hardened runner), web search and fetch (only when Web search is on), defects, QA runs, health, pull request list.
- Explicitly absent: any write, shell, git-write, PR-comment, ERP, desktop-click or notification tool for a model. Adding one needs the owner's separate decision and an ADR.

---

## 9. Learning, self-improvement and the human loop

This section describes what exists today. Findings marked F-numbers are verified in code and are listed in section 12.

### 9.1 Signals the system collects

| Signal | Where | What it changes |
|---|---|---|
| Thumbs up / down on a mission | `engine/src/learning/self-learning.ts` `recordFeedback` | Routing weights per keyword and agent (up +0.5, down -0.75, cap 3.0, decay 0.98 per update). Up can also promote linked lessons (F1). |
| Chat message with action `note` | `engine/src/agents/runner.ts` line about 570, `recordUserCorrection` | A lesson if the text has a cue word (never, always, must, should not, instead, from now on, remember, and similar). |
| Useful / False alarm buttons on each review finding | `web/src/views/CodeReviewView.tsx`, `engine/src/rsi/outcomes.ts` | Outcomes: accepted, rejected, false_positive, missed_bug, reverted. Precision and false-positive rates per version. |
| Owner approve / reject of an RSI proposal | `engine/src/rsi/proposals.ts` | Promotes or rejects one L1 or L2 change. |
| Rule approve / dismiss | `engine/src/rules/manage.ts` | Co-change and pattern rules. |
| Quiz results | `engine/src/quiz/` | Retrieval recall on approved questions. |
| Session mining and PR mining | `engine/src/prs/`, session readers | Candidate choice records and notes, all proposed. |
| Human review comments on PRs | Azure DevOps and GitHub | Currently **zero** on Aura PRs (STATUS.md): nothing to learn from. |

### 9.2 Controlled self-improvement (RSI R1 to R5, `engine/src/rsi/`)

Scope is strictly limited to:
- **L1 Knowledge**: rules, notes, false-positive patterns.
- **L2 Behaviour**: prompts, skills, routing.

Immutable boundaries (hard-blocked, `NEVER_MUTATE_PREFIXES`): `mask/`, `safety/`, `keystore.ts`, `safe-git.ts`, `engine/src/rsi/`, `data/rsi/benchmark-holdout.json`.

| Step | Module | What it does |
|---|---|---|
| R1 Outcomes | `outcomes.ts` | Records outcomes tied to a version; computes precision and FP rate; clusters repeated failures. |
| R2 Benchmark | `benchmark.ts` | Labelled `dev` cases and a sealed `holdout` split whose raw snippets are never shown to a proposer. Deterministic scoring. |
| R3 Versions and experiments | `experiments.ts` | SHA-256 content-hashed versions; two-stage dev then holdout evaluation; fixed promotion rules (no AI judge alone). |
| R4 Proposals | `proposals.ts` | Clusters failures; proposes one focused change with a line diff; writes approved artifacts only under `<dataDir>/rsi/active/`; remembers rejected ideas. |
| R5 Drift and rollback | `drift.ts` | Flags a post-promotion FP-rate rise of +10 points over at least 5 outcomes; one-click rollback to the parent version. |

Human gate: every promotion and every rollback requires the owner's decision (`decision: "approved" | "rejected"` in `proposals.ts`). Tests cover the immutable path guards, the full R1 to R5 loop including the sealed holdout and drift rollback, and authenticated `/api/rsi/*` routes (`engine/test/rsi.test.ts`, 3 tests according to AI_HANDOFF.md).

### 9.3 The planned path from human QA work to a knowledge base

This is the staged plan the repository already records. Each stage keeps people as the approvers.

| Stage | What is captured | Who approves | Exit condition |
|---|---|---|---|
| 1. Capture | Owner choices (rejected vs chosen), finding outcomes (useful, false alarm), QA run results, chat corrections, proposals and rule decisions | Nobody yet; recorded as candidates | Signals stored with source and time |
| 2. Verify | Candidates become choice records, notes and rules | Owner approves each one | Each item has status approved or dismissed |
| 3. Benchmark | Approved cases become `dev` and sealed `holdout` sets | Owner labels | Holdout never shown to any proposer |
| 4. Retrieve | Approved notes and rules feed prompts and search (memory first, no training) | Owner | Quiz recall and search recall gates met |
| 5. Train (later) | 300 to 500 approved examples train a small local model | Owner signs off each release | Holdout beats the paid-model baseline on measured precision and recall |

Gates (ARCHITECTURE.md section 11): knowledge quiz 90% correct with valid citations; past-PR replay precision at least 80% and recall on serious bugs at least 70%; search recall at least 85% with no stale rules used; masking 100%; at least 75% of proposals accepted by the owner. Gates use measured results, not model confidence.

Design reason (THINKING.md): training on unchecked data teaches noise and goes stale with every commit. A paid model plus good approved knowledge works from day one.

---

## 10. Interfaces

| Interface | Status | Notes |
|---|---|---|
| Desktop app (Tauri 2, WebView2) | Built | Windows installer built by `npm run desktop:bundle` (unsigned). |
| Web app (React) | Built | Served by the local engine, `npm run ui`. |
| CLI `aura-guard` / `npm run guard -- <cmd>` | Built | Commands: index, ask, check, stale, history, cochange, status, graph, diary, mine, brain, ui, review, refactor, replay, qa, prs, quiz, rules, logcheck, support, daily. |
| MCP server (stdio) | Built | 49 tools on dev and qa scopes; 2 on support scope. Examples: `search_knowledge`, `get_doc`, `get_blast_radius`, `trace_history`, `co_changed`, `list_rules`, `stale_notes`, `repo_library_scan`, `qa_*`, `sec_*`, `qe_*`, `n8n_*`, `composio_*`. |
| Claude Code plugin | Built | Marketplace `spil-aura-tools`, plugin `aura-guard`; skills `ask-guard`, `ai-log`; commit hook appends ai-log entries when `ai-log/README.md` exists. |
| VS Code extension | Built, not run in a live VS Code window (STATUS.md) | Opt-in capture of masked activity. |
| ACP (Agent Client Protocol) | Planned | For editors such as Zed. |
| Azure DevOps PR hook | Planned | After the reviewer passes gates. |

---

## 11. What is automated and what is not

| Task | Automated today | Human still needed |
|---|---|---|
| Index vault and repos | Yes (about 5 s; graph about 1 minute, opt-in) | No |
| Stale-note detection | Yes, on each commit | Owner checks the inbox |
| Secret masking before any model call | Yes, always | No (test gate must pass) |
| Answer questions with citations | Yes | Owner judges quality |
| Mine candidate choice records and notes from sessions | Yes (keyword based; recall unmeasured) | Owner approves |
| Propose rules | Yes | Owner approves or dismisses |
| Routing weights from thumbs | Yes | No |
| Lesson promotion to verified memory | Yes (see F1) | Should require owner (not today) |
| Full QA run against a named app | Yes, when the owner asks | Owner starts it, uses dev or test data, reads the risky-click list |
| Code review of a diff | Yes, shadow mode | Owner grades findings |
| PR comment or merge | **No, by design** | Engineers |
| ERP write | **No, by design** | Not applicable |
| Support docs shipped to customers | Drafted only | Owner review, then Aura release |
| Model fine-tuning | **Not built** | Owner gates |

---

## 12. Findings (verified in code or measured, with sources)

Each finding states what was checked. Items marked "reported" come from repository documents and were not re-measured in this session.

| ID | Finding | Evidence | Risk | Suggested action |
|---|---|---|---|---|
| F1 | Learned lessons become `verified` memory and enter prompts **without owner approval**. A lesson is promoted after two matching confirmations of the same normalised text, or after one thumbs-up on a mission that used it. | `engine/src/learning/self-learning.ts` lines about 250 to 262 (thumbs-up promotion), about 309 to 319 (two-confirmation promotion), both call `addMemory` with `confidence: "verified"`. `engine/src/agents/runner.ts` lines about 500 to 501 inject `recallLessons` and `recallMemory` into prompts. `engine/src/memory/qa-memory.ts` header says hypotheses are "never auto-promoted". | Contradicts principles 2 and the qa-memory header. A repeated or thumbed-up wrong lesson can steer future answers. | Store lessons as `proposed`; promote only on owner approval; keep `verified` for approved items only. |
| F2 | Test status is not settled. STATUS.md reports 341 engine tests in 37 files and all passing. AI_HANDOFF.md reports 342 of 342 passing (2026-11-30). In one `npm test` run this session, at least two tests failed: one in `engine/test/quality-hardening.test.ts` (test 10, the Semgrep adapter note when a network opt-in is set) and one in `engine/test/chat-route.test.ts`, which asserts on web source text. The full count of that run was not captured because the run was interrupted. | `STATUS.md` section 3; `AI_HANDOFF.md` 2026-11-30 entries; observed output of `npm test` (interrupted). | Reports conflict. The docs say "all passing" when at least two tests failed in an observed run. | Run `npm test` with output saved and update STATUS.md and AI_HANDOFF.md with the real counts. Note whether external scanners are on PATH, since handoff notes say tests were run with them off. |
| F3 | The quiz question file the code expects is missing from the repository. | `engine/src/quiz/questions.ts` expects `evals/quiz/questions.json`; `evals/` contains only `masking/`. `data/` has no quiz file at snapshot. STATUS.md reports 50 draft questions. | Quiz results cannot be reproduced from git. | Add the file (or a generator) under `evals/quiz/` with a clear draft or approved status. |
| F4 | The `qa-memory.json` file was not present in `data/` at snapshot, though the code and README describe it. | Listing of `data/` (no `qa-memory.json`). | Memory may be empty on a fresh machine; check before trusting recall results. | Confirm on the owner's machine; document the first-run path. |
| F5 | No measured defect-finding ability for the reviewer. Replay on 15 past fixes found 0 of 210 later-fixed lines. | STATUS.md section 5. | Reviewer must stay in shadow mode. | Labelled replay set of 50 to 100 cases; hand-grade findings. |
| F6 | Aura PRs have zero human review comments, so PR-based taste learning has no data. | STATUS.md section 5 and 6. | The "learn from humans" channel is currently empty. | Start leaving review comments on Aura PRs; add a Useful / False alarm habit in the review UI (present, see section 9.1). |
| F7 | Aura ai-log coverage was 0% of Aura commits at snapshot (log started that day). | STATUS.md section 5. | Log-based learning has no history yet. | Keep the log daily; use the logcheck command. |
| F8 | QA has never run live against Aura. The assumption that Playwright attaches to Aura's WebView is untested. | STATUS.md section 6, item 3. | Live QA results are unproven. | One read-only journey against a dev instance with a debugging port. |
| F9 | Chat's one-time token is visible on the Edge command line to other local programs. | STATUS.md section 6, item 8. | Local exposure. | Pass the token by a safer channel or shorten its life. |
| F10 | Nothing in the vault is `active` yet (12 seed notes, 11 inbox notes, journeys and the support draft all wait for the owner). | STATUS.md section 6, item 10. | No approved rules feed the reviewer. | Owner review session. |
| F11 | Masking let-through trade-off: fake-looking keys pass. | STATUS.md section 6, item 6. | Low; documented trade-off. | Keep a test set of fake keys; review quarterly. |
| F12 | Session mining is keyword based; recall unmeasured; mid-score candidates are mostly noise. | STATUS.md section 6, item 5. | Noise in the inbox. | Measure recall on a labelled sample. |

Positive findings (verified):
- Lesson promotion and prompt injection path exists exactly as described (F1).
- RSI human gate and immutable path list exist as described (`rsi/proposals.ts`, `NEVER_MUTATE_PREFIXES`).
- Models get no write tools; agent loop is read-only (`chat/agent-loop.ts`, AGENTS.md).
- Masking gate and test set exist (`evals/masking/generate.mjs`, STATUS.md section 5).

---

## 13. Plans

### 13.1 Near term (fix before wider use)

1. Make lesson promotion require owner approval (fixes F1). Owner decides the rule for `note` messages.
2. Save a full test run and update the test counts in STATUS.md and AI_HANDOFF.md (fixes F2).
3. Restore or regenerate the quiz file in `evals/quiz/` (fixes F3).
4. Owner review of the 50 quiz questions and the 12 seed notes and 11 inbox notes (F10).
5. One live read-only QA run against a dev Aura instance (F8).

### 13.2 Medium term (Phase 3, weeks 5 to 6 in IMPLEMENTATION_PLAN.md)

1. Reviewer runs silently on every PR; results stored, not posted.
2. Build a labelled replay set of 50 to 100 cases from past fixes; design defect checks from real bug classes (ignored errors, state guessed from fields, tool-list edge cases).
3. Owner grades at least 20 shadow reviews with Useful / False alarm.
4. Wire approved co-change rules into the reviewer's fixed checks.

### 13.3 Longer term (Phase 4, months 2 to 3, and later)

1. Meaning search: a small embedding model and sqlite-vec, once memory allows.
2. Small local model (Tier 1) for triage and offline answers.
3. Fine-tune only after 300 to 500 approved examples exist and the holdout gate is met.
4. ACP interface; Azure DevOps PR hook once gates pass.
5. Support drafts shipped inside Aura after review.

### 13.4 Improvements recommended by this review

| # | Improvement | Why |
|---|---|---|
| I1 | Add an explicit `proposed` state for lessons and a review queue in the control screen | Closes F1; matches principle 2 |
| I2 | Store every human decision (accept, reject, edit, false alarm) as a typed outcome with source and date | Makes the human loop measurable |
| I3 | Keep a versioned, labelled benchmark in git (dev set), keep the holdout sealed | Lets the reviewer be measured before it is trusted |
| I4 | Replace mixed "all passing" claims with the saved output of each run | Fixes F2 and makes audits reproducible |
| I5 | Add a short owner routine (for example 5 minutes a day) to grade proposals | Owner signal is the main training input |
| I6 | Track cost per gate: tokens, time and model calls per approved item | Keeps the paid-model budget visible |
| I7 | Add a CI gate that fails when the masking test is not 100% | Already a hard rule; make it automatic |

---

## 14. Plan for training a knowledge base from human QA work, with humans only in the loop

Goal: the owner and QA people should only approve, correct and grade. They should not repeat manual checks the system can do.

### 14.1 What "human in the loop" means here

- Humans decide what is true, what becomes a rule, what becomes active, and what ships.
- The system collects, checks, drafts, measures and reminds.
- Every promotion to active knowledge or to a changed prompt has one named human approval and a stored reason.
- Humans are not asked to re-check things a fixed check can prove.

### 14.2 Data the human work produces

| Human action | Stored as | Used for |
|---|---|---|
| Accepts or rejects a finding | Outcome (accepted, rejected) | Reviewer precision |
| Marks a finding as false alarm or missed bug | Outcome (false_positive, missed_bug) | Precision, recall and rule fixes |
| Approves or dismisses a proposed rule or note | Status change with reason | Active knowledge |
| Picks the chosen option over a rejected one | Choice record | Few-shot examples now; training later |
| Writes a chat correction ("never do X") | Candidate lesson (after fix F1: proposed only) | Procedural memory after approval |
| Grades a QA run or a quiz answer | Grade with citation check | Quiz recall and QA gates |
| Labels a past bug fix | Benchmark case (dev or holdout) | Measuring the reviewer |

### 14.3 The loop

```
 human action → typed record (source, date, reason)
      → system check (dedupe, masking, citation check, stale check)
      → proposal in the owner's queue
      → owner approves, edits or rejects (one decision, stored)
      → approved items feed: retrieval now; prompts (L1/L2 via RSI gate); benchmark
      → measured on dev and sealed holdout
      → after 300 to 500 approved examples: consider a small local model
      → each model release needs owner sign-off and holdout results
```

### 14.4 Rules for this loop

1. No record becomes active without an owner decision.
2. Holdout data is never shown to a proposer or a model.
3. Masking runs on every record before storage that leaves the machine.
4. Each approval records who decided, when and why.
5. Rejected ideas are remembered so the system does not propose them again (already in `rsi/proposals.ts`).
6. The system reminds the owner; it never approves on the owner's behalf.

### 14.5 Success measures

- Owner decisions per day, and the share accepted (target at least 75%, from the gates).
- Reviewer precision at least 80% and recall on serious bugs at least 70%, on the replay set, before any PR comment is allowed.
- Quiz recall at least 90% with valid citations.
- Masking 100%.
- Zero active notes or rules without an approval record.

---

## 15. Constraints any change must respect

- REO only reads other repositories. It never writes to them, to PRs, or to any ERP.
- No secrets in the vault, index, logs, or any outgoing call.
- The shared QA database server may only use its designated test database (Cobalt). Never the other databases.
- The PC is Windows 11 with limited memory; paths contain spaces; use `execFile` with argument lists, never shell strings.
- Notes become rules only with the owner's approval.
- Nothing ships to fabricators from REO directly.
- Heavy builds (Rust, Tauri) come first; REO yields.
- Checks: `npx tsc -p engine --noEmit`, `npm test`, `cargo check --manifest-path src-tauri/Cargo.toml` (with `CARGO_BUILD_JOBS=1`), `git diff --check`. The masking test must catch 100% of planted secrets and must not be relaxed.

---

## 16. Glossary

| Term | Meaning |
|---|---|
| Aura | The SPIL fabrication product that REO learns |
| REO | SPIL REO, this assistant (older name Guard) |
| Vault | Obsidian Markdown folder, the source of truth |
| Choice record | A stored decision: what was rejected, what was chosen, and why |
| Lesson | A short user correction, candidate for procedural memory |
| Proposed / shadow / active / stale / deprecated | Note and rule states |
| Tier 0 / 1 / 2 | Fixed checks / small local model / paid model |
| RSI | Controlled self-improvement, limited to L1 knowledge and L2 behaviour |
| Holdout | Sealed benchmark split never shown to a proposer |
| Shadow mode | A feature runs and stores results but posts nothing |
| Full QA | An owner-requested run that presses real controls in a named app; saves, sends and deletes can happen in that environment |
| Masking | Local removal or blocking of secrets and sensitive names before any outgoing call |

---

## 17. Sources in the repository

- ARCHITECTURE.md (system layers, memory, search, routing, roles, interfaces, gates)
- STATUS.md (snapshot 2026-11-28: progress, measured results, known problems, next steps)
- README.md (features, tech stack, quick start, plugin)
- AGENTS.md (rules for code, models, safety, checks)
- AI_HANDOFF.md (session log; standing instruction to keep it current)
- IMPLEMENTATION_PLAN.md (phases and done-when criteria)
- THINKING.md (design rationale, rejected ideas)
- docs/adr/001-foundations.md (TypeScript on Node, node:sqlite, paid-model choice)
- docs/adr/002-full-qa-real-clicks.md (Full QA behaviour and consequences)
- engine source files named in sections 4 to 9 and 12

## 18. Verification notes for this document

- Source checks were done by reading code and grepping for: lesson promotion (`self-learning.ts`), prompt injection (`runner.ts`), user correction trigger (`runner.ts`), RSI gate (`rsi/proposals.ts`), quiz path (`quiz/questions.ts`), data folder listing.
- One `npm test` run was started and interrupted before it finished. Its failing test names are recorded in F2; no full count is claimed.
- Numbers quoted from STATUS.md and ARCHITECTURE.md are as written at 2026-11-28 unless marked otherwise.
- The live app was not run. Visual claims come from the README screenshots, not from a live session.
