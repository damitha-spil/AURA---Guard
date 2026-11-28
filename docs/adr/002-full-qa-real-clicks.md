# ADR-002: Full QA clicks real controls in the dev app

Date: 2026-11-29. Status: accepted (owner decision).

## Decision

When the owner explicitly asks for a full QA run of a named app ("do full QA on Aura" in chat, or the
Full QA button in QA Lab), REO drives the run and presses any control it finds in that app, including
hidden, unlabelled and dangerous-looking ones. Controls that look like save, send, delete, approve,
sign out and similar are not blocked. They are put after ordinary controls (run-ending ones last) and
every one is listed in the report, so the owner can see what may have changed data or been sent.

## What stays

- The run starts only from an explicit request. No schedule, no other trigger.
- The engine drives it with plain code. Models still get no click tool and no tool for starting a run
  (AGENTS.md: models are text in, text out). Nothing was added to `chat/agent-loop.ts`.
- Target: a saved, enabled, local (loopback) HTTP MCP server of the named app. A remote address is refused.
- Run mechanics: element refs from the newest snapshot, a Stop button and Stop inside the app, bounded
  routes, actions and time, de-duplicated controls, one run at a time, never typing into password
  fields, no external links, no native file dialogs through the DOM bridge.
- The read-only rules for the diff-based QA agent and the Playwright journeys (`guardPage`,
  `qa/forbidden-actions.json`) are unchanged. Full QA uses the same list only to order and flag.
- Traces, screenshots and results stay under `data/`, out of git, and are never sent to a model.

## Modern layers (same decision)

Selenium WebDriver (`selenium-webdriver`, `msedgedriver` attached by `debuggerAddress`, Selenium Manager
offline), axe-core, Playwright tracing/coverage/heap/throttle checks over CDP, visual baselines, a
seeded random walk, selector healing and a flake check were added as layers. Cua Driver gives native
input for the target window only (REO's own window is refused; no foreground fallback). A layer whose
tool is missing is reported as skipped with the setup steps; REO does not download tools during a run.

## Consequences

- A run can save, send or delete in the connected environment. The card says so at the start. Use a
  dev or test environment.
- The risky-click list in each report is the audit trail.
