// Tests against results captured from the real cua-driver 0.68.0 (engine/test/fixtures/cua/).
// Replaying a capture proves the parsers read real output; it does not prove the driver still behaves this way.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CuaClient, CuaDriverError, CuaToolBlockedError, toDriverKey } from "../src/qa/cua_client.ts";
import type { CuaToolResult, CuaTransport } from "../src/qa/cua_client.ts";
import { handleNewDialogs, isFilePicker, newWindowsOf, overflowing, resizeCheck, titleBarCheck } from "../src/qa/cua_native.ts";
import type { NativeDeps } from "../src/qa/cua_native.ts";

/** Captured with a PowerShell test window; the program name is swapped so the protected-program rule does not apply to it. */
const fx = (name: string): CuaToolResult => (JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "cua", `${name}.json`), "utf8").replaceAll("powershell.exe", "probeapp.exe")) as { result: CuaToolResult }).result;

type Call = { name: string; args: Record<string, unknown> };
/** Answers each tool from a queue of fixture names or results (the last one repeats); records the calls. */
function replay(script: Record<string, (string | CuaToolResult)[]>, calls: Call[] = []): CuaTransport {
  const q: Record<string, (string | CuaToolResult)[]> = {};
  for (const [k, v] of Object.entries(script)) q[k] = [...v];
  return {
    async callTool(name, args) {
      calls.push({ name, args });
      const list = q[name];
      const next = list && list.length > 1 ? list.shift() : list?.[0];
      if (next === undefined) return { isError: true, content: [{ type: "text", text: `unscripted ${name}` }] };
      return typeof next === "string" ? fx(next) : next;
    },
    async close() {},
  };
}

test("list_windows: real rows give app_name, integer id, bounds, minimized", async () => {
  const w = (await new CuaClient(replay({ list_windows: ["list_windows_form"] })).listWindows(1))[0]!;
  assert.equal(w.processName, "probeapp.exe");
  assert.match(w.windowId, /^\d+$/);
  assert.equal(w.title, "REOCUA Probe Form");
  assert.equal(w.minimized, false);
  assert.equal(w.bounds?.width, 626);
  assert.deepEqual(await new CuaClient(replay({ list_windows: ["list_windows_none"] })).listWindows(), []);
  const min = (await new CuaClient(replay({ list_windows: ["list_windows_minimized"] })).listWindows())[0];
  assert.equal(min?.minimized, true);
});

test("get_window_state: element list becomes a tree; Markdown is refused", async () => {
  const st = await new CuaClient(replay({ get_window_state: ["state_form"] })).getWindowState(1, "4261412", true);
  const flat: { role: string; name: string; token: string }[] = [];
  const walk = (ns: typeof st.tree): void => { for (const n of ns) { flat.push(n); walk(n.children ?? []); } };
  walk(st.tree);
  assert.ok(flat.some((n) => n.role === "Button" && n.name === "Show message" && /^s[0-9a-f]{8}:\d+$/.test(n.token)));
  const bar = st.tree.find((n) => n.role === "TitleBar");
  assert.deepEqual((bar?.children ?? []).map((c) => c.name).filter((n) => n !== "System"), ["Minimize", "Maximize", "Close"]);
  assert.equal(st.title, "REOCUA Probe Form");
  assert.ok(st.observations.some((o) => o.role === "Text"));
  assert.equal(st.truncated, false);
  assert.equal(st.screenshotBase64, "AAAA");
  await assert.rejects(() => new CuaClient(replay({ get_window_state: ["state_markdown"] })).getWindowState(1, "4261412"), /element list/);
});

test("driver errors and refusals throw with the driver's code", async () => {
  await assert.rejects(() => new CuaClient(replay({ get_window_state: ["state_bad_window"] })).getWindowState(1, "99"), CuaDriverError);
  await assert.rejects(() => new CuaClient(replay({ click: ["click_restore_refused"] })).clickToken("s00000001:2"), /window_minimized/);
});

