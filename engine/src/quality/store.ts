// Code quality store (plan phase 2A), under <dataDir>/code-quality.
//
//   snapshots/<key>.json  capped history of scan snapshots for one repo + branch
//   findings/<key>.json   the current findings for one repo + branch, kept apart from snapshots
//                         so pruning snapshots never loses a human status
//
// Every write is masked (maskDeep), written to a temp file and renamed over the old one, and
// serialised per file. A damaged file is reported as StoreCorruptError; it is never read as empty.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskDeep } from "../qa/safe-out.ts";
import { setStatus, type Finding, type SettableStatus } from "./findings.ts";

/** Snapshots kept per repo + branch. Older ones are dropped; their findings stay in the findings file. */
export const SNAPSHOTS_PER_BRANCH_MAX = 30; // reason: bounds disk use while keeping a useful trend
/** Largest store file read. A bigger file is treated as damaged, not parsed. */
export const STORE_FILE_MAX_BYTES = 64 * 1024 * 1024; // reason: bounds memory on a small PC
/** Findings kept per repo + branch file. Matches the findings module's per-set cap. */
export const FINDINGS_FILE_MAX = 10_000; // reason: same limit as FINDINGS_PER_SET_MAX in findings.ts

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const SNAPSHOT_ID = /^qs-[a-z0-9]{1,40}-[a-z0-9]{1,12}$/;
const FILE_VERSION = 1;

export class StoreCorruptError extends Error {
  readonly file: string;
  constructor(file: string, why: string) {
    super(`The saved quality file ${file} is damaged (${why}). Move it aside to start that history again.`);
    this.name = "StoreCorruptError";
    this.file = file;
  }
}

/** Ids come from the request as well as from disk, so only plain safe names reach a path. */
export function safeId(value: string): string {
  if (!SAFE_ID.test(value)) throw new Error("Use a plain id: letters, digits, dots, dashes and underscores.");
  return value;
}

export function snapshotId(at: string, seq: number): string {
  const t = Date.parse(at).toString(36);
  return `qs-${t}-${seq.toString(36).padStart(2, "0")}${randomBytes(2).toString("hex")}`;
}

export function isSnapshotId(value: string): boolean {
  return SNAPSHOT_ID.test(value);
}

/** One file per repo + branch. Branch names contain slashes, so the key is a hash of the name. */
export function branchKey(repoId: string, branch: string): string {
  const hash = createHash("sha256").update(branch).digest("hex").slice(0, 16);
  return `${safeId(repoId)}--${hash}`;
}

function root(dataDir: string): string {
  return join(dataDir, "code-quality");
}

function dirs(dataDir: string): { snapshots: string; findings: string } {
  const base = root(dataDir);
  return { snapshots: join(base, "snapshots"), findings: join(base, "findings") };
}

function ensure(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

// One chain of work per file, so two writes to the same file never interleave.
const chains = new Map<string, Promise<unknown>>();

function serialise<T>(file: string, fn: () => T): Promise<T> {
  const prev = chains.get(file) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  chains.set(file, next);
  return next;
}

function readStrict(file: string, name: string): unknown | null {
  if (!existsSync(file)) return null;
  if (statSync(file).size > STORE_FILE_MAX_BYTES) throw new StoreCorruptError(name, "larger than the store limit");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new StoreCorruptError(name, "not valid JSON");
  }
  return parsed;
}

/** Masks, writes a temp file beside the target, then renames it over the target. */
export function writeJsonAtomic(file: string, value: unknown): void {
  ensure(join(file, ".."));
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(maskDeep(value), null, 2), "utf8");
    renameSync(tmp, file);
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // The temp file is ours; a failed cleanup is not worth hiding the write error.
    }
    throw e;
  }
}

/** The fields the store needs to file a snapshot. Anything else is kept as given. */
export interface SnapshotKey {
  id: string;
  repoId: string;
  branch: string;
}

interface SnapshotFile<T> {
  version: number;
  repoId: string;
  branch: string;
  snapshots: T[];
}

function snapshotFile(dataDir: string, repoId: string, branch: string): { file: string; name: string } {
  const key = branchKey(repoId, branch);
  const name = `${key}.json`;
  return { file: join(dirs(dataDir).snapshots, name), name };
}

function loadSnapshotFile<T extends SnapshotKey>(file: string, name: string, repoId: string, branch: string): SnapshotFile<T> {
  const raw = readStrict(file, name);
  if (raw === null) return { version: FILE_VERSION, repoId, branch, snapshots: [] };
  const f = raw as Partial<SnapshotFile<T>>;
  if (!f || typeof f !== "object" || f.version !== FILE_VERSION || !Array.isArray(f.snapshots)) {
    throw new StoreCorruptError(name, "unexpected shape");
  }
  return { version: FILE_VERSION, repoId, branch, snapshots: f.snapshots as T[] };
}

/** Adds a snapshot to its branch history, dropping the oldest past the cap. */
export function appendSnapshot<T extends SnapshotKey>(dataDir: string, snap: T): Promise<void> {
  if (!isSnapshotId(snap.id)) throw new Error("Snapshot id is not in the expected form.");
  const { file, name } = snapshotFile(dataDir, snap.repoId, snap.branch);
  return serialise(file, () => {
    const cur = loadSnapshotFile<T>(file, name, snap.repoId, snap.branch);
    const next = [snap, ...cur.snapshots.filter((s) => s.id !== snap.id)].slice(0, SNAPSHOTS_PER_BRANCH_MAX);
    writeJsonAtomic(file, { ...cur, snapshots: next });
  });
}

