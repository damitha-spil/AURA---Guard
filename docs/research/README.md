# Research folder

This folder holds research and analysis reports about SPIL REO. Each report is dated, states its evidence, and says what is measured and what is not.

## Reports

| Report | Date | Summary |
|---|---|---|
| [SPIL-REO-research-architecture.md](SPIL-REO-research-architecture.md) | 2026-11-30 | Architecture, design, plans, findings F1 to F12, features, automation, and the plan for learning from human QA work with people in the loop |

## How to read a report

1. Start with **At a glance**, then the **Contents**.
2. Treat "built" and "proven" as different things. A report marks which is which.
3. Every finding has an ID, evidence (file and line, or the document it came from), a risk, and a suggested action.
4. Numbers quoted from other documents say where they came from. Re-measure before quoting them as current.

## How to keep a report current

- Add a new dated report rather than rewriting an old one, unless the old one is wrong. If it is wrong, say so in the new one.
- When a finding is fixed, update its row in section 12 with the commit and date. Do not delete it.
- Log each change in `AI_HANDOFF.md` and today's `ai-log/` entry, as AGENTS.md requires.
- Keep private paths, secrets and personal details out. This repository is public.
