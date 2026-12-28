import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  DOCS_EDITABLE_FILES,
  buildCrewInstructions,
  buildPilotInstructions,
  ensureDocsScaffold,
  expandHome,
  isValidDocsName,
  listDocsArtifacts,
  readDocsFile,
  resolveDocsPaths,
  sanitizeDocsName,
  writeDocsFile,
  type OwnedProjectRow,
} from "./src/docs.js";

const execFileAsync = promisify(execFile);
const DOCS_VAULT_CACHE_TTL_MS = 30_000;
import { PILOT_ICON_MAX_CHARS, parsePilotIcon } from "./src/icon.js";

const PILOT_INDEX_KV_KEY = "pilot-threads-v1";
/** Uploaded images get a key each: a kv value caps at 256 KB, too small for an index holding them. */
const PILOT_ICON_KV_PREFIX = "pilot-icon-v1:";
const MAX_OWNED_PROJECTS = 50;
const THREAD_PAGE_SIZE = 200;
const MAX_FOLDER_SUGGESTIONS = 30;
const MAX_LOOSE_THREADS_PER_PROJECT = 100;

interface OwnedProjects {
  /** Every BB project this Pilot owns, in display order. */
  projectIds: string[];
  /** Always a member of projectIds; null only when the Pilot owns no project. */
  defaultProjectId: string | null;
  /** Mirrors defaultProjectId for callers and records that predate multi-project Pilots. */
  projectId: string | null;
}

interface PilotRecord extends OwnedProjects {
  docs: string;
  name: string;
  icon: string;
  description: string;
  createdAt: number;
}

type PilotIndex = Record<string, PilotRecord>;

const INVALID_ICON_MESSAGE =
  "Icon must be an emoji (up to 16 characters), icon:<name>, or a PNG, JPEG or WebP data URL up to 128 KB.";

const pilotIconSchema = z
  .string()
  .max(PILOT_ICON_MAX_CHARS)
  .trim()
  .refine((icon) => parsePilotIcon(icon) !== null, INVALID_ICON_MESSAGE);

/** For stored icons and thread metadata, which anything can write: drops what is not a valid icon. */
function sanitizePilotIcon(raw: unknown): string {
  return typeof raw === "string" && parsePilotIcon(raw) ? raw.trim() : "";
}

function isImageIcon(icon: string): boolean {
  return parsePilotIcon(icon)?.kind === "image";
}

/** The icon without image data, for places that cannot hold or should not show a large blob. */
function compactIcon(icon: string): string {
  return isImageIcon(icon) ? "" : icon;
}

function parseCliIcon(raw: string | undefined): string | undefined {
  if (raw !== undefined && !parsePilotIcon(raw)) {
    throw new PluginCliError(INVALID_ICON_MESSAGE, { code: "invalid_icon" });
  }
  return raw;
}

/** Replaces image data with a label, so CLI output never carries base64. */
function withCliIcon<T extends { icon: string }>(payload: T): T {
  const icon = parsePilotIcon(payload.icon);
  return icon?.kind === "image" ? { ...payload, icon: `uploaded image (${icon.mimeType})` } : payload;
}

interface ProjectInfo {
  id: string;
  name: string;
  path: string | null;
  defaultHostId: string | null;
}

/** The parts of a bb project that Pilot reads. */
interface BbProject {
  id: string;
  name: string;
  sources: ReadonlyArray<{ hostId: string | null; isDefault: boolean; path?: string | null }>;
}

function toProjectInfo(project: BbProject): ProjectInfo {
  const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
  return {
    id: project.id,
    name: project.name,
    defaultHostId: source?.hostId ?? null,
    path: source?.path ?? null,
  };
}

/** Drops trailing slashes, so that one folder always compares equal. */
function normalizeFolderPath(path: string): string {
  return path.replace(/(?<=.)\/+$/u, "");
}

/** Projects with a folder on `hostId`, keyed by that folder. */
function projectIdsByPath(projects: readonly BbProject[], hostId: string): Map<string, string> {
  const ids = new Map<string, string>();
  for (const project of projects) {
    for (const source of project.sources) {
      if (source.hostId !== hostId || !source.path) continue;
      const path = normalizeFolderPath(source.path);
      if (!ids.has(path)) ids.set(path, project.id);
    }
  }
  return ids;
}

async function listHiddenFolders(directory: string): Promise<Array<{ name: string; path: string }>> {
  const dirents = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const folders = await Promise.all(
    dirents
      .filter((d) => d.name.startsWith("."))
      .map(async ({ name }) => {
        const path = join(directory, name);
        const info = await stat(path).catch(() => null);
        return info?.isDirectory() ? [{ name, path }] : [];
      }),
  );
  return folders.flat().sort((a, b) => a.name.localeCompare(b.name));
}

/** Builds a consistent project set, reading single-project values that only have `projectId`. */
function normalizeOwnedProjects(raw: {
  projectIds?: unknown;
  defaultProjectId?: unknown;
  projectId?: unknown;
}): OwnedProjects {
  const listed = Array.isArray(raw.projectIds) ? raw.projectIds : [raw.projectId];
  const projectIds = [
    ...new Set(listed.filter((id): id is string => typeof id === "string" && id.length > 0)),
  ].slice(0, MAX_OWNED_PROJECTS);
  const defaultProjectId =
    projectIds.find((id) => id === raw.defaultProjectId) ?? projectIds[0] ?? null;
  return { projectIds, defaultProjectId, projectId: defaultProjectId };
}

const crewThreadSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  status: z.string(),
  providerId: z.string(),
  model: z.string().nullable(),
  projectId: z.string(),
  projectName: z.string(),
  updatedAt: z.number(),
});

const ownedProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string().nullable(),
  isDefault: z.boolean(),
  /** False when the project was deleted from BB but is still attached to the Pilot. */
  available: z.boolean(),
});

const pilotSummarySchema = z.object({
  threadId: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
  title: z.string().nullable(),
  status: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  projectIds: z.array(z.string()),
  defaultProjectId: z.string().nullable(),
  projects: z.array(ownedProjectSchema),
  providerId: z.string(),
  model: z.string().nullable(),
  sectionId: z.string().nullable(),
  pinned: z.boolean(),
  docs: z.string(),
  docsDir: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  crew: z.array(crewThreadSummarySchema),
});

const projectSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  defaultHostId: z.string().nullable(),
  path: z.string().nullable(),
});

const providerSummarySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  available: z.boolean(),
  placement: z.string().nullable(),
});

const looseThreadSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  status: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  providerId: z.string(),
  parentThreadId: z.string().nullable(),
  updatedAt: z.number(),
});

const editableFileSchema = z.enum(DOCS_EDITABLE_FILES);

const docsVaultStatusSchema = z.object({
  available: z.boolean(),
  connected: z.boolean(),
  vaultId: z.string().nullable(),
  vaultName: z.string().nullable(),
  docsRoot: z.string(),
});

const getStateOutputSchema = z.object({
  pilots: z.array(pilotSummarySchema),
  projects: z.array(projectSummarySchema),
  providers: z.array(providerSummarySchema),
  looseThreads: z.array(looseThreadSummarySchema),
  section: z
    .object({
      id: z.string(),
      name: z.string(),
    })
    .nullable(),
  docsVault: docsVaultStatusSchema,
  settings: z.object({
    docsRoot: z.string(),
    docsVaultName: z.string(),
    sectionName: z.string(),
    autoPin: z.boolean(),
    defaultProvider: z.string(),
    defaultModel: z.string(),
    defaultReasoningLevel: z.string(),
    defaultPermissionMode: z.enum(["full", "accept-edits", "auto"]),
    defaultEnvironment: z.string(),
  }),
});

export type PilotSummary = z.infer<typeof pilotSummarySchema>;
export type ProjectSummary = z.infer<typeof projectSummarySchema>;
export type ProviderSummary = z.infer<typeof providerSummarySchema>;
export type LooseThreadSummary = z.infer<typeof looseThreadSummarySchema>;
export type DocsVaultStatus = z.infer<typeof docsVaultStatusSchema>;
const threadContextOutputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pilot"),
    pilot: pilotSummarySchema,
    docsRoot: z.string(),
    docsVault: docsVaultStatusSchema,
  }),
  z.object({
    kind: z.literal("crew"),
    parentPilotThreadId: z.string(),
    parentPilotName: z.string(),
    docs: z.string(),
  }),
  z.object({
    kind: z.literal("unconfigured-in-section"),
    threadId: z.string(),
    title: z.string(),
    projectId: z.string(),
    providerId: z.string(),
    sectionName: z.string(),
  }),
  z.object({
    kind: z.literal("none"),
  }),
]);

export type PilotStatePayload = z.infer<typeof getStateOutputSchema>;
export type ThreadPilotContext = z.infer<typeof threadContextOutputSchema>;

