import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuardServer, COOKIE_NAME } from "../src/server/server.ts";
import {
  ackLiveAction,
  createLivePage,
  deleteLiveDisplay,
  deleteLivePage,
  getLivePage,
  listLiveActions,
  listLiveDisplays,
  listLivePages,
  pairLiveDisplay,
  patchLivePageState,
  pushPageToDisplays,
  recordLiveAction,
  renderLivePageDocument,
  sayOnLivePage,
  updateLiveDisplay,
} from "../src/live-pages/store.ts";
import { renderSandboxedLivePageHtml } from "../src/live-pages/sdk.ts";
import { fixtureUiDir, seed, tmpCfg } from "./chat-helpers.ts";

const TOKEN = "t".repeat(48);
const usage = { input_tokens: 1, output_tokens: 1 };

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function http(
  port: number,
  o: { path: string; method?: string; headers?: Record<string, string>; body?: string },
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: o.path,
        method: o.method ?? "GET",
        headers: { Host: `127.0.0.1:${port}`, ...o.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

async function startServer() {
  const cfg = tmpCfg();
  const db = seed();
  const server: Server = createGuardServer(cfg, {
    token: TOKEN,
    uiDir: fixtureUiDir(),
    complete: async () => ({ text: "ok", usage }),
    openIndex: () => ({ db, release: () => {} }),
    runProcess: async () => ({ code: 0, stdout: "ok", stderr: "" }),
    commandTable: async () => new Set(["qa"]),
    backendInfo: async () => ({ wanted: "auto", picked: "claude-cli", label: "Claude plan" }),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const auth = { Cookie: `${COOKIE_NAME}=${TOKEN}` };
  return {
    cfg,
    port,
    auth,
    get: (path: string, headers: Record<string, string> = auth) =>
      http(port, { path, method: "GET", headers }),
    post: (path: string, obj: unknown) =>
      http(port, {
        path,
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify(obj),
      }),
    patch: (path: string, obj: unknown) =>
      http(port, {
        path,
        method: "PATCH",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify(obj),
      }),
    stop: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}

test("live-pages store: create, patch state, say, action queue, ack, and masking", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "reo-live-pages-"));
  try {
    const fakeToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const created = createLivePage(dataDir, {
      id: "pr-board-1",
      templateId: "pr-review-board",
      title: `PR Review ${fakeToken}`,
      state: { pr: "#42", tokenLeak: fakeToken },
      say: `Checking ${fakeToken}`,
    });

    assert.equal(created.id, "pr-board-1");
    assert.ok(!created.title.includes(fakeToken), "secret in title must be masked");
    assert.ok(!created.say.includes(fakeToken), "secret in say must be masked");
    assert.ok(!String(created.state.tokenLeak).includes(fakeToken), "secret in state must be masked");
    assert.equal(created.revision, 1);

    const fetched = getLivePage(dataDir, "pr-board-1");
    assert.ok(fetched);
    assert.equal(listLivePages(dataDir).length, 1);

    const patched = patchLivePageState(dataDir, "pr-board-1", { status: "approved" });
    assert.ok(patched);
    assert.equal(patched.revision, 2);
    assert.equal(patched.state.status, "approved");

    const said = sayOnLivePage(dataDir, "pr-board-1", "Ready for signoff");
    assert.ok(said);
    assert.equal(said.say, "Ready for signoff");

    const rec = recordLiveAction(dataDir, "pr-board-1", {
      action: "approve",
      data: { reviewer: "qa-lead" },
      stateRevision: 1,
    });
    assert.equal(rec.action.status, "pending");
    assert.equal(listLiveActions(dataDir, { pageId: "pr-board-1", status: "pending" }).length, 1);

    const acked = ackLiveAction(dataDir, rec.action.id, { failed: false, note: "Merged" });
    assert.ok(acked);
    assert.equal(acked.status, "acked");
    assert.equal(acked.note, "Merged");

    assert.equal(deleteLivePage(dataDir, "pr-board-1"), true);
    assert.equal(getLivePage(dataDir, "pr-board-1"), null);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("live-pages store: display pairing, lock enforcement, and agents_off", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "reo-live-displays-"));
  try {
    const p1 = createLivePage(dataDir, { id: "page-one", templateId: "blank", title: "One" });
    const p2 = createLivePage(dataDir, { id: "page-two", templateId: "blank", title: "Two" });

    const dFree = pairLiveDisplay(dataDir, { name: "Desk Monitor", agentsAllowed: true });
    const dLocked = pairLiveDisplay(dataDir, { name: "Kiosk", agentsAllowed: true });
    const dOff = pairLiveDisplay(dataDir, { name: "Private Tab", agentsAllowed: false });

    updateLiveDisplay(dataDir, dLocked.id, { lockedPageId: p1.id, activePageId: p1.id });
    assert.equal(listLiveDisplays(dataDir).length, 3);

    const push = pushPageToDisplays(dataDir, p2.id, { everywhere: true });
    assert.equal(push.pushed.length, 1);
    assert.equal(push.pushed[0]!.id, dFree.id);
    assert.equal(push.pushed[0]!.activePageId, p2.id);

    const reasons = new Map(push.skipped.map((s) => [s.displayId, s.reason]));
    assert.equal(reasons.get(dLocked.id), "locked");
    assert.equal(reasons.get(dOff.id), "agents_off");

    const html = renderLivePageDocument(dataDir, p1.id, { mode: "standalone", displayId: dLocked.id });
    assert.ok(html.includes("window.It"));
    assert.ok(html.includes("window.ReoSurface"));
    assert.ok(html.includes('"mode":"standalone"'));

    assert.equal(deleteLiveDisplay(dataDir, dOff.id), true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("live-pages sdk: escapes closing script tags in inline JSON", () => {
  const doc = renderSandboxedLivePageHtml({
    pageId: "xss-check",
    title: "XSS Check",
    html: "<div data-it-bind=\"msg\"></div>",
    initialState: { msg: "</script><script>alert(1)</script>" },
    mode: "standalone",
  });
  assert.ok(!doc.includes("</script><script>alert(1)"), "must escape closing script tag in BOOT JSON");
  assert.ok(doc.includes("\\u003c/script\\u003e"));
});

test("live-pages HTTP routes + GET /live/:id require auth and serve interactive HTML", async () => {
  const s = await startServer();
  try {
    const unauthApi = await s.get("/api/live-pages", {});
    assert.equal(unauthApi.status, 401);
    const unauthLive = await s.get("/live/any-page", {});
    assert.equal(unauthLive.status, 401);

    const createRes = await s.post("/api/live-pages", {
      id: "qa-board",
      templateId: "qa-signoff",
      title: "QA Release Gate",
      state: { build: "1.0.0", status: "pending" },
    });
    assert.equal(createRes.status, 201);

    const patchRes = await s.patch("/api/live-pages/qa-board/state", {
      patch: { status: "ready" },
    });
    assert.equal(patchRes.status, 200);
    const patchBody = JSON.parse(patchRes.body) as { revision: number; state: { status: string } };
    assert.equal(patchBody.revision, 2);
    assert.equal(patchBody.state.status, "ready");

    const sayRes = await s.post("/api/live-pages/qa-board/say", {
      message: "Please verify staging smoke test",
    });
    assert.equal(sayRes.status, 200);

    const actionRes = await s.post("/api/live-pages/qa-board/action", {
      action: "approve",
      data: { by: "qa" },
      stateRevision: 2,
    });
    assert.equal(actionRes.status, 201);
    const actionBody = JSON.parse(actionRes.body) as { action: { id: string; status: string } };
    assert.equal(actionBody.action.status, "pending");

    const ackRes = await s.post(`/api/live-pages/actions/${actionBody.action.id}/ack`, {
      failed: false,
      note: "Recorded",
    });
    assert.equal(ackRes.status, 200);

    const liveRes = await s.get("/live/qa-board");
    assert.equal(liveRes.status, 200);
    assert.ok(String(liveRes.headers["content-type"] ?? "").includes("text/html"));
    assert.ok(String(liveRes.headers["content-security-policy"] ?? "").includes("frame-ancestors 'none'"));
    assert.ok(liveRes.body.includes("window.It"));
    assert.ok(liveRes.body.includes("QA Release Gate"));
  } finally {
    await s.stop();
  }
});
