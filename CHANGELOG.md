# Changelog

All notable changes to `bb-pilot` are documented in this file.

## [0.8.0] - 2026-12-30

### Added
- **Quiet Pilot chats:** routine crew updates (finished, sent to, message from) are now one faint line each. Click a line to expand it. Failed, interrupted and needs-attention updates keep their normal look. Turn it off with the `quietFeed` setting.
- **Shorter Pilot reports:** Pilots are told to lead with the outcome in 1–3 sentences and to skip routine status.

### Fixed
- Clicking a thread link or chip inside a Pilot chat opens it in the side panel instead of replacing the Pilot chat. `Cmd/Ctrl+click` still opens it normally.
- Crew rows clicked in the sidebar open as a side panel tab beside the Pilot, not as a split pane.
- A failed refresh no longer clears a Pilot's banner, card and Crew tab, and updates that arrive during a refresh are no longer missed.
- The Pilots sidebar shows a loading state instead of "Create your first Pilot" while it loads, and offers a retry if loading fails.
- The "Start fresh session" dialog stays open when the last running crew thread finishes.
- The Settled list in the Crew tab updates while it is open.
- Switching quickly between skills can no longer show an empty editor for a skill that is still loading.
- Less background work in the page while agents stream.

## [0.7.2] - 2026-12-30

### Fixed
- **True `Settle` vs `Archive` semantics (Capy / T3 model):** `Settle` is now tracked independently in plugin KV (`settled-threads-v1`) and **never calls BB `archive`** — settled threads stay unarchived and alive in BB and **auto-unsettle back to Active** whenever they start running, fail, or need user input. Replaced `Archive` box icons on `Settle` / `Settled` with `CheckCircle` / `Undo` glyphs, removed archived threads from the `Settled` sidebar shelf, and added hover `Settle` / `Unsettle` actions on regular threads too while leaving BB's own `Archive` completely separate.

## [0.7.1] - 2026-12-30

### Polished
- **Sidebar header & symmetric `+` actions (`src/ui/thread-list.tsx`):** hid the redundant top `New thread` row while the `Pilots` sidebar is active and added a matching small `+` button right beside `Threads` (preserving `⇧⌘O`).
- **Tactile Settle / Settled & disclosure craft (`src/ui/primitives.tsx`, `src/ui/thread-list.tsx`, `src/ui/thread.tsx`, `src/ui/glyphs.tsx`):** added crisp iconography (`Archive`, `RotateCcw`, `Check`), soft pill counts, smooth `180ms` height-animated `Collapse` disclosures with rotating chevrons (`motion-reduce` safe), muted tabular timestamps on crew rows, and hover-revealed `RowAction` settle buttons with spin → check feedback and row dimming.
- **`Pilot Calm` theme refinement (`themes/pilot-calm.css`):** tuned surface contrast, subtle composer focus elevation, and sidebar rhythm while preserving the compact `78px` composer and `15px / 1.62` reading scale.

## [0.7.0] - 2026-12-30

### Added
- **Opt-in `Pilots` sidebar thread list** (*Settings → Appearance → Thread list → Pilots*): Capy-inspired Pilots-first section with custom Pilot icons, `Needs you` numeric badges, expandable active + top-5 recent crew (`Show N more` + hover `Settle`), and T3-style **Pinned → Active → Working → Settled** grouping for regular threads.
- **Opt-in `Pilot Calm` theme** (*Settings → Appearance → Theme → Pilot Calm*): light and dark theme using BB's native typography and spacing tokens (`15px` / `1.62` reading scale, warm-paper light & low-glare dark surfaces) inspired by Capy and T3 Code.
- **Crew `Settle` lifecycle (`bb pilot settle` / `unsettle` + UI):** settle finished idle crew threads out of active lists into a lazy-loaded collapsed **Settled** drawer (never settles running or attention-needing crew unless `--force`), plus 1-click **Settle idle** and **Previous sessions (Lineage)** links.
- **Click crew → opens beside Pilot:** plain-clicking a crew row in the sidebar while viewing its Pilot opens the crew thread beside the Pilot instead of replacing the Pilot conversation (`Cmd/Ctrl+click` still opens normally).
- **Batched row metadata badges (`experimental_threadRowMetadata`):** surfaces calm `N needs you` / `N crew running` indicators on Pilot and blocked crew rows.

