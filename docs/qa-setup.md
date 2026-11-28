# Set up Full QA on a new PC

Windows only. Full QA drives a local dev build of the app under test.

## Install

1. Install Git, Node.js 24 or later, and winget (part of "App Installer").
2. In this repository run `npm run qa:setup`. It installs what is missing for your user account. Some installers may ask for admin approval.
3. Open a new terminal, and restart REO so it sees the new PATH.

`npm run qa:setup -- -CheckOnly` reports what is ready without installing. Add `-SkipCua` to leave out cua-driver.

## What gets installed

| Tool | Used for |
|---|---|
| npm packages | Playwright, Selenium, axe-core |
| msedgedriver | Selenium on the app's WebView2. It must match the WebView2 version, so run setup again after WebView2 updates. |
| cua-driver | Real Windows input and window screenshots |
| gitleaks, semgrep, osv-scanner | Secrets, code and dependency checks |
| nuclei, schemathesis, hurl, k6 | Local security, API and load checks |

Versions are pinned in `scripts/qa-tools.json`, except msedgedriver (matches your WebView2) and cua-driver (the vendor installer picks its release). A tool that is missing makes its tests show as skipped.

nuclei and osv-scanner are checked against the release checksums, and msedgedriver against Microsoft's signature. nuclei is a security scanner, so antivirus software may flag it.

cua-driver is installed with autostart, agent-app wiring and telemetry off. Check its licence before using it for anything beyond local testing. REO starts its own `cua-driver mcp` for each run and does not check for a daemon. You can check the install with `cua-driver doctor`.

## Run

1. In the SPIL AURA repository (not REO) start `npm run dev:qa`. This opens a local WebView2 debug port for Playwright and Selenium. While it is open, any program on your PC can control the app.
2. In REO open QA Lab, then Target App MCP, enter the app's local MCP address and choose Connect & Discover. Each developer does this once.
3. In REO chat type `do full QA test on <app name>`.

## Before every run

Full QA clicks every control, including Save, Send and Delete. Clicks are real. Connect the app to a local or test database and to test messaging and email accounts only.

## Setup from the app

REO's Health page (sidebar) lists every tool from `scripts/qa-tools.json` (`catalog`): required or optional,
what it is for, installed, missing or outdated. **Install missing** opens one consent window; nothing
downloads before you press Install there. The same window opens once at start when something required or
installable is missing, and again only when a new missing tool appears. It runs
`scripts/qa-setup.ps1 -Json -Only <names>` (one JSON line per step) through `POST /api/health/setup`; names
must be in the catalog. `GET /api/health/tools?recheck=1` reads the state. Node, Git and WebView2 are
prerequisites that the REO installer must supply. They are listed but not installed from the app.
Cua Driver is installed with autostart, agent wiring and telemetry off. `npm install` runs only in a source checkout.
