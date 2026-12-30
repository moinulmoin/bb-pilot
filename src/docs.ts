import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DOCS_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export const DOCS_EDITABLE_FILES = ["PILOT.md", "CREW.md", "NOTES.md"] as const;
export type DocsEditableFile = (typeof DOCS_EDITABLE_FILES)[number];

const MAX_TOTAL_PILOT_CHARS = 28_000;
const MAX_TOTAL_CREW_CHARS = 8_000;
const MAX_WRITE_BYTES = 256 * 1024;

export function expandHome(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return resolve(trimmed);
}

export function trySanitizeDocsName(raw: string): string | null {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .slice(0, 64)
    .replace(/-+$/u, "");
  if (!slug || !DOCS_NAME_RE.test(slug)) return null;
  return slug;
}

export function sanitizeDocsName(raw: string): string {
  const slug = trySanitizeDocsName(raw);
  if (!slug) {
    throw new Error(
      `Invalid docs folder name ${JSON.stringify(raw)}: use letters, digits, '.', '_' or '-'.`,
    );
  }
  return slug;
}

export function hashDocContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export class DocConflictError extends Error {
  readonly code = "doc_conflict";
  readonly currentHash: string;

  constructor(label: string, currentHash: string) {
    super(
      `${label} changed on disk while you were editing (likely updated by the Pilot). Reload to see the latest version, or overwrite to keep your edits.`,
    );
    this.name = "DocConflictError";
    this.currentHash = currentHash;
  }
}

export function isValidDocsName(value: unknown): value is string {
  return typeof value === "string" && DOCS_NAME_RE.test(value);
}

export interface DocsPaths {
  root: string;
  globalDir: string;
  docsDir: string;
  reportsDir: string;
  skillsDir: string;
  globalSkillPath: string;
  globalRoutingPath: string;
  pilotRulesPath: string;
  crewRulesPath: string;
  notesPath: string;
}

export function resolveDocsPaths(docsRoot: string, docsName: string): DocsPaths {
  if (!isValidDocsName(docsName)) {
    throw new Error(`Invalid docs folder name ${JSON.stringify(docsName)}`);
  }
  const root = expandHome(docsRoot);
  const globalDir = join(root, "_global");
  const docsDir = join(root, docsName);
  return {
    root,
    globalDir,
    docsDir,
    reportsDir: join(docsDir, "reports"),
    skillsDir: join(docsDir, "skills"),
    globalSkillPath: join(globalDir, "PILOT-SKILL.md"),
    globalRoutingPath: join(globalDir, "ROUTING.md"),
    pilotRulesPath: join(docsDir, "PILOT.md"),
    crewRulesPath: join(docsDir, "CREW.md"),
    notesPath: join(docsDir, "NOTES.md"),
  };
}

function resolveEditableFilePath(paths: DocsPaths, file: DocsEditableFile): string {
  switch (file) {
    case "PILOT.md":
      return paths.pilotRulesPath;
    case "CREW.md":
      return paths.crewRulesPath;
    case "NOTES.md":
      return paths.notesPath;
  }
}

function writeIfMissing(filePath: string, content: string): boolean {
  if (existsSync(filePath)) return false;
  writeFileSync(filePath, content, { encoding: "utf8", flag: "wx" });
  return true;
}

