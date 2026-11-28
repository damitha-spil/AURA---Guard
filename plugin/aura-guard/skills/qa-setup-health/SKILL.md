---
name: qa-setup-health
description: Install, check and repair the Windows tools SPIL REO's Full QA uses (npm packages, gitleaks, hurl, k6, semgrep, schemathesis, nuclei, osv-scanner, msedgedriver, cua-driver). Use on a new PC, after a WebView2 or Node update, or when Full QA shows tests as skipped or tools as missing.
---

# QA tool setup and health (Windows)

Use this skill when a PC needs the QA tools, after a WebView2 or Node update, or when a Full QA run skips tests because a tool is missing. Setup is per user. It is Windows only.

The setup script is `scripts/qa-setup.ps1`. Its pinned versions are in `scripts/qa-tools.json`. The steps are in `docs/qa-setup.md`.

## Commands

```
npm run qa:setup                    install what is missing
npm run qa:setup -- -CheckOnly      only report; exits 1 if anything is missing
npm run qa:setup -- -SkipCua        leave out cua-driver
npm run qa:setup -- -Only gitleaks,msedgedriver
```

`-Json` prints one line per step. Its states are `running`, `ready`, `installed`, `missing` and `failed`. REO passes only names from the manifest to `-Only`.

## First-time setup

1. Install Git, Node.js 24 or later, and winget (part of "App Installer").
2. Run `npm run qa:setup -- -CheckOnly` to see what is missing.
3. Run `npm run qa:setup`. Some installers may ask for admin approval. Do not approve anything you did not start.
4. Open a new terminal. Restart REO so it sees the new PATH.
5. Run `npm run qa:setup -- -CheckOnly` again. Every line should say `ready`.
6. For cua-driver, check the install with `cua-driver doctor`. REO starts its own `cua-driver mcp` for each run.

The script installs npm packages only in a source checkout. It stops at once if Node, npm or Git is missing.

Tools go to `%LOCALAPPDATA%\SPIL-REO\qa-tools`, which the script adds to the user PATH. Winget and uv tools go where their installers put them.

## After an update

- **WebView2 updated:** run `npm run qa:setup`. msedgedriver must match the WebView2 version. It is read from this PC, not pinned.
- **Node updated:** run `npm run qa:setup -- -CheckOnly`. Node must still be 24 or later. Then open a new terminal.
- **Any tool reinstalled by hand:** run `-CheckOnly`, then restart REO.

## Reading the states

Setup output (`-CheckOnly` or `-Json`):

| State | Meaning | Next step |
|---|---|---|
| `ready` | Already present and correct. | Nothing. |
| `installed` | Installed in this run. | Open a new terminal, then check again. |
| `missing` | Not present. Only `-CheckOnly` reports this. | Run `npm run qa:setup`. |
| `failed` | The install did not finish. The note says why. | See the troubleshooting table. |

Full QA run, card "Tool readiness" section (shown after a run in the Full QA card, Workspace view):

| Shown as | Meaning |
|---|---|
| `installed` | Found and ready. |
| `missing` | Not found on PATH or in the tools folder. Run setup. |
| `not set up` | The app debugging port (CDP) is not configured. The card shows the steps. |

The Settings > System health panel does not list these tools. It shows engine checks only, with a "Check again" button. There is no "Re-check" or "Install missing" button for QA tools yet. Use the commands above.

A missing tool makes its tests show as skipped, with the setup steps. The other tests still run.

## Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| `not found after install` | PATH in this terminal is old. | Open a new terminal, run `-CheckOnly`, restart REO. |
| `checksum mismatch for <file>` | The download does not match the published checksum. The script deletes the file. | Do not force it or edit the checksum. Run setup once more. If it fails again, stop and report the tool name and the version from `qa-tools.json`. |
| `msedgedriver is not signed by Microsoft` | The download is not what Microsoft publishes. | Refuse it. Do not copy that file anywhere. Report it. |
| `WebView2 runtime not found` | The WebView2 runtime is missing or not registered. | Ask the owner before installing or repairing WebView2. Then run setup. |
| `winget exit <n>` or winget not recognized | App Installer is missing or old. | Install App Installer from Microsoft Store, then open a new terminal. |
| `node is required first` (or npm, git) | A prerequisite is missing. | Install it, open a new terminal, run setup again. |
| `npm install exit <n>` | Package install failed. | Read the npm output above it. Do not delete `node_modules` without asking. |
| Antivirus removes or blocks nuclei | Scanners are often flagged. | Keep the file if its SHA256 matches the release checksum. Do not add an exclusion without the owner's approval. |
| Tests skipped with setup steps | A tool is missing. | Run `-CheckOnly`, then setup, then restart REO. |
| cua-driver fails | Vendor installer failed. | Run setup with `-SkipCua`. Full QA still runs without native window checks. |
| msedgedriver tests fail after a WebView2 update | Driver is for the old version. | Run `npm run qa:setup`. |

## Do not

- Do not disable, skip or edit checksum or signature checks, or edit pinned versions or checksums in `qa-tools.json` to get past a mismatch.
- Do not run a downloaded script you have not read. This includes the cua-driver installer that the script fetches from the vendor. To inspect it, download it into an empty folder and read it first.
- Do not make admin changes without asking first. That covers machine PATH, services, logon tasks, Defender exclusions and installing WebView2 or App Installer.
- Do not turn on cua-driver autostart, agent wiring or telemetry by hand. The setup script leaves them off. Changing them needs the owner's approval.
- Do not run `npm run dev:qa` or a Full QA run against a production database or real mail accounts. Full QA clicks Save, Send and Delete.