### Changed
- **Zero-duplication calm thread chrome:** replaced the top header ribbon with BB's native `experimental_threadContextItem` — an above-composer live strip that appears **only** while crew are running or need you (0px when idle, mobile-safe by design) plus a lean **Pilot** section in BB's floating Thread Context Card and Info tab (Pilot Docs, Fresh session, Crew panel, `Needs you` shortcuts, and Previous sessions).
- **Coalesced realtime updates & upgraded default `PILOT.md`/`CREW.md` templates:** rapid crew active/idle bursts coalesce over 300ms (urgent errors/approvals bypass immediately); default Pilot/Crew instructions encourage front-loaded short crew titles, path-only `reports/<slug>.md` handoffs, conversational standing-rule capture, independent cross-provider review, and settling completed crew.

## [0.6.3] - 2026-12-30

### Fixed
- **Single-row Pilot thread header on mobile and narrow panes:** locked `PilotThreadHeaderRow` to a single `36px` row with a horizontally scrollable crew strip (prioritizing `Needs you` and running crew first), hidden duplicate Pilot title below `@md`, and pinned `context% / Docs / Crew` actions so large crews never swallow the thread timeline on mobile.

## [0.6.2] - 2026-12-30

### Changed
- **Consistent `Description` wording:** replaced "Mandate" with "Description" across the UI, CLI help/output, `README.md`, and `PLUGIN_OVERVIEW.md` to match `--description`.
- **Clean demo screenshots & Marketplace install docs:** refreshed all three listing screenshots using a clean demo workspace and documented installing directly from the bb Marketplace (`bb plugin install bb-pilot`).

## [0.6.1] - 2026-12-30

### Fixed
- **Prevented silent Docs folder collisions:** creating multiple Pilots on the same project now auto-suffixes unique Docs slugs (`-2`, `-3`, …) unless `--docs` is passed explicitly, and non-Latin project names fall back cleanly to project-ID slugs.
- **Guarded `demote` and `release` against non-Pilot threads:** `bb pilot demote` now refuses ordinary threads instead of stripping their sidebar section, and `bb pilot release` refuses child threads whose parent isn't a tracked Pilot.
- **Exact Docs vault root matching:** `Open in Docs` and `Connect BB Docs` now match only a BB Docs vault pointing at the configured `driveRoot` directory, choosing a non-colliding vault name when needed.
- **Shared skills with crew + safe Delete confirmation:** child crew instructions now list `<docs>/skills/` procedures (even when `CREW.md` is empty), and deleting a skill in the Docs editor requires inline confirmation.
- **Doc save conflict protection:** editing `PILOT.md`, `CREW.md`, `NOTES.md`, or skills in the UI now checks the on-disk content hash and surfaces a Reload / Overwrite prompt instead of silently clobbering concurrent Pilot writes.
- **Rollover, promote, path, and startup cache hardening:** refused rolling over a Pilot while its turn is actively running (or from inside its own turn), re-listed crew right before archiving on rollover, preserved `previousSessionIds` on re-promote, warmed the live crew digest cache on startup and `thread.active`, and accepted Windows absolute paths alongside `/` and `~/`.
- **Docs & screenshots refresh:** updated `README.md`, `PLUGIN_OVERVIEW.md`, `skills/pilot/SKILL.md`, and refreshed all three listing screenshots from v0.6.1.

## [0.6.0] - 2026-12-29

### Changed
- **Removed duplicate above-composer crew bar (`experimental_threadContextSegment`):** BB core already displays an **Active child threads** banner (with inline child approvals) above the composer, so removing our duplicate segment eliminates stacked chrome while keeping the Pilot header pills and side-panel Crew tab clean.
- **PR-style Docs proposals for Pilot self-edits:** when Pilot Docs is mounted as a BB Docs vault, Pilots now prefer `bb docs propose` for standing-rule updates to `<docs>/PILOT.md` and `<docs>/CREW.md` (keeping `NOTES.md` direct writes).

### Fixed
- **Rollover continuity:** rolling a Pilot to a fresh session now automatically retargets scheduled `automations` pointing at the old thread and preserves any explicit per-thread `push-notifications` level.
- **Coalesced `usePilotState` store:** deduplicated `getState` RPCs across all mounted surfaces (sidebar, Pilot header, Crew tab, and open crew side-panel tabs) with a race-free `useSyncExternalStore` + dirty-loop refresh.

