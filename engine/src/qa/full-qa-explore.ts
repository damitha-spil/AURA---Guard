// The "Selenium" UI layer of Full QA: walks the app's routes through its MCP bridge and explores the
// state graph (menus, tabs and dialogs a click opens are explored too). Owner decision (ADR 002):
// every control found is clicked. Order is by risk (ordinary, then risky, then run-ending), refs come
// from the newest snapshot, passwords are never typed, and every click is recorded.

import type { Bridge, BridgeResult } from "./full-qa-bridge.ts";
import { RunStopped } from "./full-qa-bridge.ts";
import type { FullQaAction, FullQaFailure, HiddenControl, PhaseId, RiskVerdict, RouteCoverage, Snap, SnapEl, Via } from "./full-qa-types.ts";
import { classifyRisk, dedupeControls, elKey, elLabel, isPassword, isTextInput, parseSnapshot, RISK_RANK, snapSignature } from "./full-qa-types.ts";
import type { ForbiddenList } from "./safety.ts";
import { isSignInScreen, newRunMemory, remember, waitForSignIn, withoutRepeats } from "./qa-focus.ts";

/** Bounds so one run always ends. */
export const MAX_ROUTES = 40;
/** Clicks and typed fields in the whole run, and per route so one busy screen cannot use them all. */
export const MAX_ACTIONS = 600;
export const MAX_ACTIONS_PER_ROUTE = 25;
/** How many clicks deep the state graph goes below a route's first screen. */
export const MAX_DEPTH = 2;
/** Wall time of the UI exploration. */
export const MAX_EXPLORE_MS = 15 * 60_000;
/** Time given to the page to react before it is read again. */
export const SETTLE_MS = 150;
/** Safe mode types only into fields that are plainly a search or chat box. */
export const SAFE_TEXT_FIELD = /search|find|filter|ask|message|chat|prompt|type here/i;
/** Harmless text typed into fields, then cleared. */
export const SAMPLE_TEXT = "reo qa sample";

export interface ExploreSink {
  action: (a: Omit<FullQaAction, "seq">) => void;
  failure: (f: Omit<FullQaFailure, "id">) => void;
  risky: (label: string, route: string, v: RiskVerdict, via: Via) => void;
  route: (r: RouteCoverage) => void;
  waiting?: (message: string | null) => void;
  /** Saves a picture of the failing screen and returns its path, when the app can take one. */
  screenshot: () => Promise<string | undefined>;
}

export interface ExploreDeps {
  bridge: Bridge;
  sink: ExploreSink;
  list: ForbiddenList | null;
  signal?: AbortSignal | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  phase?: PhaseId;
  /**
   * QA Lab safe mode: press only ordinary controls. Risky, run-ending, forced-hidden controls and text fields that
   * are not a search or chat box are listed as not pressed. Full QA (ADR 002) leaves this off and presses everything.
   */
  skipRisky?: boolean;
}

export interface ExploreOutcome {
  routes: RouteCoverage[];
  hidden: HiddenControl[];
  /** The last snapshot of each route's first screen, for the accessibility layer. */
  snapshots: Map<string, Snap>;
  passed: number;
  failed: number;
  flaky: string[];
  skipped: number;
  notes: string[];
}

interface Deferred { route: string; key: string; label: string }

export class Explorer {
  private seq: number | null = null;
  private actions = 0;
  private routeActions = 0;
  private started = 0;
  private current!: Snap;
  private readonly hidden = new Map<string, HiddenControl>();
  private readonly deferred: Deferred[] = [];
  private readonly queue: string[] = [];
  private lastWhat = "";
  private readonly memory = newRunMemory();
  /** Set when nobody signed in, so the run does not stop to ask again. */
  private signInGivenUp = false;
  readonly out: ExploreOutcome = { routes: [], hidden: [], snapshots: new Map(), passed: 0, failed: 0, flaky: [], skipped: 0, notes: [] };
  private readonly d: ExploreDeps;
  private readonly phase: PhaseId;

