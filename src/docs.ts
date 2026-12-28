import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}

export function sanitizeDocsName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .replace(/-+$/u, "")
    .slice(0, 64);
  if (!slug || !DOCS_NAME_RE.test(slug)) {
    throw new Error(
      `Invalid docs folder name ${JSON.stringify(raw)}: use letters, digits, '.', '_' or '-'.`,
    );
  }
  return slug;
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
      `# ${heading} — Pilot Rules\n${descBlock}\nProject-specific rules, routing overrides, and guardrails read ONLY by this Pilot (crew threads do not read this file).\n`,
    )
  ) {
    created.push(paths.pilotRulesPath);
  }

  if (
    writeIfMissing(
      paths.crewRulesPath,
      `<!-- Standing rules injected into every crew thread spawned by this Pilot. Leave empty or add concise project rules below. -->\n`,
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
): string {
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
    throw new Error(`File ${file} exceeds maximum size of ${MAX_WRITE_BYTES} bytes.`);
  }
  const paths = resolveDocsPaths(docsRoot, docsName);
  mkdirSync(paths.docsDir, { recursive: true });
  const filePath = resolveEditableFilePath(paths, file);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

function listDirEntries(dirPath: string): string[] {
  try {
    return readdirSync(dirPath)
      .filter((name) => !name.startsWith("."))
      .sort()
      .slice(0, 100);
  } catch {
    return [];
  }
}

export function listDocsArtifacts(
  docsRoot: string,
  docsName: string,
): { reports: string[]; skills: string[] } {
  const paths = resolveDocsPaths(docsRoot, docsName);
  return {
    reports: listDirEntries(paths.reportsDir),
    skills: listDirEntries(paths.skillsDir),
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
    headerLines.push(`Mandate: ${opts.pilotDescription.trim()}`);
  }
  const projects = opts.projects ?? [];
  const spawnProject = projects.find((p) => p.isDefault)?.id ?? "$BB_PROJECT_ID";
  headerLines.push(
    `Pilot Docs (outside git): ${JSON.stringify(paths.docsDir)}`,
    vaultLine,
    `Files: PILOT.md (Pilot-only rules), CREW.md (rules injected into child crew threads), NOTES.md (living plan), reports/ (worker reports), skills/ (procedures).`,
    `Use native bb tools: \`bb thread spawn --project ${JSON.stringify(spawnProject)} --parent-self --parent-notifications auto ...\` to delegate work to crew threads that wake you automatically when done or blocked; \`bb thread tell\` / \`wait\` / \`output\` to coordinate; \`bb docs\` for Pilot Docs; \`bb tasks\` for tracked issues; \`bb memory\` for durable cross-thread memory.`,
  );

  const sections: string[] = [headerLines.join("\n")];
  if (projects.length > 0) sections.push(buildOwnedProjectsSection(projects));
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
  if (!rawCrew) return null;
  const meaningful = rawCrew.replace(/<!--[\s\S]*?-->/gu, "").trim();
  if (!meaningful) return null;

  const label = opts.pilotName?.trim() || opts.docsName;
  return [
    `# Crew Rules (from Pilot ${JSON.stringify(label)})`,
    `If asked to write a standalone report or handoff artifact outside git, save it under ${JSON.stringify(paths.reportsDir)}.`,
    "",
    meaningful,
  ].join("\n");
}