export function ensureDocsScaffold(
  docsRoot: string,
  docsName: string,
  opts?: {
    projectName?: string;
    pilotName?: string;
    description?: string;
  },
): { paths: DocsPaths; created: string[] } {
  const paths = resolveDocsPaths(docsRoot, docsName);
  mkdirSync(paths.globalDir, { recursive: true });
  mkdirSync(paths.docsDir, { recursive: true });
  mkdirSync(paths.reportsDir, { recursive: true });
  mkdirSync(paths.skillsDir, { recursive: true });

  const heading = opts?.pilotName?.trim() || opts?.projectName?.trim() || docsName;
  const descBlock = opts?.description?.trim() ? `\n${opts.description.trim()}\n` : "";
  const created: string[] = [];

  if (
    writeIfMissing(
      paths.pilotRulesPath,
      [
        `# ${heading} — Pilot Rules`,
        descBlock.trim(),
        `Rules, model routing, and guardrails read ONLY by this Pilot (crew threads do not read this file).`,
        ``,
        `## Standing Rules`,
        `- When the user states a durable preference ("from now on, always…"), record a dated bullet here (Pilot-only) or in \`CREW.md\` (crew-wide) and confirm.`,
        `- Prefer independent review from a different model/provider before merging consequential changes.`,
        `- Settle completed crew threads (\`bb pilot settle --thread <id>\`) once their work is merged or summarized in \`NOTES.md\`.`,
        ``,
        `## Model Routing`,
        `<!-- Optional per-role routing preferences, e.g. Builder / Independent Reviewer / Research. -->`,
        ``,
      ]
        .filter((line, idx, arr) => !(line === "" && (idx === 0 || arr[idx - 1] === "")))
        .join("\n"),
    )
  ) {
    created.push(paths.pilotRulesPath);
  }

  if (
    writeIfMissing(
      paths.crewRulesPath,
      [
        `<!-- Standing rules injected into every crew thread spawned by this Pilot. -->`,
        `- Prove changes by running the real check or behavior; report only what you actually ran.`,
        `- For long logs, audits, or multi-file reports, save the full report under \`reports/<slug>.md\` in Pilot Docs and reply to the Pilot with a concise summary (≤5 lines) plus the report path.`,
        ``,
      ].join("\n"),
    )
  ) {
    created.push(paths.crewRulesPath);
  }

  if (
    writeIfMissing(
      paths.notesPath,
      `# ${heading} — Pilot Notes\n\nLiving plan, active crew threads, open decisions, and next steps.\n`,
    )
  ) {
    created.push(paths.notesPath);
  }

  return { paths, created };
}

export function readDocsFile(
  docsRoot: string,
  docsName: string,
  file: DocsEditableFile,
): string {
  const paths = resolveDocsPaths(docsRoot, docsName);
  const filePath = resolveEditableFilePath(paths, file);
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

export function writeDocsFile(
  docsRoot: string,
  docsName: string,
  file: DocsEditableFile,
  content: string,
  opts?: { expectedHash?: string },
): { savedPath: string; hash: string } {
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
    throw new Error(`File ${file} exceeds maximum size of ${MAX_WRITE_BYTES} bytes.`);
  }
  const paths = resolveDocsPaths(docsRoot, docsName);
  mkdirSync(paths.docsDir, { recursive: true });
  const filePath = resolveEditableFilePath(paths, file);
  if (opts?.expectedHash !== undefined) {
    let current = "";
    try {
      current = readFileSync(filePath, "utf8");
    } catch {
      current = "";
    }
    const currentHash = hashDocContent(current);
    if (currentHash !== opts.expectedHash) {
      throw new DocConflictError(file, currentHash);
    }
  }
  writeFileSync(filePath, content, "utf8");
  return { savedPath: filePath, hash: hashDocContent(content) };
}

export interface SkillEntry {
  name: string;
  storage: "dir" | "flat";
  relPath: string;
}

function listRecentEntries(dirPath: string): string[] {
  try {
    const items: Array<{ name: string; mtimeMs: number }> = [];
    for (const name of readdirSync(dirPath)) {
      if (name.startsWith(".")) continue;
      try {
        const st = statSync(join(dirPath, name));
        items.push({ name, mtimeMs: st.mtimeMs });
      } catch {
        // Ignore broken entries
      }
    }
    return items
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
      .slice(0, 100)
      .map((item) => item.name);
  } catch {
    return [];
  }
}

export function listSkillEntries(docsRoot: string, docsName: string): SkillEntry[] {
  const paths = resolveDocsPaths(docsRoot, docsName);
  try {
    const byName = new Map<string, SkillEntry>();
    for (const entry of readdirSync(paths.skillsDir)) {
      if (entry.startsWith(".")) continue;
      const full = join(paths.skillsDir, entry);
      try {
        const st = statSync(full);
        if (st.isDirectory() && isValidDocsName(entry)) {
          if (existsSync(join(full, "SKILL.md"))) {
            byName.set(entry, {
              name: entry,
              storage: "dir",
              relPath: `skills/${entry}/SKILL.md`,
            });
          }
        } else if (st.isFile() && entry.endsWith(".md")) {
          const slug = entry.slice(0, -3);
          if (isValidDocsName(slug) && !byName.has(slug)) {
            byName.set(slug, {
              name: slug,
              storage: "flat",
              relPath: `skills/${slug}.md`,
            });
          }
        }
      } catch {
        // Ignore broken entries
      }
    }
    return [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 100);
  } catch {
    return [];
  }
}