## [0.5.0] - 2026-12-28

### Added
- **Zero-turn Pilot creation (Draft Pilot Room):** creating a Pilot sets identity + runtime (icon, name, projects, agent, model, permissions) and opens a quiet empty Pilot room powered by BB's native `experimental_NewThreadComposer` — zero fake kickoff messages, zero LLM turns spent until you send your first real message. Draft Pilots also appear in the Pilots sidebar with a `New` badge until started.
- **Native above-composer Live Crew & `Needs you` strip:** uses BB's `experimental_threadContextSegment` slot directly above the Pilot's composer to surface blocked crew threads (`hasPendingInteraction` / errored) and clickable running crew pills that open live in the side panel.
- **Prioritized Crew side-panel launcher:** groups crew into **Needs you** (with exact pending interaction/error reason), **In progress**, and **Idle**.
- **Context Health + 1-click Fresh Session Rollover (`rolloverPilot` & `bb pilot rollover`):** shows live `contextWindowUsage` from BB's `experimental_headState` in the Pilot header and lets you roll a long-lived Pilot into a fresh session with updated `PILOT.md`/`NOTES.md`, all active crew reparented (`parentThreadId`), and the old session cleanly archived to history.
- **Capy-style in-place Instructions & Skills editor:** split Instructions view in Pilot Docs with in-place editing for `PILOT.md`, `CREW.md`, and `skills/<name>/SKILL.md` (create/edit/delete), while `NOTES.md` renders as a clean Pilot-owned live view with an optional `"Edit manually"` unlock.
- **Self-updating Pilot (`bb pilot update`):** Pilots can update their own one-line description (`bb pilot update --description "..."`) and capture standing rules in `PILOT.md`/`CREW.md` and plans in `NOTES.md`, backed by a live Active Crew & Recent Reports digest injected on session start.

## [0.4.2] - 2026-12-28

### Fixed
- **Clean Pilot creation kickoff:** removed the visible synthetic `"You are now active as ... Confirm you can read your Pilot Docs, review NOTES.md, and wait for instructions"` user bubble when creating a Pilot without a first message. Blank kickoffs now use BB's hidden `visibility: "agent-only"` input so no fake user prompt ever appears in the chat and the Pilot simply opens with a short, natural ready greeting without unnecessary tool calls.

## [0.4.1] - 2026-12-28

### Fixed
- **Pilots section `+` tooltip:** rewrote BB's Radix tooltip portal text synchronously from `"New thread in Pilots section"` to **`"New Pilot"`** when hovering the Pilots section header `+` button.

## [0.4.0] - 2026-12-28

### Added
- **Live side-panel Crew tabs (`ThreadChat` + `usePresentation`):** click any crew thread from a Pilot thread header, the fixed side-panel Crew list, or the Pilots page to watch and steer it live in BB's right side panel. Open tabs reuse a stable per-thread key, highlight in the Pilot header and Crew list, and stream live titles and running/error status directly in BB's tab strip.
- **`Open in Docs` & one-click BB Docs vault connection:** Pilot Docs (`PILOT.md`, `CREW.md`, `NOTES.md`, `reports/`, `skills/`) now link directly into BB's native **Docs** plugin (`simple-notes`), with a one-click **Connect BB Docs** button when `~/Pilots` isn't mounted as a vault yet.

### Changed
- **Renamed Pilot Drive → Pilot Docs:** clean cutover across the UI (`Docs` tab, `Docs folder`, `Open in Docs`), CLI (`bb pilot docs`, `--docs`), settings labels, agent instructions, and documentation. Existing Pilots migrate seamlessly with zero data loss.
- **Refined plugin copy:** crisper user-facing descriptions across Marketplace metadata, onboarding, modals, settings, and CLI help.

## [0.3.3] - 2026-12-28

### Added
- **Live filesystem path autocomplete in Projects picker:** typing a path starting with `/` or `~` (e.g. `/opt/projects` or `~/dev`) browses real directories on disk; press `Tab` or click `›` to drill deeper, and press `Enter` or click a folder to register it as a bb project and attach it immediately.
- **Native folder picker (`Choose folder…`):** pinned at the bottom of the Projects popover in both New Pilot and Pilot Settings to pick any local folder and attach it right away.