  constructor(deps: ExploreDeps) {
    this.d = deps;
    this.phase = deps.phase ?? "explore";
  }

  private check(): void {
    if (this.d.signal?.aborted) throw new RunStopped("user");
  }

  private budgetLeft(): string | null {
    if (this.actions >= MAX_ACTIONS) return `run limit of ${MAX_ACTIONS} actions reached`;
    if (this.d.now() - this.started >= MAX_EXPLORE_MS) return `time limit of ${Math.round(MAX_EXPLORE_MS / 60_000)} minutes reached`;
    return null;
  }

  async snapshot(): Promise<Snap> {
    const r = await this.d.bridge.call("ui_snapshot", { includeHidden: true });
    if (r.isError) throw new Error(`ui_snapshot failed: ${r.text.slice(0, 200)}`);
    this.current = parseSnapshot(r.raw);
    // A control that was hidden and now is not was revealed by whatever happened last.
    for (const e of this.current.elements) {
      const h = this.hidden.get(`${this.current.route}#${elKey(e)}`);
      if (h && !e.hidden && h.outcome === "not-reached") {
        h.outcome = "revealed";
        h.via = this.lastWhat || "a later screen";
      }
    }
    return this.current;
  }

  /** Stops at a sign-in and waits for the owner to do it. The waiting does not use the run's time. */
  private async handleSignIn(): Promise<void> {
    if (this.signInGivenUp || !isSignInScreen(this.current)) return;
    const t0 = this.d.now();
    const got = await waitForSignIn({ look: () => this.snapshot(), sleep: this.d.sleep, check: () => this.check(), tell: (m) => this.d.sink.waiting?.(m) });
    this.started += this.d.now() - t0;
    this.d.sink.action({ phase: this.phase, kind: "check", route: this.current.route, target: "Sign-in by the owner", via: "bridge", status: got === "cleared" ? "passed" : "skipped", durationMs: this.d.now() - t0, detail: got === "cleared" ? "The sign-in screen closed. Testing continues." : "Nobody signed in in time. Testing goes on without it." });
    if (got === "timeout") {
      this.signInGivenUp = true;
      this.out.notes.push("A sign-in was not completed in time, so the screens behind it were not tested.");
      if (this.d.bridge.has("ui_press")) await this.d.bridge.call("ui_press", { key: "Escape", value: "Escape" });
      await this.snapshot();
    }
  }

  /** New console, window and promise errors since the last look. Empty when the tool is absent. */
  async newErrors(): Promise<string[]> {
    if (!this.d.bridge.has("ui_diagnostics")) return [];
    const r = await this.d.bridge.call("ui_diagnostics", this.seq === null ? {} : { sinceSeq: this.seq });
    const sc = (r.raw as { structuredContent?: { seq?: number; entries?: { seq?: number; level?: string; source?: string; text?: string }[] } }).structuredContent;
    const since = this.seq ?? -1;
    if (typeof sc?.seq === "number") this.seq = sc.seq;
    return (sc?.entries ?? []).filter((e) => e.level === "error" && (typeof e.seq !== "number" || e.seq > since)).map((e) => `${e.source ?? "console"}: ${String(e.text ?? "").slice(0, 200)}`).slice(0, 10);
  }

  private find(key: string): SnapEl | undefined {
    return this.current.elements.find((e) => elKey(e) === key && !e.disabled);
  }

  private args(el: SnapEl, note: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    const handle = el.ref ? { ref: el.ref } : el.selector ? { selector: el.selector, target: el.selector } : {};
    // `note` is only for apps new enough to show the overlay.
    return { ...handle, ...extra, ...(this.d.bridge.has("ui_begin_run") ? { note } : {}) };
  }

  /** One call on a control. A stale ref is re-read and retried once; that is not flakiness. */
  private async onElement(tool: string, el: SnapEl, note: string, extra: Record<string, unknown> = {}): Promise<BridgeResult> {
    let r = await this.d.bridge.call(tool, this.args(el, note, extra));
    if (r.isError && el.ref && /stale|unknown ref|no element|not found/i.test(r.text)) {
      await this.snapshot();
      const fresh = this.find(elKey(el));
      if (fresh) r = await this.d.bridge.call(tool, this.args(fresh, note, extra));
    }
    return r;
  }

