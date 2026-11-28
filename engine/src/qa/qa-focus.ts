// What a UI run should not repeat, and when it must stop and wait for a person. Shared by Full QA and
// the autonomous run.

import { elKey, isPassword } from "./full-qa-types.ts";
import type { Snap, SnapEl } from "./full-qa-types.ts";

/** How long a run waits for the owner to sign in before it goes on without it. */
export const SIGN_IN_WAIT_MS = 5 * 60_000;
export const SIGN_IN_POLL_MS = 3_000;

export const SIGN_IN_MESSAGE = "Sign-in needed. Type it yourself in the app and sign in. REO is waiting and will continue testing. (Cancel the sign-in to skip that part.)";

/** What has been tried already, across every page of one run. */
export interface RunMemory { done: Set<string> }
export const newRunMemory = (): RunMemory => ({ done: new Set() });

/**
 * A list of records (chat history, for example) needs one sample of each kind of control, not every row:
 * every click can change real data. A control in the sidebar or navigation is the same one on every page.
 */
function repeatKey(e: SnapEl): string | null {
  if (e.list) return `list:${e.list}:${e.tag}:${e.role ?? ""}:${e.text ? "row" : "button"}`;
  if (e.shared) return `shared:${elKey(e)}`;
  return null;
}
export const isRepeat = (e: SnapEl, m: RunMemory): boolean => {
  const k = repeatKey(e);
  return k !== null && m.done.has(k);
};
export function remember(e: SnapEl, m: RunMemory): void {
  const k = repeatKey(e);
  if (k) m.done.add(k);
}
/** Drops repeats, including a second row of the same list on this very screen. */
export function withoutRepeats(controls: SnapEl[], m: RunMemory): SnapEl[] {
  const here = new Set<string>();
  return controls.filter((e) => {
    if (isRepeat(e, m)) return false;
    const k = repeatKey(e);
    if (k === null) return true;
    if (here.has(k)) return false;
    here.add(k);
    return true;
  });
}

/** The app says it is asking to sign in, or a password field stands next to a sign-in button. */
export function isSignInScreen(s: Snap): boolean {
  if (s.signIn !== undefined) return s.signIn;
  const shown = s.elements.filter((e) => !e.hidden);
  return shown.some(isPassword) && shown.some((e) => /^(?:sign[ -]?in|log[ -]?in|unlock)$/i.test((e.text ?? e.ariaLabel ?? "").trim()));
}

export interface SignInWait {
  /** Reads the app again. REO only looks while it waits: it never types or clicks. */
  look: () => Promise<Snap>;
  sleep: (ms: number) => Promise<void>;
  /** Throws when the run was stopped. */
  check: () => void;
  /** The message to show while waiting, then null when the waiting ends. */
  tell: (message: string | null) => void;
}

export async function waitForSignIn(w: SignInWait): Promise<"cleared" | "timeout"> {
  w.tell(SIGN_IN_MESSAGE);
  try {
    for (let waited = 0; waited < SIGN_IN_WAIT_MS; waited += SIGN_IN_POLL_MS) {
      await w.sleep(SIGN_IN_POLL_MS);
      w.check();
      if (!isSignInScreen(await w.look())) return "cleared";
    }
    return "timeout";
  } finally {
    w.tell(null);
  }
}
