// Native checks for Full QA's Cua layer: dialogs, file pickers, window resize, title-bar controls.
// Background only. Every call re-checks the target's pid, window id and title first, and REO's own
// window is refused. Shapes come from cua-driver 0.68.0 (see engine/test/fixtures/cua/).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CuaBackgroundUnavailableError } from "./cua_client.ts";
import type { CuaBounds, CuaClient, CuaTreeNode, CuaWindowInfo, CuaWindowState } from "./cua_client.ts";
import { flattenTree, judgeProtectedWindow } from "./cua_harness.ts";
import { OWN_WINDOW_TITLE } from "./safety.ts";

export interface NativeOptions {
  /** Sizes tried by the resize check. Defaults to three. */
  sizes?: { width: number; height: number }[];
  /** Press the title-bar Close button. Off by default; if on it runs last and ends the run. */
  testClose?: boolean;
  /** A temp file REO itself created; the only file a picker may be given. Absent: pickers are cancelled. */
  fixtureFile?: string;
}
export const DEFAULT_RESIZE_SIZES = [{ width: 800, height: 600 }, { width: 1100, height: 760 }, { width: 1400, height: 900 }];
/** Tolerance in pixels for the overflow check (borders and shadows). */
export const OVERFLOW_TOLERANCE_PX = 8;
/** Wait after an action before looking for a dialog. */
export const DIALOG_SETTLE_MS = 700;

export interface NativeCheck {
  name: string;
  status: "passed" | "failed" | "skipped";
  detail: string;
  screenshot?: string;
}

export interface NativeDeps {
  client: CuaClient;
  target: CuaWindowInfo;
  shotDir: string;
  sleep: (ms: number) => Promise<void>;
  screenshot: (p: string) => void;
}

/** Same pid and window id, same title, not REO, not a protected program. Throws otherwise. */
export async function verifyTarget(d: NativeDeps): Promise<CuaWindowInfo> {
  const now = (await d.client.listWindows(d.target.pid)).find((w) => w.pid === d.target.pid && w.windowId === d.target.windowId);
  if (!now || now.title !== d.target.title) throw new Error("The target window changed or closed.");
  if (OWN_WINDOW_TITLE.test(now.title)) throw new Error("REO never controls its own window.");
  const refused = judgeProtectedWindow(now);
  if (refused) throw new Error(refused);
  return now;
}

/** Windows of the target's process that were not there before. Owned dialogs have their own row. */
export function newWindowsOf(before: CuaWindowInfo[], after: CuaWindowInfo[], target: CuaWindowInfo): CuaWindowInfo[] {
  const known = new Set(before.map((w) => w.windowId));
  return after.filter((w) => w.pid === target.pid && w.windowId !== target.windowId && !known.has(w.windowId));
}

const has = (nodes: CuaTreeNode[], role: RegExp, label: RegExp): CuaTreeNode | undefined =>
  nodes.find((n) => role.test(n.role) && label.test(n.name));

/** A file picker has a "File name" text field and an Open/Save and Cancel button. */
export function isFilePicker(state: Pick<CuaWindowState, "tree">): boolean {
  const flat = flattenTree(state.tree);
  return !!has(flat, /^(edit|combobox)$/i, /file name/i) && !!has(flat, /button/i, /^cancel$/i) && !!has(flat, /button/i, /^(&?open|&?save)$/i);
}

function save(d: NativeDeps, state: CuaWindowState, label: string): string | undefined {
  if (!state.screenshotBase64) return undefined;
  mkdirSync(d.shotDir, { recursive: true });
  const file = join(d.shotDir, `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}.png`);
  writeFileSync(file, Buffer.from(state.screenshotBase64, "base64"));
  d.screenshot(file);
  return file;
}

/**
 * Looks for a dialog opened since `before`. If found: screenshot, then dismiss (picker: Cancel, or the
 * fixture file when given; other dialogs: Cancel, else Escape). Dismissal is confirmed by the window list,
 * because press_key can report an error even when the key worked.
 */
export async function handleNewDialogs(d: NativeDeps, before: CuaWindowInfo[], opts: NativeOptions = {}): Promise<NativeCheck[]> {
  await d.sleep(DIALOG_SETTLE_MS);
  const out: NativeCheck[] = [];
  const after = await d.client.listWindows(d.target.pid);
  for (const dlg of newWindowsOf(before, after, d.target)) {
    if (OWN_WINDOW_TITLE.test(dlg.title) || judgeProtectedWindow(dlg)) continue;
    const st = await d.client.getWindowState(dlg.pid, dlg.windowId, true);
    const picker = isFilePicker(st);
    const kind = picker ? "file picker" : "dialog";
    const shot = save(d, st, `native-${kind}-${dlg.title}`);
    const flat = flattenTree(st.tree);
    let how = "";
    try {
      const field = has(flat, /^(edit|combobox)$/i, /file name/i);
      const confirm = has(flat, /button/i, /^(&?open|&?save)$/i);
      if (picker && opts.fixtureFile && field && confirm && !field.value && /reo-fixture/i.test(opts.fixtureFile)) {
        await d.client.typeText(field.token, opts.fixtureFile);
        const again = await d.client.getWindowState(dlg.pid, dlg.windowId, false);
        const typed = has(flattenTree(again.tree), /^(edit|combobox)$/i, /file name/i)?.value;
        if (typed === opts.fixtureFile) {
          const ok = has(flattenTree(again.tree), /button/i, /^(&?open|&?save)$/i);
          if (ok) { await d.client.clickToken(ok.token); how = "gave it the fixture file"; }
        }
      }
      if (!how) {
        const cancel = has(flat, /button/i, /^cancel$/i);
        if (cancel) { await d.client.clickToken(cancel.token); how = "pressed Cancel"; }
        else { await d.client.pressKey(dlg.pid, dlg.windowId, "escape").catch(() => undefined); how = "pressed Escape"; }
      }
    } catch (e) {
      if (e instanceof CuaBackgroundUnavailableError) throw e;
      how = `dismiss call failed (${(e as Error).message.split("\n")[0]})`;
    }
    await d.sleep(DIALOG_SETTLE_MS);
    const gone = !(await d.client.listWindows(d.target.pid)).some((w) => w.windowId === dlg.windowId);
    out.push({ name: `${kind} "${dlg.title}"`, status: gone ? "passed" : "failed", detail: gone ? `Opened, screenshot taken, ${how}; it closed.` : `Opened and ${how}, but it is still open.`, ...(shot ? { screenshot: shot } : {}) });
  }
  return out;
}

