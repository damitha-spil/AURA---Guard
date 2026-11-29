import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import type { Audience, CodeAnchor, NoteSource, NoteType } from "../types.ts";
import { loadVault } from "./load.ts";
import { similarNoteId } from "./hygiene.ts";

const FOLDERS: Record<NoteType, string> = {
  rule: "rules",
  adr: "adr",
  pattern: "patterns",
  domain: "domain",
  diary: "diary",
  choice: "choices",
  incident: "incidents",
  journey: "journeys",
};

export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "note";
}

/** Write a `proposed` note and return its file path. Never overwrites. */
export function newNote(
  vaultDir: string,
  partial: {
    type: NoteType;
    title: string;
    body: string;
    audience?: Audience[];
    source?: NoteSource;
    code_anchors?: CodeAnchor[];
  },
): string {
  // Compared before saving. A near-duplicate is flagged, never merged or dropped: the owner decides.
  const close = similarNoteId(loadVault(vaultDir).notes, partial.title, partial.body);
  const dir = join(vaultDir, FOLDERS[partial.type]);
  mkdirSync(dir, { recursive: true });
  // Drop a leading type word from the title so "Diary 2026-11-20" gives diary-2026-11-20, not diary-diary-...
  const slug = slugify(partial.title).replace(new RegExp(`^${partial.type}-`), "");
  const baseId = `${partial.type}-${slug}`;
  let id = baseId;
  let file = join(dir, `${id}.md`);
  for (let n = 2; existsSync(file); n++) {
    id = `${baseId}-${n}`;
    file = join(dir, `${id}.md`);
  }
  const meta: Record<string, unknown> = {
    id,
    type: partial.type,
    status: "proposed",
    audience: partial.audience ?? ["internal_dev"],
    source: partial.source ?? "session",
    title: partial.title,
  };
  if (partial.code_anchors?.length) meta.code_anchors = partial.code_anchors;
  meta.created = new Date().toISOString().slice(0, 10);
  const flag = close ? `\n\n_Possible duplicate of ${close} (many shared words). Check it before approving._` : "";
  const text = `---\n${stringify(meta, { lineWidth: 0 })}---\n\n# ${partial.title}\n\n${partial.body.trim()}${flag}\n`;
  writeFileSync(file, text, { flag: "wx" });
  return file;
}
