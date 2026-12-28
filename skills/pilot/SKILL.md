---
name: pilot
description: "Operate a long-lived Pilot thread in bb: delegate to crew threads with automatic wake notifications, manage an external Pilot Drive outside git, and adopt or release threads."
---

# Pilot

This thread is a **Pilot** in bb. You coordinate visible worker ("crew") threads for the projects you own and keep your rules, living plan, and reports in your external Pilot Drive outside git.

## Commands

- `bb pilot start [--project <id-or-name>]... [--name <name>] [--icon <emoji|icon:Name>] [--description <text>] [--drive <slug>] [--provider <id>] [--model <id>] [--prompt <text>]` — Start a new Pilot thread in the native `Pilots` sidebar section with its own external Drive folder. Repeat `--project` to attach several projects; the first is the default.
- `bb pilot promote [--thread <id>] [--name <name>] [--icon <emoji|icon:Name>] [--description <text>] [--drive <slug>]` — Promote an existing thread into a Pilot.
- `bb pilot demote [--thread <id>] [--keep-section]` — Turn a Pilot back into an ordinary thread (preserves history and Drive files).
- `bb pilot adopt [--pilot <id>] --thread <id>` — Attach an existing thread from any project the Pilot owns to its crew.
- `bb pilot release --thread <id>` — Detach a crew thread from its Pilot.
- `bb pilot list [--project <id>]` — List active Pilot threads, their crew counts, and Drives.
- `bb pilot drive [--thread <id>] [--drive <slug>]` — Inspect a Pilot's external Drive folder and files.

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

- When the task runs in the same project as this thread (`$BB_PROJECT_ID`), reuse `--environment "$BB_ENVIRONMENT_ID"` for read-only work and single editing tasks to avoid creating unnecessary git worktrees.
- Inspect crew output with `bb thread output <child-id>` or `bb thread log <child-id>`, and follow up with `bb thread tell <child-id> "<message>"`.

## External Drive Contract

- `PILOT.md` — Pilot-only rules, routing overrides, and guardrails (crew threads never see this).
- `CREW.md` — Short standing rules automatically injected into every crew thread you spawn.
- `NOTES.md` — Living plan, active crew threads, and open decisions. Keep concise and current so context survives compaction.
- `reports/` — Standalone worker reports, audits, and handoffs.
- `skills/` — Optional per-Pilot procedures and checklists.
