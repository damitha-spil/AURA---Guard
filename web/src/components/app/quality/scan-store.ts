// The one running scan, kept outside the screen. Leaving the Code Quality page or switching branch must not
// abort a scan on the engine, so the request and its Cancel button live here and not in a component.
// Only the Cancel button aborts. Reloading the whole window still closes the request.
import * as React from "react";
import { confirmedStream } from "@/lib/confirmed-post";
import { applyScanEvent, endScan, errorTextOf, newScanState, type ScanState } from "@/lib/code-quality-types";

let state: ScanState | null = null;
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function set(next: ScanState): void {
  state = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useScan(): ScanState | null {
  return React.useSyncExternalStore(subscribe, () => state);
}

export function startScan(repoId: string, branch: string, network: { semgrep: boolean; osv: boolean }): void {
  if (state?.running) return;
  const ac = new AbortController();
  controller = ac;
  set(newScanState(repoId, branch));
  const body = { repoId, branch, ...(network.semgrep || network.osv ? { network } : {}) };
  const update = (fn: (s: ScanState) => ScanState): void => {
    // Events of an older request never change a newer scan.
    if (controller === ac && state) set(fn(state));
  };
  void confirmedStream("/api/code-quality/scan", body, (ev) => update((s) => applyScanEvent(s, ev)), ac.signal).then(
    () => update((s) => endScan(s, null)),
    (e: unknown) => update((s) => endScan(s, errorTextOf(e instanceof Error ? e.message : ""))),
  );
}

export function cancelScan(): void {
  if (!state?.running || !controller) return;
  set({ ...state, cancelled: true });
  controller.abort();
}