test("requests match the real schemas", async () => {
  const calls: Call[] = [];
  const c = new CuaClient(replay({ set_window_frame: ["frame_ok"], press_key: ["frame_ok"], scroll: ["frame_ok"], click: ["click_cancel_picker"], get_window_state: ["state_form"] }, calls));
  await c.setWindowFrame(5, "77", 800, 600, { x: 10, y: 20 });
  await c.pressKey(5, "77", "Enter");
  await c.scroll(5, "77", "down");
  await c.clickToken("s00000001:1");
  await c.getWindowState(5, "77", false);
  const by = (n: string): Record<string, unknown> => calls.find((x) => x.name === n)!.args;
  assert.deepEqual(by("set_window_frame"), { pid: 5, window_id: 77, x: 10, y: 20, width: 800, height: 600 });
  assert.equal(by("press_key")["key"], "return");
  assert.equal(by("scroll")["direction"], "down");
  assert.equal(by("click")["delivery_mode"], "background");
  assert.equal(by("get_window_state")["tree_format"], "elements");
  assert.equal(typeof by("get_window_state")["window_id"], "number");
  assert.deepEqual(toDriverKey("Ctrl+Shift+Tab"), { key: "tab", modifiers: ["ctrl", "shift"] });
  const raw = c as unknown as { invoke: (t: string, a: object) => Promise<unknown> };
  await assert.rejects(() => raw.invoke("click", { element_token: "x", delivery_mode: "foreground" }), CuaToolBlockedError);
  await assert.rejects(() => raw.invoke("bring_to_front", {}), CuaToolBlockedError);
  await assert.rejects(() => c.setWindowFrame(5, "abc", 800, 600, { x: 0, y: 0 }), /integer/);
});

const target = { pid: 10600, windowId: "5113570", title: "REOCUA Probe Owner msg", processName: "probeapp.exe" };
const deps = (client: CuaClient, dir: string): NativeDeps => ({ client, target, shotDir: dir, sleep: async () => {}, screenshot: () => {} });

test("a new owned dialog is found, photographed, cancelled and confirmed gone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cua-native-"));
  try {
    const calls: Call[] = [];
    const client = new CuaClient(replay({
      list_windows: ["list_windows_dialog", "list_windows_after_dismiss"],
      get_window_state: ["state_dialog"],
      click: ["click_cancel_picker"],
    }, calls));
    const rows = await new CuaClient(replay({ list_windows: ["list_windows_dialog"] })).listWindows();
    assert.equal(newWindowsOf([target], rows, target).length, 1);
    const checks = await handleNewDialogs(deps(client, dir), [target]);
    assert.equal(checks.length, 1);
    assert.equal(checks[0]!.status, "passed");
    assert.match(checks[0]!.detail, /Cancel/);
    assert.ok(checks[0]!.screenshot);
    assert.ok(calls.some((c) => c.name === "click"));
    assert.ok(!calls.some((c) => c.name === "type_text"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("resize restores the original frame even when a size fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cua-native-"));
  try {
    const calls: Call[] = [];
    const t = { ...target, pid: 21936, windowId: "4261412", title: "REOCUA Probe Form" };
    const boom: CuaToolResult = { isError: true, content: [{ type: "text", text: "boom" }], structuredContent: { code: "tool_invocation_failed" } };
    const client = new CuaClient(replay({ list_windows: ["list_windows_form"], get_window_state: ["state_form"], set_window_frame: [boom, "frame_ok"] }, calls));
    const out = await resizeCheck({ ...deps(client, dir), target: t }, [{ width: 800, height: 600 }]);
    const frames = calls.filter((c) => c.name === "set_window_frame");
    assert.equal(frames.length, 2);
    assert.deepEqual([frames[1]!.args["width"], frames[1]!.args["height"], frames[1]!.args["x"]], [626, 413, 207]);
    assert.equal(out[0]?.status, "skipped");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("title-bar controls are checked for presence and never pressed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cua-native-"));
  try {
    const calls: Call[] = [];
    const t = { ...target, pid: 21936, windowId: "4261412", title: "REOCUA Probe Form" };
    const r = await titleBarCheck({ ...deps(new CuaClient(replay({ list_windows: ["list_windows_form"], get_window_state: ["state_form"] }, calls)), dir), target: t });
    assert.equal(r.status, "passed");
    assert.ok(!calls.some((c) => c.name === "click"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("file picker detection and overflow (hand-made trees, not captured)", () => {
  const n = (role: string, name: string, extra = {}) => ({ token: "t", role, name, text: name, value: "", ...extra });
  assert.equal(isFilePicker({ tree: [n("Edit", "File name:"), n("Button", "Open"), n("Button", "Cancel")] }), true);
  assert.equal(isFilePicker({ tree: [n("Button", "OK"), n("Button", "Cancel")] }), false);
  const win = { x: 0, y: 0, width: 800, height: 600 };
  assert.deepEqual(overflowing([n("Button", "Wide", { bounds: { x: 700, y: 10, width: 200, height: 20 } }), n("Button", "Fits", { bounds: { x: 10, y: 10, width: 50, height: 20 } })], win), ['Button "Wide"']);
});