function resolveExistingSkill(
  docsRoot: string,
  docsName: string,
  slug: string,
): { filePath: string; entry: SkillEntry } | null {
  const paths = resolveDocsPaths(docsRoot, docsName);
  const dirFile = join(paths.skillsDir, slug, "SKILL.md");
  if (existsSync(dirFile)) {
    return {
      filePath: dirFile,
      entry: { name: slug, storage: "dir", relPath: `skills/${slug}/SKILL.md` },
    };
  }
  const flatFile = join(paths.skillsDir, `${slug}.md`);
  if (existsSync(flatFile)) {
    return {
      filePath: flatFile,
      entry: { name: slug, storage: "flat", relPath: `skills/${slug}.md` },
    };
  }
  return null;
}

export function readSkillFile(
  docsRoot: string,
  docsName: string,
  rawSkillName: string,
): { name: string; relPath: string; content: string; hash: string } {
  const slug = sanitizeDocsName(rawSkillName);
  const existing = resolveExistingSkill(docsRoot, docsName, slug);
  if (!existing) {
    return { name: slug, relPath: `skills/${slug}/SKILL.md`, content: "", hash: hashDocContent("") };
  }
  try {
    const content = readFileSync(existing.filePath, "utf8");
    return {
      name: existing.entry.name,
      relPath: existing.entry.relPath,
      content,
      hash: hashDocContent(content),
    };
  } catch {
    return { name: existing.entry.name, relPath: existing.entry.relPath, content: "", hash: hashDocContent("") };
  }
}

export function createSkillFile(
  docsRoot: string,
  docsName: string,
  rawSkillName: string,
  content: string,
): { name: string; relPath: string; savedPath: string; hash: string } {
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
    throw new Error(`Skill ${rawSkillName} exceeds maximum size of ${MAX_WRITE_BYTES} bytes.`);
  }
  const slug = sanitizeDocsName(rawSkillName);
  if (resolveExistingSkill(docsRoot, docsName, slug)) {
    throw new Error(`Skill "${slug}" already exists.`);
  }
  const paths = resolveDocsPaths(docsRoot, docsName);
  const skillDir = join(paths.skillsDir, slug);
  mkdirSync(skillDir, { recursive: true });
  const savedPath = join(skillDir, "SKILL.md");
  writeFileSync(savedPath, content, { encoding: "utf8", flag: "wx" });
  return { name: slug, relPath: `skills/${slug}/SKILL.md`, savedPath, hash: hashDocContent(content) };
}

export function writeSkillFile(
  docsRoot: string,
  docsName: string,
  rawSkillName: string,
  content: string,
  opts?: { expectedHash?: string },
): { name: string; relPath: string; savedPath: string; hash: string } {
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
    throw new Error(`Skill ${rawSkillName} exceeds maximum size of ${MAX_WRITE_BYTES} bytes.`);
  }
  const slug = sanitizeDocsName(rawSkillName);
  const existing = resolveExistingSkill(docsRoot, docsName, slug);
  if (opts?.expectedHash !== undefined) {
    let current = "";
    if (existing) {
      try {
        current = readFileSync(existing.filePath, "utf8");
      } catch {
        current = "";
      }
    }
    const currentHash = hashDocContent(current);
    if (currentHash !== opts.expectedHash) {
      throw new DocConflictError(`Skill "${slug}"`, currentHash);
    }
  }
  if (existing) {
    writeFileSync(existing.filePath, content, "utf8");
    return {
      name: slug,
      relPath: existing.entry.relPath,
      savedPath: existing.filePath,
      hash: hashDocContent(content),
    };
  }
  const paths = resolveDocsPaths(docsRoot, docsName);
  const skillDir = join(paths.skillsDir, slug);
  mkdirSync(skillDir, { recursive: true });
  const savedPath = join(skillDir, "SKILL.md");
  writeFileSync(savedPath, content, "utf8");
  return { name: slug, relPath: `skills/${slug}/SKILL.md`, savedPath, hash: hashDocContent(content) };
}

export function deleteSkillFile(docsRoot: string, docsName: string, rawSkillName: string): boolean {
  const slug = sanitizeDocsName(rawSkillName);
  const existing = resolveExistingSkill(docsRoot, docsName, slug);
  if (!existing) return false;
  rmSync(existing.filePath, { force: true });
  if (existing.entry.storage === "dir") {
    const paths = resolveDocsPaths(docsRoot, docsName);
    try {
      // Remove the skill directory only if it is now completely empty.
      rmdirSync(join(paths.skillsDir, slug));
    } catch {
      // Leave directory intact if other files exist inside it.
    }
  }
  return true;
}

