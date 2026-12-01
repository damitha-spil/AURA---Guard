// The capability catalogue is generated from what is registered (actions, tools, agents, skills), "what can you do" is
// answered from it, every action names a route that still exists, and the owner's switches default to off.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PREBUILT_AGENTS } from "../src/agents/registry.ts";
import { ACTION_DEFS, buildCatalogue, describeCapabilities } from "../src/chat/actions/catalogue.ts";
import { ALL_TOOLS, prepareToolCall, runToolCall, toolCatalogue } from "../src/chat/actions/tool-host.ts";
import { DEFAULT_TOOL_SETTINGS, loadToolSettings, saveToolSettings } from "../src/chat/actions/tool-settings.ts";
import { TOOL_GROUPS } from "../src/chat/actions/tool-types.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import { GUARD_ROOT } from "../src/config.ts";
import { listSkills } from "../src/roles/skills.ts";
import { tmpCfg } from "./chat-helpers.ts";

const cfgWithRoot = () => ({ ...tmpCfg(), root: GUARD_ROOT });

test("the catalogue holds every registered action, tool, agent and skill", () => {
  const cfg = cfgWithRoot();
  const cat = buildCatalogue(cfg);
  for (const a of ACTION_DEFS) assert.ok(cat.some((c) => c.id === a.id && c.kind === "action"), a.id);
  for (const t of ALL_TOOLS) assert.ok(cat.some((c) => c.id === `tool:${t.id}`), t.id);
  for (const a of PREBUILT_AGENTS) assert.ok(cat.some((c) => c.id === `agent:${a.id}`), a.id);
  const skills = listSkills(GUARD_ROOT);
  assert.ok(skills.length > 10);
  assert.equal(cat.filter((c) => c.kind === "skill").length, skills.length);
  assert.ok(cat.some((c) => c.id === "skill:understand-repo-first"), "the understand-repo-first skill is listed");
  assert.equal(new Set(cat.map((c) => c.id)).size, cat.length, "no duplicate ids");
});

test("the tool groups match Aura's and every tool has a group, a risk and a plain description", () => {
  const wanted: Record<string, string[]> = {
    files: ["list_dir", "read_file", "read_document", "search_files", "write_file", "patch"],
    documents: ["create_csv", "create_excel", "create_pdf", "create_pptx", "create_word", "preview_file"],
    web: ["web_fetch", "web_search", "browser_render"],
    terminal: ["run_shell", "process_start", "process_manage"],
    memory: ["memory", "memory_save", "memory_search", "knowledge_search", "knowledge_update", "knowledge_forget", "memory_backup"],
    skills: ["skills_list", "skill_view", "skill_manage"],
    visual: ["show_chart", "show_diagram"],
    clarify: ["clarify"],
  };
  assert.deepEqual(TOOL_GROUPS.map((g) => g.id).sort(), Object.keys(wanted).sort());
  for (const [group, ids] of Object.entries(wanted)) {
    const have = ALL_TOOLS.filter((t) => t.group === group).map((t) => t.id);
    for (const id of ids) assert.ok(have.includes(id), `${group}/${id}`);
  }
  const ownData = new Set(["memory_save", "process_manage"]);
  for (const t of ALL_TOOLS) {
    assert.ok(t.description.length > 15 && t.more.length > 15, t.id);
    assert.ok(t.risk === "read" || t.risk === "changes-data", t.id);
    if (t.risk === "changes-data" && !ownData.has(t.id)) assert.equal(t.confirm, true, `${t.id} changes data, so it asks first`);
    if (t.risk === "read") assert.equal(t.confirm, false, t.id);
  }
  assert.equal(new Set(ALL_TOOLS.map((t) => t.id)).size, ALL_TOOLS.length);
});