export const rpcContract = defineRpcContract({
  getState: {
    input: z.null(),
    output: getStateOutputSchema,
  },
  listHostDirectory: {
    input: z.object({ query: z.string().max(1024) }).strict(),
    output: z.object({
      baseDir: z.string(),
      exactDirPath: z.string().nullable(),
      exactProjectId: z.string().nullable(),
      folders: z.array(
        z.object({
          name: z.string(),
          path: z.string(),
          projectId: z.string().nullable(),
        }),
      ),
    }),
  },
  pickProjectFolder: {
    input: z.null(),
    output: z.object({ path: z.string().nullable() }),
  },
  ensureProjectFromPath: {
    input: z
      .object({
        path: z.string().min(1).max(1024),
        name: z.string().max(120).optional(),
      })
      .strict(),
    output: z.object({ project: projectSummarySchema, created: z.boolean() }),
  },
  getThreadContext: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: threadContextOutputSchema,
  },
  listProviderModels: {
    input: z
      .object({
        providerId: z.string().min(1),
        projectId: z.string().optional(),
      })
      .strict(),
    output: z.object({
      models: z.array(
        z.object({
          id: z.string(),
          displayName: z.string(),
          isDefault: z.boolean(),
          reasoningEfforts: z.array(z.string()),
        }),
      ),
    }),
  },
  createPilot: {
    input: z
      .object({
        projectId: z.string().min(1).optional(),
        projectIds: z.array(z.string().min(1)).max(MAX_OWNED_PROJECTS).optional(),
        defaultProjectId: z.string().min(1).nullable().optional(),
        name: z.string().max(80).optional(),
        icon: pilotIconSchema.optional(),
        description: z.string().max(600).optional(),
        docs: z.string().max(64).optional(),
        providerId: z.string().optional(),
        model: z.string().optional(),
        reasoningLevel: z.string().optional(),
        permissionMode: z.enum(["full", "accept-edits", "auto"]).optional(),
        environment: z.string().optional(),
        prompt: z.string().max(8000).optional(),
        composerInput: z.array(z.unknown()).optional(),
        composerEnvironment: z.record(z.string(), z.unknown()).optional(),
        executionInputSources: z.record(z.string(), z.unknown()).optional(),
        serviceTier: z.string().optional(),
        sessionOptions: z.record(z.string(), z.unknown()).optional(),
        sendAt: z.number().optional(),
        pluginSubmission: z
          .object({
            pluginId: z.string(),
            data: z.unknown(),
          })
          .optional(),
        sectionName: z.string().optional(),
        noSection: z.boolean().optional(),
        pin: z.boolean().optional(),
        noPin: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
      title: z.string(),
      name: z.string(),
      icon: z.string(),
      description: z.string(),
      projectId: z.string(),
      projectName: z.string(),
      projectIds: z.array(z.string()),
      defaultProjectId: z.string().nullable(),
      sectionId: z.string().nullable(),
      sectionName: z.string().nullable(),
      docs: z.string(),
      docsDir: z.string(),
      createdFiles: z.array(z.string()),
    }),
  },
  updatePilot: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).max(80).optional(),
        icon: pilotIconSchema.optional(),
        description: z.string().max(600).optional(),
        syncTitle: z.boolean().optional(),
        projectIds: z.array(z.string().min(1)).max(MAX_OWNED_PROJECTS).optional(),
        defaultProjectId: z.string().min(1).nullable().optional(),
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
      name: z.string(),
      icon: z.string(),
      description: z.string(),
      title: z.string(),
      projectId: z.string().nullable(),
      projectIds: z.array(z.string()),
      defaultProjectId: z.string().nullable(),
    }),
  },
  promoteThread: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().max(80).optional(),
        icon: pilotIconSchema.optional(),
        description: z.string().max(600).optional(),
        docs: z.string().max(64).optional(),
        sectionName: z.string().optional(),
        noSection: z.boolean().optional(),
        pin: z.boolean().optional(),
        noPin: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
      name: z.string(),
      icon: z.string(),
      description: z.string(),
      projectId: z.string(),
      projectName: z.string(),
      projectIds: z.array(z.string()),
      defaultProjectId: z.string().nullable(),
      sectionId: z.string().nullable(),
      sectionName: z.string().nullable(),
      docs: z.string(),
      docsDir: z.string(),
      createdFiles: z.array(z.string()),
    }),
  },
  demotePilot: {
    input: z
      .object({
        threadId: z.string().min(1),
        keepSection: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
      demoted: z.boolean(),
    }),
  },
  adoptThread: {
    input: z
      .object({
        pilotThreadId: z.string().min(1),
        threadId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      pilotThreadId: z.string(),
      threadId: z.string(),
    }),
  },
  spawnCrew: {
    input: z
      .object({
        pilotThreadId: z.string().min(1),
        prompt: z.string().trim().min(1).max(8000),
        projectId: z.string().min(1).optional(),
      })
      .strict(),
    output: z.object({
      pilotThreadId: z.string(),
      threadId: z.string(),
      projectId: z.string(),
    }),
  },
  releaseThread: {
    input: z
      .object({
        threadId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
    }),
  },
  getDocsFiles: {
    input: z
      .object({
        threadId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      docs: z.string(),
      docsDir: z.string(),
      docsVault: docsVaultStatusSchema,
      files: z.object({
        "PILOT.md": z.string(),
        "CREW.md": z.string(),
        "NOTES.md": z.string(),
      }),
      reports: z.array(z.string()),
      skills: z.array(z.string()),
    }),
  },
  saveDocsFile: {
    input: z
      .object({
        threadId: z.string().min(1),
        file: editableFileSchema,
        content: z.string(),
      })
      .strict(),
    output: z.object({
      file: editableFileSchema,
      savedPath: z.string(),
    }),
  },
  connectDocsVault: {
    input: z.null(),
    output: docsVaultStatusSchema,
  },
});