export function listDocsArtifacts(
  docsRoot: string,
  docsName: string,
): { reports: string[]; skills: string[]; skillEntries: SkillEntry[] } {
  const paths = resolveDocsPaths(docsRoot, docsName);
  const skillEntries = listSkillEntries(docsRoot, docsName);
  return {
    reports: listRecentEntries(paths.reportsDir),
    skills: skillEntries.map((entry) => entry.name),
    skillEntries,
  };
}

function readTrimmed(filePath: string, maxChars: number): string | null {
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    if (!raw) return null;
    if (raw.length <= maxChars) return raw;
    return `${raw.slice(0, maxChars)}\n\n[Truncated — read full file at ${filePath}]`;
  } catch {
    return null;
  }
}

export interface OwnedProjectRow {
  id: string;
  name: string;
  path: string | null;
  isDefault: boolean;
}

export interface CrewDigestRow {
  id: string;
  title: string;
  status: string;
  projectName: string;
  needsAttention: boolean;
  attentionLabel?: string | null;
}

function buildCrewDigestSection(
  crew: readonly CrewDigestRow[],
  reports: readonly string[],
): string | null {
  if (crew.length === 0 && reports.length === 0) return null;
  const lines: string[] = [];
  if (crew.length > 0) {
    lines.push("## Live Crew Threads", "", "| Thread | Project | Status |", "| --- | --- | --- |");
    for (const c of crew.slice(0, 20)) {
      const state = c.needsAttention
        ? `${c.status} (needs user: ${c.attentionLabel || "blocked"})`
        : c.status;
      lines.push(
        `| ${tableCell(c.title || c.id)} (${tableCell(c.id)}) | ${tableCell(c.projectName)} | ${tableCell(state)} |`,
      );
    }
  }
  if (reports.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(
      `Recent crew reports in \`reports/\` (newest first): ${reports
        .slice(0, 10)
        .map((r) => `\`${r}\``)
        .join(", ")}.`,
    );
  }
  return lines.join("\n");
}

function tableCell(value: string): string {
  return value.replace(/\s+/gu, " ").replace(/[\\|`]/gu, "\\$&");
}

function buildOwnedProjectsSection(projects: readonly OwnedProjectRow[]): string {
  const rows = projects.map(
    (p) =>
      `| ${tableCell(p.name)} (${tableCell(p.id)}) | ${p.path ? tableCell(p.path) : "unknown (run `bb project list`)"} | ${p.isDefault ? "Default" : "Attached"} |`,
  );
  return [
    "## Owned Projects",
    "",
    "| Project | Path | Role |",
    "| --- | --- | --- |",
    ...rows,
    "",
    "Spawn crew in the Default project unless the task belongs to an Attached one; then pass that project's ID (in parentheses) to `--project` and omit `--environment`, because environments belong to one project.",
  ].join("\n");
}