  private async navigate(route: string): Promise<boolean> {
    this.check();
    if (!route) return true;
    const t0 = this.d.now();
    let ok = false;
    let detail = "no way to navigate: the app exposes no ui_navigate tool and no link to this route";
    if (this.d.bridge.has("ui_navigate")) {
      const r = await this.d.bridge.call("ui_navigate", { url: route, value: route });
      ok = !r.isError;
      detail = ok ? `Opened ${route}` : r.text.slice(0, 200);
    } else {
      const link = this.current?.elements.find((e) => e.href === route);
      if (link) {
        const r = await this.onElement("ui_click", link, `Open ${route}`);
        ok = !r.isError;
        detail = ok ? `Opened ${route} by its link` : r.text.slice(0, 200);
      } else if (this.current?.route === route) {
        ok = true;
        detail = "Already on this route";
      }
    }
    await this.d.sleep(SETTLE_MS);
    await this.snapshot();
    await this.handleSignIn();
    this.d.sink.action({ phase: this.phase, kind: "navigate", route, target: route, via: "bridge", status: ok ? "passed" : "failed", durationMs: this.d.now() - t0, detail });
    return ok;
  }

  private async fail(f: Omit<FullQaFailure, "id" | "phase">, cov: RouteCoverage): Promise<void> {
    cov.failures++;
    const screenshot = await this.d.sink.screenshot().catch(() => undefined);
    this.d.sink.failure({ ...f, phase: this.phase, ...(screenshot ? { screenshot } : {}) });
  }

  private skip(cov: RouteCoverage, label: string, reason: string): void {
    cov.notReached.push({ label, reason });
    this.out.skipped++;
  }

  /** Tries natural ways to show a hidden control. Returns the control and whether force is still needed. */
  private async reveal(key: string, route: string): Promise<{ el: SnapEl; force: boolean } | null> {
    let el = this.find(key);
    if (!el) return null;
    if (!el.hidden) return { el, force: false };
    for (const [tool, via] of [["ui_scroll", "scrolling to it"], ["ui_hover", "hovering"]] as const) {
      if (!this.d.bridge.has(tool)) continue;
      this.lastWhat = via;
      await this.onElement(tool, el, `Reveal ${elLabel(el)}`);
      await this.snapshot();
      el = this.find(key);
      if (!el) return null;
      if (!el.hidden) {
        const h = this.hidden.get(`${route}#${key}`);
        if (h) { h.outcome = "revealed"; h.via = via; }
        return { el, force: false };
      }
    }
    return { el, force: true };
  }

