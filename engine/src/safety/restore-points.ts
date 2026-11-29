// A copy of one of REO's own files, taken before REO overwrites or deletes it, so the owner can put it back.
// Only files inside REO's vault, generated skills or memory folder: never another repository.
// data/restore-points/<id>.json (git-ignored), newest kept.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export const MAX_RESTORE_POINTS = 50;
/** Larger files are not copied: REO's own notes and skills are far smaller. */
export const MAX_RESTORE_BYTES = 512 * 1024;

export const RESTORE_AREAS = ["vault", "skills", "memory"] as const;
export type RestoreArea = (typeof RESTORE_AREAS)[number];
export interface RestoreRoots { dataDir: string; vaultDir: string }

export interface RestorePoint { id: string; area: RestoreArea; path: string; reason: string; created: string }

const rootOf = (r: RestoreRoots, area: RestoreArea): string =>
  resolve(area === "vault" ? r.vaultDir : join(r.dataDir, area === "skills" ? "generated-skills" : "memory"));
const folder = (dataDir: string): string => join(dataDir, "restore-points");
const ID = /^rp-\d{13}-[a-f0-9]{8}$/;

function inside(root: string, file: string): boolean {
  return resolve(file).startsWith(root + sep);
}

/** Does nothing when the file does not exist yet, is too large, or is outside the area. */
export function saveRestorePoint(r: RestoreRoots, area: RestoreArea, file: string, reason: string, now: Date = new Date()): RestorePoint | null {
  const root = rootOf(r, area);
  if (!inside(root, file) || !existsSync(file) || statSync(file).size > MAX_RESTORE_BYTES) return null;
  const point: RestorePoint = {
    id: `rp-${String(now.getTime()).padStart(13, "0")}-${randomBytes(4).toString("hex")}`,
    area, path: relative(root, resolve(file)).replace(/\\/g, "/"), reason: reason.slice(0, 160), created: now.toISOString(),
  };
  const dir = folder(r.dataDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${point.id}.json`), JSON.stringify({ ...point, content: readFileSync(file, "utf8") }));
  const all = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  for (const old of all.slice(0, Math.max(0, all.length - MAX_RESTORE_POINTS))) rmSync(join(dir, old), { force: true });
  return point;
}

function load(dataDir: string, id: string): (RestorePoint & { content: string }) | null {
  if (!ID.test(id)) return null;
  try {
    const v = JSON.parse(readFileSync(join(folder(dataDir), `${id}.json`), "utf8")) as RestorePoint & { content: string };
    return v && typeof v.content === "string" && typeof v.path === "string" && RESTORE_AREAS.includes(v.area) ? v : null;
  } catch {
    return null;
  }
}

export function listRestorePoints(dataDir: string): RestorePoint[] {
  const dir = folder(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().reverse().flatMap((f) => {
    const v = load(dataDir, f.slice(0, -5));
    return v ? [{ id: v.id, area: v.area, path: v.path, reason: v.reason, created: v.created }] : [];
  });
}

/** Puts a copy back. What is there now gets its own restore point first, so a restore can be undone. */
export function restorePoint(r: RestoreRoots, id: string): RestorePoint | null {
  const v = load(r.dataDir, id);
  if (!v) return null;
  const root = rootOf(r, v.area);
  const file = resolve(root, v.path);
  if (!inside(root, file)) return null;
  saveRestorePoint(r, v.area, file, "Before restoring an earlier copy");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, v.content, "utf8");
  return { id: v.id, area: v.area, path: v.path, reason: v.reason, created: v.created };
}
