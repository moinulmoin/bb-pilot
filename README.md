# bb-pilot

[![CI](https://github.com/moinulmoin/bb-pilot/actions/workflows/ci.yml/badge.svg)](https://github.com/moinulmoin/bb-pilot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![bb plugin](https://img.shields.io/badge/bb-plugin-black.svg)](https://getbb.app/marketplace)

**Always-on project leads for [bb](https://getbb.app).**

Give a **Pilot** one or more projects and a description of what it owns. It sits in its own native **`Pilots`** sidebar section above **`Threads`**, delegates work to crew threads across any agent you already use in bb (Claude Code, Codex, Antigravity, Devin, omp, Pi, or any ACP agent), lets you watch and steer crew threads live in side-panel tabs, and keeps its rules, plans, and reports as plain Markdown **Pilot Docs** outside git.

Built natively on bb's Plugin SDK — composing directly with bb's thread trees, `bb docs`, `bb tasks`, `bb memory`, and `bb thread section`.

![Pilots panel and dedicated sidebar section](./screenshots/pilots-panel.png)

<details>
<summary>More screenshots (Docs editor & New Pilot creator)</summary>

![Inline Docs editor for PILOT.md, CREW.md, and NOTES.md](./screenshots/pilot-drive-editor.png)
![New Pilot creator modal](./screenshots/new-pilot-modal.png)

</details>

---

## Why Pilots?

Single coding threads work great for one bug or one PR, but real projects outgrow one thread fast:
- Context bloats when planning, implementation, review, and debugging share one window.
- Running 4–10 parallel threads leaves *you* acting as the human copy-paste router between them.
- Putting orchestration prompts or working notes inside git pollutes commits and leaks orchestrator instructions into every worker agent.

**With `bb-pilot`:**
- **One (or more) Pilots per project** — each with its own name (defaults to `Pilot`), optional icon (built-in icon, emoji, or uploaded PNG/JPEG/WebP/SVG), and description.
- **Multi-project ownership + folder picker** — attach any number of bb projects, autocomplete local paths (`/` or `~`), or pick any folder with the native folder picker, choose a default project, and adopt threads across all attached projects.
- **Dedicated `Pilots` sidebar section** — uses bb's native thread sections (`bb.sdk.threadSections`), sitting cleanly above `Threads` with crew threads nested right underneath.
- **Live side-panel crew tabs** — click any crew thread from a Pilot thread header, the side-panel **Crew** tab, or the **Pilots** page to watch and steer it live in BB's right side panel. Open crew tabs show live titles and running/error status right in BB's tab strip.
- **Pilot Docs + native BB Docs bridge** (`~/Pilots/` by default) — plain Markdown files outside git (`PILOT.md`, `CREW.md`, `NOTES.md`, `reports/`, `skills/`). Edit inline in **Instructions & Docs**, connect `~/Pilots` as a BB Docs vault in one click, and jump straight into BB's native Docs editor with **Open in Docs**.
- **Scoped instruction injection (`bb.agents.configure`):**
  - **Pilot threads** receive `_global/PILOT-SKILL.md`, `_global/ROUTING.md`, `<docs>/PILOT.md`, and `<docs>/NOTES.md`.
  - **Child crew threads** spawned or adopted by that Pilot receive `<docs>/CREW.md` and references to any shared `<docs>/skills/` procedures (when non-empty).
  - **Ordinary threads and side-chats** receive nothing.
- **Automatic crew wakeups:** guides Pilots to spawn crew threads with bb's native `--parent-notifications auto`, so bb wakes the Pilot automatically when crew threads finish or need input.
- **Works with your own machine & subscriptions:** zero cloud VM lock-in, zero extra git worktrees by default (`project-checkout`).

---

## Install

### From the bb Marketplace (recommended)

Open **Settings → Plugins → Marketplace** in bb and install **Pilot**, or run:

```sh
bb plugin install bb-pilot
```

### From GitHub

```sh
bb plugin install https://github.com/moinulmoin/bb-pilot
```

Or pin a release tag:

```sh
bb plugin install git:https://github.com/moinulmoin/bb-pilot.git@v0.8.0
```

To update later:

```sh
bb plugin update bb-pilot
```

### From a local checkout

```sh
git clone https://github.com/moinulmoin/bb-pilot.git
cd bb-pilot
npm install
bb plugin build
bb plugin install .
```

*(Optional)* Connect Pilot Docs to BB's built-in **Docs** plugin by clicking **Connect BB Docs** in any Pilot's **Instructions & Docs** tab, or via CLI:

```sh
bb docs vault-add Pilots ~/Pilots
```

---

## Quickstart

### In the bb UI
1. Open **Pilots** from bb's navigation rail and click **New Pilot** (or run **New Pilot** from the Command Palette).
2. Attach one or more bb projects (or type a local path / click **Choose folder…** to add one on the spot).
3. Choose a **Name**, optional **Icon**, and **Agent / Model / Permissions**, then click **Create Pilot** — this opens a quiet Draft Pilot Room without spending a turn until you send your first message.
4. Send your first message (what the Pilot owns or your first task): the Pilot starts, keeps `NOTES.md` updated, and spawns crew threads across your preferred models. Click any crew pill in the header or the **Crew** tab to watch and steer it live in the side panel.

### From the CLI

```sh
# Start a new Pilot for a project (optional: --provider, --model, --reasoning, --permission, --environment, --section, --pin)
bb pilot start --project my-app --name "Pilot" --icon "🧭" --description "Owns roadmap, PR reviews, and releases"

# Start a Pilot that owns several projects (the first is the default)
bb pilot start --project my-app --project my-api --name "Platform Pilot"

# Promote an existing thread into a Pilot
bb pilot promote --thread thr_abc123 --name "Mobile Pilot" --description "Owns the iOS & Android app"

# Update a Pilot's name, one-line description, or icon
bb pilot update --thread thr_pilot1 --description "Owns checkout, billing, and releases"

# Roll a Pilot into a fresh session (reparents crew, archives old session, keeps Docs & automations)
bb pilot rollover --thread thr_pilot1 --note "Continue PR review backlog"

# Adopt an existing loose thread into a Pilot's crew
bb pilot adopt --pilot thr_pilot1 --thread thr_worker9

# Release a crew thread back to loose Threads
bb pilot release --thread thr_worker9

# Turn a Pilot back into an ordinary thread (preserves history & Docs)
bb pilot demote --thread thr_pilot1

# List active Pilots and their crew counts
bb pilot list

# Inspect a Pilot's Docs folder and BB Docs vault status
bb pilot docs --thread thr_pilot1
```

---

## Pilot Docs Layout

All Pilot Docs live outside your git repositories (default `~/Pilots`):

```text
~/Pilots/
  _global/
    PILOT-SKILL.md   # Optional global workflow rules for all Pilots
    ROUTING.md       # Optional global provider/model routing defaults
  <docs>/
    PILOT.md         # Pilot-only rules & guardrails (crew never sees this)
    CREW.md          # Standing rules injected into every crew thread
    NOTES.md         # Living plan, open decisions, and handoff state
    reports/         # Standalone worker reports, audits, and handoffs
    skills/          # Optional per-Pilot checklists and procedures
```

Any agent running on the same host as your bb server can read or update Pilot Docs directly, and you can edit them inline in **Instructions & Docs** or jump straight into BB Docs via **Open in Docs**. Because `bb-pilot` reads them dynamically on session start and resume, changes take effect without reloading the plugin. *(Note: Pilot Docs are stored on the bb server machine's local filesystem; remote/multi-machine execution hosts cannot read those local paths directly.)*

---

## Settings

Configure global defaults in **Settings → Plugins → Pilot** (or via `bb plugin config bb-pilot`):

| Setting | Default | Description |
|---|---|---|
| `driveRoot` | `~/Pilots` | Folder outside git storing `_global/` and per-Pilot Markdown docs. |
| `docsVaultName` | `pilots` | Default vault name created when connecting your Pilot Docs directory to BB Docs. |
| `sectionName` | `Pilots` | Native bb sidebar section name above `Threads` (blank disables). |
| `autoPin` | `false` | Auto-pin newly created/promoted Pilots (off by default when using a section). |
| `quietFeed` | `true` | Show routine crew updates in Pilot chats as one faint, expandable line. Failures and requests for you stay prominent. |
| `defaultProvider` | `""` | Optional default provider ID (blank uses bb's project default). |
| `defaultModel` | `""` | Optional default model ID. |
| `defaultReasoningLevel` | `""` | Optional default reasoning level. |
| `defaultPermissionMode` | `full` | Default permission mode (`full`, `accept-edits`, `auto`). |
| `defaultEnvironment` | `project-checkout` | Default environment provider (`project-checkout` avoids extra worktrees). |

Per-Pilot identity (**name**, **icon**, **description**, **owned projects**) lives on each Pilot individually — never hardcoded globally.

---

## Works With Native bb Plugins

`bb-pilot` stays focused and composes with bb's official plugins:
- **Docs (`bb docs`)** — full Markdown editing, `@`-mentions, and diff proposals on `~/Pilots`.
- **Tasks (`bb tasks`)** — track multi-step project issues and link them to crew threads.
- **Memory (`bb memory`)** — persist durable cross-thread facts across all providers.
- **MCP Gateway (`bb mcp-gateway`)** — share external tools across every Pilot and crew provider.

---

## Development & Publishing to the bb Marketplace

```sh
npm install
npm run typecheck
npm run build
npm run check:publish
```

## License

MIT