  /** Clicks (or types into) one control and judges what happened. Returns false when nothing was done. */
  async act(el: SnapEl, route: string, cov: RouteCoverage, force: boolean): Promise<boolean> {
    const label = elLabel(el);
    const key = elKey(el);
    const verdict = classifyRisk(el, this.d.list);
    const typing = isTextInput(el) && this.d.bridge.has("ui_type");
    const t0 = this.d.now();
    this.actions++;
    this.routeActions++;
    this.lastWhat = `${typing ? "typing in" : "clicking"} "${label}"`;
    const once = async (target: SnapEl): Promise<{ r: BridgeResult; errors: string[] }> => {
      let r: BridgeResult;
      if (typing) {
        r = await this.onElement("ui_type", target, `Type sample text in ${label}`, { value: SAMPLE_TEXT, text: SAMPLE_TEXT, ...(force ? { force: true } : {}) });
        if (!r.isError) {
          const clear = this.d.bridge.has("ui_clear") ? "ui_clear" : "ui_type";
          const c = await this.onElement(clear, target, `Clear ${label}`, { ...(clear === "ui_type" ? { value: "", text: "" } : {}), ...(force ? { force: true } : {}) });
          if (c.isError) r = c;
        }
      } else {
        r = await this.onElement("ui_click", target, `Click ${label}`, force ? { force: true } : {});
      }
      await this.d.sleep(SETTLE_MS);
      return { r, errors: await this.newErrors() };
    };

    let status: FullQaAction["status"] = "passed";
    let detail = typing ? "Typed sample text and cleared it" : "Clicked";
    let errors: string[] = [];
    try {
      let res = await once(el);
      if (res.r.isError || res.errors.length) {
        const first = res;
        status = "failed";
        // Flake check. Only ordinary controls: repeating a risky click could save or send twice.
        if (verdict.risk === "ordinary") {
          await this.snapshot();
          const again = this.find(key);
          if (again) {
            res = await once(again);
            if (!res.r.isError && !res.errors.length) status = "flaky";
          }
        }
        errors = first.errors;
        detail = first.r.isError ? first.r.text.slice(0, 220) || "The app returned an error" : `New error after the action: ${first.errors[0]}`;
        if (status === "flaky") detail = `Flaky: failed once, passed on retry. First result: ${detail}`;
      }
    } catch (e) {
      if (e instanceof RunStopped) throw e;
      status = "failed";
      detail = (e as Error).message.slice(0, 220);
    }
    this.d.sink.action({
      phase: this.phase, kind: typing ? "type" : "click", route, target: label, via: "bridge", status, durationMs: this.d.now() - t0, detail,
      risk: verdict.risk, ...(verdict.reason ? { riskReason: verdict.reason } : {}), ...(force ? { force: true } : {}), ...(el.hidden ? { hidden: true } : {}), ...(errors.length ? { newErrors: errors } : {}),
    });
    if (verdict.risk !== "ordinary") this.d.sink.risky(label, route, verdict, "bridge");
    cov.clicked++;
    const h = this.hidden.get(`${route}#${key}`);
    if (h && h.outcome === "not-reached" && force) h.outcome = "force-only";
    if (status === "passed") this.out.passed++;
    else if (status === "flaky") this.out.flaky.push(`${label} on ${route}`);
    else {
      this.out.failed++;
      await this.fail({
        title: `${typing ? "Typing in" : "Clicking"} "${label}" on ${route || "the first screen"} fails${force ? " (reached only by force)" : ""}`,
        route, target: label, expected: "The action works without new errors", actual: detail,
        severity: force ? "low" : "medium", ...(force ? { forceOnly: true } : {}),
        reproSteps: [`Open ${route || "the app"}`, `${typing ? "Type into" : "Click"} "${label}"${force ? " (hidden control, forced)" : ""}`],
      }, cov);
    }
    return true;
  }

  /** One plain click for the random walk; the caller judges the result. */
  async useControl(el: SnapEl): Promise<void> {
    const r = await this.onElement("ui_click", el, `Random walk: ${elLabel(el)}`);
    this.d.sink.action({ phase: "monkey", kind: "click", route: this.current.route, target: elLabel(el), via: "bridge", status: r.isError ? "failed" : "passed", durationMs: 0, detail: r.isError ? r.text.slice(0, 200) : "Clicked", risk: "ordinary" });
  }

  async goTo(route: string): Promise<void> {
    if (this.current?.dialogOpen && this.d.bridge.has("ui_press")) await this.d.bridge.call("ui_press", { key: "Escape", value: "Escape" });
    await this.navigate(route);
  }

