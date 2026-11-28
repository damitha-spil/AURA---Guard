// The per-user "home" folder of an installed REO. The install folder holds only program files and may
// be read-only. The engine's root (cfg.root) is the home folder: settings, data, vault, logs, QA
// output. Shipped defaults the engine reads under cfg.root are copied there at each start. A copy the
// person edited is never overwritten. A source checkout does not use this file.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

/** Files and folders copied from the install folder and kept current. */
export const MANAGED = ["roles", "plugin", "qa/feature-map.json", "qa/forbidden-actions.json", "bin/win-uia-crawler.ps1", "guard.config.example.json"];
/** Copied only while missing: these belong to the person once they exist. */
export const ADD_ONLY = ["vault"];
/** Remembers what was copied, so an edited file can be told from an old default. */
export const SEED_FILE = ".seeded.json";

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

function filesUnder(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((n) => filesUnder(join(path, n)));
}

export function seedHome(installDir: string, home: string): { copied: number; kept: string[] } {
  mkdirSync(home, { recursive: true });
  const seedFile = join(home, SEED_FILE);
  let seeded: Record<string, string> = {};
  try { seeded = JSON.parse(readFileSync(seedFile, "utf8")) as Record<string, string>; } catch { /* first start */ }
  let copied = 0;
  const kept: string[] = [];

  const put = (rel: string, content: Buffer | string, addOnly: boolean): void => {
    const target = join(home, rel);
    const next = sha(content);
    if (existsSync(target)) {
      if (addOnly) return;
      const now = sha(readFileSync(target));
      if (now === next) { seeded[rel] = next; return; }
      if (now !== seeded[rel]) { kept.push(rel); return; }
    }
    mkdirSync(dirname(target), { recursive: true });
    // Written, not copied: a copy would keep a read-only flag from the install folder.
    writeFileSync(target, content);
    seeded[rel] = next;
    copied++;
  };

  for (const [list, addOnly] of [[MANAGED, false], [ADD_ONLY, true]] as const) {
    for (const entry of list) {
      for (const source of filesUnder(join(installDir, entry))) {
        put(relative(installDir, source).replace(/\\/g, "/"), readFileSync(source), addOnly);
      }
    }
  }

  // QA specs live in the home folder and import "../helpers/aura.ts". The shipped helper points at the
  // engine by a relative path, which only works in a checkout, so the copy points at the installed engine.
  const helper = join(installDir, "qa", "helpers", "aura.ts");
  if (existsSync(helper)) {
    const engine = pathToFileURL(join(installDir, "engine")).href;
    put("qa/helpers/aura.ts", readFileSync(helper, "utf8").replaceAll('"../../engine', `"${engine}`), false);
  }
  mkdirSync(join(home, "qa", "generated"), { recursive: true });

  // Generated specs are ES modules.
  put("package.json", `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`, true);
  // Without this file the engine would fall back to the example settings and their made-up repo paths.
  put("guard.config.local.json", `${JSON.stringify({ dataDir: "data", vaultDir: "vault", repos: [], busyProcesses: ["cargo", "rustc", "msbuild", "link", "tsc", "vite"] }, null, 2)}\n`, true);

  writeFileSync(seedFile, `${JSON.stringify(seeded, null, 2)}\n`);
  return { copied, kept };
}
