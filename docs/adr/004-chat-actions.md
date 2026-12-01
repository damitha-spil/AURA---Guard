# ADR 004: REO's chat can do what REO can do

Status: accepted by the owner's request, 2026-12-01.

## Context

REO's chat only answered. The owner wants it to work like Aura does in SPIL Glass: a person types what they want, REO decides
from its tools, agents, skills and features what to do, does it, and answers in plain words with progress and a result card.

Two things went wrong first. A question ("can you QA something?") and a complaint ("i havent told you to QA yet i just asked")
each started the agent swarm. The cause was the screen's own routing: `MISSION_WORDS` in `web/src/lib/chat-route.ts` matched
the text "qa " anywhere in a message. The engine's old QA intent also read "can you QA it?" as a request.

## Decision

1. **A message is classified before anything starts** (`engine/src/chat/actions/kind.ts`): question, instruction, follow-up,
   correction or other. Plain rules, no model. A question or a correction never starts work: it gets an answer and, when
   something fits, a clickable offer. Only a clear instruction can lead to an action.
2. **One capability catalogue** (`catalogue.ts`) is built from what is registered: the chat actions, the chat tools, the
   specialist agents and the skills. "What can you do?" is answered from it. A test checks that each action's route still exists.
3. **The planner** (`plan.ts`) maps an instruction to a catalogue action with fixed rules. If none fits, the model is asked to
   pick an action id; its answer is data that is validated (known id, declared inputs only, repo must exist). A model never
   gets a tool. A message with a secret in it is not sent to the model.
4. **Anything that runs an app, runs a command, clicks the UI or changes state is a proposal first.** The chat shows what would
   happen. "Yes" (or the Run it button) goes through the existing `confirmGate`, which shows the exact command, folder and
   effects once more. Nothing is stored in the chat and nothing starts until that is confirmed. Reads run at once.
5. **Chat tools in the groups Aura has** (`tools-*.ts`, `tool-host.ts`): files, documents, web, terminal, memory, skills, visual,
   clarify. Each tool has a risk label (Read, or Can change data), a group and a plain description, and shows on the Tools page.
   - Registered repos and the vault are read only (the `readOnlyRepos` guardrail): a write there is refused, not offered.
     REO writes only in its own scratch folder; documents go to its reports folder.
   - Web tools and the terminal are **off until the owner turns them on** (`<dataDir>/tool-settings.json`, Tools page).
   - Terminal: the exact command and folder are shown first. The blocked list is data (`qa/command-rules.json`, plus a company
     file `qa/command-rules.local.json` that only adds). It blocks force pushes without `--force-with-lease`, writes to
     main or master, `reset --hard` and `clean -f` on a repo with uncommitted work, recursive deletes outside scratch, disk,
     registry, service, firewall and account changes, a download piped into a shell, and reading secret stores or token
     variables, even when the person confirms. Commands run in registered repos or the scratch folder; another folder only if the
     person typed its path. They run through the QA Lab's `ProcessSupervisor` (own process tree, ANSI stripped, every line masked,
     Stop), with a time limit, secret-like environment variables removed, one Cargo build job and no keyboard input.
     Every run is written to `<dataDir>/logs/commands-<date>.jsonl` (command, folder, who confirmed, exit code, time; never the output).
     Read-only commands from a short list may run without asking only if the owner turns that on; a command a model wrote is always asked about.
6. **Agent mode** gets one new request, `use_tool`. The model asks; REO checks; a call that changes data or runs a command shows
   an approval card (`tool_action`) with the exact action and runs only on Approve. This changes the older rule "no write or
   shell tool for a model": there is still none that the model can run on its own.
7. Starting Full QA from a plain message is no longer immediate. It is a proposal like the QA Lab (ADR 002 and 003 still apply).

## Consequences

- A new feature joins the chat by adding one `ACTION_DEFS` entry and one case in `run.ts`, or one `ToolDef`. It then appears in
  the "what can you do" answer and on the Tools page.
- The blocklist is a seat belt, not a sandbox. The layers that matter are the confirmation, the folder limit, the clean
  environment and the owner's switches. Do not widen the read-only list or the folder rules without a new decision.
- Installing missing tools, ERP writes, pull request comments and git writes stay out of the chat.