/** Newest first. A damaged file throws StoreCorruptError. */
export function listSnapshots<T extends SnapshotKey>(dataDir: string, repoId: string, branch: string): T[] {
  const { file, name } = snapshotFile(dataDir, repoId, branch);
  return loadSnapshotFile<T>(file, name, repoId, branch).snapshots;
}

/** Finds one snapshot of a repo on any branch. Reads only that repo's history files. */
export function getSnapshot<T extends SnapshotKey>(dataDir: string, repoId: string, id: string): T | null {
  if (!isSnapshotId(id)) return null;
  const dir = dirs(dataDir).snapshots;
  if (!existsSync(dir)) return null;
  const prefix = `${safeId(repoId)}--`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const hit = loadSnapshotFile<T>(join(dir, name), name, repoId, "").snapshots.find((s) => s.id === id);
    if (hit) return hit;
  }
  return null;
}

/** Lists the branches of one repo that have snapshot history. */
export function snapshotBranches(dataDir: string, repoId: string): string[] {
  const dir = dirs(dataDir).snapshots;
  if (!existsSync(dir)) return [];
  const prefix = `${safeId(repoId)}--`;
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const f = loadSnapshotFile<SnapshotKey>(join(dir, name), name, repoId, "");
    if (f.snapshots[0]) out.push(f.snapshots[0].branch);
  }
  return out;
}

interface FindingsFile {
  version: number;
  repoId: string;
  branch: string;
  updatedAt: string;
  findings: Finding[];
}

function findingsFile(dataDir: string, repoId: string, branch: string): { file: string; name: string } {
  const name = `${branchKey(repoId, branch)}.json`;
  return { file: join(dirs(dataDir).findings, name), name };
}

export function loadFindings(dataDir: string, repoId: string, branch: string): Finding[] {
  const { file, name } = findingsFile(dataDir, repoId, branch);
  const raw = readStrict(file, name);
  if (raw === null) return [];
  const f = raw as Partial<FindingsFile>;
  if (!f || typeof f !== "object" || f.version !== FILE_VERSION || !Array.isArray(f.findings)) {
    throw new StoreCorruptError(name, "unexpected shape");
  }
  return f.findings as Finding[];
}

/** Replaces the findings of one repo + branch. Snapshot history is not touched. */
export function saveFindings(dataDir: string, repoId: string, branch: string, findings: readonly Finding[], at: string): Promise<void> {
  if (findings.length > FINDINGS_FILE_MAX) throw new Error(`More than ${FINDINGS_FILE_MAX} findings for one branch; nothing was saved.`);
  const { file } = findingsFile(dataDir, repoId, branch);
  return serialise(file, () => {
    const body: FindingsFile = { version: FILE_VERSION, repoId, branch, updatedAt: at, findings: [...findings] };
    writeJsonAtomic(file, body);
  });
}

/**
 * One serialised load-modify-save of a branch's findings. A scan reconciles inside it, so a status a
 * person sets meanwhile is never overwritten by a save made from an older read.
 */
export function updateFindings<T>(
  dataDir: string,
  repoId: string,
  branch: string,
  fn: (current: Finding[]) => { findings: Finding[]; result: T },
  at: string = new Date().toISOString(),
): Promise<T> {
  const { file } = findingsFile(dataDir, repoId, branch);
  return serialise(file, () => {
    const out = fn(loadFindings(dataDir, repoId, branch));
    if (out.findings.length > FINDINGS_FILE_MAX) throw new Error(`More than ${FINDINGS_FILE_MAX} findings for one branch; nothing was saved.`);
    writeJsonAtomic(file, { version: FILE_VERSION, repoId, branch, updatedAt: at, findings: out.findings });
    return out.result;
  });
}

/**
 * Sets a person's status on one finding, found by id in this repo. Returns the updated finding,
 * or null when no finding has that id. Refuses "fixed" (setStatus does).
 */
export function updateFindingStatus(
  dataDir: string,
  repoId: string,
  findingId: string,
  status: SettableStatus,
  reason: string | null,
  at: string,
): Promise<Finding | null> {
  const dir = dirs(dataDir).findings;
  if (!existsSync(dir)) return Promise.resolve(null);
  const prefix = `${safeId(repoId)}--`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const file = join(dir, name);
    const raw = readStrict(file, name) as Partial<FindingsFile> | null;
    if (!raw || !Array.isArray(raw.findings) || typeof raw.branch !== "string") throw new StoreCorruptError(name, "unexpected shape");
    if (!raw.findings.some((x) => x.id === findingId)) continue;
    const branch = raw.branch;
    return serialise(file, () => {
      const current = loadFindings(dataDir, repoId, branch);
      const idx = current.findIndex((x) => x.id === findingId);
      if (idx < 0) return null;
      const updated = setStatus(current[idx]!, status, reason, at);
      const next = current.slice();
      next[idx] = updated;
      writeJsonAtomic(file, { version: FILE_VERSION, repoId, branch, updatedAt: at, findings: next });
      return updated;
    });
  }
  return Promise.resolve(null);
}
