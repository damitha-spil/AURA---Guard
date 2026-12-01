// One place that knows which QA Lab run can be stopped, so Stop works the same whether the run was started from the
// QA Lab panel (qa-lab-routes.ts) or from the chat (chat/actions/run.ts).

let active: AbortController | null = null;

export function setActiveLabStop(c: AbortController | null): void { active = c; }
/** Stops the run that is going. Returns false when none is. */
export function stopActiveLab(): boolean {
  if (!active) return false;
  active.abort();
  return true;
}
export const labCanStop = (): boolean => active !== null;
