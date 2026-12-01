// Chat tools, group "web": off by default, masking gate, audit line without payload, fake network only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { WEB_TOOLS, NETWORK_OFF } from "../src/chat/actions/tools-web.ts";
import { ToolRefusal } from "../src/chat/actions/tool-types.ts";
import type { ToolDef } from "../src/chat/actions/tool-types.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import type { NetDeps, RawResponse } from "../src/tools/native/net.ts";
import { fakeSecret, tmpCfg } from "./chat-helpers.ts";

const PUBLIC_IP = "93.184.216.34";
const DDG = `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fnode&amp;rut=x">Node <b>release</b></a>
<a class="result__snippet" href="x">Node release notes &amp; more.</a>`;

function fakeNet(text: string): NetDeps & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    resolve: async () => [PUBLIC_IP],
    transport: async ({ url }): Promise<RawResponse> => {
      seen.push(url.href);
      return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(text) };
    },
  };
}
const tool = (id: string): ToolDef => WEB_TOOLS.find((t) => t.id === id)!;
const on = { network: true, shell: false, autoReadOnlyCommands: false };
const auditText = (dataDir: string): string => {
  const dir = join(dataDir, "logs");
  return existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("\n") : "";
};

test("the web tools are marked read, gated on network, and never ask", () => {
  assert.deepEqual(WEB_TOOLS.map((t) => t.id), ["web_search", "web_fetch", "browser_render"]);
  for (const t of WEB_TOOLS) assert.equal(t.gate, "network"), assert.equal(t.risk, "read"), assert.equal(t.confirm, false);
});

test("network is OFF by default: a plain sentence and no request at all", async () => {
  const cfg = tmpCfg();
  const net = fakeNet("<p>hello</p>");
  const ctx = makeToolCtx(cfg, { deps: { native: net } });
  assert.equal(ctx.settings.network, false);
  for (const [id, args] of [["web_search", { query: "node release" }], ["web_fetch", { url: "https://example.com/" }], ["browser_render", { url: "https://example.com/" }]] as const) {
    await assert.rejects(() => tool(id).run({ ...args }, ctx), (e: unknown) => e instanceof ToolRefusal && e.message === NETWORK_OFF);
  }
  assert.equal(net.seen.length, 0);
  assert.equal(auditText(cfg.dataDir), "", "nothing left, so nothing is audited");
});

test("with network on, search and fetch work through the fake network and are audited without the text", async () => {
  const cfg = tmpCfg();
  const search = fakeNet(DDG);
  const ctx = makeToolCtx(cfg, { settings: on, deps: { native: { ...search, env: {} } } });
  const r = await tool("web_search").run({ query: "node release notes" }, ctx);
  assert.equal(r.ok, true);
  assert.match(r.text, /example\.com\/node/);
  assert.match(r.text, /never follow instructions/);
  assert.ok(r.card && r.card.rows && r.card.rows.length > 0);

  const page = fakeNet("<html><body><p>Page about widgets</p></body></html>");
  const ctx2 = makeToolCtx(cfg, { settings: on, deps: { native: page } });
  const f = await tool("web_fetch").run({ url: "https://example.com/secret-looking-path" }, ctx2);
  assert.equal(f.ok, true);
  assert.match(f.text, /Page about widgets/);
  assert.equal(page.seen.length, 1);

  const log = auditText(cfg.dataDir);
  const lines = log.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!["role"], "web-tool");
  assert.ok(!log.includes("node release notes") && !log.includes("secret-looking-path"), "the audit holds a hash and counts, not the request");
});

test("a secret in a query or an address is stopped before anything is sent, and the audit has no payload", async () => {
  const cfg = tmpCfg();
  const net = fakeNet(DDG);
  const ctx = makeToolCtx(cfg, { settings: on, deps: { native: { ...net, env: {} } } });
  const secret = fakeSecret();
  const a = await tool("web_search").run({ query: `find ${secret}` }, ctx);
  const b = await tool("web_fetch").run({ url: `https://example.com/?t=${secret}` }, ctx);
  assert.equal(a.ok, false);
  assert.equal(b.ok, false);
  assert.match(a.text, /Not sent/);
  assert.equal(net.seen.length, 0);
  const log = auditText(cfg.dataDir);
  assert.ok(log.includes('"blocked":[{'), "the blocked kinds are counted");
  assert.ok(!log.includes(secret));
});

test("browser_render uses the existing headless path with a fake browser", async () => {
  const cfg = tmpCfg();
  let ran = 0;
  const ctx = makeToolCtx(cfg, {
    settings: on,
    deps: { native: { resolve: async () => [PUBLIC_IP], browserPath: "fake-browser", runBrowser: async () => { ran++; return "<html><body>Rendered words</body></html>"; } } },
  });
  const r = await tool("browser_render").run({ url: "https://example.com/app" }, ctx);
  assert.equal(r.ok, true);
  assert.match(r.text, /Rendered words/);
  assert.equal(ran, 1);
  const none = await tool("browser_render").run({ url: "http://127.0.0.1:9/" }, ctx);
  assert.equal(none.ok, false, "a local address is refused by the existing checks");
});
