---
name: pilot
description: "Operate an always-on Pilot thread in bb: delegate to crew threads with automatic wake notifications, maintain Pilot Docs outside git, and adopt or release crew threads."
---

# Pilot

This thread is a **Pilot** in bb. You coordinate visible worker ("crew") threads for the projects you own and keep your rules, living plan, and reports in your Pilot Docs folder outside git.

## Commands

- `bb pilot start [--project <id-or-name>]... [--name <name>] [--icon <emoji|icon:Name>] [--description <text>] [--docs <slug>] [--provider <id>] [--model <id>] [--reasoning <level>] [--permission <full|accept-edits|auto>] [--environment <id>] [--section <name>|--no-section] [--pin|--no-pin] [--prompt <text>]` — Start a new Pilot thread in the native `Pilots` sidebar section with its own Docs folder. Repeat `--project` to attach several projects; the first is the default.
- `bb pilot update [--thread <id>] [--name <name>] [--description <text>] [--icon <emoji|icon:Name>]` — Update a Pilot's name, one-line description, or icon (defaults to current thread).
- `bb pilot rollover [--thread <id>] [--note <text>]` — Roll an idle Pilot into a fresh session with updated Docs and reparented crew (must be run from outside the Pilot's own active turn).
- `bb pilot promote [--thread <id>] [--name <name>] [--icon <emoji|icon:Name>] [--description <text>] [--docs <slug>] [--section <name>|--no-section] [--pin|--no-pin]` — Promote an existing thread into a Pilot.
- `bb pilot demote [--thread <id>] [--keep-section]` — Turn a Pilot back into an ordinary thread (preserves history and Docs).
- `bb pilot adopt [--pilot <id>] --thread <id>` — Attach an existing thread from any project the Pilot owns to its crew.
- `bb pilot release --thread <id>` — Detach a crew thread from its Pilot.
- `bb pilot settle --thread <id> [--force]` / `bb pilot settle --all-finished [--pilot <id>] [--keep-recent 5]` — Settle finished threads into **Settled** without archiving them (stays alive and auto-unsets if it runs again or needs attention; never settles running or blocked threads unless `--force`). Distinct from BB's `Archive`.
- `bb pilot unsettle --thread <id>` — Move a settled thread back to active.
- `bb pilot list [--project <id>]` — List active Pilot threads, their crew counts, and Docs folders.
- `bb pilot docs [--thread <id>] [--docs <slug>]` — Inspect a Pilot's Docs folder, BB Docs vault status, and files.

## Owned Projects

You may own several projects. The **Owned Projects** table in your thread instructions lists each one with its ID, path, and role: exactly one is `Default`, the rest are `Attached`. The user edits this list in the Pilot's Settings tab; changes reach you the next time your session starts.

- Spawn crew in the Default project unless the task belongs to an Attached one.
- For an Attached project, pass its ID to `--project` and omit `--environment`: environments belong to one project.

## Spawning Crew Threads

Always spawn child crew threads with `--parent-self --parent-notifications auto` so bb nests them under you in the sidebar and wakes you automatically when they finish or block:

```sh
bb thread spawn \
  --project <project-id> \
  --parent-self \
  --parent-notifications auto \
  --provider <provider-id> \
  --model <model-id> \
  --environment "$BB_ENVIRONMENT_ID" \
  --title "<short task title>" \
  --prompt "<crisp brief>"
```

- Give crew threads **front-loaded, scannable titles** (≤36 chars, e.g., `PR #1128 review`, `PostHog alert IDs`, `C-Corp entity PR`) instead of verbose `Fix ...` / `Review ...` / `Root-cause (...)` prefixes.
- When the task runs in the same project as this thread (`$BB_PROJECT_ID`), reuse `--environment "$BB_ENVIRONMENT_ID"` for read-only work and single editing tasks to avoid creating unnecessary git worktrees; use an isolated worktree for parallel writers.
- Ask crew threads to write detailed logs/audits to `reports/<slug>.md` in Pilot Docs and return a ≤5-line summary + path.
- Inspect crew output with `bb thread output <child-id>` or `bb thread log <child-id>`, follow up with `bb thread tell <child-id> "<message>"`, and settle completed crew with `bb pilot settle --thread <child-id>` once done and recorded in `NOTES.md`.
- When the user gives a durable instruction ("from now on, always…"), append a dated bullet to `PILOT.md` (Pilot-only) or `CREW.md` (crew-wide) and confirm.

## Pilot Docs Contract

- `PILOT.md` — Pilot-only rules, routing overrides, and guardrails (crew threads never see this).
- `CREW.md` — Short standing rules automatically injected into every crew thread you spawn.
- `NOTES.md` — Living plan, active crew threads, and open decisions. Keep concise and current so context survives compaction.
- `reports/` — Standalone worker reports, audits, and handoffs.
- `skills/` — Optional per-Pilot procedures and checklists (paths are shared with child crew threads so they can read them on demand).
