Always-on project leads for bb. Give a Pilot one or more projects and a description of what it owns — it delegates work to crew threads across any agent, lets you watch and steer crew live in side-panel tabs, and keeps its Markdown docs outside git.

## What you get

- **Dedicated `Pilots` sidebar section:** automatically organizes Pilot threads above `Threads` with crew threads nested right underneath — no forced auto-pinning.
- **Live side-panel crew tabs:** click any crew thread from a Pilot thread header, the side-panel Crew tab, or the Pilots page to watch and steer it live in BB's right side panel, complete with live tab titles and running status.
- **Multi-project ownership with folder picker:** attach one or more bb projects, autocomplete local folder paths, or pick any folder with the native folder picker when creating or editing a Pilot.
- **Pilot Docs + native BB Docs integration:** keeps `PILOT.md`, `CREW.md`, `NOTES.md`, `reports/`, and `skills/` in plain Markdown outside git (default `~/Pilots`). Edit them inline in the **Docs** tab, or click **Open in Docs** to jump straight into BB's built-in Docs editor.
- **Scoped instruction injection:** Pilot threads load global workflow rules plus `<docs>/PILOT.md` and `<docs>/NOTES.md`. Child crew threads receive `<docs>/CREW.md` and shared `<docs>/skills/` procedures, while ordinary threads and side-chats are untouched.
- **Full crew lifecycle & session rollover:** promote existing threads, roll long-lived Pilots into fresh sessions while reparenting crew and preserving Docs/automations, demote Pilots back to ordinary threads without losing history or Docs, and adopt or release crew threads from any project the Pilot owns.

## Commands

- `bb pilot start` creates a new Pilot thread, scaffolds its Docs folder, and places it in the `Pilots` section.
- `bb pilot update` updates a Pilot's name, description, or icon.
- `bb pilot rollover` rolls a Pilot into a fresh session with updated Docs and reparented crew.
- `bb pilot promote` and `bb pilot demote` convert threads to and from Pilots.
- `bb pilot adopt` and `bb pilot release` attach or detach crew threads.
- `bb pilot list` and `bb pilot docs` inspect active Pilots, crew counts, and Docs status.

## Requirements

Works locally on any bb installation with your existing agent providers and subscriptions. No external service or account is required. Composes cleanly with bb's built-in `bb docs`, `bb tasks`, and `bb memory` plugins.
