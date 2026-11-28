#!/usr/bin/env node
// Engine entry for an installed REO. The desktop shell runs it with the bundled Node and sets
// REO_HOME to a per-user folder. It runs the CLI in this same process, so stopping this process
// stops the engine. A source checkout uses bin/aura-guard.mjs instead.
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seedHome } from "../engine/src/install/home.ts";

const installDir = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.REO_HOME) {
  console.error("REO_HOME is not set. It names the folder where REO keeps this user's settings and data.");
  process.exit(2);
}
const home = resolve(process.env.REO_HOME);
seedHome(installDir, home);

// Child processes (chat commands, MCP, daily steps) inherit these.
process.env.QSB_ROOT = home;
process.env.REO_INSTALLED = "1";
// "node" must mean the bundled one, also on a PC that has no Node of its own.
const nodeDir = dirname(process.execPath);
process.env.REO_NODE_DIR = nodeDir;
process.env.PATH = [nodeDir, process.env.PATH ?? ""].join(delimiter);
process.chdir(home);

const { run } = await import("../engine/src/cli/main.ts");
process.exit(await run(process.argv.slice(2)));
