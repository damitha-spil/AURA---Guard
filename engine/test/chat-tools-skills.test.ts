// Chat tools, group "skills": list and view, and skill_manage with confirmation, a diff, archive instead of delete.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generatedSkillsDir } from "../src/agents/creations.ts";
import { SKILL_TOOLS, unifiedDiff } from "../src/chat/actions/tools-skills.ts";
import { ToolRefusal } from "../src/chat/actions/tool-types.ts";
import type { ToolDef } from "../src/chat/actions/tool-types.ts";
import { makeToolCtx } from "../src/chat/actions/workspace.ts";
import { fakeSecret, tmpCfg } from "./chat-helpers.ts";

const tool = (id: string): ToolDef => SKILL_TOOLS.find((t) => t.id === id)!;
const create = { action: "create", name: "check-release-notes", description: "How to check release notes", body: "1. Read the notes.\n2. Compare with the commits." };

function shippedSkill(root: string, name: string): void {
  const dir = join(root, "plugin", "aura-guard", "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: A shipped sample skill\n---\n\nShipped body.\n`);
}

test("risk and confirmation of the skills group", () => {
  assert.deepEqual(SKILL_TOOLS.map((t) => `${t.id}:${t.risk}:${t.confirm}`), ["skills_list:read:false", "skill_view:read:false", "skill_manage:changes-data:true"]);
});

test("skills_list and skill_view show shipped and local skills", async () => {
  const cfg = tmpCfg();
  shippedSkill(cfg.root, "qa-sample");
  await tool("skill_manage").run(create, makeToolCtx(cfg, { confirmed: true }));
  const ctx = makeToolCtx(cfg);
  const list = await tool("skills_list").run({}, ctx);
  assert.match(list.text, /qa-sample/);
  assert.match(list.text, /check-release-notes \(core, made on this computer\)/);
  const view = await tool("skill_view").run({ name: "qa-sample" }, ctx);
  assert.match(view.text, /Shipped body/);
  const none = await tool("skill_view").run({ name: "no-such-skill" }, ctx);
  assert.equal(none.ok, false);
});

test("skill_manage needs confirmation, shows a diff, and writes only in the local folder by default", async () => {
  const cfg = tmpCfg();
  const prep = await tool("skill_manage").prepare!(create, makeToolCtx(cfg));
  assert.match(prep.where, /local skills folder/);
  assert.match(prep.diff ?? "", /\+ 1\. Read the notes\./);
  await assert.rejects(() => tool("skill_manage").run(create, makeToolCtx(cfg)), ToolRefusal);
  assert.ok(!existsSync(join(generatedSkillsDir(cfg.dataDir), "check-release-notes")), "nothing was written before confirmation");
  const r = await tool("skill_manage").run(create, makeToolCtx(cfg, { confirmed: true }));
  assert.equal(r.ok, true);
  const file = join(generatedSkillsDir(cfg.dataDir), "check-release-notes", "SKILL.md");
  assert.match(readFileSync(file, "utf8"), /name: check-release-notes/);
  assert.ok(!existsSync(join(cfg.root, "plugin")), "the plugin folder was not touched");
  await assert.rejects(async () => tool("skill_manage").prepare!(create, makeToolCtx(cfg)), ToolRefusal, "create twice is refused");

  const update = { action: "update", name: "check-release-notes", body: "1. Read the notes.\n2. Compare with the commits.\n3. Tell the owner." };
  const up = await tool("skill_manage").prepare!(update, makeToolCtx(cfg));
  assert.match(up.diff ?? "", /\+ 3\. Tell the owner\./);
  assert.ok(!(up.diff ?? "").includes("- 1. Read"), "unchanged lines are not shown as removed");
  await tool("skill_manage").run(update, makeToolCtx(cfg, { confirmed: true }));
  assert.match(readFileSync(file, "utf8"), /Tell the owner/);
  assert.match(readFileSync(file, "utf8"), /description: How to check release notes/, "the description was kept");
});

test("archive moves the skill into _archive and deletes nothing", async () => {
  const cfg = tmpCfg();
  await tool("skill_manage").run(create, makeToolCtx(cfg, { confirmed: true }));
  const args = { action: "archive", name: "check-release-notes" };
  await assert.rejects(() => tool("skill_manage").run(args, makeToolCtx(cfg)), ToolRefusal);
  const now = (): Date => new Date("2026-12-01T10:00:00.000Z");
  await tool("skill_manage").run(args, makeToolCtx(cfg, { confirmed: true, deps: { now } }));
  const base = generatedSkillsDir(cfg.dataDir);
  assert.ok(!existsSync(join(base, "check-release-notes")));
  const archived = readdirSync(join(base, "_archive"));
  assert.equal(archived.length, 1);
  assert.ok(existsSync(join(base, "_archive", archived[0]!, "SKILL.md")));
  await assert.rejects(async () => tool("skill_manage").prepare!(args, makeToolCtx(cfg)), ToolRefusal, "an archived skill is no longer there to archive");
});

test("a bad name, a secret and an oversized body are refused", async () => {
  const cfg = tmpCfg();
  const ctx = makeToolCtx(cfg, { confirmed: true });
  for (const name of ["../escape", "Bad Name", "a/b", "-start", ""]) {
    await assert.rejects(async () => tool("skill_manage").prepare!({ ...create, name }, ctx), ToolRefusal, name);
  }
  await assert.rejects(async () => tool("skill_manage").prepare!({ ...create, body: `use ${fakeSecret()}` }, ctx), ToolRefusal);
  await assert.rejects(async () => tool("skill_manage").prepare!({ ...create, body: "x".repeat(8001) }, ctx), ToolRefusal);
  await assert.rejects(async () => tool("skill_manage").prepare!({ ...create, action: "delete" }, ctx), ToolRefusal);
});

test("scope plugin changes a shipped skill only when asked, and says so loudly", async () => {
  const cfg = tmpCfg();
  shippedSkill(cfg.root, "qa-sample");
  const args = { action: "update", name: "qa-sample", scope: "plugin", body: "New shipped body." };
  const prep = await tool("skill_manage").prepare!(args, makeToolCtx(cfg));
  assert.match(prep.what, /THIS CHANGES A SHIPPED SKILL/);
  assert.match(prep.where, /shipped with REO/);
  assert.match(prep.diff ?? "", /\+ New shipped body\./);
  // Without the scope the same name is not a local skill, so nothing shipped can change by accident.
  await assert.rejects(async () => tool("skill_manage").prepare!({ ...args, scope: undefined }, makeToolCtx(cfg)), ToolRefusal);
  // A local skill cannot take the name of a shipped one.
  await assert.rejects(async () => tool("skill_manage").prepare!({ ...create, name: "qa-sample" }, makeToolCtx(cfg)), ToolRefusal);
  await tool("skill_manage").run(args, makeToolCtx(cfg, { confirmed: true }));
  assert.match(readFileSync(join(cfg.root, "plugin", "aura-guard", "skills", "qa-sample", "SKILL.md"), "utf8"), /New shipped body/);
});

test("unifiedDiff shows only changed lines", () => {
  assert.equal(unifiedDiff("a\nb\nc", "a\nB\nc"), "- b\n+ B");
  assert.equal(unifiedDiff("", "x"), "+ x");
  assert.equal(unifiedDiff("same", "same"), "(no change)");
});