test("what can you do is answered from the catalogue, grouped", () => {
  const cat = buildCatalogue(cfgWithRoot());
  const text = describeCapabilities(cat);
  for (const heading of ["Test an app", "Pull requests", "Defects, tasks and notes", "Health and tools"]) assert.ok(text.includes(`**${heading}**`), heading);
  for (const a of ACTION_DEFS.filter((x) => x.group !== "files" && x.group !== "agents")) assert.ok(text.includes(a.title), a.title);
  for (const a of PREBUILT_AGENTS) assert.ok(text.includes(`@${a.id}`), a.id);
  assert.ok(text.includes(`${ALL_TOOLS.length} tools`), "the tool count comes from the registry");
  assert.match(text, /A question never starts work/);
  // Not a fixed paragraph: take a group out of the catalogue and it is gone from the answer.
  const noPulls = describeCapabilities(cat.filter((c) => c.group !== "pulls"));
  assert.ok(!noPulls.includes("Pull requests"));
  const focused = describeCapabilities(cat, { focus: "qa" });
  assert.match(focused, /about that/);
  assert.ok(focused.includes("Run the QA Lab") && !focused.includes("List pull requests"));
});

test("every action names a route that still exists in the server code", () => {
  const dirs = [join(GUARD_ROOT, "engine", "src", "server"), join(GUARD_ROOT, "engine", "src", "prs")];
  const code = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(d, f), "utf8"))).join("\n");
  for (const a of ACTION_DEFS) {
    if (a.route === "chat") continue;
    const path = a.route.split(" ")[1]!;
    const statics = path.split("/").filter((s) => s && !s.startsWith(":"));
    const prefix = `/${statics.slice(0, 3).join("/")}`;
    assert.ok(code.includes(prefix) || code.includes(`"${prefix}`) || code.includes(statics.slice(0, 2).join("/")), `${a.id}: ${a.route}`);
    const last = statics.at(-1)!;
    assert.ok(code.includes(last), `${a.id}: ${last}`);
  }
});

test("the owner's switches are off by default and a tool that needs one is off until it is on", async () => {
  const cfg = tmpCfg();
  assert.deepEqual(loadToolSettings(cfg.dataDir), DEFAULT_TOOL_SETTINGS);
  const off = toolCatalogue(loadToolSettings(cfg.dataDir));
  const flat = off.flatMap((g) => g.tools);
  for (const t of flat.filter((x) => x.gate)) assert.equal(t.state, "off", t.id);
  assert.ok(flat.filter((x) => x.gate === "network").length === 3 && flat.filter((x) => x.gate === "shell").length === 3);
  assert.ok(flat.filter((x) => !x.gate).every((t) => t.state === "on"));

  // The host refuses a gated tool without running it.
  const ctx = makeToolCtx(cfg, { deps: { native: { transport: async () => { throw new Error("the network must not be touched"); }, resolve: async () => ["93.184.216.34"] } } });
  const web = await runToolCall("web_fetch", { url: "https://example.com/" }, ctx);
  assert.equal(web.ok, false);
  assert.match(web.text, /off/i);
  const prep = await prepareToolCall("run_shell", { command: "git status" }, ctx);
  assert.equal(prep.ok, false);

  assert.equal(saveToolSettings(cfg.dataDir, { autoReadOnlyCommands: true }).autoReadOnlyCommands, false, "auto read-only needs Terminal on first");
  const on = saveToolSettings(cfg.dataDir, { network: true, shell: true, autoReadOnlyCommands: true, junk: 1 });
  assert.deepEqual(on, { network: true, shell: true, autoReadOnlyCommands: true });
  assert.equal(saveToolSettings(cfg.dataDir, { shell: false }).autoReadOnlyCommands, false);
  const after = toolCatalogue(loadToolSettings(cfg.dataDir)).flatMap((g) => g.tools);
  assert.ok(after.filter((t) => t.gate === "network").every((t) => t.state === "on"));
  assert.ok(after.filter((t) => t.gate === "shell").every((t) => t.state === "off"));
});