export function buildPilotInstructions(opts: {
  docsRoot: string;
  docsName: string;
  pilotName?: string;
  pilotDescription?: string;
  projects?: readonly OwnedProjectRow[];
  docsVaultName?: string;
  crew?: readonly CrewDigestRow[];
}): string {
  const paths = resolveDocsPaths(opts.docsRoot, opts.docsName);
  const vaultLine = opts.docsVaultName
    ? `BB Docs vault: ${JSON.stringify(opts.docsVaultName)} (folder ${JSON.stringify(opts.docsName)})`
    : `Docs folder: ${JSON.stringify(paths.docsDir)}`;

  const headerLines = [
    "# Pilot Thread Context",
    `Role: Pilot${opts.pilotName ? ` (${opts.pilotName})` : ""} · docs folder ${JSON.stringify(opts.docsName)}.`,
  ];
  if (opts.pilotDescription?.trim()) {
    headerLines.push(`Description: ${opts.pilotDescription.trim()}`);
  }
  const projects = opts.projects ?? [];
  const spawnProject = projects.find((p) => p.isDefault)?.id ?? "$BB_PROJECT_ID";
  headerLines.push(
    `Pilot Docs (outside git): ${JSON.stringify(paths.docsDir)}`,
    vaultLine,
    `Files: PILOT.md (Pilot-only rules), CREW.md (rules read by every crew thread), NOTES.md (your living plan & state), reports/ (crew reports), skills/<name>/SKILL.md (reusable procedures).`,
    opts.docsVaultName
      ? `Self-maintenance: update NOTES.md directly as your living plan & state, update your one-line summary with \`bb pilot update --description "..."\`, and when proposing standing-rule changes to \`${opts.docsName}/PILOT.md\` or \`${opts.docsName}/CREW.md\` prefer \`bb docs propose --vault ${JSON.stringify(opts.docsVaultName)}\` so the user can review and accept the diff — only write PILOT.md/CREW.md directly if the user explicitly asks you to.`
      : `Self-maintenance: when the user first defines what you own (or refines your role), capture standing Pilot rules in PILOT.md, crew-wide rules in CREW.md, keep your plan current in NOTES.md, and update your one-line summary with \`bb pilot update --description "..."\`.`,
    `Stay thin: delegate coding, research, and tests to crew threads via \`bb thread spawn --project ${JSON.stringify(spawnProject)} --parent-self --parent-notifications auto ...\` so they wake you when done or blocked. Give crew threads front-loaded short titles (≤36 chars, e.g. "PR #1128 review", "PostHog alert IDs") instead of verbose prefixes. Ask crew threads to write long findings to \`reports/<slug>.md\` and return a ≤5-line summary + path. Settle finished crew with \`bb pilot settle --thread <id>\` (or \`bb pilot settle --all-finished --keep-recent 5\`) once summarized in NOTES.md so active lists stay calm.`,
    `Reporting: the user reads your messages, not the crew traffic. Lead with the outcome in 1–3 short plain sentences: what landed, what failed, or the decision you need. When a crew update changes none of those, end the turn with at most one short line. Do not repeat what you are still waiting on, and leave out commit hashes, run IDs, and thread mentions unless the user needs to open them.`,
  );

  const sections: string[] = [headerLines.join("\n")];
  if (projects.length > 0) sections.push(buildOwnedProjectsSection(projects));
  const artifacts = listDocsArtifacts(opts.docsRoot, opts.docsName);
  const crewDigest = buildCrewDigestSection(opts.crew ?? [], artifacts.reports);
  if (crewDigest) sections.push(crewDigest);
  let remaining =
    MAX_TOTAL_PILOT_CHARS - sections.reduce((total, section) => total + section.length + 2, 0);

  const candidates: Array<{ heading: string; path: string; cap: number }> = [
    { heading: "## Global Pilot Skill", path: paths.globalSkillPath, cap: 10_000 },
    { heading: "## Global Routing Defaults", path: paths.globalRoutingPath, cap: 6_000 },
    { heading: "## Project Pilot Rules (PILOT.md)", path: paths.pilotRulesPath, cap: 6_000 },
    { heading: "## Current Plan & State (NOTES.md)", path: paths.notesPath, cap: 5_000 },
  ];

  for (const item of candidates) {
    if (remaining < 200) break;
    const content = readTrimmed(item.path, Math.min(item.cap, remaining - 80));
    if (!content) continue;
    const block = `${item.heading}\n\n${content}`;
    sections.push(block);
    remaining -= block.length + 2;
  }

  return sections.join("\n\n");
}

export function buildCrewInstructions(opts: {
  docsRoot: string;
  docsName: string;
  pilotName?: string;
}): string | null {
  const paths = resolveDocsPaths(opts.docsRoot, opts.docsName);
  const rawCrew = readTrimmed(paths.crewRulesPath, MAX_TOTAL_CREW_CHARS);
  const meaningful = rawCrew ? rawCrew.replace(/<!--[\s\S]*?-->/gu, "").trim() : "";
  const skillEntries = listSkillEntries(opts.docsRoot, opts.docsName);
  if (!meaningful && skillEntries.length === 0) return null;

  const label = opts.pilotName?.trim() || opts.docsName;
  const lines: string[] = [
    `# Crew Rules (from Pilot ${JSON.stringify(label)})`,
    `Save long audits, logs, or handoff artifacts outside git under ${JSON.stringify(paths.reportsDir)} and keep your final reply concise (≤5 lines + report path) so the Pilot's context stays lean.`,
  ];

  if (skillEntries.length > 0) {
    lines.push(
      "",
      "## Shared Pilot Skills (read on demand when relevant)",
      ...skillEntries.slice(0, 30).map((entry) => `- \`${entry.name}\`: ${join(paths.docsDir, entry.relPath)}`),
    );
  }

  if (meaningful) {
    lines.push("", meaningful);
  }

  return lines.join("\n");
}
