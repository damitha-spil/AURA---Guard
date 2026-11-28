import { test } from "node:test";
import assert from "node:assert/strict";
import { isRepeat, isSignInScreen, newRunMemory, remember, SIGN_IN_POLL_MS, SIGN_IN_WAIT_MS, waitForSignIn, withoutRepeats } from "../src/qa/qa-focus.ts";
import { parseSnapshot } from "../src/qa/full-qa-types.ts";
import type { Snap, SnapEl } from "../src/qa/full-qa-types.ts";

const snap = (elements: Record<string, unknown>[], extra: Record<string, unknown> = {}): Snap =>
  parseSnapshot({ structuredContent: { route: "#/home", elements, ...extra } });

test("one old chat row and one row menu stand for the whole history; New chat is its own button", () => {
  const rows: SnapEl[] = ["tell me a story", "hi", "hey"].flatMap((t) => [
    { tag: "button", text: t, list: "chat-history", shared: true },
    { tag: "button", ariaLabel: `Options for ${t}`, list: "chat-history", shared: true },
  ]);
  const newChat: SnapEl = { tag: "button", text: "New chat", shared: true };
  const m = newRunMemory();
  assert.deepEqual(withoutRepeats([newChat, ...rows], m).map((e) => e.text ?? e.ariaLabel), ["New chat", "tell me a story", "Options for tell me a story"]);
  remember(rows[0]!, m);
  remember(newChat, m);
  assert.equal(isRepeat(rows[2]!, m), true, "another chat is the same test");
  assert.equal(isRepeat(newChat, m), true, "the sidebar is the same on the next page");
  assert.equal(isRepeat({ tag: "button", text: "Save" }, m), false, "page controls are never merged");
});

test("sign-in: the app's own flag wins; otherwise a password field beside a sign-in button", () => {
  const field = { tag: "input", type: "password", name: "Passphrase" };
  assert.equal(isSignInScreen(snap([field, { tag: "button", text: "Sign in" }])), true);
  assert.equal(isSignInScreen(snap([field, { tag: "button", text: "Save key" }])), false);
  assert.equal(isSignInScreen(snap([{ tag: "button", text: "Sign in" }])), false);
  assert.equal(isSignInScreen(snap([field, { tag: "button", text: "Sign in" }], { signIn: false })), false, "an API key box is not a sign-in");
  assert.equal(isSignInScreen(snap([], { signIn: true })), true);
});

test("waiting only looks, ends when the sign-in closes, and gives up after the limit", async () => {
  const told: (string | null)[] = [];
  let looks = 0;
  const base = { sleep: async () => {}, check: () => {}, tell: (m: string | null) => told.push(m) };
  assert.equal(await waitForSignIn({ ...base, look: async () => snap([], { signIn: ++looks < 3 }) }), "cleared");
  assert.equal(looks, 3);
  assert.match(told[0]!, /Type it yourself/);
  assert.equal(told.at(-1), null);
  looks = 0;
  assert.equal(await waitForSignIn({ ...base, look: async () => { looks++; return snap([], { signIn: true }); } }), "timeout");
  assert.equal(looks, Math.ceil(SIGN_IN_WAIT_MS / SIGN_IN_POLL_MS));
  await assert.rejects(waitForSignIn({ ...base, check: () => { throw new Error("stopped"); }, look: async () => snap([]) }), /stopped/);
});
