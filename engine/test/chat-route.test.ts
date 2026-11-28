// The screen's own routing. A Full QA request must reach the chat server: it once went to the agent
// swarm because it contains "qa ", and the swarm showed PASS without testing anything.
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

test("full QA requests go to the chat server, not the swarm", () => {
  for (const q of ["run full QA test on AURA", "do full QA test on AURA", "full QA on aura", "run full selenium and playwright tests on AURA", "test the whole aura app"]) {
    assert.equal(isSwarmMission(q, plain), false, q);
  }
});

test("swarm requests still go to the swarm", () => {
  for (const q of ["@qa check the orders page", "run mission on the app", "audit the login flow", "qa the orders screen"]) {
    assert.equal(isSwarmMission(q, plain), true, q);
  }
});

test("the chat screen uses this routing function", () => {
  assert.match(readFileSync(join(web, "views", "WorkspaceView.tsx"), "utf8"), /const isMission = isSwarmMission\(q, /);
});