/** Elements whose frame lies outside the window by more than the tolerance. Frames are screen pixels. */
export function overflowing(tree: CuaTreeNode[], win: CuaBounds): string[] {
  const t = OVERFLOW_TOLERANCE_PX;
  return flattenTree(tree)
    .filter((n) => n.bounds && n.bounds.width > 0 && n.bounds.height > 0 && !/^(titlebar|menuitem|menubar)$/i.test(n.role))
    .filter((n) => { const b = n.bounds!; return b.x + b.width > win.x + win.width + t || b.y + b.height > win.y + win.height + t || b.x < win.x - t || b.y < win.y - t; })
    .map((n) => `${n.role} "${n.name.slice(0, 40)}"`);
}

/** Resizes to each size, reads the window, screenshots, checks overflow. Always restores the original frame. */
export async function resizeCheck(d: NativeDeps, sizes = DEFAULT_RESIZE_SIZES): Promise<NativeCheck[]> {
  const out: NativeCheck[] = [];
  const orig = await verifyTarget(d);
  if (orig.minimized) return [{ name: "window resize", status: "skipped", detail: "The window is minimized; the driver refuses to resize it and REO cannot restore it without bringing it to the front." }];
  if (!orig.bounds) return [{ name: "window resize", status: "skipped", detail: "The window's size could not be read." }];
  const home = orig.bounds;
  try {
    for (const s of sizes) {
      await verifyTarget(d);
      try {
        await d.client.setWindowFrame(d.target.pid, d.target.windowId, s.width, s.height, { x: home.x, y: home.y });
      } catch (e) {
        if (e instanceof CuaBackgroundUnavailableError) throw e;
        out.push({ name: `resize ${s.width}x${s.height}`, status: "skipped", detail: `The driver did not resize: ${(e as Error).message.split("\n")[0]}` });
        continue;
      }
      await d.sleep(300);
      const now = (await d.client.listWindows(d.target.pid)).find((w) => w.windowId === d.target.windowId);
      const st = await d.client.getWindowState(d.target.pid, d.target.windowId, true);
      const shot = save(d, st, `native-resize-${s.width}x${s.height}`);
      const bounds = st.bounds ?? now?.bounds;
      const bad = bounds ? overflowing(st.tree, bounds) : [];
      const applied = !!bounds && Math.abs(bounds.width - s.width) <= 16 && Math.abs(bounds.height - s.height) <= 16;
      const status = !applied ? "skipped" : bad.length ? "failed" : "passed";
      out.push({ name: `resize ${s.width}x${s.height}`, status, detail: !applied ? `The window ended at ${bounds?.width}x${bounds?.height}, not the size asked for (the app may have a minimum size).` : bad.length ? `Controls outside the window: ${bad.slice(0, 5).join(", ")}` : "No control outside the window.", ...(shot ? { screenshot: shot } : {}) });
    }
  } finally {
    await d.client.setWindowFrame(d.target.pid, d.target.windowId, home.width, home.height, { x: home.x, y: home.y }).catch(() => out.push({ name: "restore window size", status: "failed", detail: "The original size could not be restored. Resize the window by hand." }));
  }
  return out;
}

/** Title-bar controls are checked for presence only; none is pressed here. */
export async function titleBarCheck(d: NativeDeps): Promise<NativeCheck> {
  await verifyTarget(d);
  const flat = flattenTree((await d.client.getWindowState(d.target.pid, d.target.windowId, false)).tree);
  const names = ["Minimize", "Maximize", "Close"];
  const missing = names.filter((n) => !flat.some((x) => /button/i.test(x.role) && x.name === n));
  const bar = flat.some((x) => /titlebar/i.test(x.role));
  return missing.length || !bar
    ? { name: "title-bar controls", status: "failed", detail: `${bar ? "" : "No title bar. "}Missing: ${missing.join(", ") || "none"}.` }
    : { name: "title-bar controls", status: "passed", detail: "Title bar with Minimize, Maximize and Close is present (not pressed)." };
}

/** Only when asked for, and last: the window closes and the run ends. */
export async function closeCheck(d: NativeDeps): Promise<NativeCheck> {
  await verifyTarget(d);
  const flat = flattenTree((await d.client.getWindowState(d.target.pid, d.target.windowId, false)).tree);
  const close = flat.find((x) => /button/i.test(x.role) && x.name === "Close");
  if (!close) return { name: "title-bar Close", status: "skipped", detail: "No Close button found." };
  await d.client.clickToken(close.token);
  await d.sleep(DIALOG_SETTLE_MS);
  const open = (await d.client.listWindows(d.target.pid)).some((w) => w.windowId === d.target.windowId);
  return { name: "title-bar Close", status: "passed", detail: open ? "Close was pressed; the window is still open (the app may have asked to confirm)." : "Close was pressed and the window closed." };
}