export default async function plugin(bb: BbPluginApi) {
  const settingsDef = bb.settings.define({
    driveRoot: {
      type: "string",
      label: "Pilot Docs directory",
      description:
        "Folder outside git storing _global/ and per-Pilot Markdown docs (connects directly to BB Docs).",
      default: "~/Pilots",
    },
    docsVaultName: {
      type: "string",
      label: "BB Docs vault ID",
      description: "BB Docs vault pointing at your Pilot Docs directory (used for Open in Docs links).",
      default: "pilots",
    },
    sectionName: {
      type: "string",
      label: "Sidebar section name",
      description:
        "Native bb thread section grouping Pilot threads above Threads (leave blank to disable).",
      default: "Pilots",
    },
    autoPin: {
      type: "boolean",
      label: "Auto-pin Pilot threads",
      description:
        "Pin Pilot threads automatically. Off by default when using a dedicated sidebar section.",
      default: false,
    },
    defaultProvider: {
      type: "string",
      label: "Default Pilot provider",
      description: "Optional default bb provider ID (leave blank for bb project default).",
      default: "",
    },
    defaultModel: {
      type: "string",
      label: "Default Pilot model",
      description: "Optional default model ID (leave blank for provider default).",
      default: "",
    },
    defaultReasoningLevel: {
      type: "string",
      label: "Default reasoning level",
      description: "Optional reasoning level (leave blank for provider default).",
      default: "",
    },
    defaultPermissionMode: {
      type: "select",
      label: "Default permission mode",
      description: "Permission mode for new Pilot threads.",
      options: ["full", "accept-edits", "auto"],
      default: "full",
    },
    defaultEnvironment: {
      type: "string",
      label: "Default environment provider",
      description:
        "Environment provider ID for Pilot threads (project-checkout avoids extra worktrees; use project-default for bb default).",
      default: "project-checkout",
    },
  });

  let currentSettings = await settingsDef.get();
  let cachedDocsVault: { value: DocsVaultStatus; expiresAt: number } | null = null;
  settingsDef.onChange((next) => {
    currentSettings = next;
    cachedDocsVault = null;
    bb.realtime.publish("pilots:changed", { reason: "settings" });
  });

  function resolveBbCliBin(): string {
    if (process.env.BB_CLI_BIN?.trim()) return process.env.BB_CLI_BIN.trim();
    const installed = join(homedir(), ".bb", "bin", "bb");
    return existsSync(installed) ? installed : "bb";
  }

  async function canonicalPath(input: string): Promise<string> {
    const expanded = normalizeFolderPath(expandHome(input));
    return normalizeFolderPath(await realpath(expanded).catch(() => expanded));
  }

  interface RawDocsVault {
    id: string;
    name: string;
    hostId: string | null;
    rootPath: string;
  }

  async function listBbDocsVaults(): Promise<{ available: boolean; vaults: RawDocsVault[] }> {
    try {
      const { stdout } = await execFileAsync(resolveBbCliBin(), ["docs", "vaults", "--json"], {
        timeout: 4_000,
      });
      const parsed = JSON.parse(stdout) as unknown;
      if (!Array.isArray(parsed)) return { available: true, vaults: [] };
      const vaults = parsed.filter(
        (v): v is RawDocsVault =>
          Boolean(v) &&
          typeof v === "object" &&
          typeof (v as RawDocsVault).id === "string" &&
          typeof (v as RawDocsVault).rootPath === "string",
      );
      return { available: true, vaults };
    } catch {
      return { available: false, vaults: [] };
    }
  }

  async function resolveDocsVaultStatus(forceRefresh = false): Promise<DocsVaultStatus> {
    const now = Date.now();
    if (!forceRefresh && cachedDocsVault && cachedDocsVault.expiresAt > now) {
      return cachedDocsVault.value;
    }
    const docsRoot = expandHome(currentSettings.driveRoot);
    const wantedId = currentSettings.docsVaultName.trim().toLowerCase();
    const { available, vaults } = await listBbDocsVaults();
    let matched: RawDocsVault | undefined;
    if (available && vaults.length > 0) {
      const targetRoot = await canonicalPath(docsRoot);
      for (const vault of vaults) {
        if ((await canonicalPath(vault.rootPath)) === targetRoot) {
          matched = vault;
          break;
        }
      }
      if (!matched && wantedId) {
        matched = vaults.find((v) => v.id.toLowerCase() === wantedId);
      }
    }
    const value: DocsVaultStatus = {
      available,
      connected: Boolean(matched),
      vaultId: matched?.id ?? null,
      vaultName: matched?.name ?? null,
      docsRoot,
    };
    cachedDocsVault = { value, expiresAt: now + DOCS_VAULT_CACHE_TTL_MS };
    return value;
  }

  async function connectDocsVaultCore(): Promise<DocsVaultStatus> {
    const docsRoot = expandHome(currentSettings.driveRoot);
    mkdirSync(docsRoot, { recursive: true });
    const existing = await resolveDocsVaultStatus(true);
    if (existing.connected) return existing;

    const rawName = currentSettings.docsVaultName.trim();
    const vaultLabel = rawName
      ? rawName.charAt(0).toUpperCase() + rawName.slice(1)
      : "Pilots";
    const hostId = await resolveLocalHostId().catch(() => null);
    const args = ["docs", "vault-add", vaultLabel, docsRoot, ...(hostId ? [hostId] : []), "--json"];
    try {
      await execFileAsync(resolveBbCliBin(), args, { timeout: 6_000 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Could not connect Pilot Docs to BB Docs: ${msg}`);
    }
    const updated = await resolveDocsVaultStatus(true);
    bb.realtime.publish("pilots:changed", { reason: "docs-vault-connected" });
    return updated;
  }

  const pilotIndex = new Map<string, PilotRecord>();

  async function persistPilotIndex(): Promise<void> {
    const snapshot: PilotIndex = {};
    for (const [threadId, record] of pilotIndex) {
      snapshot[threadId] = { ...record, icon: compactIcon(record.icon) };
    }
    await bb.storage.kv.set(PILOT_INDEX_KV_KEY, snapshot);
  }

  async function loadPilotIndex(): Promise<void> {
    const saved = await bb.storage.kv.get<
      Record<string, Partial<PilotRecord> & { drive?: unknown }>
    >(PILOT_INDEX_KV_KEY);
    if (!saved || typeof saved !== "object") return;
    let migrated = false;
    for (const [threadId, rec] of Object.entries(saved)) {
      const folder = isValidDocsName(rec?.docs)
        ? rec.docs
        : isValidDocsName(rec?.drive)
          ? rec.drive
          : null;
      if (rec && folder) {
        migrated ||= !Array.isArray(rec.projectIds) || !isValidDocsName(rec.docs);
        pilotIndex.set(threadId, {
          docs: folder,
          ...normalizeOwnedProjects(rec),
          name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Pilot",
          icon: sanitizePilotIcon(rec.icon),
          description: typeof rec.description === "string" ? rec.description.trim() : "",
          createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
        });
      }
    }
    for (const key of await bb.storage.kv.list(PILOT_ICON_KV_PREFIX)) {
      const record = pilotIndex.get(key.slice(PILOT_ICON_KV_PREFIX.length));
      if (record && !record.icon) record.icon = sanitizePilotIcon(await bb.storage.kv.get(key));
    }
    if (migrated) await persistPilotIndex();
  }

  async function savePilotRecord(threadId: string, record: PilotRecord): Promise<void> {
    const iconKey = `${PILOT_ICON_KV_PREFIX}${threadId}`;
    const previous = pilotIndex.get(threadId);
    if (isImageIcon(record.icon)) {
      if (record.icon !== previous?.icon) await bb.storage.kv.set(iconKey, record.icon);
    } else if (!previous || isImageIcon(previous.icon)) {
      await bb.storage.kv.delete(iconKey);
    }
    pilotIndex.set(threadId, record);
    await persistPilotIndex();
  }

  async function deletePilotRecord(threadId: string): Promise<boolean> {
    const existed = pilotIndex.delete(threadId);
    if (existed) {
      await persistPilotIndex();
      await bb.storage.kv.delete(`${PILOT_ICON_KV_PREFIX}${threadId}`);
    }
    return existed;
  }

  // agents.configure is synchronous, so project names and paths are read from this cache.
  const projectCache = new Map<string, ProjectInfo>();

  async function refreshProjects(): Promise<ProjectInfo[]> {
    const projects = (await bb.sdk.projects.list({ includePersonal: true })).map(toProjectInfo);
    projectCache.clear();
    for (const project of projects) projectCache.set(project.id, project);
    return projects;
  }

  async function resolveLocalHostId(): Promise<string> {
    const { primaryHostId } = await bb.sdk.system.config();
    if (primaryHostId) return primaryHostId;
    const connected = (await bb.sdk.hosts.list()).find((h) => h.status === "connected");
    if (!connected) throw new Error("No connected machine to browse for folders.");
    return connected.id;
  }

  /** Completes a partly typed path: lists its parent folder, narrowed to the last segment. */
  async function listHostDirectoryCore(query: string) {
    const typed = query.trim();
    const expanded = typed === "~" ? homedir() : typed;
    const split = expanded.lastIndexOf("/") + 1;
    const prefix = expanded.slice(split);
    const none = { baseDir: "", exactDirPath: null, exactProjectId: null, folders: [] };
    // "~name" is another user's home, which is not supported.
    if (!expanded.startsWith("/") && !expanded.startsWith("~/")) return none;
    const baseDir = normalizeFolderPath(expandHome(expanded.slice(0, split)));

    const hostId = await resolveLocalHostId();
    const [listing, projects] = await Promise.all([
      // Half-typed paths often do not exist yet.
      bb.sdk.hosts.directory({ hostId, path: baseDir }).catch(() => null),
      bb.sdk.projects.list({ includePersonal: true }),
    ]);
    if (!listing) return { ...none, baseDir };

    const projectIds = projectIdsByPath(projects, hostId);
    // bb leaves hidden folders out of its listing.
    const entries = prefix.startsWith(".")
      ? await listHiddenFolders(listing.directory)
      : listing.entries.filter((e) => e.kind === "directory" && !e.name.startsWith("."));

    const wanted = prefix.toLowerCase();
    // Best match first: same name, then same start, then anywhere in the name.
    const rank = (name: string): number => {
      if (name === prefix) return 0;
      const index = name.toLowerCase().indexOf(wanted);
      return index < 0 ? -1 : index === 0 ? 1 : 2;
    };
    const folders = entries
      .map((entry) => ({ entry, rank: rank(entry.name) }))
      .filter((match) => match.rank >= 0)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_FOLDER_SUGGESTIONS)
      .map(({ entry: { name, path } }) => ({
        name,
        path,
        // bb lists real paths; a project may be registered under a symlink instead.
        projectId: projectIds.get(path) ?? projectIds.get(join(baseDir, name)) ?? null,
      }));

    const { directory } = listing;
    let exact: { path: string; projectId: string | null } | undefined;
    if (prefix) {
      exact = folders.find((f) => f.name === prefix);
    } else if (directory !== "/") {
      // The disk root is never offered, so that "/" and Enter cannot turn it into a project.
      const projectId = projectIds.get(directory) ?? projectIds.get(baseDir) ?? null;
      exact = { path: directory, projectId };
    }
    return {
      baseDir,
      exactDirPath: exact?.path ?? null,
      exactProjectId: exact?.projectId ?? null,
      folders,
    };
  }

  /** Returns the bb project for a folder on this machine, creating it when there is none. */
  async function ensureProjectFromPathCore(rawPath: string, rawName?: string) {
    const typed = rawPath.trim();
    if (!typed.startsWith("/") && typed !== "~" && !typed.startsWith("~/")) {
      throw new Error(`Enter a full folder path, such as ~/${typed}`);
    }
    const path = normalizeFolderPath(expandHome(typed));
    const hostId = await resolveLocalHostId();
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const projectIds = projectIdsByPath(projects, hostId);

    let existingId = projectIds.get(path);
    if (!existingId) {
      const listing = await bb.sdk.hosts.directory({ hostId, path }).catch(() => null);
      if (!listing) throw new Error(`Folder not found: ${path}`);
      // The same folder may already be a project under its real path rather than a symlink.
      existingId = projectIds.get(normalizeFolderPath(listing.directory));
    }
    const existing = projects.find((p) => p.id === existingId);
    if (existing) return { project: toProjectInfo(existing), created: false };

    const created = toProjectInfo(
      await bb.sdk.projects.create({
        name: rawName?.trim() || basename(path) || "Project",
        source: { type: "local_path", hostId, path },
      }),
    );
    projectCache.set(created.id, created);
    bb.realtime.publish("pilots:changed", { reason: "project-created" });
    return { project: { ...created, path: created.path ?? path }, created: true };
  }

  function refreshProjectsInBackground(): void {
    refreshProjects().catch((err: unknown) => {
      bb.log.warn(`Could not refresh projects: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  function describeOwnedProjects(owned: OwnedProjects): Array<OwnedProjectRow & { available: boolean }> {
    return owned.projectIds.map((id) => {
      const project = projectCache.get(id);
      return {
        id,
        name: project?.name ?? id,
        path: project?.path ?? null,
        isDefault: id === owned.defaultProjectId,
        available: project !== undefined,
      };
    });
  }

  await loadPilotIndex();
  refreshProjectsInBackground();
  bb.log.info(`Pilot plugin loaded (${pilotIndex.size} tracked Pilot thread(s))`);

  // Keep Pilot index & UI live on thread lifecycle events
  const notifyIfRelevant = (thread: { id: string; parentThreadId?: string | null }, reason: string) => {
    if (pilotIndex.has(thread.id)) refreshProjectsInBackground();
    if (pilotIndex.has(thread.id) || (thread.parentThreadId && pilotIndex.has(thread.parentThreadId))) {
      bb.realtime.publish("pilots:changed", { reason, threadId: thread.id });
    }
  };

  bb.events.on("thread.active", ({ thread }) => notifyIfRelevant(thread, "active"));
  bb.events.on("thread.idle", ({ thread }) => notifyIfRelevant(thread, "idle"));
  bb.events.on("thread.failed", ({ thread }) => notifyIfRelevant(thread, "failed"));
  bb.events.on("thread.archived", ({ thread }) => notifyIfRelevant(thread, "archived"));
  bb.events.on("thread.unarchived", ({ thread }) => notifyIfRelevant(thread, "unarchived"));
  bb.events.on("thread.created", async ({ thread }) => {
    if (pilotIndex.has(thread.id) || (thread.parentThreadId && pilotIndex.has(thread.parentThreadId))) {
      bb.realtime.publish("pilots:changed", { reason: "created", threadId: thread.id });
      return;
    }
    if (thread.sectionId) {
      const section = await findPilotSection();
      if (section && thread.sectionId === section.id) {
        bb.realtime.publish("pilots:changed", { reason: "created-in-section", threadId: thread.id });
      }
    }
  });
  bb.events.on("thread.deleted", async ({ thread }) => {
    const removed = await deletePilotRecord(thread.id);
    if (removed || (thread.parentThreadId && pilotIndex.has(thread.parentThreadId))) {
      bb.realtime.publish("pilots:changed", { reason: "deleted", threadId: thread.id });
    }
  });

  // Scoped session configuration:
  // - Pilot thread -> global Pilot skill + routing + project PILOT.md + NOTES.md
  // - Child crew thread of a Pilot -> ONLY that Pilot's CREW.md (if non-empty)
  // - Every other thread & side-chats -> nothing
  bb.agents.configure((context) => {
    if (context.origin.kind === "fork" && context.origin.pluginId === "side-chat") {
      return { tools: [], skills: [] };
    }

    const meta = context.pluginMetadata;
    const role = typeof meta.role === "string" ? meta.role : null;
    const metaDocs = isValidDocsName(meta.docs)
      ? meta.docs
      : isValidDocsName(meta.drive)
        ? meta.drive
        : null;

    if (role === "pilot" && metaDocs) {
      const existing = pilotIndex.get(context.thread.id);
      const pilotName =
        existing?.name ??
        (typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : "Pilot");
      const pilotDescription =
        existing?.description ??
        (typeof meta.description === "string" ? meta.description.trim() : "");
      const owned =
        existing ??
        normalizeOwnedProjects({
          projectIds: meta.projectIds,
          defaultProjectId: meta.defaultProjectId,
          projectId: context.project.id,
        });
      if (!existing) {
        pilotIndex.set(context.thread.id, {
          docs: metaDocs,
          projectIds: owned.projectIds,
          defaultProjectId: owned.defaultProjectId,
          projectId: owned.projectId,
          name: pilotName,
          icon: sanitizePilotIcon(meta.icon),
          description: pilotDescription,
          createdAt: Date.now(),
        });
      }
      const instructions = buildPilotInstructions({
        docsRoot: currentSettings.driveRoot,
        docsName: metaDocs,
        pilotName,
        pilotDescription,
        projects: describeOwnedProjects(owned),
        docsVaultName: currentSettings.docsVaultName.trim() || undefined,
      });
      return {
        tools: [],
        skills: ["pilot"],
        instructions,
      };
    }

    const parentRecord = context.thread.parentThreadId
      ? pilotIndex.get(context.thread.parentThreadId) ?? null
      : null;
    const crewDocs = role === "crew" && metaDocs ? metaDocs : parentRecord?.docs ?? null;

    if (crewDocs) {
      const instructions = buildCrewInstructions({
        docsRoot: currentSettings.driveRoot,
        docsName: crewDocs,
        pilotName: parentRecord?.name,
      });
      if (instructions) {
        return {
          tools: [],
          skills: [],
          instructions,
        };
      }
    }

    return { tools: [], skills: [] };
  });

  async function findPilotSection(
    sectionNameOverride?: string,
  ): Promise<{ id: string; name: string } | null> {
    const rawName = (sectionNameOverride ?? currentSettings.sectionName).trim();
    if (!rawName) return null;
    const existing = await bb.sdk.threadSections.list();
    const lower = rawName.toLowerCase();
    const match = existing.find((s) => s.name.trim().toLowerCase() === lower);
    return match ? { id: match.id, name: match.name } : null;
  }

  async function ensurePilotSection(
    sectionNameOverride?: string,
    disableSection?: boolean,
  ): Promise<{ id: string; name: string } | null> {
    if (disableSection) return null;
    const rawName = (sectionNameOverride ?? currentSettings.sectionName).trim();
    if (!rawName) return null;

    const existing = await findPilotSection(rawName);
    if (existing) return existing;

    const created = await bb.sdk.threadSections.create({ name: rawName });
    return { id: created.id, name: created.name };
  }

  function matchProject(projects: readonly ProjectInfo[], selector: string): ProjectInfo {
    const target = selector.trim();
    const byId = projects.find((p) => p.id === target);
    if (byId) return byId;
    const lower = target.toLowerCase();
    const byName = projects.filter((p) => p.name.toLowerCase() === lower);
    if (byName.length === 1) return byName[0]!;
    if (byName.length > 1) {
      throw new PluginCliError(`Multiple projects match ${JSON.stringify(target)}.`, {
        code: "ambiguous_project",
        hint: `Pass an explicit project ID: ${byName.map((p) => p.id).join(", ")}`,
      });
    }
    throw new PluginCliError(`Project not found: ${target}`, {
      code: "project_not_found",
      hint: "Run `bb project list` to list available projects.",
    });
  }

  async function listActiveThreads() {
    const threads: Awaited<ReturnType<typeof bb.sdk.threads.list>> = [];
    for (let offset = 0; ; offset += THREAD_PAGE_SIZE) {
      const page = await bb.sdk.threads.list({ archived: false, limit: THREAD_PAGE_SIZE, offset });
      threads.push(...page);
      if (page.length < THREAD_PAGE_SIZE) return threads;
    }
  }

  function resolveEnvironment(
    envProvider: string,
    hostId: string | null,
  ): Parameters<typeof bb.sdk.threads.spawn>[0]["environment"] {
    if (!envProvider || envProvider === "project-default" || !hostId) {
      return { type: "project-default" };
    }
    return {
      type: "provider",
      environmentProviderId: envProvider,
      inputs: {},
      machine: { type: "existing", hostId },
    };
  }

  function deriveDocsSlug(projectName: string, pilotName: string, override?: string): string {
    if (override?.trim()) return sanitizeDocsName(override);
    const cleanPilot = pilotName.trim();
    if (!cleanPilot || cleanPilot.toLowerCase() === "pilot") {
      return sanitizeDocsName(projectName);
    }
    if (cleanPilot.toLowerCase().includes(projectName.toLowerCase())) {
      return sanitizeDocsName(cleanPilot);
    }
    return sanitizeDocsName(`${projectName}-${cleanPilot}`);
  }

  async function createPilotCore(args: {
    /** Project IDs or exact names; the first is the default unless defaultProjectId names another. */
    projectSelectors: string[];
    defaultProjectId?: string | null;
    name?: string;
    icon?: string;
    description?: string;
    docs?: string;
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    permissionMode?: "full" | "accept-edits" | "auto";
    environment?: string;
    prompt?: string;
    composerInput?: unknown[];
    composerEnvironment?: Record<string, unknown>;
    executionInputSources?: Record<string, unknown>;
    serviceTier?: string;
    sessionOptions?: Record<string, unknown>;
    sendAt?: number;
    pluginSubmission?: { pluginId: string; data: unknown };
    sectionName?: string;
    noSection?: boolean;
    pin?: boolean;
    noPin?: boolean;
  }) {
    const selectors = args.projectSelectors.filter((selector) => selector.trim());
    if (selectors.length === 0) {
      throw new PluginCliError("No project specified.", {
        code: "project_required",
        hint: "Pass --project <project-id-or-name> (run `bb project list` to see available projects).",
      });
    }
    const allProjects = await refreshProjects();
    const ownedProjects = selectors.map((selector) => matchProject(allProjects, selector));
    const owned = normalizeOwnedProjects({
      projectIds: ownedProjects.map((p) => p.id),
      defaultProjectId: args.defaultProjectId,
    });
    const project = ownedProjects.find((p) => p.id === owned.defaultProjectId)!;
    const name = args.name?.trim() || "Pilot";
    const icon = args.icon?.trim() || "";
    const description = args.description?.trim() || "";
    const docsName = deriveDocsSlug(project.name, name, args.docs);

    const { paths, created } = ensureDocsScaffold(currentSettings.driveRoot, docsName, {
      projectName: project.name,
      pilotName: name === "Pilot" ? `${project.name} Pilot` : name,
      description,
    });

    const providerId = args.providerId?.trim() || currentSettings.defaultProvider.trim() || undefined;
    const model = args.model?.trim() || currentSettings.defaultModel.trim() || undefined;
    const reasoningLevel =
      args.reasoningLevel?.trim() || currentSettings.defaultReasoningLevel.trim() || undefined;
    const rawPermission = args.permissionMode ?? currentSettings.defaultPermissionMode;
    const permissionMode: "full" | "accept-edits" | "auto" =
      rawPermission === "accept-edits" || rawPermission === "auto" ? rawPermission : "full";
    const envProvider = args.environment?.trim() || currentSettings.defaultEnvironment.trim();
    const title = name.trim() || "Pilot";
    const section = await ensurePilotSection(args.sectionName, args.noSection);
    const pinned = args.noPin ? false : args.pin ? true : currentSettings.autoPin;

    const userPrompt = args.prompt?.trim() || "";
    const silentKickoff = [
      owned.projectIds.length > 1
        ? `New Pilot session started as "${title}" covering ${owned.projectIds.length} projects (default: ${project.name}).`
        : `New Pilot session started as "${title}" for project "${project.name}".`,
      description ? `Mandate: ${description}` : "",
      `Your Pilot Docs folder is already initialized at ${paths.docsDir}. Do not run tools or read files yet.`,
      `Reply with one short, natural welcome line (under 15 words, no file paths, no meta talk about NOTES.md or instructions) letting the user know you are ready.`,
    ]
      .filter(Boolean)
      .join("\n");

    const environment = args.composerEnvironment
      ? (args.composerEnvironment as Parameters<typeof bb.sdk.threads.spawn>[0]["environment"])
      : resolveEnvironment(envProvider, project.defaultHostId);

    const spawnBase = {
      projectId: project.id,
      title,
      providerId,
      model,
      reasoningLevel,
      permissionMode,
      pinned,
      sectionId: section?.id ?? null,
      environment,
      ...(args.executionInputSources
        ? {
            executionInputSources: args.executionInputSources as Parameters<
              typeof bb.sdk.threads.spawn
            >[0]["executionInputSources"],
          }
        : {}),
      ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
      ...(args.sessionOptions
        ? {
            sessionOptions: args.sessionOptions as Parameters<
              typeof bb.sdk.threads.spawn
            >[0]["sessionOptions"],
          }
        : {}),
      ...(args.sendAt !== undefined ? { sendAt: args.sendAt } : {}),
      ...(args.pluginSubmission
        ? {
            pluginSubmission: args.pluginSubmission as Parameters<
              typeof bb.sdk.threads.spawn
            >[0]["pluginSubmission"],
          }
        : {}),
      pluginMetadata: {
        role: "pilot",
        docs: docsName,
        name,
        icon: compactIcon(icon),
        description,
        projectIds: owned.projectIds,
        defaultProjectId: owned.defaultProjectId,
      },
    };

    const spawned =
      args.composerInput && args.composerInput.length > 0
        ? await bb.sdk.threads.spawn({
            ...spawnBase,
            input: args.composerInput as Extract<
              Parameters<typeof bb.sdk.threads.spawn>[0],
              { input: unknown }
            >["input"],
          })
        : userPrompt
          ? await bb.sdk.threads.spawn({
              ...spawnBase,
              prompt: userPrompt,
            })
          : await bb.sdk.threads.spawn({
              ...spawnBase,
              input: [
                {
                  type: "text",
                  text: silentKickoff,
                  mentions: [],
                  visibility: "agent-only",
                },
              ],
            });

    await savePilotRecord(spawned.id, {
      docs: docsName,
      ...owned,
      name,
      icon,
      description,
      createdAt: Date.now(),
    });
    bb.realtime.publish("pilots:changed", { reason: "created", threadId: spawned.id });

    return {
      threadId: spawned.id,
      title,
      name,
      icon,
      description,
      projectId: project.id,
      projectName: project.name,
      projectIds: owned.projectIds,
      defaultProjectId: owned.defaultProjectId,
      providerId: providerId ?? null,
      model: model ?? null,
      sectionId: section?.id ?? null,
      sectionName: section?.name ?? null,
      pinned,
      docs: docsName,
      docsDir: paths.docsDir,
      createdFiles: created,
    };
  }

  async function promoteThreadCore(args: {
    threadId: string;
    name?: string;
    icon?: string;
    description?: string;
    docs?: string;
    sectionName?: string;
    noSection?: boolean;
    pin?: boolean;
    noPin?: boolean;
  }) {
    const thread = await bb.sdk.threads.get({ threadId: args.threadId });
    const allProjects = await refreshProjects();
    const existing = pilotIndex.get(args.threadId);
    const owned = existing ?? normalizeOwnedProjects({ projectId: thread.projectId });
    const project = matchProject(allProjects, thread.projectId);
    const name = args.name?.trim() || existing?.name || thread.title?.trim() || "Pilot";
    const icon = args.icon !== undefined ? args.icon.trim() : existing?.icon ?? "";
    const description =
      args.description !== undefined ? args.description.trim() : existing?.description ?? "";
    const docsName = args.docs?.trim()
      ? sanitizeDocsName(args.docs)
      : existing?.docs ?? deriveDocsSlug(project.name, name);

    const { paths, created } = ensureDocsScaffold(currentSettings.driveRoot, docsName, {
      projectName: project.name,
      pilotName: name,
      description,
    });
    const section = await ensurePilotSection(args.sectionName, args.noSection);

    await bb.sdk.threads.updatePluginMetadata({
      threadId: args.threadId,
      set: {
        role: "pilot",
        docs: docsName,
        name,
        icon: compactIcon(icon),
        description,
        projectIds: owned.projectIds,
        defaultProjectId: owned.defaultProjectId,
      },
    });

    const updatePayload: {
      threadId: string;
      sectionId?: string;
      title?: string;
    } = { threadId: args.threadId };
    if (section) updatePayload.sectionId = section.id;
    if (args.name !== undefined) {
      updatePayload.title = name.trim() || "Pilot";
    }
    if (updatePayload.sectionId || updatePayload.title) {
      await bb.sdk.threads.update(updatePayload);
    }

    if (args.noPin) {
      await bb.sdk.threads.unpin({ threadId: args.threadId });
    } else if (args.pin || currentSettings.autoPin) {
      await bb.sdk.threads.pin({ threadId: args.threadId });
    }

    await savePilotRecord(args.threadId, {
      docs: docsName,
      projectIds: owned.projectIds,
      defaultProjectId: owned.defaultProjectId,
      projectId: owned.projectId,
      name,
      icon,
      description,
      createdAt: existing?.createdAt ?? thread.createdAt,
    });
    bb.realtime.publish("pilots:changed", { reason: "promoted", threadId: args.threadId });

    return {
      threadId: args.threadId,
      name,
      icon,
      description,
      projectId: project.id,
      projectName: project.name,
      projectIds: owned.projectIds,
      defaultProjectId: owned.defaultProjectId,
      sectionId: section?.id ?? null,
      sectionName: section?.name ?? null,
      docs: docsName,
      docsDir: paths.docsDir,
      createdFiles: created,
    };
  }

  async function updatePilotCore(args: {
    threadId: string;
    name?: string;
    icon?: string;
    description?: string;
    syncTitle?: boolean;
    projectIds?: string[];
    defaultProjectId?: string | null;
  }) {
    const existing = pilotIndex.get(args.threadId);
    if (!existing) {
      throw new PluginCliError(`Thread ${args.threadId} is not a tracked Pilot.`, {
        code: "pilot_not_found",
      });
    }
    const name = args.name !== undefined ? args.name.trim() || "Pilot" : existing.name;
    const icon = args.icon !== undefined ? args.icon.trim() : existing.icon;
    const description =
      args.description !== undefined ? args.description.trim() : existing.description;
    const title = name.trim() || "Pilot";
    const owned = normalizeOwnedProjects({
      projectIds: args.projectIds ?? existing.projectIds,
      defaultProjectId:
        args.defaultProjectId !== undefined ? args.defaultProjectId : existing.defaultProjectId,
    });
    // A deleted project may stay attached until the user removes it, but cannot be newly added.
    const added = owned.projectIds.filter((id) => !existing.projectIds.includes(id));
    if (added.length > 0) {
      const allProjects = await refreshProjects();
      for (const id of added) matchProject(allProjects, id);
    }

    await bb.sdk.threads.updatePluginMetadata({
      threadId: args.threadId,
      set: {
        role: "pilot",
        docs: existing.docs,
        name,
        icon: compactIcon(icon),
        description,
        projectIds: owned.projectIds,
        defaultProjectId: owned.defaultProjectId,
      },
    });

    if (args.syncTitle !== false) {
      await bb.sdk.threads.update({ threadId: args.threadId, title });
    }

    await savePilotRecord(args.threadId, {
      ...existing,
      ...owned,
      name,
      icon,
      description,
    });
    bb.realtime.publish("pilots:changed", { reason: "updated", threadId: args.threadId });

    return {
      threadId: args.threadId,
      name,
      icon,
      description,
      title,
      ...owned,
    };
  }

  async function demotePilotCore(threadId: string, keepSection = false) {
    const existed = await deletePilotRecord(threadId);
    try {
      await bb.sdk.threads.updatePluginMetadata({
        threadId,
        remove: [
          "role",
          "docs",
          "drive",
          "name",
          "icon",
          "description",
          "projectIds",
          "defaultProjectId",
        ],
      });
    } catch {
      // Ignore if thread already deleted or has no metadata
    }
    if (!keepSection) {
      try {
        await bb.sdk.threads.update({ threadId, sectionId: null });
      } catch {
        // Ignore if thread was deleted
      }
    }
    bb.realtime.publish("pilots:changed", { reason: "demoted", threadId });
    return { threadId, demoted: existed };
  }

  async function adoptThreadCore(pilotThreadId: string, threadId: string) {
    const pilot = pilotIndex.get(pilotThreadId);
    if (!pilot) {
      throw new PluginCliError(`Pilot not found: ${pilotThreadId}`, {
        code: "pilot_not_found",
      });
    }
    if (pilotThreadId === threadId) {
      throw new PluginCliError("A Pilot cannot adopt itself.", {
        code: "invalid_adoption",
      });
    }
    if (pilotIndex.has(threadId)) {
      throw new PluginCliError("Cannot adopt another Pilot thread as crew.", {
        code: "invalid_adoption",
      });
    }
    const thread = await bb.sdk.threads.get({ threadId });
    if (!pilot.projectIds.includes(thread.projectId)) {
      throw new PluginCliError("Crew thread must belong to a project this Pilot owns.", {
        code: "project_mismatch",
        hint: "Attach the thread's project in the Pilot's Settings tab first.",
      });
    }
    await bb.sdk.threads.update({
      threadId,
      parentThreadId: pilotThreadId,
      parentNotifications: "auto",
    });
    bb.realtime.publish("pilots:changed", { reason: "adopted", threadId });
    return { pilotThreadId, threadId };
  }

  async function spawnCrewCore(args: {
    pilotThreadId: string;
    prompt: string;
    projectId?: string;
  }) {
    const pilot = pilotIndex.get(args.pilotThreadId);
    if (!pilot) {
      throw new PluginCliError(`Pilot not found: ${args.pilotThreadId}`, {
        code: "pilot_not_found",
      });
    }
    const projectId = args.projectId ?? pilot.defaultProjectId;
    if (!projectId || !pilot.projectIds.includes(projectId)) {
      throw new PluginCliError("Crew tasks need a project this Pilot owns.", {
        code: "project_mismatch",
        hint: "Attach a project in the Pilot's Settings tab first.",
      });
    }
    const project = matchProject(await refreshProjects(), projectId);
    const spawned = await bb.sdk.threads.spawn({
      projectId: project.id,
      prompt: args.prompt,
      parentThreadId: args.pilotThreadId,
      parentNotifications: "auto",
      environment: resolveEnvironment(
        currentSettings.defaultEnvironment.trim(),
        project.defaultHostId,
      ),
    });
    bb.realtime.publish("pilots:changed", { reason: "crew-spawned", threadId: spawned.id });
    return { pilotThreadId: args.pilotThreadId, threadId: spawned.id, projectId: project.id };
  }

  async function releaseThreadCore(threadId: string) {
    await bb.sdk.threads.update({
      threadId,
      parentThreadId: null,
    });
    bb.realtime.publish("pilots:changed", { reason: "released", threadId });
    return { threadId };
  }

  type ThreadRow = Awaited<ReturnType<typeof bb.sdk.threads.list>>[number];

  function toPilotSummary(
    thread: Pick<
      ThreadRow,
      "id" | "title" | "status" | "providerId" | "sectionId" | "pinnedAt" | "updatedAt"
    >,
    rec: PilotRecord,
    crew: readonly ThreadRow[],
  ): PilotSummary {
    const defaultProject = rec.defaultProjectId ? projectCache.get(rec.defaultProjectId) : undefined;
    return {
      threadId: thread.id,
      name: rec.name,
      icon: rec.icon,
      description: rec.description,
      title: thread.title,
      status: thread.status,
      projectId: rec.projectId,
      projectName: defaultProject?.name ?? rec.defaultProjectId,
      projectIds: rec.projectIds,
      defaultProjectId: rec.defaultProjectId,
      projects: describeOwnedProjects(rec),
      providerId: thread.providerId,
      model: null,
      sectionId: thread.sectionId ?? null,
      pinned: Boolean(thread.pinnedAt),
      docs: rec.docs,
      docsDir: resolveDocsPaths(currentSettings.driveRoot, rec.docs).docsDir,
      createdAt: rec.createdAt,
      updatedAt: thread.updatedAt,
      crew: [...crew]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((c) => ({
          id: c.id,
          title: c.title,
          status: c.status,
          providerId: c.providerId,
          model: null,
          projectId: c.projectId,
          projectName: projectCache.get(c.projectId)?.name ?? c.projectId,
          updatedAt: c.updatedAt,
        })),
    };
  }

  async function getFullState() {
    const [projectSummaries, providers, activeThreads, section, docsVault] = await Promise.all([
      refreshProjects(),
      bb.sdk.providers.list({}),
      listActiveThreads(),
      findPilotSection(),
      resolveDocsVaultStatus(),
    ]);
    activeThreads.sort((a, b) => b.updatedAt - a.updatedAt);

    const crewByPilot = new Map<string, ThreadRow[]>();
    const looseThreads: LooseThreadSummary[] = [];
    const looseCountByProject = new Map<string, number>();
    for (const t of activeThreads) {
      if (t.parentThreadId) {
        if (!pilotIndex.has(t.parentThreadId)) continue;
        const crew = crewByPilot.get(t.parentThreadId);
        if (crew) crew.push(t);
        else crewByPilot.set(t.parentThreadId, [t]);
        continue;
      }
      if (pilotIndex.has(t.id)) continue;
      // Capped per project so a busy project cannot hide another project's adoptable threads.
      const count = looseCountByProject.get(t.projectId) ?? 0;
      if (count >= MAX_LOOSE_THREADS_PER_PROJECT) continue;
      looseCountByProject.set(t.projectId, count + 1);
      looseThreads.push({
        id: t.id,
        title: t.title,
        status: t.status,
        projectId: t.projectId,
        projectName: projectCache.get(t.projectId)?.name ?? t.projectId,
        providerId: t.providerId,
        parentThreadId: null,
        updatedAt: t.updatedAt,
      });
    }

    const pilots = activeThreads.flatMap((t) => {
      const rec = pilotIndex.get(t.id);
      return rec ? [toPilotSummary(t, rec, crewByPilot.get(t.id) ?? [])] : [];
    });

    const providerSummaries = providers.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      available: Boolean(p.available),
      placement: p.placement ?? null,
    }));

    const defaultPermissionMode: "full" | "accept-edits" | "auto" =
      currentSettings.defaultPermissionMode === "accept-edits" ||
      currentSettings.defaultPermissionMode === "auto"
        ? currentSettings.defaultPermissionMode
        : "full";

    return {
      pilots,
      projects: projectSummaries,
      providers: providerSummaries,
      looseThreads,
      section,
      docsVault,
      settings: {
        docsRoot: currentSettings.driveRoot,
        docsVaultName: currentSettings.docsVaultName,
        sectionName: currentSettings.sectionName,
        autoPin: currentSettings.autoPin,
        defaultProvider: currentSettings.defaultProvider,
        defaultModel: currentSettings.defaultModel,
        defaultReasoningLevel: currentSettings.defaultReasoningLevel,
        defaultPermissionMode,
        defaultEnvironment: currentSettings.defaultEnvironment,
      },
    };
  }

  bb.rpc.register(rpcContract, {
    async getState() {
      return getFullState();
    },
    async listHostDirectory({ query }) {
      return listHostDirectoryCore(query);
    },
    async pickProjectFolder() {
      const hostId = await resolveLocalHostId();
      const { path } = await bb.sdk.hosts.pickFolder({ hostId, clientHostId: hostId });
      return { path };
    },
    async ensureProjectFromPath({ path, name }) {
      return ensureProjectFromPathCore(path, name);
    },
    async getThreadContext({ threadId }) {
      const rec = pilotIndex.get(threadId);
      if (rec) {
        const [thread, crew, docsVault] = await Promise.all([
          bb.sdk.threads.get({ threadId }),
          bb.sdk.threads.list({
            parentThreadId: threadId,
            archived: false,
            limit: THREAD_PAGE_SIZE,
          }),
          resolveDocsVaultStatus(),
          refreshProjects(),
        ]);
        return {
          kind: "pilot" as const,
          docsRoot: currentSettings.driveRoot,
          docsVault,
          pilot: toPilotSummary(thread, rec, crew),
        };
      }

      try {
        const thread = await bb.sdk.threads.get({ threadId });
        if (thread.parentThreadId) {
          const parentRec = pilotIndex.get(thread.parentThreadId);
          if (parentRec) {
            return {
              kind: "crew" as const,
              parentPilotThreadId: thread.parentThreadId,
              parentPilotName: parentRec.name,
              docs: parentRec.docs,
            };
          }
        }
        if (thread.sectionId) {
          const section = await findPilotSection();
          if (section && thread.sectionId === section.id) {
            return {
              kind: "unconfigured-in-section" as const,
              threadId: thread.id,
              title: thread.title || "Pilot",
              projectId: thread.projectId,
              providerId: thread.providerId,
              sectionName: section.name,
            };
          }
        }
      } catch {
        // Thread may not exist or be inaccessible
      }

      return { kind: "none" as const };
    },
    async listProviderModels({ providerId, projectId }) {
      const res = await bb.sdk.providers.models({
        providerId,
        projectId,
        preferCached: true,
      });
      const rawModels = Array.isArray(res.models) ? res.models : [];
      return {
        models: rawModels.map((m) => ({
          id: m.id,
          displayName: m.displayName || m.model || m.id,
          isDefault: Boolean(m.isDefault),
          reasoningEfforts: Array.isArray(m.supportedReasoningEfforts)
            ? m.supportedReasoningEfforts.map((r) => r.reasoningEffort)
            : [],
        })),
      };
    },
    async createPilot(input) {
      const res = await createPilotCore({
        projectSelectors: input.projectIds ?? (input.projectId ? [input.projectId] : []),
        defaultProjectId: input.defaultProjectId ?? input.projectId,
        name: input.name,
        icon: input.icon,
        description: input.description,
        docs: input.docs,
        providerId: input.providerId,
        model: input.model,
        reasoningLevel: input.reasoningLevel,
        permissionMode: input.permissionMode,
        environment: input.environment,
        prompt: input.prompt,
        composerInput: input.composerInput,
        composerEnvironment: input.composerEnvironment,
        executionInputSources: input.executionInputSources,
        serviceTier: input.serviceTier,
        sessionOptions: input.sessionOptions,
        sendAt: input.sendAt,
        pluginSubmission: input.pluginSubmission,
        sectionName: input.sectionName,
        noSection: input.noSection,
        pin: input.pin,
        noPin: input.noPin,
      });
      return {
        threadId: res.threadId,
        title: res.title,
        name: res.name,
        icon: res.icon,
        description: res.description,
        projectId: res.projectId,
        projectName: res.projectName,
        projectIds: res.projectIds,
        defaultProjectId: res.defaultProjectId,
        sectionId: res.sectionId,
        sectionName: res.sectionName,
        docs: res.docs,
        docsDir: res.docsDir,
        createdFiles: res.createdFiles,
      };
    },
    async updatePilot(input) {
      return updatePilotCore(input);
    },
    async promoteThread(input) {
      return promoteThreadCore(input);
    },
    async demotePilot({ threadId, keepSection }) {
      return demotePilotCore(threadId, keepSection);
    },
    async adoptThread({ pilotThreadId, threadId }) {
      return adoptThreadCore(pilotThreadId, threadId);
    },
    async spawnCrew(input) {
      return spawnCrewCore(input);
    },
    async releaseThread({ threadId }) {
      return releaseThreadCore(threadId);
    },
    async getDocsFiles({ threadId }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) {
        throw new Error(`Pilot not found for thread ${threadId}`);
      }
      const [paths, artifacts, docsVault] = await Promise.all([
        resolveDocsPaths(currentSettings.driveRoot, rec.docs),
        listDocsArtifacts(currentSettings.driveRoot, rec.docs),
        resolveDocsVaultStatus(),
      ]);
      return {
        docs: rec.docs,
        docsDir: paths.docsDir,
        docsVault,
        files: {
          "PILOT.md": readDocsFile(currentSettings.driveRoot, rec.docs, "PILOT.md"),
          "CREW.md": readDocsFile(currentSettings.driveRoot, rec.docs, "CREW.md"),
          "NOTES.md": readDocsFile(currentSettings.driveRoot, rec.docs, "NOTES.md"),
        },
        reports: artifacts.reports,
        skills: artifacts.skills,
      };
    },
    async saveDocsFile({ threadId, file, content }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) {
        throw new Error(`Pilot not found for thread ${threadId}`);
      }
      const savedPath = writeDocsFile(currentSettings.driveRoot, rec.docs, file, content);
      return { file, savedPath };
    },
    async connectDocsVault() {
      return connectDocsVaultCore();
    },
  });

  bb.cli.register(
    defineCli({
      name: "pilot",
      summary: "Manage always-on Pilot threads, crew delegation, and Pilot Docs",
      commands: {
        start: cliCommand({
          summary: "Start a Pilot thread in the Pilots section with its own Markdown docs",
          options: {
            project: {
              type: "string",
              repeatable: true,
              description:
                "Project ID or exact project name; repeat to attach several, the first is the default (defaults to current thread project)",
            },
            name: {
              type: "string",
              description: "Pilot name (defaults to 'Pilot')",
            },
            icon: {
              type: "string",
              description: "Emoji, or a built-in icon such as icon:Rocket (defaults to the agent's icon)",
            },
            description: {
              type: "string",
              description: "Mandate — what this Pilot owns and keeps moving",
            },
            docs: {
              type: "string",
              description: "Docs folder name under the Pilot Docs directory (auto-derived if omitted)",
            },
            provider: {
              type: "string",
              description: "Provider ID override",
            },
            model: {
              type: "string",
              description: "Model ID override",
            },
            reasoning: {
              type: "string",
              aliases: ["reasoning-level"],
              description: "Reasoning level override",
            },
            permission: {
              type: "enum",
              values: ["full", "accept-edits", "auto"],
              aliases: ["permission-mode"],
              description: "Permission mode override",
            },
            environment: {
              type: "string",
              description: "Environment provider ID (default: project-checkout, or project-default)",
            },
            section: {
              type: "string",
              description: "Sidebar section name override (defaults to sectionName setting)",
            },
            "no-section": {
              type: "boolean",
              description: "Do not place the created Pilot thread into a sidebar section",
            },
            prompt: {
              type: "string",
              description: "Initial prompt sent to the Pilot thread",
            },
            pin: {
              type: "boolean",
              description: "Pin the created Pilot thread",
            },
            "no-pin": {
              type: "boolean",
              description: "Do not pin the created Pilot thread",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            const payload = await createPilotCore({
              projectSelectors: options.project?.length
                ? options.project
                : ctx.projectId
                  ? [ctx.projectId]
                  : [],
              name: options.name,
              icon: parseCliIcon(options.icon),
              description: options.description,
              docs: options.docs,
              providerId: options.provider,
              model: options.model,
              reasoningLevel: options.reasoning,
              permissionMode: options.permission,
              environment: options.environment,
              prompt: options.prompt,
              sectionName: options.section,
              noSection: options["no-section"],
              pin: options.pin,
              noPin: options["no-pin"],
            });

            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(withCliIcon(payload), null, 2)}\n` };
            }

            const lines = [
              `Started Pilot thread: ${payload.threadId} (${payload.title})`,
              `Project: ${payload.projectName} (${payload.projectId})`,
              `Provider: ${payload.providerId ?? "(project default)"}${payload.model ? ` · ${payload.model}` : ""}`,
              `Section: ${payload.sectionName ? `${payload.sectionName} (${payload.sectionId})` : "(none)"}`,
              `Docs: ${payload.docsDir}`,
            ];
            if (payload.description) lines.push(`Mandate: ${payload.description}`);
            if (payload.createdFiles.length > 0) {
              lines.push(
                `Scaffolded: ${payload.createdFiles.map((p) => p.split("/").at(-1)).join(", ")}`,
              );
            }
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),

        promote: cliCommand({
          summary: "Promote an existing thread into a Pilot with its own Markdown docs",
          options: {
            thread: {
              type: "string",
              description: "Thread ID to promote (defaults to current thread)",
            },
            name: {
              type: "string",
              description: "Pilot name override",
            },
            icon: {
              type: "string",
              description: "Emoji, or a built-in icon such as icon:Rocket (defaults to the agent's icon)",
            },
            description: {
              type: "string",
              description: "Mandate — what this Pilot owns",
            },
            docs: {
              type: "string",
              description: "Docs folder name under the Pilot Docs directory (defaults to project slug)",
            },
            section: {
              type: "string",
              description: "Sidebar section name override (defaults to sectionName setting)",
            },
            "no-section": {
              type: "boolean",
              description: "Do not move the promoted thread into a sidebar section",
            },
            pin: {
              type: "boolean",
              description: "Pin the promoted thread",
            },
            "no-pin": {
              type: "boolean",
              description: "Unpin the promoted thread",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            const threadId = options.thread?.trim() || ctx.threadId?.trim();
            if (!threadId) {
              throw new PluginCliError("No thread specified.", {
                code: "thread_required",
                hint: "Pass --thread <thread-id> or run from inside a thread.",
              });
            }

            const payload = await promoteThreadCore({
              threadId,
              name: options.name,
              icon: parseCliIcon(options.icon),
              description: options.description,
              docs: options.docs,
              sectionName: options.section,
              noSection: options["no-section"],
              pin: options.pin,
              noPin: options["no-pin"],
            });

            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(withCliIcon(payload), null, 2)}\n` };
            }
            const sectionSuffix = payload.sectionName ? `, section: ${payload.sectionName}` : "";
            return {
              exitCode: 0,
              stdout: `Promoted ${threadId} to Pilot "${payload.name}" (docs: ${payload.docsDir}${sectionSuffix})\nNote: updated instructions take effect on the next session start/resume.\n`,
            };
          },
        }),

        demote: cliCommand({
          summary: "Turn a Pilot back into an ordinary thread (preserves history and Docs)",
          options: {
            thread: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread)",
            },
            "keep-section": {
              type: "boolean",
              description: "Keep the thread in its current sidebar section",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            const threadId = options.thread?.trim() || ctx.threadId?.trim();
            if (!threadId) {
              throw new PluginCliError("No thread specified.", {
                code: "thread_required",
                hint: "Pass --thread <thread-id> or run from inside a Pilot thread.",
              });
            }
            const payload = await demotePilotCore(threadId, Boolean(options["keep-section"]));
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Demoted ${threadId} back to an ordinary thread (chat history and Docs preserved).\n`,
            };
          },
        }),

        adopt: cliCommand({
          summary: "Add an existing thread from any of the Pilot's projects to its crew",
          options: {
            pilot: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread)",
            },
            thread: {
              type: "string",
              required: true,
              description: "Existing thread ID to adopt as crew",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            const pilotThreadId = options.pilot?.trim() || ctx.threadId?.trim();
            if (!pilotThreadId) {
              throw new PluginCliError("No Pilot specified.", {
                code: "pilot_required",
                hint: "Pass --pilot <pilot-thread-id> or run from inside a Pilot thread.",
              });
            }
            const payload = await adoptThreadCore(pilotThreadId, options.thread.trim());
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Adopted ${payload.threadId} into Pilot ${payload.pilotThreadId}'s crew.\n`,
            };
          },
        }),

        release: cliCommand({
          summary: "Detach a crew thread from its Pilot",
          options: {
            thread: {
              type: "string",
              required: true,
              description: "Crew thread ID to release",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }) {
            const payload = await releaseThreadCore(options.thread.trim());
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Released ${payload.threadId} from its Pilot.\n`,
            };
          },
        }),

        list: cliCommand({
          summary: "List active Pilot threads, crew counts, and Docs folders",
          options: {
            project: {
              type: "string",
              description: "Filter by project ID or exact project name",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }) {
            const filterProject = options.project
              ? matchProject(await refreshProjects(), options.project)
              : null;
            const state = await getFullState();
            const rows = state.pilots.filter(
              (p) => !filterProject || p.projectIds.includes(filterProject.id),
            );

            if (options.json) {
              const pilots = rows.map(withCliIcon);
              return { exitCode: 0, stdout: `${JSON.stringify({ pilots }, null, 2)}\n` };
            }
            if (rows.length === 0) {
              return { exitCode: 0, stdout: "No active Pilot threads.\n" };
            }
            const lines = rows.map((r) => {
              const icon = parsePilotIcon(r.icon);
              const label = icon?.kind === "emoji" ? `${icon.text} ${r.name}` : r.name;
              const desc = r.description ? ` — ${r.description}` : "";
              return `${r.threadId}  [${r.status}]  ${label} (${r.projects.map((p) => p.name).join(", ") || "no project"})  crew=${r.crew.length}  docs=${r.docs} (${r.providerId})${desc}`;
            });
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),

        docs: cliCommand({
          summary: "Show a Pilot's Docs folder, BB Docs vault status, and files",
          options: {
            thread: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread)",
            },
            docs: {
              type: "string",
              description: "Explicit Docs folder name",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            let docsName: string | null = null;
            if (options.docs) {
              docsName = sanitizeDocsName(options.docs);
            } else {
              const tid = options.thread?.trim() || ctx.threadId?.trim();
              if (tid) {
                const rec = pilotIndex.get(tid);
                if (rec) {
                  docsName = rec.docs;
                } else {
                  const meta = await bb.sdk.threads.getPluginMetadata({ threadId: tid });
                  const rawMeta = meta.metadata;
                  if (rawMeta && typeof rawMeta === "object") {
                    const candidate =
                      "docs" in rawMeta ? rawMeta.docs : "drive" in rawMeta ? rawMeta.drive : null;
                    if (isValidDocsName(candidate)) {
                      docsName = candidate;
                    }
                  }
                }
              }
            }

            const docsVault = await resolveDocsVaultStatus();

            if (!docsName) {
              const root = expandHome(currentSettings.driveRoot);
              const payload = {
                docsRoot: root,
                docsVault,
              };
              if (options.json) {
                return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
              }
              return {
                exitCode: 0,
                stdout: `Pilot Docs root: ${root}\nBB Docs vault: ${docsVault.connected ? `${docsVault.vaultName} (${docsVault.vaultId})` : "not connected"}\nPass --thread <pilot-id> or --docs <name> to inspect a specific Pilot.\n`,
              };
            }

            const paths = resolveDocsPaths(currentSettings.driveRoot, docsName);
            const artifacts = listDocsArtifacts(currentSettings.driveRoot, docsName);
            const payload = {
              docs: docsName,
              docsDir: paths.docsDir,
              docsVault,
              files: {
                globalSkill: {
                  path: paths.globalSkillPath,
                  exists: existsSync(paths.globalSkillPath),
                },
                globalRouting: {
                  path: paths.globalRoutingPath,
                  exists: existsSync(paths.globalRoutingPath),
                },
                pilotRules: {
                  path: paths.pilotRulesPath,
                  exists: existsSync(paths.pilotRulesPath),
                },
                crewRules: {
                  path: paths.crewRulesPath,
                  exists: existsSync(paths.crewRulesPath),
                },
                notes: {
                  path: paths.notesPath,
                  exists: existsSync(paths.notesPath),
                },
                reportsDir: {
                  path: paths.reportsDir,
                  exists: existsSync(paths.reportsDir),
                  count: artifacts.reports.length,
                },
                skillsDir: {
                  path: paths.skillsDir,
                  exists: existsSync(paths.skillsDir),
                  count: artifacts.skills.length,
                },
              },
            };

            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }

            const lines = [
              `Docs: ${docsName}`,
              `Path: ${paths.docsDir}`,
              `BB Docs vault: ${docsVault.connected ? `${docsVault.vaultName} (${docsVault.vaultId})` : "not connected"}`,
              `PILOT.md: ${paths.pilotRulesPath} (${payload.files.pilotRules.exists ? "present" : "missing"})`,
              `CREW.md:  ${paths.crewRulesPath} (${payload.files.crewRules.exists ? "present" : "missing"})`,
              `NOTES.md: ${paths.notesPath} (${payload.files.notes.exists ? "present" : "missing"})`,
              `reports/: ${paths.reportsDir} (${artifacts.reports.length} item(s))`,
              `skills/:  ${paths.skillsDir} (${artifacts.skills.length} item(s))`,
            ];
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),
      },
    }),
  );
}
