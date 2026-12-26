# Changelog

All notable changes to `bb-pilot` are documented in this file.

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