  private async exploreState(base: Snap, route: string, depth: number, seen: Set<string>, cov: RouteCoverage, only?: Set<string>): Promise<void> {
    const controls = withoutRepeats(dedupeControls(base), this.memory).filter((e) => !seen.has(elKey(e)) && (!only || only.has(elKey(e))));
    // Visible before hidden (clicking visible ones may reveal them), then ordinary before risky.
    controls.sort((a, b) => Number(!!a.hidden) - Number(!!b.hidden) || RISK_RANK[classifyRisk(a, this.d.list).risk] - RISK_RANK[classifyRisk(b, this.d.list).risk]);
    for (const c of controls) {
      const key = elKey(c);
      seen.add(key);
      cov.found++;
      if (c.hidden && !this.hidden.has(`${route}#${key}`)) {
        this.hidden.set(`${route}#${key}`, { label: elLabel(c), route, ...(c.hiddenReason ? { reason: c.hiddenReason } : {}), outcome: "not-reached" });
      }
    }
    for (const c of controls) {
      this.check();
      const key = elKey(c);
      const label = elLabel(c);
      const limit = this.budgetLeft() ?? (this.routeActions >= MAX_ACTIONS_PER_ROUTE ? `per-route limit of ${MAX_ACTIONS_PER_ROUTE} actions reached` : null);
      if (limit) { this.skip(cov, label, limit); continue; }
      if (isPassword(c)) { this.skip(cov, label, "password field: never typed into"); continue; }
      if (c.type === "file") { this.skip(cov, label, "opens a native file dialog, which the DOM bridge cannot close"); continue; }
      if (c.href && /^(?:https?:)?\/\//i.test(c.href) && !/^(?:https?:)?\/\/(?:127\.0\.0\.1|localhost|tauri\.localhost)[:/]/i.test(`${c.href}/`)) { this.skip(cov, label, "external link: leaves the app under test"); continue; }
      if (c.tag === "select") { this.skip(cov, label, "drop-down: needs a chosen option"); continue; }
      let el = this.find(key);
      if (!el) { this.skip(cov, label, "no longer on screen after earlier actions"); continue; }
      let force = false;
      if (el.hidden) {
        const got = await this.reveal(key, route);
        if (!got) { this.skip(cov, label, "disappeared while trying to reveal it"); continue; }
        el = got.el;
        force = got.force;
      }
      if (!el.ref && !el.selector) { this.skip(cov, label, "no ref, test id or label to address it by"); continue; }
      if (this.d.skipRisky) {
        const v = classifyRisk(el, this.d.list);
        if (v.risk !== "ordinary") { this.skip(cov, label, `not pressed (safe mode): ${v.reason ?? v.risk}`); continue; }
        if (force) { this.skip(cov, label, "hidden control: not forced in safe mode"); continue; }
        if (isTextInput(el) && !SAFE_TEXT_FIELD.test(`${el.ariaLabel ?? ""} ${el.name ?? ""} ${el.placeholder ?? ""} ${el.testId ?? ""}`)) { this.skip(cov, label, "text field: not typed in safe mode (it could save by itself)"); continue; }
      }
      if (classifyRisk(el, this.d.list).risk === "run-ending") {
        this.deferred.push({ route, key, label });
        continue;
      }
      remember(el, this.memory);
      const before = this.current;
      const beforeKeys = new Set(before.elements.map(elKey));
      await this.act(el, route, cov, force);
      await this.snapshot();
      await this.handleSignIn();
      const after = this.current;
      if (after.route !== route) {
        if (after.route && !this.queue.includes(after.route)) this.queue.push(after.route);
        await this.navigate(route);
        continue;
      }
      const fresh = new Set(withoutRepeats(dedupeControls(after), this.memory).map(elKey).filter((k) => !beforeKeys.has(k) && !seen.has(k)));
      const opened = after.dialogOpen && !before.dialogOpen;
      const changed = snapSignature(after) !== snapSignature(before);
      if (fresh.size && depth < MAX_DEPTH) await this.exploreState(after, route, depth + 1, seen, cov, fresh);
      else for (const k of fresh) { const e = this.find(k); if (e) { seen.add(k); cov.found++; this.skip(cov, elLabel(e), `deeper than ${MAX_DEPTH} clicks`); } }
      if (opened) await this.checkEscape(route, label, cov);
      if (changed && snapSignature(this.current) !== snapSignature(before)) await this.navigate(route);
    }
  }

  /** A dialog that a click opened must close with Escape. */
  private async checkEscape(route: string, opener: string, cov: RouteCoverage): Promise<void> {
    await this.snapshot();
    if (!this.current.dialogOpen || !this.d.bridge.has("ui_press")) return;
    const t0 = this.d.now();
    await this.d.bridge.call("ui_press", { key: "Escape", value: "Escape" });
    await this.d.sleep(SETTLE_MS);
    const closed = !(await this.snapshot()).dialogOpen;
    this.d.sink.action({ phase: this.phase, kind: "check", route, target: `Escape closes the dialog opened by "${opener}"`, via: "bridge", status: closed ? "passed" : "failed", durationMs: this.d.now() - t0, detail: closed ? "Dialog closed" : "Dialog stayed open" });
    if (closed) this.out.passed++;
    else {
      this.out.failed++;
      await this.fail({ title: `Dialog opened by "${opener}" on ${route} does not close with Escape`, route, target: opener, expected: "Escape closes the dialog", actual: "The dialog stayed open", severity: "medium", reproSteps: [`Open ${route}`, `Click "${opener}"`, "Press Escape"] }, cov);
    }
  }

  private coverage(route: string): RouteCoverage {
    let cov = this.out.routes.find((r) => r.route === route);
    if (!cov) {
      cov = { route, visited: false, found: 0, clicked: 0, notReached: [], failures: 0, overflow: {} };
      this.out.routes.push(cov);
    }
    return cov;
  }

  /** Sign out, disconnect, quit and close come last. After each, the app is read again. */
  private async runDeferred(home: string): Promise<void> {
    for (let i = 0; i < this.deferred.length; i++) {
      this.check();
      const item = this.deferred[i]!;
      const cov = this.coverage(item.route);
      const limit = this.budgetLeft();
      if (limit) { this.skip(cov, item.label, limit); continue; }
      try {
        await this.navigate(item.route);
        const got = await this.reveal(item.key, item.route);
        if (!got) { this.skip(cov, item.label, "not on screen when its turn came (run-ending controls go last)"); continue; }
        await this.act(got.el, item.route, cov, got.force);
        await this.snapshot();
        await this.navigate(home);
      } catch (e) {
        if (e instanceof RunStopped) throw e;
        this.out.notes.push(`The app stopped answering after the run-ending control "${item.label}": ${(e as Error).message.slice(0, 160)}`);
        for (const rest of this.deferred.slice(i + 1)) this.skip(this.coverage(rest.route), rest.label, "the app stopped answering after an earlier run-ending control");
        break;
      }
    }
  }

  async run(): Promise<ExploreOutcome> {
    this.started = this.d.now();
    try {
      await this.newErrors(); // baseline: errors from before the run are not blamed on it
      await this.snapshot();
      await this.handleSignIn();
      const first = this.current;
      const home = first.route;
      if (first.legacy) this.out.notes.push("The app sent the older text-only snapshot: no refs, hidden controls or dialog data.");
      this.queue.push(home, ...first.routes.filter((r) => r !== home));
      for (let i = 0; i < this.queue.length; i++) {
        this.check();
        const route = this.queue[i]!;
        const cov = this.coverage(route);
        const limit = i >= MAX_ROUTES ? `route limit of ${MAX_ROUTES} reached` : this.budgetLeft();
        if (limit) { cov.notReached.push({ label: route, reason: limit }); this.d.sink.route(cov); continue; }
        if (i > 0 && !(await this.navigate(route))) { cov.notReached.push({ label: route, reason: "the route could not be opened" }); this.d.sink.route(cov); continue; }
        cov.visited = true;
        this.routeActions = 0;
        const base = this.current;
        if (base.truncated) this.out.notes.push(`The app cut off the element list on ${route || "the first screen"}.`);
        this.out.snapshots.set(route, base);
        for (const r of base.routes) if (!this.queue.includes(r)) this.queue.push(r);
        await this.exploreState(base, route, 0, new Set(), cov);
        this.d.sink.route(cov);
      }
      await this.runDeferred(home);
    } finally {
      this.out.hidden = [...this.hidden.values()];
    }
    return this.out;
  }
}
