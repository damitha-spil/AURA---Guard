import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDefects } from "../src/defects/store.ts";
import { probeExternalMcpServer, upsertExternalMcpServer } from "../src/plugins/mcp-hub.ts";
import type { McpConnectFn } from "../src/plugins/mcp-hub.ts";
import {
  autonomousAppMcpExplore,
  deleteAppQaSuite,
  listAppQaSuites,
  runAppMcpQaSuite,
  upsertAppQaSuite,
} from "../src/qa/app-mcp-qa.ts";
import type { GuardConfig } from "../src/types.ts";

function makeCfg(dir: string): GuardConfig {
  return { root: dir, dataDir: dir, repos: [] } as unknown as GuardConfig;
}

test("Target App MCP Selenium QA runs suites, resolves selectors, and logs defects on failed assertions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reo-app-mcp-qa-"));
  try {
    const cfg = makeCfg(dir);
    const srv = upsertExternalMcpServer(dir, {
      name: "SPIL AURA Dev",
      transport: "http",
      url: "http://127.0.0.1:4321/mcp",
    });

    const called: Array<{ name: string; args: Record<string, unknown> }> = [];
    const fakeConnect: McpConnectFn = async () => ({
      listTools: async () => ({
        tools: [
          { name: "ui_snapshot", description: "List DOM/ARIA controls" },
          { name: "ui_click", description: "Click element" },
          { name: "ui_type", description: "Type into input" },
          { name: "ui_assert_text", description: "Assert visible text" },
          { name: "ui_screenshot", description: "Take screenshot" },
        ],
      }),
      callTool: async ({ name, arguments: args }) => {
        called.push({ name, args: args ?? {} });
        if (name === "ui_snapshot") {
          return { content: [{ type: "text", text: '<button data-testid="new-order-btn">New Order</button>' }] };
        }
        if (name === "ui_assert_text") {
          return { content: [{ type: "text", text: "Order Draft Ready" }] };
        }
        return { content: [{ type: "text", text: `ok:${name}` }] };
      },
      close: async () => {},
    });

    await probeExternalMcpServer(dir, srv.id, fakeConnect);

    const suite = upsertAppQaSuite(dir, {
      name: "Create Order Smoke",
      serverId: srv.id,
      selectors: { newOrderBtn: '[data-testid="new-order-btn"]' },
      steps: [
        { id: "s1", action: "click", label: "Open new order", target: "newOrderBtn" },
        { id: "s2", action: "assert_text", label: "Verify draft ready", value: "Order Draft Ready" },
        { id: "s3", action: "screenshot", label: "Capture evidence" },
      ],
    });
    assert.equal(listAppQaSuites(dir).length, 1);

    const passRes = await runAppMcpQaSuite(cfg, { suiteId: suite.id }, { connectFn: fakeConnect });
    assert.equal(passRes.ok, true);
    assert.equal(passRes.passed, 3);
    assert.equal(passRes.failed, 0);
    assert.equal(called[0]!.name, "ui_click");
    assert.equal(called[0]!.args["selector"], '[data-testid="new-order-btn"]');

    // Failed assertion records a defect automatically
    const failRes = await runAppMcpQaSuite(
      cfg,
      {
        suite: {
          name: "Broken Assertion",
          description: "",
          serverId: srv.id,
          selectors: {},
          steps: [{ id: "f1", action: "assert_text", label: "Check missing text", value: "NonExistentBanner" }],
        },
      },
      { connectFn: fakeConnect },
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.failed, 1);
    assert.equal(failRes.defectIds.length, 1);
    assert.equal(listDefects(dir).length, 1);

    // Autonomous exploration inspects snapshot data-testid and clicks it
    const autoRes = await autonomousAppMcpExplore(cfg, { serverId: srv.id, maxSteps: 3 }, { connectFn: fakeConnect });
    assert.equal(autoRes.ok, true);
    assert.ok(autoRes.steps.some((s) => s.toolUsed === "ui_click" && s.target === '[data-testid="new-order-btn"]'));

    assert.equal(deleteAppQaSuite(dir, suite.id), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