## [0.3.2] - 2026-12-28

### Changed
- **Redesigned New Pilot & Promote modals:** centered 72px avatar button with borderless Name input, compact key-value property rows (Projects, Agent, Model, Reasoning, Permissions), quiet Mandate box, and collapsed More options.
- **Floating popovers everywhere:** Icon picker (`Icons`, `Emoji`, `Upload`), searchable Projects picker (with checkmarks + multi-project chips), and custom Agent/Model/Permissions selects (with live provider icons) now float cleanly above modals without shifting layout or using raw OS `<select>` boxes.
- **Cleaner Pilot Settings:** Icon trigger sits inline beside Name, and Projects uses the same floating searchable picker with two-line name + `~/` path rows.

## [0.3.1] - 2026-12-28

### Added
- **Icon picker:** choose a built-in icon or emoji, or upload, drop or paste a PNG, JPEG, WebP or SVG, when creating or promoting a Pilot and in its Settings. Images are cropped to a small square.
- `--icon` on `bb pilot start` and `bb pilot promote` accepts built-in icons such as `icon:Rocket`, and rejects values that are not a valid icon.

### Fixed
- Dismissing a file chooser inside a Pilot modal no longer closes the modal.

## [0.3.0] - 2026-12-28

### Added
- **Multi-project Pilots:** a Pilot can own several bb projects with one default. Attach, remove, and change the default when creating a Pilot or in its Settings; existing Pilots keep their current project as the default.
- **Owned Projects in Pilot instructions:** each Pilot sees a table of its projects with ID, path, and role.
- **Cross-project crew:** adopt threads from any project the Pilot owns, and start crew tasks from the Pilots page.
- **Native thread context menu (`Promote to Pilot`):** right-click any top-level thread (or open its thread menu) to promote it directly into a Pilot without cluttering the Pilots sidebar.
- `bb pilot start` accepts `--project` more than once.

### Changed
- **Pilots page (`experimental_sidebar`):** the Pilot list replaces bb's thread list in the sidebar (matching Skills and Plugins), with URL-synced routes per Pilot and tab.
- **Sidebar `+` button → Create Pilot:** the `+` on the `Pilots` sidebar section is relabeled to **Create Pilot** and opens `CreatePilotModal` in place over any page.

### Removed
- The Pilots card on bb's Home screen and the `Promote thread` button from the Pilots sidebar header.

## [0.2.1] - 2026-12-26

### Changed
- **Native New Pilot composer:** replaced the custom creation modal with bb's native `experimental_NewThreadComposer` surface (full prompt editor, `@`-mentions, attachments, voice, provider/model/reasoning/project/environment/permission pickers), with an optional collapsible `Pilot options` row for Name, Emoji, Description, and Drive folder.
- **Personal workspace support:** `createPilot` now supports creating Pilots with or without an attached project (`includePersonal: true`).

## [0.2.0] - 2026-12-26

### Added
- **Pilots UI (`app.tsx`):** native bb navigation panel (`Pilots`) and command palette actions (`Open Pilots`, `New Pilot`) built on stable SDK APIs and host Tailwind theme tokens.
- **Per-Pilot identity:** each Pilot has its own name (defaults to `Pilot`), optional emoji/icon, and description/mandate injected into its context and editable in Settings.
- **Native `Pilots` sidebar section:** automatically creates and reuses a configurable native bb thread section above `Threads` (`bb.sdk.threadSections`), with `autoPin` off by default.
- **External Pilot Drive (`~/Pilots`):** per-Pilot `PILOT.md`, `CREW.md`, `NOTES.md`, `reports/`, and `skills/` outside git, with an inline Drive editor in the Pilots panel and `bb docs` vault compatibility.
- **Scoped instruction injection (`bb.agents.configure`):** Pilot threads receive global skill/routing + `PILOT.md` + `NOTES.md`; child crew threads receive only `CREW.md`; ordinary threads and side-chats receive nothing.
- **Full crew lifecycle CLI & RPC:** `bb pilot start`, `promote`, `demote`, `adopt`, `release`, `list`, and `drive`, plus `--parent-notifications auto` guidance for automatic crew wakeups.
- **Marketplace metadata:** custom monochrome compass SVG icon, `PLUGIN_OVERVIEW.md`, `bbMarketplace` category & 3 Retina screenshots.
