---
name: qa-cua-driver
description: Use the Cua Driver (cua-driver) that SPIL REO's Full QA uses for real Windows input, native window checks and window screenshots. Covers when to use it, how to check it is healthy, common failures and fixes, and what not to do.
---

# Cua Driver for Full QA (Windows)

Use this skill when a Full QA run needs native window checks, when a DOM-bridge failure must be rechecked with real input, or when cua-driver shows as missing or unhealthy. Cua Driver is Windows only. Setup itself is in the `qa-setup-health` skill.

The client is `engine/src/qa/cua_client.ts`. The target and safety rules are in `engine/src/qa/cua_harness.ts`. The Full QA layer is in `engine/src/qa/full-qa-layers.ts`.

## What it is for

- Native window checks and a real screenshot of the app window (saved as `native-window.png`).
- Native re-check of a failure the DOM bridge reported. A click that causes a new error is recorded as "confirmed by native input". If no new error appears, it is recorded as "bridge only".
- Driver-based runs (`driver: "cua"`) that read the window's UI tree and act on it in the background.

Not yet driven by Full QA (the layer says so in its notes): native dialogs, file pickers, the title bar and native window resizing. Do not claim Full QA covers them.

## Install and start

- Install: `npm run qa:setup` in the repo root. The pinned version is in `scripts/qa-tools.json`. Setup installs cua-driver 0.68.0.
- Setup runs the vendor installer with autostart, agent wiring, self-test and telemetry off. It then runs `cua-driver telemetry disable`. See `docs/qa-setup.md`.
- REO starts its own `cua-driver mcp` over stdio for each run (`createMcpCuaTransport`). It does not check for a running daemon, and no setup step starts one.
- Use `CUA_DRIVER_CMD` or `cuaDriver.command` in `guard.config.local.json` to point REO at another binary.

## Check it is healthy

```
cua-driver --version        REO's own probe. It must print a version.
cua-driver doctor           the vendor health check. Expect it to report ok.
cua-driver status           check the daemon state.
cua-driver list-tools       list the tools the driver offers.
```

- REO's probe only runs `--version` (3 second limit). It does not parse `doctor` or `status` output.
- The code does not record the exact text `doctor` prints when healthy. Compare with the vendor's documentation or with a known-good run on this PC. Do not invent the expected text.
- `cua-driver status` and `cua-driver list-tools` are not used by the code. Their output is not verified here.
- Telemetry should show as disabled after setup. Leave it that way.

## Tools REO uses and blocks

REO calls only these (`ALLOWED_CUA_TOOLS`): `list_windows`, `get_window_state`, `click`, `type_text`, `press_key`, `scroll`, `set_window_frame`.

REO never calls these (`BLOCKED_CUA_TOOLS`): `kill_app`, `bring_to_front`, `get_desktop_state`, `launch_app`. They are blocked on purpose. A new or renamed driver tool is refused until someone adds it to the allow-list.

Every action uses `delivery_mode: "background"`.

## How targets are chosen

- Full QA picks a window whose title contains the app name. If zero or more than one window matches, the layer is skipped, not guessed.
- The harness picks a window by process name, from `cuaDriver.allowedApps` (exact program name). Window titles are not trusted for this, because any program can set them.
- A window is refused if its process is a shell, terminal, SQL or admin tool, or is on `denyApps`. It is also refused if it runs as administrator, or if its elevation cannot be checked.
- REO's own window is always refused, by process id, process name or title.
- The window is checked again before every call. If its pid, window id or title changed, the run stops with "The target window changed or closed."

## Common failures and fixes

| Symptom | Cause (from the code) | What to do |
|---|---|---|
| Layer skipped: "Cua Driver is not installed or not on PATH" | `--version` probe failed. | Run `npm run qa:setup`, open a new terminal, then run `cua-driver doctor`. Or set `CUA_DRIVER_CMD`. |
| `background_unavailable: ...` | The driver cannot send input to that window without taking focus, or the window needs elevation. | Report it as is. Full QA records "No foreground fallback was used." Do not force focus. |
| "N windows have ... in the title, so the target is not certain" | Several windows match. | Close the extra windows or use a more exact title. Do not pick one by hand. |
| "No window ... was found" | The app is not running, or its title does not contain the name. | Start the app with `npm run dev:qa` in the app's repo, then retry. |
| "could not be identified" / "runs as administrator" | The window is refused for safety. | Do not run the app elevated for QA. Ask the owner if an exception is needed. |
| Native recheck says "not re-checked" | No single native element with that name is on screen. | Note it. Do not guess the element. |
| `Could not start cua-driver: ...` | The stdio `mcp` process failed to start. | Check `cua-driver --version`, then run setup again. Check the binary path. |
| Tool call timeout | A call ran past 15 seconds (`CUA_CALL_TIMEOUT_MS`, or the lower `cuaDriver.timeoutMs`). | Check that the window is responsive, then retry once. |

## Do not

- Do not steal focus. Do not call `bring_to_front`, and do not add a foreground fallback for `background_unavailable`.
- Do not add a blocked tool to the allow-list, or call one from a script. Adding a tool needs the owner's decision.
- Do not change autostart or agent-app wiring for cua-driver. Setup leaves them off. Changing them needs the owner's approval.
- Do not enable telemetry, or tell anyone to enable it. Changing telemetry needs the owner's approval.
- Do not run it as administrator, and do not add an elevated app to `allowedApps`.
- Do not use it on a production database or real mail accounts. Full QA clicks Save, Send and Delete.
- Do not treat cua-driver as licensed for wider use yet. `docs/qa-setup.md` says to check its licence before using it beyond local testing. The owner must confirm the licence before wider use.
- Do not report a native check as passed when the layer was skipped or returned `background_unavailable`.

## Evidence wording

- "confirmed by native input": the native click caused a new error in the app.
- "bridge only": the DOM bridge reported the failure, and native input did not reproduce it.
- Say which one, and never upgrade "bridge only" to "confirmed".
