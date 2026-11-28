---
name: qa-full-run
description: Run and read a "Full QA" run of a named app from SPIL REO. Full QA clicks real controls in a local dev app (including save, send and delete), runs every QA layer it can, and reports each layer as passed, failed, skipped or blocked. Use when the owner explicitly asks for a full QA test of an app.
---

# Full QA Run (real clicks)

Use this skill when the owner asks SPIL REO for a full QA test of a named app, for example Aura, and wants every layer run against a local dev copy of it. Decision record: `docs/adr/002-full-qa-real-clicks.md`.

A Full QA run is not a normal QA pass. It presses controls, so it can change data in the connected app. Read the warnings before starting.

## When to use it

- The owner wants a broad check of one app's screens, forms, suites and accessibility in one go.
- The app runs on this PC as a local dev build with its MCP server saved in REO.
- Use a different skill for a change-scoped check (`qa-diff`) or for one tool at a time (`qa-app-mcp-selenium`).

## Before you start

1. Use a **dev or test database** in the app. Never point a run at production or a shared database without the owner's consent.
2. Use **test WhatsApp and email accounts**. Save, send and delete buttons are clicked.
3. Save the app's HTTP MCP server in REO. It must be **enabled** and on a **loopback address** (`127.0.0.1`, `localhost` or `[::1]`). Remote addresses are refused.
4. For the browser layers, start the dev app with `npm run dev:qa` in the app's repository (see `docs/qa-setup.md`). This opens a local WebView2 debug port. While it is open, **any program on this PC can control the app**. Close the app when the run is finished.

## How to start

- In REO chat, type: `do full QA test on <app name>`.
- Or press **Full QA** in **QA Lab**. This puts the same request into chat. The run starts only after you send it.

Only an explicit request starts a run. The AI cannot start one, and there is no schedule. One run can go at a time.

## What a run does

Phases run in this order. Each one can be passed, failed, skipped or blocked.

| # | Phase | What it checks |
|---|---|---|
| 1 | Connect to the app | The saved MCP server answers |
| 2 | UI exploration (DOM bridge) | Clicks each control it finds; ordinary controls first, risky ones next, run-ending ones last |
| 3 | Saved Selenium-style suites | Steps from suites saved for this app |
| 4 | Seeded random walk | Random clicks with a fixed seed (shown in the report) |
| 5 | Playwright layout checks | Each route at widths 800, 1100 and 1440: sideways overflow, console errors, screenshots |
| 6 | Deep browser checks (CDP) | Needs `npm run dev:qa` |
| 7 | Accessibility | Serious accessibility findings fail the layer |
| 8 | Native window checks (Cua) | Native input to the app window only |
| 9 | Selenium WebDriver | Needs the debug port and the Selenium driver |
| 10 | Security and code quality | Scans of the app's repository |
| 11 | API and load smoke | Small load against a local address only |

## Risky clicks

- Controls named like save, send, delete, approve or sign out are **clicked**, not blocked. They run after ordinary controls. Run-ending controls (such as sign out) run last.
- Every risky or run-ending click is listed in the report under **Risky clicks that were made**, with the route, the reason and how it was reached.
- Use that list as the audit trail. Check it against your test data after each run.

## Reading the report

Results are saved under the REO data folder in `qa/full/<runId>/`, as `result.json` and `report.md`. They are never committed to git.

Overall verdict:

- **Passed**: every layer passed, nothing skipped, nothing flaky.
- **Failed**: at least one layer failed. Read the failures first.
- **Incomplete**: no failures, but some layers were skipped or blocked, or some actions were flaky.
- **Stopped**: the run was stopped by the Stop button in REO or the Stop control inside the app.
- **Could not start**: the app was not connected (the connect layer did not pass).

Layer and action status:

- **passed**: the check ran and was met.
- **failed**: the check ran and was not met. It becomes a defect in REO.
- **skipped**: the layer could not run. The report gives the reason and the setup steps. Skipped is **not** a pass.
- **blocked**: the run could not reach the layer, usually because there was no connection to the app.
- **flaky**: the action failed once, then passed on retry. It is listed under **Flaky** and is **not** counted as a pass.

## What to do with a failure

1. Open the failure and its screenshot (under the same run folder).
2. Check the **Flaky** list. A flaky action that is also a failure needs a fix, not a retry.
3. Check every **skipped** and **blocked** phase. Follow its setup steps and run again if you need that coverage.
4. Check the **Risky clicks** list. If a risky click changed data, clean up the test data before the next run.
5. Reproduce the failure by hand in the dev app before you file a fix.

## Do not

- Do not run against production or a shared database without the owner's consent.
- Do not run with real customer WhatsApp or email accounts.
- Do not treat skipped or blocked as passed.
- Do not treat flaky as passed.
- Do not leave `npm run dev:qa` running after the run.
- Do not commit anything under the data folder.
- Do not ask the AI to start a run for you; only the owner's explicit request starts one.
