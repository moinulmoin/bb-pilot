Give your projects in bb a long-lived Pilot thread that coordinates worker ("crew") threads across any provider or model, organized in a dedicated sidebar section with an external Drive outside git.

## What you get

- **Dedicated `Pilots` sidebar section:** automatically creates and reuses a native bb thread section above `Threads`, keeping Pilots and their nested crew threads cleanly separated without forcing pinned threads.
- **Pilots panel and creator:** open **Pilots** in navigation or run **New Pilot** from the command palette to pick one or more projects, set a per-Pilot name (defaulting to `Pilot`), optional emoji, description, provider, and model, and jump straight into the thread.
- **Scoped instruction injection:** Pilot threads load global workflow and routing files alongside `<drive>/PILOT.md` and `<drive>/NOTES.md`. Child crew threads receive only `<drive>/CREW.md`, while ordinary threads and side-chats are untouched.
- **External Pilot Drive outside git:** keeps `PILOT.md`, `CREW.md`, `NOTES.md`, `reports/`, and `skills/` in a local folder (default `~/Pilots`) that you can edit inline in the **Pilots** panel or mount as a `bb docs` vault.
- **Full crew lifecycle:** promote existing threads, demote Pilots back to ordinary threads without losing history or Drive files, and adopt or release crew threads from any project the Pilot owns.

## Commands

- `bb pilot start` creates a new Pilot thread, scaffolds its Drive, and places it in the `Pilots` section.
- `bb pilot promote` and `bb pilot demote` convert threads to and from Pilots.
- `bb pilot adopt` and `bb pilot release` attach or detach crew threads.
- `bb pilot list` and `bb pilot drive` inspect active Pilots, crew counts, and Drive paths.

## Requirements

Works locally on any bb installation with your existing agent providers and subscriptions. No external service or account is required. Composes cleanly with bb's built-in `bb docs`, `bb tasks`, and `bb memory` plugins.
