# ADR-003: The QA Lab may start the app under test

Date: 2026-12-01. Status: proposed (owner request, needs owner sign-off before it is relied on).

## Decision

The QA Lab can run one confirmed development command of a local repo (for example `cargo tauri dev`), read its
output and stop it. It is the first place REO starts a program from a repo it reads.

## Limits

- Started only from the QA Lab after the owner confirms the exact command and folder. Never by a model, a
  schedule or a chat message.
- The program must be on a short allow list (cargo, node, npm, npx, yarn, pnpm), run with an argument list and
  no shell, in the repo folder. The command comes from the repo's own docs or `package.json`.
- Secret-looking environment variables are not passed on. Output lines are masked before they are shown or saved.
- One run at a time, behind the heavy-job lock. Refused while a build is already running or memory is low.
- Stop kills the whole process tree.
- The UI pass never presses risky controls; flows stop at any approval that would write to an ERP.
  This differs from Full QA (ADR 002) on purpose.
- The target repo is never written to by REO.

## Consequences

- Running someone's dev command runs their code on this PC. The owner confirms each run.
- AGENTS.md "REO never writes to Aura" stays true; the app's own build output is created by the app's tooling.
