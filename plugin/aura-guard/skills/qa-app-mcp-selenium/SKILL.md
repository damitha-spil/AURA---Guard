---
name: qa-app-mcp-selenium
description: Connect SPIL REO to any running Target Application MCP server (such as a Tauri dev app MCP port, Playwright MCP, or Selenium/WebDriver MCP) to run Selenium-style test suites and autonomous human-like UI QA.
---

# Target App MCP & Selenium-Style Human QA

Use this skill when testing a live desktop/web app (e.g. `SPIL AURA` running in Tauri dev mode with an MCP port on `http://127.0.0.1:<port>/mcp`) from **SPIL REO**.

## Recommended Target App MCP Tool Contract (`feature/selenium-automate`)

When instrumenting a target Tauri/React app for REO autonomous QA, expose these read/UI-interaction tools on its dev-only localhost MCP server:

- `ui_snapshot` — Return visible interactive elements (`data-testid`, `role`, `aria-label`, text, enabled state).
- `ui_navigate` — Navigate to a route or tab (`{ target }`).
- `ui_click` — Click a button/control by `data-testid`, `aria-label`, or selector (`{ selector, target }`).
- `ui_type` — Type text into an input/textarea (`{ selector, target, value, text }`).
- `ui_press` — Press a keyboard shortcut (`{ value }`).
- `ui_assert_text` — Verify expected visible text (`{ selector, target, expected }`).
- `ui_screenshot` — Capture current viewport state for defect evidence.

## Workflow in SPIL REO

1. Open **QA Lab -> Target App MCP & Selenium QA** (or call `POST /api/qa/app-mcp/connect`).
2. Enter the target app's local MCP endpoint (e.g. `http://127.0.0.1:4321/mcp`) and discover its tools.
3. Define element selector aliases (`data-testid` / `aria-label`) and ordered Selenium-style steps (`navigate`, `type`, `click`, `assert_text`, `screenshot`), or run **Autonomous Human QA** (`qa_app_mcp_autonomous_explore`).
4. Any failed assertion automatically logs a fingerprinted defect in REO's **Defects** view.
