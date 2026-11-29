// What to say while a reply is running and nothing new has arrived for a while. Pure, so it can be tested.

/** How long without an event before REO says it is still working. */
export const SLOW_AFTER_MS = 10_000;

/** `engineOk` is false only when a check of the engine got no answer; null means it was not checked yet. */
export function slowNotice(quietMs: number, step: string, engineOk: boolean | null): string | null {
  if (quietMs < SLOW_AFTER_MS) return null;
  if (engineOk === false) return "The engine is not answering right now. You can keep waiting, or press Stop and check that SPIL REO is still running.";
  return `Still working: ${step || "waiting for the first step"}`;
}
