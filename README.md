# bb-pilot

[![CI](https://github.com/moinulmoin/bb-pilot/actions/workflows/ci.yml/badge.svg)](https://github.com/moinulmoin/bb-pilot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![bb plugin](https://img.shields.io/badge/bb-plugin-black.svg)](https://getbb.app/marketplace)

**A long-lived Pilot for every project in [bb](https://getbb.app).**

Inspired by [Capy Captains](https://docs.capy.ai/captains), `bb-pilot` gives each of your repositories a dedicated, long-lived **Pilot** thread that sits in its own native **`Pilots`** sidebar section above **`Threads`**, delegates work across any agent or model you already use in bb (Claude Code, Codex, Antigravity, Devin, omp, Pi, or any ACP agent), and keeps its rules, plans, and reports in an external **Pilot Drive** outside git.

Built natively on bb's stable Plugin SDK — inheriting bb's own thread trees, `bb docs`, `bb tasks`, `bb memory`, and `bb thread section` instead of fighting or duplicating them.

![Pilots panel and dedicated sidebar section](./screenshots/pilots-panel.png)

<details>
<summary>More screenshots (Drive editor & New Pilot creator)</summary>

![Inline Drive editor for PILOT.md, CREW.md, and NOTES.md](./screenshots/pilot-drive-editor.png)
![New Pilot creator modal](./screenshots/new-pilot-modal.png)

</details>

---

## Why Pilots?

Single coding threads work great for one bug or one PR, but real projects outgrow one thread fast:
- Context bloats when planning, implementation, review, and debugging happen in the same window.
- Running 4–10 parallel threads leaves *you* acting as the human copy-paste router between them.
- Putting orchestration prompts or working notes inside git pollutes commits and leaks orchestrator instructions into every worker agent.

**With `bb-pilot`:**
- **One (or more) Pilots per project** — each with its own name (defaults to `Pilot`), optional icon (built-in icon, emoji, or your own PNG, JPEG, WebP or SVG), and description/mandate.
- **Several projects per Pilot** — attach any number of bb projects, choose which one new crew threads use by default, and adopt threads from all of them.
- **Dedicated `Pilots` section in your sidebar** — uses bb's native thread sections (`bb.sdk.threadSections`), sitting cleanly above `Threads` with crew threads nested right underneath. No forced auto-pinning.
- **Scoped instruction injection (`bb.agents.configure`):**
  - **Pilot threads** receive `_global/PILOT-SKILL.md`, `_global/ROUTING.md`, `<drive>/PILOT.md`, and `<drive>/NOTES.md`.
  - **Child crew threads** spawned or adopted by that Pilot receive **only** `<drive>/CREW.md` (when non-empty).
  - **Ordinary threads and side-chats** receive nothing.
- **External Pilot Drive outside git** (`~/Pilots/` by default) — plain Markdown files mountable directly as a `bb docs` vault for live editing, `@`-mentions, and agent collaboration, plus an inline Drive editor right inside the **Pilots** panel.
- **Native bb UI (`Pilots` panel + Command Palette):** create a Pilot for any bb project, inspect live crew threads, adopt or release existing threads, edit `PILOT.md` / `CREW.md` / `NOTES.md`, update Pilot identity, or demote back to an ordinary thread without losing history.
- **Automatic crew wakeups:** encourages spawning crew threads with bb's native `--parent-notifications auto`, so bb wakes the Pilot automatically when crew threads finish or need input.
- **Works with your own machine & subscriptions:** zero cloud VM lock-in, zero extra git worktrees by default (`project-checkout`).

---

## Install

### From GitHub (recommended)

```sh
bb plugin install https://github.com/moinulmoin/bb-pilot
```

Or pin a release tag:

```sh
bb plugin install git:https://github.com/moinulmoin/bb-pilot.git@v0.2.0
```

### From npm

```sh
bb plugin install npm:bb-pilot
```

### From a local checkout

```sh
git clone https://github.com/moinulmoin/bb-pilot.git
cd bb-pilot
npm install
bb plugin build
bb plugin install .
```

*(Optional)* Mount your Pilot Drive as a native `bb docs` vault so you can also browse, search, and `@`-mention Pilot files from any thread:

```sh
bb docs vault-add Pilots ~/Pilots <your-host-id>
```

---

## Quickstart

### In the bb UI
1. Click **`+`** on the **`Pilots`** sidebar section, or open **Pilots** from bb's navigation rail and click **`+ New Pilot`** (**`New Pilot`** is also in the Command Palette).
2. Attach one or more bb projects and mark the default.
3. Choose a **Name** (defaults to `Pilot`), optional **Icon**, **Description**, **Provider / Model**, and click **Create Pilot**.
4. Your Pilot opens immediately inside the **`Pilots`** section above **`Threads`**. Talk to it like a lead engineer: ask it to plan work, spawn crew threads across your preferred models, review diffs, and keep `NOTES.md` updated.

### From the CLI

```sh
# Start a new Pilot for a project
bb pilot start --project my-app --name "Pilot" --icon "🧭" --description "Owns roadmap, PR reviews, and releases"

# Start a Pilot that owns several projects (the first is the default)
bb pilot start --project my-app --project my-api --name "Platform Pilot"

# Promote an existing thread into a Pilot
bb pilot promote --thread thr_abc123 --name "Mobile Pilot" --description "Owns the iOS & Android app"

# Adopt an existing loose thread into a Pilot's crew
bb pilot adopt --pilot thr_pilot1 --thread thr_worker9

# Release a crew thread back to loose Threads
bb pilot release --thread thr_worker9

# Turn a Pilot back into an ordinary thread (preserves history & Drive files)
bb pilot demote --thread thr_pilot1

# List active Pilots and their crew counts
bb pilot list

# Inspect a Pilot's external Drive
bb pilot drive --thread thr_pilot1
```

---

## External Pilot Drive Layout

All Pilot files live outside your git repositories (default `~/Pilots`):

```text
~/Pilots/
  _global/
    PILOT-SKILL.md   # Optional global workflow rules for all Pilots
    ROUTING.md       # Optional global provider/model routing defaults
  <drive>/
    PILOT.md         # Pilot-only rules & overrides (crew never sees this)
    CREW.md          # Standing rules injected into every crew thread
    NOTES.md         # Living plan, open decisions, and handoff state
    reports/         # Standalone worker reports, audits, and handoffs
    skills/          # Optional per-Pilot checklists and procedures
```

Any agent in bb can read or update Drive files directly, and you can edit `PILOT.md`, `CREW.md`, and `NOTES.md` live from the **Pilots** panel or `bb docs`. Because `bb-pilot` reads them dynamically on session start and resume, changes take effect without reloading the plugin.

---

## Settings

Configure global defaults in **Settings → Plugins → Pilot** (or via `bb plugin config bb-pilot`):

| Setting | Default | Description |
|---|---|---|
| `driveRoot` | `~/Pilots` | Folder outside git for `_global/` and per-Pilot Drives. |
| `docsVaultName` | `pilots` | Optional `bb docs` vault ID pointing at `driveRoot`. |
| `sectionName` | `Pilots` | Native bb sidebar section name above `Threads` (blank disables). |
| `autoPin` | `false` | Auto-pin newly created/promoted Pilots (off by default when using a section). |
| `defaultProvider` | `""` | Optional default provider ID (blank uses bb's project default). |
| `defaultModel` | `""` | Optional default model ID. |
| `defaultReasoningLevel` | `""` | Optional default reasoning level. |
| `defaultPermissionMode` | `full` | Default permission mode (`full`, `accept-edits`, `auto`). |
| `defaultEnvironment` | `project-checkout` | Default environment provider (`project-checkout` avoids extra worktrees). |

Per-Pilot identity (**name**, **emoji/icon**, **description**) lives on each Pilot individually — never hardcoded globally.

---

## Works With Native bb Plugins

`bb-pilot` intentionally stays lean and composes with bb's official plugins:
- **Docs (`bb docs`)** — mount `~/Pilots` as a vault for full Markdown editing and `@`-mentions.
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

To list on the public [bb Marketplace](https://getbb.app/marketplace):
1. Push this repo publicly on GitHub with the topic `bb-plugin` and push a semver tag (`v0.2.0`), **or** publish to npm (`npm publish`) with the `bb-plugin` keyword.
2. Run `bb plugin publish --check` to verify every marketplace check passes.

## License

MIT
