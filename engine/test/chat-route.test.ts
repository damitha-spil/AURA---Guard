// The screen's own routing. Only an explicit @role mention followed by an instruction starts the agent swarm.
// A question or a complaint never does: "can you QA something?" and "i havent told you to QA yet i just asked"
// once launched the swarm QA agent because a word list matched "qa " anywhere in the message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const web = join(import.meta.dirname, "..", "..", "web", "src");
// Loaded by path: web/ is outside the engine's TypeScript project.
const { isSwarmMission } = (await import(pathToFileURL(join(web, "lib", "chat-route.ts")).href)) as {
  isSwarmMission: (q: string, o: { withFiles: boolean; slash: string | null; runner: boolean }) => boolean;
};
const plain = { withFiles: false, slash: null, runner: false };

test("questions, complaints and plain requests go to the chat server, not the swarm", () => {
  for (const q of [
    "can you QA something?", "i havent told you to QA yet i just asked", "what can you do?", "how do I QA the app?", "I didn't ask you to run QA",
    "run full QA test on AURA", "do full QA test on AURA", "full QA on aura", "test the whole aura app", "qa the orders screen", "audit the login flow", "run mission on the app",
    "yes", "no, not now",
  ]) {
    assert.equal(isSwarmMission(q, plain), false, q);
  }
});

test("an @role mention with an instruction still goes to the swarm", () => {
  for (const q of ["@qa check the orders page", "@security audit localhost backend safety", "@review analyze latest commit changes", "@qa inspect UI features and desktop crawlers", "@qe"]) {
    assert.equal(isSwarmMission(q, plain), true, q);
  }
});

test("an @role mention that asks a question or complains stays in the chat", () => {
  for (const q of ["@qa can you QA something?", "@qa what can you do?", "@qa i havent told you to QA yet"]) {
    assert.equal(isSwarmMission(q, plain), false, q);
  }
  assert.equal(isSwarmMission("@qa check the orders page", { ...plain, withFiles: true }), false);
});

test("the chat screen uses this routing function", () => {
  assert.match(readFileSync(join(web, "views", "WorkspaceView.tsx"), "utf8"), /const isMission = !choice && isSwarmMission\(q, /);
});
