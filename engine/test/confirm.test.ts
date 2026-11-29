// Outbound actions need the owner's confirmation, and spreadsheet cells cannot become formulas.
// No network. (Written, not run: the owner has not cleared a test run for this change.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Confirmations, CONFIRM_TTL_MS, ConfirmationRequired, toolNeedsConfirmation } from "../src/safety/confirm.ts";
import { executeReoTool } from "../src/tools/execute.ts";
import { csvCell } from "../src/util/csv.ts";
import { tmpCfg } from "./chat-helpers.ts";

test("confirmation: one use, bound to the exact action and arguments, and it expires", () => {
  let now = 0;
  const c = new Confirmations(() => now);
  const args = { a: 1, b: { c: "x" } };
  const t = c.issue("n8n", args);
  assert.ok(c.consume(t, "n8n", { b: { c: "x" }, a: 1 }));
  assert.equal(c.consume(t, "n8n", args), false, "used once");
  assert.equal(c.consume(c.issue("n8n", args), "composio", args), false);
  assert.equal(c.consume(c.issue("n8n", args), "n8n", { ...args, a: 2 }), false);
  const late = c.issue("n8n", args);
  now = CONFIRM_TTL_MS + 1;
  assert.equal(c.consume(late, "n8n", args), false);
});

test("confirmation: outbound and unknown tools need it, known read-only ones do not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "conf-"));
  for (const id of ["composio_execute_action", "n8n_trigger_webhook", "notify_teams", "mcp_hub_call_tool", "mcp__x__y", "something_new"]) assert.equal(toolNeedsConfirmation(dir, id), true, id);
  for (const id of ["qa_full_run_status", "n8n_list_workflows"]) assert.equal(toolNeedsConfirmation(dir, id), false, id);
  assert.equal(toolNeedsConfirmation(dir, "knowledge_provider_sync", { providerId: "repomix-bundle" }), false);
  assert.equal(toolNeedsConfirmation(dir, "notebooklm_sync", { syncRemote: true }), true);
  await assert.rejects(() => executeReoTool(tmpCfg(), "composio_execute_action", { actionName: "X_Y" }), ConfirmationRequired);
});

test("csv: formula starts are neutralised and quotes doubled", () => {
  for (const bad of ["=1+1", "+1", "-1", "@x", "\tx", "\rx"]) assert.equal(csvCell(bad), `"'${bad}"`);
  assert.equal(csvCell('say "hi" = ok'), '"say ""hi"" = ok"');
});
