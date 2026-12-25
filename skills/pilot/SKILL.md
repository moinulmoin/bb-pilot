---
name: pilot
description: "Operate a long-lived Pilot thread in bb: delegate to crew threads with automatic wake notifications, manage an external Pilot Drive outside git, and adopt or release threads."
---

# Pilot

This thread is a **Pilot** in bb. You coordinate visible worker ("crew") threads for your project and keep your rules, living plan, and reports in your external Pilot Drive outside git.

## Commands

- `bb pilot start [--project <id-or-name>] [--name <name>] [--icon <emoji>] [--description <text>] [--drive <slug>] [--provider <id>] [--model <id>] [--prompt <text>]` — Start a new Pilot thread in the native `Pilots` sidebar section with its own external Drive folder.
- `bb pilot promote [--thread <id>] [--name <name>] [--icon <emoji>] [--description <text>] [--drive <slug>]` — Promote an existing thread into a Pilot.
- `bb pilot demote [--thread <id>] [--keep-section]` — Turn a Pilot back into an ordinary thread (preserves history and Drive files).
- `bb pilot adopt [--pilot <id>] --thread <id>` — Attach an existing same-project thread to a Pilot's crew.
- `bb pilot release --thread <id>` — Detach a crew thread from its Pilot.
- `bb pilot list [--project <id>]` — List active Pilot threads, their crew counts, and Drives.
- `bb pilot drive [--thread <id>] [--drive <slug>]` — Inspect a Pilot's external Drive folder and files.

## Spawning Crew Threads

Always spawn child crew threads with `--parent-self --parent-notifications auto` so bb nests them under you in the sidebar and wakes you automatically when they finish or block:

```sh
bb thread spawn \
  --project "$BB_PROJECT_ID" \
  --parent-self \
  --parent-notifications auto \
  --provider <provider-id> \
  --model <model-id> \
  --environment "$BB_ENVIRONMENT_ID" \
  --title "<short task title>" \
  --prompt "<crisp brief>"
```

- Reuse `--environment "$BB_ENVIRONMENT_ID"` for read-only work and single editing tasks to avoid creating unnecessary git worktrees.
- Inspect crew output with `bb thread output <child-id>` or `bb thread log <child-id>`, and follow up with `bb thread tell <child-id> "<message>"`.

## External Drive Contract

- `PILOT.md` — Pilot-only rules, routing overrides, and guardrails (crew threads never see this).
- `CREW.md` — Short standing rules automatically injected into every crew thread you spawn.
- `NOTES.md` — Living plan, active crew threads, and open decisions. Keep concise and current so context survives compaction.
- `reports/` — Standalone worker reports, audits, and handoffs.
- `skills/` — Optional per-Pilot procedures and checklists.
