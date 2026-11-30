<div align="center">

<img src="web/public/logo.png" alt="SPIL REO Logo" width="88" height="88" />

# SPIL REO

**REVIEW · EVALUATE · OPTIMIZE**

*A Multi-Agent Quality Engineering & Software Assurance Platform — Powered by SPIL Labs*

[![Tauri 2](https://img.shields.io/badge/Tauri%202-Desktop%20Shell-24C8D8?style=for-the-badge&logo=tauri&logoColor=white)](src-tauri/)
[![React 19](https://img.shields.io/badge/React%2019-Tailwind%20v4-61DAFB?style=for-the-badge&logo=react&logoColor=black)](web/)
[![Node.js 24+](https://img.shields.io/badge/Node.js%2024%2B-TypeScript-339933?style=for-the-badge&logo=node.js&logoColor=white)](engine/)
[![MCP Server](https://img.shields.io/badge/MCP-49%20Tools-8A2BE2?style=for-the-badge)](engine/src/mcp/)
[![Safety](https://img.shields.io/badge/Mode-Read--Only%20%26%20Advisory-10B981?style=for-the-badge)](#-safety--masking-guardrails)

<p>
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-core-capabilities">Capabilities</a> •
  <a href="#-tech-stack">Tech Stack</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-claude-code-plugin">Claude Code Plugin</a> •
  <a href="#-documentation">Documentation</a>
</p>

</div>

---

**SPIL REO** is SPIL Labs' internal engineering intelligence and autonomous QA platform built for **SPIL Aura**. It learns how Aura works, how its architecture evolves across branches and commits, and how engineers review and test it — acting as an autonomous QA orchestrator, static & semantic code reviewer, QE analyzer, security auditor, and support knowledge drafter.

> **Read-Only & Advisory by Design:** SPIL REO is **not** part of the Aura product installed by fabricators. It reads repositories, runs local checks, and proposes findings, patches, and rules — **engineers decide and commit**. It never commits, merges, or writes to ERP endpoints.

---

## 📸 Screenshots

### AI Workspace & Interactive 3D Assistant
<p align="center">
  <img src="docs/screenshots/01-workspace-home.png" alt="SPIL REO Workspace Home" width="100%" />
</p>
<p align="center">
  <em>Main Workspace with interactive 3D REO bot, <code>@agent</code> &amp; <code>/command</code> routing, model selector, Notes-only / Web toggles, and Mission launcher.</em>
</p>

### Platform Tour

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/02-overview.png" alt="Overview Dashboard" />
      <br />
      <strong>Overview Dashboard</strong><br />
      <sub>Vault notes, skills, tracked defects, quick Ask REO prompt, and multi-agent mission shortcuts.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/03-repo-library.png" alt="Repo Knowledge Library" />
      <br />
      <strong>Repo Knowledge Library</strong><br />
      <sub>NotebookLM-style read-only per-branch studio with architecture briefings, symbol search, branch deltas, and Repomix exports.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/04-qa-lab.png" alt="QA Lab" />
      <br />
      <strong>QA Lab &amp; Target App MCP</strong><br />
      <sub>Connect running apps over MCP, run autonomous human-like UI explorations, Windows UIA crawls, A11y, DevSecOps, and API fuzzing.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/08-qa-harness.png" alt="QA Harness" />
      <br />
      <strong>Autonomous QA Harness</strong><br />
      <sub>3-layer QA memory (project, execution, procedural), triggers, checkpoints, OpenTelemetry Observatory, and Evaluation Lab.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/09-agents.png" alt="Specialist Agents, Tools & Skills" />
      <br />
      <strong>12 Specialist Agents · 82 Tools · 60 Skills</strong><br />
      <sub>Declarative specialist roster (<code>@qa</code>, <code>@qe</code>, <code>@review</code>, <code>@security</code>, etc.) plus REO-created custom agents and playbooks.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/05-defects.png" alt="Defect Tracker" />
      <br />
      <strong>Defect Tracker &amp; Reporting</strong><br />
      <sub>SHA-256 deduplicated defects, severity analytics, Table/Board/Digest views, PDF report export, and Microsoft Teams dispatch.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/10-plugins.png" alt="Plugins & Connectors Hub" />
      <br />
      <strong>Plugins &amp; Knowledge Hub</strong><br />
      <sub>Composio (100+ OAuth apps), External MCP Hub, n8n Automation, MS Teams, Azure DevOps, GitHub, and Knowledge Connectors.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/06-health.png" alt="System Health & QA Toolchain" />
      <br />
      <strong>System Health &amp; QA Toolchain</strong><br />
      <sub>One-click verification and setup for Node, Git, WebView2, Semgrep, OSV-Scanner, Nuclei, Schemathesis, k6, Hurl, and EdgeDriver.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>🎨 Appearance &amp; Theme Settings Preview</strong> (click to expand)</summary>
<br />
<p align="center">
  <img src="docs/screenshots/07-settings.png" alt="Settings & Themes" width="90%" />
</p>
<p align="center">
  <em>System / Light / Dark color schemes, 9 built-in color palettes + custom theme builder, provider key management, and index controls.</em>
</p>
</details>

---

## 🏗 Architecture

SPIL REO runs a local-first, privacy-enforcing architecture pairing a **Tauri 2 + React 19** desktop interface with a **Node.js TypeScript** engine, **SQLite FTS5** index, and a git-versioned **Obsidian Vault** as the source of truth.

```mermaid
flowchart TD
    UI["SPIL REO Desktop App (Tauri 2 + WebView2 + React 19)"]
    API["Local Engine Server (127.0.0.1 · Token Cookie · CSP · Origin Guard)"]
    ORCH["REO Orchestrator (Intent Router & Multi-Agent Planner)"]

    subgraph AGENTS["12 Specialist Sub-Agents + Custom Agents"]
        QA["@qa · UI & Desktop Crawl"]
        QE["@qe · Trajectory & Blast Radius"]
        REV["@review · Static + Semantic Diff"]
        SEC["@security · OWASP & Local Probes"]
        APIAG["@api · OpenAPI & Contract Tests"]
        KNOW["@knowledge · Vault Q&A & Scribe"]
        REP["@report · Dedup, PDF & Teams"]
    end

    subgraph SAFETY["Shared Registry & Safety Layer"]
        TOOLS["Tool Registry (82 Permission-Tiered Tools)"]
        SKILLS["Skill Library (60+ SKILL.md Playbooks)"]
        MASK["100% Secret Masking Proxy & Policy Guard"]
    end

    subgraph DATA["Memory, Drivers & External Connectors"]
        MEM["Obsidian Vault + SQLite FTS5 + 3-Layer QA Memory + AST Graph"]
        DRV["Windows UIA · Playwright CDP · Target App MCP · CUA Driver"]
        PLG["Composio · External MCP Hub · n8n · Teams · NotebookLM"]
    end

    UI --> API --> ORCH
    ORCH --> AGENTS
    AGENTS --> TOOLS & SKILLS
    TOOLS --> MASK
    MASK --> MEM & DRV & PLG
```

---

## ✨ Core Capabilities

### 🤖 Multi-Agent Orchestrator & Specialist Roster
- **12 Built-in Specialists** including `@qa`, `@qe`, `@review`, `@security`, `@api`, `@a11y`, `@perf`, `@release`, `@architect`, `@triage`, `@knowledge`, and `@report`.
- **82 Permission-Tiered Tools** & **60+ `SKILL.md` Playbooks** — invoke playbooks directly in chat or let the orchestrator compose multi-agent missions.
- **Create with REO** — author custom sub-agents, composite tools, and skills tailored to your workflow.

### 📚 Repo Knowledge Library (Read-Only Codebase Studio)
- **Zero-Touch Branch Scanning:** Inspects any repository branch without altering your working tree.
- **Grounded Studio:** Generates Architecture & Docs Briefings, indexes files, symbols, routes, and commits, computes **branch-switch deltas**, and supports grounded Q&A.
- **Portable Exports:** Export secret-masked **Repomix** bundles and **Google NotebookLM** packs in one click.

### 🧪 QA Lab & Autonomous QA Harness
- **Live App Automation:** Connect running apps over **Target App MCP** (`ui_snapshot`, `ui_click`, `ui_type`, etc.), **Windows UIA** (`win-uia-crawler.ps1`), **Playwright CDP**, or `cua-driver`.
- **Full-Spectrum Checks:** UI & visual regression, WCAG / axe-core accessibility, SAST (Semgrep), dependency CVEs (OSV-Scanner), local security probes (Nuclei), and API fuzzing/load (Schemathesis, Hurl, k6).
- **3-Layer QA Memory & Harness:** Persistent `project`, `execution`, and `procedural` memory, automation triggers, execution checkpoints, OpenTelemetry trace observatory, and `PASS` / `NEEDS_REVIEW` / `BLOCK_RELEASE` quality gates.

### 🔐 Safety & Masking Guardrails
- **100% Secret Masking Proxy:** Every outgoing model call (CLI subscription or HTTPS API) passes through local secret detection and masking; detected secrets halt the call and log a hash-only audit record.
- **Encrypted OS Key Store:** API keys for providers are stored via OS-level encryption, never in plain config files.
- **Multi-Provider Brain:** Supports official CLI subscriptions (Antigravity, Claude, OpenCode), Anthropic, and 15 HTTPS OpenAI-compatible providers.
- **Resource Guard:** Respects local hardware by pausing heavy background indexing during active Rust/app builds.

### 🔌 Plugins & Knowledge Hub
- **Integrations:** **Composio** (100+ OAuth toolkits), **External MCP Server Hub** (stdio/HTTP/SSE bridge), **n8n Automation**, **Microsoft Teams** adaptive cards, **Azure DevOps**, and **GitHub** (read-only PRs).
- **Knowledge Connectors:** Sync masked exports to **Google NotebookLM**, **Open Notebook**, **AnythingLLM**, **Dify**, **RAGFlow**, **Obsidian REST**, and **Outline**.

---

## 🔬 Research & Architecture Report

A complete report on how SPIL REO is designed, what is built, what is measured, what is still unproven, and how people stay in the loop while the system learns from their QA decisions.

**[📄 Read the full report →](docs/research/SPIL-REO-research-architecture.md)**

| | |
|---|---|
| 🧩 **Agents** | 12 built-in specialists, plus REO-created custom agents, tools and skills |
| 🛠 **Tools** | 82 permission-tiered tools · 49 MCP tools (dev/qa) · 2 MCP tools (support) |
| 🧠 **Memory** | Git-versioned Obsidian vault (truth) · 3-layer QA memory · disposable SQLite index |
| 🔐 **Safety** | Read-only and advisory · secrets block every model call · no ERP writes |
| 📊 **Measured** | Masking test set 100% (238 synthetic cases) · reviewer defect-finding not yet proven |
| 🚦 **Maturity** | About 75% built, much less proven |
| ⚠️ **Open findings** | F1: lessons can become prompt memory without approval · F2: test counts disagree |

**Jump to a section**

| Topic | Section |
|---|---|
| Architecture and data flow | [3. Architecture](docs/research/SPIL-REO-research-architecture.md#3-architecture) |
| Memory model | [4. Memory model](docs/research/SPIL-REO-research-architecture.md#4-memory-model) |
| Masking and model routing | [7. Model routing, masking and resource guard](docs/research/SPIL-REO-research-architecture.md#7-model-routing-masking-and-resource-guard) |
| Learning and the human loop | [9. Learning, self-improvement and the human loop](docs/research/SPIL-REO-research-architecture.md#9-learning-self-improvement-and-the-human-loop) |
| What is automated | [11. What is automated and what is not](docs/research/SPIL-REO-research-architecture.md#11-what-is-automated-and-what-is-not) |
| Findings and evidence | [12. Findings](docs/research/SPIL-REO-research-architecture.md#12-findings-verified-in-code-or-measured-with-sources) |
| Plans and improvements | [13. Plans](docs/research/SPIL-REO-research-architecture.md#13-plans) |
| Knowledge base from human QA work | [14. Training a knowledge base](docs/research/SPIL-REO-research-architecture.md#14-plan-for-training-a-knowledge-base-from-human-qa-work-with-humans-only-in-the-loop) |

---

## 🛠 Tech Stack

| Layer | Technology | Role |
|---|---|---|
| **Desktop Shell** | **Tauri 2** (`src-tauri/`, Rust + WebView2) | Native Windows app, tray/window lifecycle, managed Node sidecar |
| **Web Frontend** | **React 19 + Vite + Tailwind CSS v4 + shadcn/ui + Three.js + motion** | CSP-strict UI, 3D REO bot, Repo Library, QA Lab, Harness & Settings |
| **Core Engine** | **Node.js 24+ TypeScript** (`--experimental-strip-types`) | Multi-provider brain, branch scanner, HTTP/NDJSON API & MCP server |
| **Memory & Search** | **Obsidian Vault (`vault/`) + SQLite (`node:sqlite` FTS5)** | Git-versioned source of truth, disposable FTS5 index, AST blast radius |
| **UI & QA Drivers** | **Windows UIA · Playwright CDP · Target App MCP · CUA Driver** | Desktop & web inspection, visual diffs, accessibility & API checks |

---

## 🚀 Quick Start

### Prerequisites
- **Node.js 24+** (Node.js 26+ recommended for desktop bundling)
- **Git**
- For native Tauri desktop builds: **Rust (`cargo`)** and **Tauri CLI 2** (`cargo install tauri-cli` or `@tauri-apps/cli`)

### Install & Run

```bash
# 1. Install dependencies
npm install

# 2. Index the vault and configured repositories (~5 s)
npm run guard -- index

# 3. Launch the native Tauri 2 desktop app
npm run desktop

# Or run the web UI directly in Edge/Chrome app mode
npm run ui
```

### Build Native Windows Installer

```bash
# Build standard Tauri desktop executable
npm run desktop:build

# Build self-contained per-user NSIS installer (bundles Node, engine & web app)
# Output: src-tauri/target/release/bundle/nsis/ (unsigned)
npm run desktop:bundle
```

### Useful CLI Commands

```bash
npm run guard -- help           # List every CLI command
npm run guard -- status         # Show vault, repo, and index status
npm run guard -- ask "..."      # Ask a grounded question from CLI
npm run guard -- brain status   # Check configured LLM providers & CLI backends
npm run typecheck               # Typecheck engine source and tests
npm test                        # Run engine test suite
```

---

## 🧩 Claude Code Plugin & VS Code Capture

### Claude Code Plugin (`aura-guard`)
This repository is a Claude Code plugin marketplace (`spil-aura-tools`) providing the `aura-guard` plugin:
- **MCP Server:** `49` read-only/advisory tools on `dev`/`qa` scopes (`2` customer-safe tools on `support` scope), including `search_knowledge`, `get_doc`, `trace_history`, `co_changed`, `get_blast_radius`, `list_rules`, `stale_notes`, `repo_library_scan`, `repo_library_query`, `repo_branch_delta`, `notebooklm_sync`, `composio_*`, `mcp_hub_call_tool`, and `n8n_*`.
- **Skills:** `ask-guard` and `ai-log`.
- **Commit Hook:** Automatically appends entries to `ai-log/` after `git commit` in repositories with `ai-log/README.md`.

```bash
# Install in a project configured with the spil-aura-tools marketplace:
claude plugin install aura-guard@spil-aura-tools --scope project

# Configure your local Guard directory and restart Claude Code:
claude plugin configure aura-guard@spil-aura-tools

# Validate plugin manifest:
claude plugin validate . --strict
```

### VS Code Activity Capture (`extension/`)
An opt-in VS Code extension records masked developer activity locally and drafts reviewable `ai-log` entries. See [docs/vscode-extension.md](docs/vscode-extension.md) and [docs/capture-privacy.md](docs/capture-privacy.md) before rolling out to a team.

---

## 📖 Documentation

| Document | Description |
|---|---|
| [docs/research/SPIL-REO-research-architecture.md](docs/research/SPIL-REO-research-architecture.md) | **Research & architecture report**: design, plans, findings, human-in-the-loop learning plan |
| [docs/README.md](docs/README.md) | Central index of all repository docs, ADRs, and technical guides |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System layers, memory model, masking gate, multi-provider brain, QA Harness |
| [SPIL_REO_BLUEPRINT.md](SPIL_REO_BLUEPRINT.md) | Multi-agent REO orchestrator, defect store, and platform blueprint |
| [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) | Phased build roadmap and verification gates |
| [STATUS.md](STATUS.md) | Current implementation status and measured progress |
| [THINKING.md](THINKING.md) | Design rationale, trade-offs, and ideas kept or dropped |
| [AI_HANDOFF.md](AI_HANDOFF.md) | Chronological session handoff log and open items |
| [CHANGES.md](CHANGES.md) | Repository changelog |

---

<div align="center">
  <sub>Built by <strong>SPIL Labs</strong> for <strong>SPIL Aura</strong> · Read-Only &amp; Advisory Engineering Intelligence</sub>
</div>
