---
name: understand-repo-first
description: First step of every QA run of a repo, for any repo. Read the repo's own README, markdown docs, instruction files, handoff notes, ADRs, SKILL.md files and ai-log, then write a short understanding (what the app is, how to run it, its rules and safety limits, main features and flows) that the rest of the QA run uses. Use before any QA Lab run, Full QA run, test plan or scenario run on a repo you have not read in this commit.
---

# Understand the repo first

Never test an app you have not read about. This is the first step of every QA run, for any repo. Nothing in it is
specific to one app: it works from whatever the repo says about itself.

## What to read, in this order

1. `README*`, then instruction files (`AGENTS.md`, `CLAUDE.md`), then other `*.md` (`docs/`, ADRs, design notes).
2. Handoff notes (`*HANDOFF*`), `SKILL.md` files, and the activity log (`ai-log/`) for recent decisions.
3. `package.json` scripts and the run commands the docs name.
4. The words people read on screen (`copy.*` files), the routes or screens list, and bundled data files
   (job types, helpers, templates).
5. A folder at the repo root named `<NAME>-scenarios/`: the app's own test scenarios and their README.

Read only. Never run a script of the repo to learn about it. Skip secret-looking files (`.env`, keys,
certificates, secret stores). Mask what you keep.

## What to write

A short understanding with five parts. Keep it under a page.

1. **What the app is.** One or two plain sentences, from the docs' own words.
2. **How to run it.** The command (from the docs or `package.json`, as a program and arguments, no shell), the
   local QA address if the docs name one, and where its data lives on disk.
3. **Its rules and safety limits.** The never and must-not rules (writes needing approval, secrets, read-only
   areas, branch rules). These become hard limits for the run.
4. **Main features.** The screens and what each is for.
5. **Flows worth testing.** The main user journeys the docs describe, and which of them the lab has a flow for.

## How the rest of the run uses it

- The run command, the QA address and the app's data folder come from it.
- The screens it lists are the ones the run must visit; screens the app never opens are reported.
- Its rules and limits are shown to the owner before anything starts, and every approval it names stops a flow.
- It is the first section of the report.

## How REO does it

`learnRepo` in `engine/src/qa/lab/lab-learn.ts` reads the repo with fixed rules and `buildUnderstanding` in
`engine/src/qa/lab/lab-understand.ts` writes the understanding. The result is cached per commit and working-tree
state, so an unchanged repo is read once. A model may only polish the text through REO's confirm and masking
gates; the deterministic version is always the base.

## Do not

- Do not skip it because the repo looks familiar. The docs change.
- Do not copy one app's rules into REO's code. If an app has a rule, it lives in that app's docs.
- Do not treat a missing doc as permission: say what was not found.
- Do not write into the repo you are reading.
