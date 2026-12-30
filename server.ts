import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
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
  createSkillFile,
  deleteSkillFile,
  ensureDocsScaffold,
  expandHome,
  hashDocContent,
  isValidDocsName,
  listDocsArtifacts,
  readDocsFile,
  readSkillFile,
  resolveDocsPaths,
  sanitizeDocsName,
  trySanitizeDocsName,
  writeDocsFile,
  writeSkillFile,
  type CrewDigestRow,
  type OwnedProjectRow,
} from "./src/docs.js";
import { PILOT_ICON_MAX_CHARS, parsePilotIcon } from "./src/icon.js";

const execFileAsync = promisify(execFile);
const DOCS_VAULT_CACHE_TTL_MS = 30_000;

const PILOT_INDEX_KV_KEY = "pilot-threads-v1";
const PILOT_DRAFTS_KV_KEY = "pilot-drafts-v1";
const SETTLED_THREADS_KV_KEY = "settled-threads-v1";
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
  previousSessionIds?: string[];
}

interface DraftPilotRecord extends OwnedProjects {
  draftId: string;
  docs: string;
  name: string;
  icon: string;
  description: string;
  providerId: string;
  model: string;
  reasoningLevel: string;
  permissionMode: "full" | "accept-edits" | "auto";
  environment: string;
  sectionName: string;
  noSection: boolean;
  pin: boolean;
  noPin: boolean;
  createdAt: number;
}

type PilotIndex = Record<string, PilotRecord>;
type DraftPilotIndex = Record<string, DraftPilotRecord>;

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
  hasPendingInteraction: z.boolean(),
  needsAttention: z.boolean(),
  attentionLabel: z.string().nullable(),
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
  hasPendingInteraction: z.boolean(),
  needsAttention: z.boolean(),
  attentionLabel: z.string().nullable(),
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
  previousSessionIds: z.array(z.string()),
  crew: z.array(crewThreadSummarySchema),
});

const draftPilotSummarySchema = z.object({
  draftId: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  projectIds: z.array(z.string()),
  defaultProjectId: z.string().nullable(),
  projects: z.array(ownedProjectSchema),
  providerId: z.string(),
  model: z.string(),
  reasoningLevel: z.string(),
  permissionMode: z.enum(["full", "accept-edits", "auto"]),
  defaultEnvironment: z.record(z.string(), z.unknown()).nullable(),
  docs: z.string(),
  docsDir: z.string(),
  createdAt: z.number(),
});

const contextUsageSchema = z
  .object({
    usedTokens: z.number(),
    modelContextWindow: z.number(),
    percent: z.number(),
    estimated: z.boolean(),
  })
  .nullable();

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
  drafts: z.array(draftPilotSummarySchema),
  projects: z.array(projectSummarySchema),
  providers: z.array(providerSummarySchema),
  looseThreads: z.array(looseThreadSummarySchema),
  settledThreadIds: z.array(z.string()),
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
export type DraftPilotSummary = z.infer<typeof draftPilotSummarySchema>;
export type ContextUsageSummary = z.infer<typeof contextUsageSchema>;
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
    contextUsage: contextUsageSchema,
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
      fileHashes: z.object({
        "PILOT.md": z.string(),
        "CREW.md": z.string(),
        "NOTES.md": z.string(),
      }),
      reports: z.array(z.string()),
      skills: z.array(z.string()),
      skillEntries: z.array(
        z.object({
          name: z.string(),
          storage: z.enum(["dir", "flat"]),
          relPath: z.string(),
        }),
      ),
    }),
  },
  saveDocsFile: {
    input: z
      .object({
        threadId: z.string().min(1),
        file: editableFileSchema,
        content: z.string(),
        expectedHash: z.string().optional(),
      })
      .strict(),
    output: z.object({
      file: editableFileSchema,
      savedPath: z.string(),
      hash: z.string(),
    }),
  },
  connectDocsVault: {
    input: z.null(),
    output: docsVaultStatusSchema,
  },
  createDraftPilot: {
    input: z
      .object({
        projectIds: z.array(z.string().min(1)).min(1).max(MAX_OWNED_PROJECTS),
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
        sectionName: z.string().optional(),
        noSection: z.boolean().optional(),
        pin: z.boolean().optional(),
        noPin: z.boolean().optional(),
      })
      .strict(),
    output: draftPilotSummarySchema,
  },
  startDraftPilot: {
    input: z
      .object({
        draftId: z.string().min(1),
        projectId: z.string().min(1).optional(),
        providerId: z.string().optional(),
        model: z.string().optional(),
        reasoningLevel: z.string().optional(),
        permissionMode: z.enum(["full", "accept-edits", "auto"]).optional(),
        composerInput: z.array(z.unknown()).min(1),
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
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
      name: z.string(),
      docs: z.string(),
    }),
  },
  deleteDraftPilot: {
    input: z.object({ draftId: z.string().min(1) }).strict(),
    output: z.object({ deleted: z.boolean() }),
  },
  rolloverPilot: {
    input: z
      .object({
        threadId: z.string().min(1),
        handoffNote: z.string().max(2000).optional(),
      })
      .strict(),
    output: z.object({
      oldThreadId: z.string(),
      newThreadId: z.string(),
      reparentedCrewCount: z.number(),
    }),
  },
  settleCrew: {
    input: z
      .object({
        threadId: z.string().min(1),
        force: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      settled: z.boolean(),
      threadId: z.string(),
      parentPilotThreadId: z.string().nullable(),
    }),
  },
  settleFinishedCrew: {
    input: z
      .object({
        pilotThreadId: z.string().min(1),
        keepRecent: z.number().int().min(0).max(50).optional(),
      })
      .strict(),
    output: z.object({
      settledIds: z.array(z.string()),
      skippedCount: z.number(),
      keptRecentCount: z.number(),
    }),
  },
  unsettleCrew: {
    input: z
      .object({
        threadId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      unsettled: z.boolean(),
      threadId: z.string(),
    }),
  },
  listSettledCrew: {
    input: z
      .object({
        pilotThreadId: z.string().min(1),
        limit: z.number().int().min(1).max(100).optional(),
      })
      .strict(),
    output: z.object({
      crew: z.array(crewThreadSummarySchema),
    }),
  },
  getSkillFile: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).max(64),
      })
      .strict(),
    output: z.object({
      name: z.string(),
      relPath: z.string(),
      content: z.string(),
      hash: z.string(),
    }),
  },
  createSkillFile: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).max(64),
        content: z.string(),
      })
      .strict(),
    output: z.object({
      name: z.string(),
      relPath: z.string(),
      savedPath: z.string(),
      hash: z.string(),
    }),
  },
  saveSkillFile: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).max(64),
        content: z.string(),
        expectedHash: z.string().optional(),
      })
      .strict(),
    output: z.object({
      name: z.string(),
      relPath: z.string(),
      savedPath: z.string(),
      hash: z.string(),
    }),
  },
  deleteSkillFile: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).max(64),
      })
      .strict(),
    output: z.object({
      deleted: z.boolean(),
    }),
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
      label: "BB Docs vault name",
      description:
        "Default vault name created when connecting your Pilot Docs directory to BB Docs.",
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
    quietFeed: {
      type: "boolean",
      label: "Quiet crew updates in Pilot chats",
      description:
        "Show routine crew updates as one faint line you can expand. Failures and requests for you stay prominent.",
      default: true,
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
  let cachedDocsVault: {
    value: DocsVaultStatus;
    rootMatchedVaultId: string | null;
    expiresAt: number;
  } | null = null;
  settingsDef.onChange((next) => {
    currentSettings = next;
    cachedDocsVault = null;
    void resolveDocsVaultStatus(true).catch(() => {});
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
    const { available, vaults } = await listBbDocsVaults();
    let rootMatched: RawDocsVault | undefined;
    if (available && vaults.length > 0) {
      const targetRoot = await canonicalPath(docsRoot);
      for (const vault of vaults) {
        if ((await canonicalPath(vault.rootPath)) === targetRoot) {
          rootMatched = vault;
          break;
        }
      }
    }
    const value: DocsVaultStatus = {
      available,
      connected: Boolean(rootMatched),
      vaultId: rootMatched?.id ?? null,
      vaultName: rootMatched?.name ?? null,
      docsRoot,
    };
    cachedDocsVault = {
      value,
      rootMatchedVaultId: rootMatched?.id ?? null,
      expiresAt: now + DOCS_VAULT_CACHE_TTL_MS,
    };
    return value;
  }

  async function connectDocsVaultCore(): Promise<DocsVaultStatus> {
    const docsRoot = expandHome(currentSettings.driveRoot);
    mkdirSync(docsRoot, { recursive: true });
    const existing = await resolveDocsVaultStatus(true);
    if (existing.connected) return existing;

    const { vaults } = await listBbDocsVaults();
    const takenNames = new Set(vaults.flatMap((v) => [v.id.toLowerCase(), v.name.toLowerCase()]));
    const rawName = currentSettings.docsVaultName.trim();
    const baseLabel = rawName
      ? rawName.charAt(0).toUpperCase() + rawName.slice(1)
      : "Pilots";
    let vaultLabel = baseLabel;
    for (let suffix = 2; takenNames.has(vaultLabel.toLowerCase()); suffix += 1) {
      vaultLabel = `${baseLabel} ${suffix}`;
    }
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
  const draftIndex = new Map<string, DraftPilotRecord>();
  // Settled thread IDs (threadId -> settledAt ms). Settled threads stay UNARCHIVED and alive
  // in BB and auto-unsettle when they become active, fail, or need user attention.
  const settledThreads = new Map<string, number>();
  // Cached crew digest per Pilot so synchronous bb.agents.configure can include live crew state.
  const crewDigestCache = new Map<string, CrewDigestRow[]>();
  // Pre-seeded digest keyed by docs slug during rollover so the brand-new session gets live crew immediately.
  const pendingRolloverDigestByDocs = new Map<string, CrewDigestRow[]>();
  // Concurrency guards for draft start/delete, Pilot rollover, and Docs slug reservation.
  const draftsInFlight = new Set<string>();
  const rolloversInFlight = new Set<string>();
  const reservedDocsSlugs = new Set<string>();
  // Tracks Pilot/crew thread IDs that currently have a pending interaction so resolution clears Needs You live.
  const pendingInteractionThreads = new Set<string>();

  async function persistPilotIndex(): Promise<void> {
    const snapshot: PilotIndex = {};
    for (const [threadId, record] of pilotIndex) {
      snapshot[threadId] = { ...record, icon: compactIcon(record.icon) };
    }
    await bb.storage.kv.set(PILOT_INDEX_KV_KEY, snapshot);
  }

  async function persistDraftIndex(): Promise<void> {
    const snapshot: DraftPilotIndex = {};
    for (const [draftId, record] of draftIndex) {
      snapshot[draftId] = { ...record, icon: compactIcon(record.icon) };
    }
    await bb.storage.kv.set(PILOT_DRAFTS_KV_KEY, snapshot);
  }

  async function persistSettledThreads(): Promise<void> {
    const snapshot: Record<string, number> = {};
    for (const [threadId, settledAt] of settledThreads) {
      snapshot[threadId] = settledAt;
    }
    await bb.storage.kv.set(SETTLED_THREADS_KV_KEY, snapshot);
  }

  function autoUnsettleIfNeeded(threadId: string, reason: string): boolean {
    if (!settledThreads.delete(threadId)) return false;
    void persistSettledThreads();
    bb.realtime.publish("pilots:changed", { reason: `auto-unsettled:${reason}`, threadId });
    return true;
  }

  function pruneSettledThread(threadId: string): void {
    if (!settledThreads.delete(threadId)) return;
    void persistSettledThreads();
  }

  async function loadPilotIndex(): Promise<void> {
    const saved = await bb.storage.kv.get<
      Record<string, Partial<PilotRecord> & { drive?: unknown }>
    >(PILOT_INDEX_KV_KEY);
    let migrated = false;
    if (saved && typeof saved === "object") {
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
            previousSessionIds: Array.isArray(rec.previousSessionIds)
              ? rec.previousSessionIds.filter((id): id is string => typeof id === "string")
              : [],
          });
        }
      }
    }

    const savedSettled = await bb.storage.kv.get<Record<string, unknown>>(SETTLED_THREADS_KV_KEY);
    if (savedSettled && typeof savedSettled === "object") {
      for (const [threadId, ts] of Object.entries(savedSettled)) {
        if (typeof threadId === "string" && threadId.length > 0 && typeof ts === "number") {
          settledThreads.set(threadId, ts);
        }
      }
    }

    const savedDrafts = await bb.storage.kv.get<Record<string, Partial<DraftPilotRecord>>>(
      PILOT_DRAFTS_KV_KEY,
    );
    if (savedDrafts && typeof savedDrafts === "object") {
      for (const [draftId, rec] of Object.entries(savedDrafts)) {
        if (!rec || !isValidDocsName(rec.docs)) continue;
        const perm =
          rec.permissionMode === "accept-edits" || rec.permissionMode === "auto"
            ? rec.permissionMode
            : "full";
        draftIndex.set(draftId, {
          draftId,
          docs: rec.docs,
          ...normalizeOwnedProjects(rec),
          name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Pilot",
          icon: sanitizePilotIcon(rec.icon),
          description: typeof rec.description === "string" ? rec.description.trim() : "",
          providerId: typeof rec.providerId === "string" ? rec.providerId : "",
          model: typeof rec.model === "string" ? rec.model : "",
          reasoningLevel: typeof rec.reasoningLevel === "string" ? rec.reasoningLevel : "",
          permissionMode: perm,
          environment: typeof rec.environment === "string" ? rec.environment : "",
          sectionName: typeof rec.sectionName === "string" ? rec.sectionName : "",
          noSection: Boolean(rec.noSection),
          pin: Boolean(rec.pin),
          noPin: Boolean(rec.noPin),
          createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
        });
      }
    }

    for (const key of await bb.storage.kv.list(PILOT_ICON_KV_PREFIX)) {
      const suffix = key.slice(PILOT_ICON_KV_PREFIX.length);
      if (suffix.startsWith("draft:")) {
        const draft = draftIndex.get(suffix.slice("draft:".length));
        if (draft && !draft.icon) draft.icon = sanitizePilotIcon(await bb.storage.kv.get(key));
      } else {
        const record = pilotIndex.get(suffix);
        if (record && !record.icon) record.icon = sanitizePilotIcon(await bb.storage.kv.get(key));
      }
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
    crewDigestCache.delete(threadId);
    if (existed) {
      await persistPilotIndex();
      await bb.storage.kv.delete(`${PILOT_ICON_KV_PREFIX}${threadId}`);
    }
    return existed;
  }

  async function saveDraftRecord(draftId: string, record: DraftPilotRecord): Promise<void> {
    const iconKey = `${PILOT_ICON_KV_PREFIX}draft:${draftId}`;
    const previous = draftIndex.get(draftId);
    if (isImageIcon(record.icon)) {
      if (record.icon !== previous?.icon) await bb.storage.kv.set(iconKey, record.icon);
    } else if (!previous || isImageIcon(previous.icon)) {
      await bb.storage.kv.delete(iconKey);
    }
    draftIndex.set(draftId, record);
    await persistDraftIndex();
  }

  async function deleteDraftRecord(draftId: string): Promise<boolean> {
    const existed = draftIndex.delete(draftId);
    if (existed) {
      await persistDraftIndex();
      await bb.storage.kv.delete(`${PILOT_ICON_KV_PREFIX}draft:${draftId}`);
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
    const split = Math.max(expanded.lastIndexOf("/"), expanded.lastIndexOf("\\")) + 1;
    const prefix = expanded.slice(split);
    const none = { baseDir: "", exactDirPath: null, exactProjectId: null, folders: [] };
    // "~name" is another user's home, which is not supported.
    const isHomeRelative = expanded.startsWith("~/") || expanded.startsWith("~\\");
    if (!isAbsolute(expanded) && !isHomeRelative) return none;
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
    const isDiskRoot = directory === "/" || /^[A-Za-z]:[/\\]?$/u.test(directory);
    if (prefix) {
      exact = folders.find((f) => f.name === prefix);
    } else if (!isDiskRoot) {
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
    const isHomePath = typed === "~" || typed.startsWith("~/") || typed.startsWith("~\\");
    if (!isAbsolute(typed) && !isHomePath) {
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

  async function warmCrewDigestForPilot(pilotThreadId: string): Promise<void> {
    try {
      const crew = (await listAllCrewThreads(pilotThreadId)).filter(
        (c) => !settledThreads.has(c.id),
      );
      const attentionLabels = await resolveAttentionLabels(crew);
      crewDigestCache.set(
        pilotThreadId,
        crew.map((c) => {
          const needsAttention = Boolean(c.hasPendingInteraction) || c.status === "error";
          return {
            id: c.id,
            title: c.title || c.id,
            status: c.status,
            projectName: projectCache.get(c.projectId)?.name ?? c.projectId,
            needsAttention,
            attentionLabel: needsAttention ? (attentionLabels.get(c.id) ?? null) : null,
          };
        }),
      );
    } catch {
      // Best-effort cache warm-up; ignore transient startup errors.
    }
  }

  function warmAllCrewDigestsInBackground(): void {
    if (pilotIndex.size === 0) return;
    void (async () => {
      try {
        await refreshProjects();
        const threads = await listActiveThreads();
        const byParent = new Map<string, ThreadRow[]>();
        for (const t of threads) {
          if (t.parentThreadId && pilotIndex.has(t.parentThreadId)) {
            const list = byParent.get(t.parentThreadId) ?? [];
            list.push(t);
            byParent.set(t.parentThreadId, list);
          }
        }
        const allCrew = [...byParent.values()].flat();
        const attentionLabels = await resolveAttentionLabels(allCrew);
        for (const pilotId of pilotIndex.keys()) {
          const crew = byParent.get(pilotId) ?? [];
          crewDigestCache.set(
            pilotId,
            crew.map((c) => {
              const needsAttention = Boolean(c.hasPendingInteraction) || c.status === "error";
              return {
                id: c.id,
                title: c.title || c.id,
                status: c.status,
                projectName: projectCache.get(c.projectId)?.name ?? c.projectId,
                needsAttention,
                attentionLabel: needsAttention ? (attentionLabels.get(c.id) ?? null) : null,
              };
            }),
          );
        }
      } catch {
        // Best-effort startup warm-up.
      }
    })();
  }

  await loadPilotIndex();
  refreshProjectsInBackground();
  warmAllCrewDigestsInBackground();
  bb.log.info(`Pilot plugin loaded (${pilotIndex.size} tracked Pilot thread(s))`);

  // Keep Pilot index & UI live on thread lifecycle events.
  // Urgent events publish immediately; rapid active/idle crew bursts coalesce over 300ms.
  const coalescedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const notifyIfRelevant = (
    thread: { id: string; parentThreadId?: string | null },
    reason: string,
    urgent = true,
  ) => {
    const isPilot = pilotIndex.has(thread.id);
    const parentPilotId =
      thread.parentThreadId && pilotIndex.has(thread.parentThreadId) ? thread.parentThreadId : null;
    if (isPilot) refreshProjectsInBackground();
    if (!isPilot && !parentPilotId) return;

    const bucketKey = parentPilotId ?? thread.id;
    if (urgent) {
      const pending = coalescedTimers.get(bucketKey);
      if (pending) {
        clearTimeout(pending);
        coalescedTimers.delete(bucketKey);
      }
      bb.realtime.publish("pilots:changed", { reason, threadId: thread.id });
      return;
    }

    if (coalescedTimers.has(bucketKey)) return;
    coalescedTimers.set(
      bucketKey,
      setTimeout(() => {
        coalescedTimers.delete(bucketKey);
        bb.realtime.publish("pilots:changed", { reason, threadId: thread.id });
      }, 300),
    );
  };

  bb.events.on("thread.active", ({ thread }) => {
    autoUnsettleIfNeeded(thread.id, "active");
    if (pilotIndex.has(thread.id)) {
      void warmCrewDigestForPilot(thread.id);
    } else if (thread.parentThreadId && pilotIndex.has(thread.parentThreadId)) {
      void warmCrewDigestForPilot(thread.parentThreadId);
    }
    notifyIfRelevant(thread, "active", false);
  });
  bb.events.on("thread.idle", ({ thread }) => notifyIfRelevant(thread, "idle", false));
  bb.events.on("thread.failed", ({ thread }) => {
    autoUnsettleIfNeeded(thread.id, "failed");
    notifyIfRelevant(thread, "failed");
  });
  bb.events.on("thread.archived", ({ thread }) => {
    pruneSettledThread(thread.id);
    notifyIfRelevant(thread, "archived");
  });
  bb.events.on("thread.unarchived", ({ thread }) => notifyIfRelevant(thread, "unarchived"));
  bb.events.on("interaction.pending", ({ thread }) => {
    autoUnsettleIfNeeded(thread.id, "interaction");
    if (
      pilotIndex.has(thread.id) ||
      (thread.parentThreadId && pilotIndex.has(thread.parentThreadId))
    ) {
      pendingInteractionThreads.add(thread.id);
      notifyIfRelevant(thread, "interaction");
    }
  });
  bb.events.on("experimental_thread.events", ({ thread }) => {
    // When a thread that had a pending interaction emits its next event (e.g., resolved & resumed),
    // notify subscribers so "Needs you" clears immediately without polling on every streaming delta.
    if (pendingInteractionThreads.has(thread.id)) {
      pendingInteractionThreads.delete(thread.id);
      notifyIfRelevant(thread, "interaction-updated");
    }
  });
  bb.events.on("turn.failed", ({ threadId }) => {
    autoUnsettleIfNeeded(threadId, "turn-failed");
    if (pilotIndex.has(threadId)) {
      bb.realtime.publish("pilots:changed", { reason: "turn-failed", threadId });
      return;
    }
    for (const crew of crewDigestCache.values()) {
      if (crew.some((c) => c.id === threadId)) {
        bb.realtime.publish("pilots:changed", { reason: "turn-failed", threadId });
        return;
      }
    }
  });
  bb.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }) => {
    if (previousParentThreadId && pilotIndex.has(previousParentThreadId)) {
      bb.realtime.publish("pilots:changed", { reason: "parent-changed", threadId: thread.id });
      return;
    }
    notifyIfRelevant(thread, "parent-changed");
  });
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
      const rolloverCrew = pendingRolloverDigestByDocs.get(metaDocs);
      const liveCrew = crewDigestCache.get(context.thread.id) ?? rolloverCrew ?? [];
      if (rolloverCrew && !crewDigestCache.has(context.thread.id)) {
        crewDigestCache.set(context.thread.id, rolloverCrew);
        pendingRolloverDigestByDocs.delete(metaDocs);
      }
      const instructions = buildPilotInstructions({
        docsRoot: currentSettings.driveRoot,
        docsName: metaDocs,
        pilotName,
        pilotDescription,
        projects: describeOwnedProjects(owned),
        docsVaultName: cachedDocsVault?.rootMatchedVaultId ?? undefined,
        crew: liveCrew,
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

  async function listAllCrewThreads(pilotThreadId: string) {
    const crew: Awaited<ReturnType<typeof bb.sdk.threads.list>> = [];
    for (let offset = 0; ; offset += THREAD_PAGE_SIZE) {
      const page = await bb.sdk.threads.list({
        parentThreadId: pilotThreadId,
        archived: false,
        limit: THREAD_PAGE_SIZE,
        offset,
      });
      crew.push(...page);
      if (page.length < THREAD_PAGE_SIZE) return crew;
    }
  }

  function isCrewBusyStatus(status: string): boolean {
    return (
      status === "active" ||
      status === "running" ||
      status === "starting" ||
      status === "pending" ||
      status === "stopping"
    );
  }

  async function settleCrewCore(threadId: string, force = false) {
    const thread = await bb.sdk.threads.get({ threadId });
    if (pilotIndex.has(thread.id)) {
      throw new PluginCliError("Cannot settle a Pilot thread. Use rollover or demote instead.", {
        code: "is_pilot",
      });
    }
    const parentPilotThreadId =
      thread.parentThreadId && pilotIndex.has(thread.parentThreadId) ? thread.parentThreadId : null;
    if (!force) {
      if (isCrewBusyStatus(thread.status)) {
        throw new PluginCliError(
          `Thread ${thread.title || threadId} is currently ${thread.status}. Wait for it to finish or pass --force.`,
          { code: "crew_busy" },
        );
      }
      const interactions = await bb.sdk.threads.interactions.list({ threadId }).catch(() => []);
      if (interactions.some((i) => i.status === "pending") || thread.status === "error") {
        throw new PluginCliError(
          `Thread ${thread.title || threadId} still needs attention. Resolve it or pass --force.`,
          { code: "crew_needs_attention" },
        );
      }
    }
    settledThreads.set(threadId, Date.now());
    await persistSettledThreads();
    if (parentPilotThreadId) {
      void warmCrewDigestForPilot(parentPilotThreadId);
    }
    bb.realtime.publish("pilots:changed", { reason: "settled", threadId });
    return { settled: true, threadId, parentPilotThreadId };
  }

  async function settleFinishedCrewCore(pilotThreadId: string, keepRecent = 0) {
    if (!pilotIndex.has(pilotThreadId)) {
      throw new PluginCliError(`Thread ${pilotThreadId} is not a tracked Pilot.`, {
        code: "pilot_not_found",
      });
    }
    const crew = (await listAllCrewThreads(pilotThreadId)).filter((c) => !settledThreads.has(c.id));
    const candidates: ThreadRow[] = [];
    let skippedCount = 0;

    for (const c of crew) {
      if (isCrewBusyStatus(c.status) || Boolean(c.hasPendingInteraction) || c.status === "error") {
        skippedCount += 1;
        continue;
      }
      candidates.push(c);
    }

    candidates.sort((a, b) => b.updatedAt - a.updatedAt);
    const toKeep = Math.min(keepRecent, candidates.length);
    const toSettle = candidates.slice(toKeep);
    const settledIds: string[] = [];
    const now = Date.now();

    for (const c of toSettle) {
      settledThreads.set(c.id, now);
      settledIds.push(c.id);
    }

    if (settledIds.length > 0) {
      await persistSettledThreads();
      void warmCrewDigestForPilot(pilotThreadId);
      bb.realtime.publish("pilots:changed", { reason: "settled-batch", threadId: pilotThreadId });
    }

    return {
      settledIds,
      skippedCount,
      keptRecentCount: toKeep,
    };
  }

  async function unsettleCrewCore(threadId: string) {
    settledThreads.delete(threadId);
    await persistSettledThreads();
    const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
    if (thread?.parentThreadId && pilotIndex.has(thread.parentThreadId)) {
      void warmCrewDigestForPilot(thread.parentThreadId);
    }
    bb.realtime.publish("pilots:changed", { reason: "unsettled", threadId });
    return { unsettled: true, threadId };
  }

  async function listSettledCrewCore(pilotThreadId: string, limit = 50) {
    await refreshProjects();
    const allLiveCrew = await listAllCrewThreads(pilotThreadId);
    const settled = allLiveCrew
      .filter((c) => settledThreads.has(c.id))
      .sort((a, b) => (settledThreads.get(b.id) ?? b.updatedAt) - (settledThreads.get(a.id) ?? a.updatedAt))
      .slice(0, limit);
    return {
      crew: settled.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        providerId: c.providerId,
        model: null,
        projectId: c.projectId,
        projectName: projectCache.get(c.projectId)?.name ?? c.projectId,
        updatedAt: c.updatedAt,
        hasPendingInteraction: Boolean(c.hasPendingInteraction),
        needsAttention: Boolean(c.hasPendingInteraction) || c.status === "error",
        attentionLabel: c.status === "error" ? "Run failed" : null,
      })),
    };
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

  function collectUsedDocsSlugs(excludeThreadId?: string): Set<string> {
    const used = new Set<string>(reservedDocsSlugs);
    for (const [id, rec] of pilotIndex) {
      if (id !== excludeThreadId) used.add(rec.docs);
    }
    for (const draft of draftIndex.values()) {
      used.add(draft.docs);
    }
    return used;
  }

  function makeUniqueDocsSlug(base: string, excludeThreadId?: string): string {
    const used = collectUsedDocsSlugs(excludeThreadId);
    if (!used.has(base)) return base;
    for (let n = 2; n < 10_000; n += 1) {
      const suffix = `-${n}`;
      const candidate = `${base.slice(0, 64 - suffix.length).replace(/-+$/u, "") || "pilot"}${suffix}`;
      if (!used.has(candidate)) return candidate;
    }
    return `${base.slice(0, 55)}-${randomUUID().slice(0, 8)}`;
  }

  function deriveDocsSlug(
    project: { id: string; name: string },
    pilotName: string,
    override?: string,
    excludeThreadId?: string,
  ): string {
    if (override?.trim()) return sanitizeDocsName(override);
    const rawProjectSlug = trySanitizeDocsName(project.name);
    const projectSlug = rawProjectSlug ?? trySanitizeDocsName(project.id) ?? "project";
    const cleanPilot = pilotName.trim();
    const lowerPilot = cleanPilot.toLowerCase();
    const lowerProject = project.name.trim().toLowerCase();

    let base: string;
    if (
      !cleanPilot ||
      lowerPilot === "pilot" ||
      (lowerProject.length > 0 && lowerPilot === `${lowerProject} pilot`)
    ) {
      base = projectSlug;
    } else if (rawProjectSlug && lowerProject.length > 0 && lowerPilot.includes(lowerProject)) {
      base = trySanitizeDocsName(cleanPilot) ?? projectSlug;
    } else {
      const pilotSlug = trySanitizeDocsName(cleanPilot);
      base = pilotSlug ? (trySanitizeDocsName(`${projectSlug}-${pilotSlug}`) ?? projectSlug) : projectSlug;
    }
    return makeUniqueDocsSlug(base, excludeThreadId);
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
    const docsName = deriveDocsSlug(project, name, args.docs);
    const reservedSlug = !args.docs?.trim();
    if (reservedSlug) reservedDocsSlugs.add(docsName);

    try {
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
      description ? `Description: ${description}` : "",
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
    } finally {
      if (reservedSlug) reservedDocsSlugs.delete(docsName);
    }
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
      : existing?.docs ?? deriveDocsSlug(project, name, undefined, args.threadId);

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
      ...existing,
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

    let finalTitle = title;
    if (args.syncTitle !== false) {
      await bb.sdk.threads.update({ threadId: args.threadId, title });
    } else {
      const currentThread = await bb.sdk.threads.get({ threadId: args.threadId }).catch(() => null);
      if (currentThread?.title) finalTitle = currentThread.title;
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
      title: finalTitle,
      ...owned,
    };
  }

  async function demotePilotCore(threadId: string, keepSection = false) {
    let isPilot = pilotIndex.has(threadId);
    if (!isPilot) {
      try {
        const meta = await bb.sdk.threads.getPluginMetadata({ threadId });
        const rawMeta = meta.metadata;
        if (rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta) && rawMeta.role === "pilot") {
          isPilot = true;
        }
      } catch {
        // Thread does not exist or metadata cannot be read.
      }
    }
    if (!isPilot) {
      throw new PluginCliError(`Thread ${threadId} is not a Pilot.`, {
        code: "pilot_not_found",
      });
    }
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
    return { threadId, demoted: existed || isPilot };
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
    const thread = await bb.sdk.threads.get({ threadId });
    if (!thread.parentThreadId || !pilotIndex.has(thread.parentThreadId)) {
      throw new PluginCliError(`Thread ${threadId} is not attached to a Pilot.`, {
        code: "not_pilot_crew",
      });
    }
    await bb.sdk.threads.update({
      threadId,
      parentThreadId: null,
    });
    bb.realtime.publish("pilots:changed", { reason: "released", threadId });
    return { threadId };
  }

  type ThreadRow = Awaited<ReturnType<typeof bb.sdk.threads.list>>[number];

  function toDraftPilotSummary(rec: DraftPilotRecord): DraftPilotSummary {
    const defaultProject = rec.defaultProjectId ? projectCache.get(rec.defaultProjectId) : undefined;
    const resolvedEnv = rec.environment
      ? resolveEnvironment(rec.environment, defaultProject?.defaultHostId ?? null)
      : null;
    return {
      draftId: rec.draftId,
      name: rec.name,
      icon: rec.icon,
      description: rec.description,
      projectId: rec.projectId,
      projectName: defaultProject?.name ?? rec.defaultProjectId,
      projectIds: rec.projectIds,
      defaultProjectId: rec.defaultProjectId,
      projects: describeOwnedProjects(rec),
      providerId: rec.providerId,
      model: rec.model,
      reasoningLevel: rec.reasoningLevel,
      permissionMode: rec.permissionMode,
      defaultEnvironment:
        resolvedEnv && resolvedEnv.type !== "project-default"
          ? (resolvedEnv as unknown as Record<string, unknown>)
          : null,
      docs: rec.docs,
      docsDir: resolveDocsPaths(currentSettings.driveRoot, rec.docs).docsDir,
      createdAt: rec.createdAt,
    };
  }

  function summarizePendingInteraction(interaction: unknown): string {
    if (!interaction || typeof interaction !== "object" || !("payload" in interaction)) {
      return "Waiting for response";
    }
    const rawPayload = interaction.payload;
    if (!rawPayload || typeof rawPayload !== "object") return "Waiting for response";
    const payload: Record<string, unknown> = Object.fromEntries(Object.entries(rawPayload));
    if (payload.kind === "plugin") {
      if (typeof payload.title === "string" && payload.title.trim()) return payload.title.trim();
      return "Action required";
    }
    if (payload.kind === "user_question") {
      const questions = Array.isArray(payload.questions) ? payload.questions : [];
      const first = questions[0];
      if (first && typeof first === "object") {
        if ("prompt" in first && typeof first.prompt === "string" && first.prompt.trim()) {
          return first.prompt.trim();
        }
        if (
          "shortLabel" in first &&
          typeof first.shortLabel === "string" &&
          first.shortLabel.trim()
        ) {
          return first.shortLabel.trim();
        }
      }
      return "Question waiting for answer";
    }
    if (payload.kind === "approval") {
      if (typeof payload.reason === "string" && payload.reason.trim()) return payload.reason.trim();
      const rawSubject = payload.subject;
      if (rawSubject && typeof rawSubject === "object") {
        const subject: Record<string, unknown> = Object.fromEntries(Object.entries(rawSubject));
        if (
          subject.kind === "command" &&
          typeof subject.command === "string" &&
          subject.command.trim()
        ) {
          return `Approve command: ${subject.command.trim()}`;
        }
        if (typeof subject.path === "string" && subject.path.trim()) {
          return `Approve edit: ${subject.path.trim()}`;
        }
        if (typeof subject.toolName === "string" && subject.toolName.trim()) {
          return `Approve tool: ${subject.toolName.trim()}`;
        }
      }
      return "Approval required";
    }
    if (typeof payload.title === "string" && payload.title.trim()) return payload.title.trim();
    return "Waiting for response";
  }

  async function resolveAttentionLabels(
    threads: ReadonlyArray<{ id: string; status: string; hasPendingInteraction?: boolean }>,
  ): Promise<Map<string, string>> {
    const labels = new Map<string, string>();
    const pending = threads.filter((t) => Boolean(t.hasPendingInteraction));
    for (const t of threads) {
      if (t.hasPendingInteraction) pendingInteractionThreads.add(t.id);
      else pendingInteractionThreads.delete(t.id);
    }
    if (pending.length > 0) {
      await Promise.all(
        pending.map(async (t) => {
          try {
            const list = await bb.sdk.threads.interactions.list({ threadId: t.id });
            const active = list.find((item) => item.status === "pending") ?? list[0];
            labels.set(t.id, active ? summarizePendingInteraction(active) : "Waiting for response");
          } catch {
            labels.set(t.id, "Waiting for response");
          }
        }),
      );
    }
    for (const t of threads) {
      if (!labels.has(t.id) && t.status === "error") {
        labels.set(t.id, "Run failed");
      }
    }
    return labels;
  }

  function toPilotSummary(
    thread: Pick<
      ThreadRow,
      "id" | "title" | "status" | "providerId" | "sectionId" | "pinnedAt" | "updatedAt"
    > & { hasPendingInteraction?: boolean },
    rec: PilotRecord,
    crew: readonly ThreadRow[],
    attentionLabels: ReadonlyMap<string, string>,
  ): PilotSummary {
    const defaultProject = rec.defaultProjectId ? projectCache.get(rec.defaultProjectId) : undefined;
    const pilotPending = Boolean(thread.hasPendingInteraction);
    const pilotNeedsAttention = pilotPending || thread.status === "error";
    const crewSummaries = crew
      .filter((c) => !settledThreads.has(c.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((c) => {
        const hasPending = Boolean(c.hasPendingInteraction);
        const needsAttention = hasPending || c.status === "error";
        return {
          id: c.id,
          title: c.title,
          status: c.status,
          providerId: c.providerId,
          model: null,
          projectId: c.projectId,
          projectName: projectCache.get(c.projectId)?.name ?? c.projectId,
          updatedAt: c.updatedAt,
          hasPendingInteraction: hasPending,
          needsAttention,
          attentionLabel: needsAttention ? (attentionLabels.get(c.id) ?? null) : null,
        };
      });

    crewDigestCache.set(
      thread.id,
      crewSummaries.map((c) => ({
        id: c.id,
        title: c.title || c.id,
        status: c.status,
        projectName: c.projectName,
        needsAttention: c.needsAttention,
        attentionLabel: c.attentionLabel,
      })),
    );

    return {
      threadId: thread.id,
      name: rec.name,
      icon: rec.icon,
      description: rec.description,
      title: thread.title,
      status: thread.status,
      hasPendingInteraction: pilotPending,
      needsAttention: pilotNeedsAttention,
      attentionLabel: pilotNeedsAttention ? (attentionLabels.get(thread.id) ?? null) : null,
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
      previousSessionIds: rec.previousSessionIds ?? [],
      crew: crewSummaries,
    };
  }

  async function readThreadContextUsage(threadId: string): Promise<ContextUsageSummary> {
    try {
      const head = await bb.sdk.threads.experimental_headState({ threadId });
      const usage = head?.contextWindowUsage;
      if (!usage || !usage.modelContextWindow || usage.modelContextWindow <= 0) return null;
      const percent = Math.min(
        100,
        Math.max(0, Math.round((usage.usedTokens / usage.modelContextWindow) * 100)),
      );
      return {
        usedTokens: usage.usedTokens,
        modelContextWindow: usage.modelContextWindow,
        percent,
        estimated: Boolean(usage.estimated),
      };
    } catch {
      return null;
    }
  }

  async function createDraftPilotCore(args: {
    projectIds: string[];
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
    sectionName?: string;
    noSection?: boolean;
    pin?: boolean;
    noPin?: boolean;
  }): Promise<DraftPilotSummary> {
    const allProjects = await refreshProjects();
    const ownedProjects = args.projectIds.map((selector) => matchProject(allProjects, selector));
    const owned = normalizeOwnedProjects({
      projectIds: ownedProjects.map((p) => p.id),
      defaultProjectId: args.defaultProjectId,
    });
    const project = ownedProjects.find((p) => p.id === owned.defaultProjectId)!;
    const name = args.name?.trim() || `${project.name} Pilot`;
    const icon = args.icon?.trim() || "";
    const description = args.description?.trim() || "";
    const docsName = deriveDocsSlug(project, name, args.docs);
    const reservedSlug = !args.docs?.trim();
    if (reservedSlug) reservedDocsSlugs.add(docsName);

    try {
      ensureDocsScaffold(currentSettings.driveRoot, docsName, {
        projectName: project.name,
        pilotName: name,
        description,
      });

      const draftId = `draft_${randomUUID().replace(/-/gu, "").slice(0, 12)}`;
      const rawPermission = args.permissionMode ?? currentSettings.defaultPermissionMode;
      const permissionMode: "full" | "accept-edits" | "auto" =
        rawPermission === "accept-edits" || rawPermission === "auto" ? rawPermission : "full";

      const record: DraftPilotRecord = {
        draftId,
        docs: docsName,
        ...owned,
        name,
        icon,
        description,
        providerId: args.providerId?.trim() || currentSettings.defaultProvider.trim(),
        model: args.model?.trim() || currentSettings.defaultModel.trim(),
        reasoningLevel: args.reasoningLevel?.trim() || currentSettings.defaultReasoningLevel.trim(),
        permissionMode,
        environment: args.environment?.trim() || currentSettings.defaultEnvironment.trim(),
        sectionName: args.sectionName?.trim() || "",
        noSection: Boolean(args.noSection),
        pin: Boolean(args.pin),
        noPin: Boolean(args.noPin),
        createdAt: Date.now(),
      };
      await saveDraftRecord(draftId, record);
      bb.realtime.publish("pilots:changed", { reason: "draft-created", draftId });
      return toDraftPilotSummary(record);
    } finally {
      if (reservedSlug) reservedDocsSlugs.delete(docsName);
    }
  }

  async function startDraftPilotCore(args: {
    draftId: string;
    projectId?: string;
    providerId?: string;
    model?: string;
    reasoningLevel?: string;
    permissionMode?: "full" | "accept-edits" | "auto";
    composerInput: unknown[];
    composerEnvironment?: Record<string, unknown>;
    executionInputSources?: Record<string, unknown>;
    serviceTier?: string;
    sessionOptions?: Record<string, unknown>;
    sendAt?: number;
    pluginSubmission?: { pluginId: string; data: unknown };
  }) {
    if (draftsInFlight.has(args.draftId)) {
      throw new PluginCliError("This draft Pilot is already starting or being removed.", {
        code: "draft_busy",
      });
    }
    const draft = draftIndex.get(args.draftId);
    if (!draft) {
      throw new PluginCliError(`Draft Pilot not found: ${args.draftId}`, {
        code: "draft_not_found",
      });
    }
    draftsInFlight.add(args.draftId);
    try {
      const allProjects = await refreshProjects();
      const availableIds = new Set(allProjects.map((p) => p.id));
      // Drop projects that were deleted since draft creation so a valid selection can still launch.
      const surviving = draft.projectIds.filter((id) => availableIds.has(id));
      const requestedId = args.projectId && availableIds.has(args.projectId) ? args.projectId : null;
      const merged =
        requestedId && !surviving.includes(requestedId)
          ? [requestedId, ...surviving]
          : surviving;
      if (merged.length === 0) {
        throw new PluginCliError("None of this draft Pilot's projects exist anymore.", {
          code: "project_required",
          hint: "Pick a valid project in the composer before starting.",
        });
      }
      if (merged.length > MAX_OWNED_PROJECTS) {
        throw new PluginCliError(
          `A Pilot can own at most ${MAX_OWNED_PROJECTS} projects. Remove one before adding another.`,
          { code: "too_many_projects" },
        );
      }
      const defaultProjectId = requestedId ?? (draft.defaultProjectId && availableIds.has(draft.defaultProjectId) ? draft.defaultProjectId : merged[0]);

      const created = await createPilotCore({
        projectSelectors: merged,
        defaultProjectId,
        name: draft.name,
        icon: draft.icon,
        description: draft.description,
        docs: draft.docs,
        providerId: args.providerId ?? (draft.providerId || undefined),
        model: args.model ?? (draft.model || undefined),
        reasoningLevel: args.reasoningLevel ?? (draft.reasoningLevel || undefined),
        permissionMode: args.permissionMode ?? draft.permissionMode,
        environment: draft.environment || undefined,
        composerInput: args.composerInput,
        composerEnvironment: args.composerEnvironment,
        executionInputSources: args.executionInputSources,
        serviceTier: args.serviceTier,
        sessionOptions: args.sessionOptions,
        sendAt: args.sendAt,
        pluginSubmission: args.pluginSubmission,
        sectionName: draft.sectionName || undefined,
        noSection: draft.noSection,
        pin: draft.pin,
        noPin: draft.noPin,
      });

      await deleteDraftRecord(args.draftId);
      bb.realtime.publish("pilots:changed", {
        reason: "draft-started",
        draftId: args.draftId,
        threadId: created.threadId,
      });
      return {
        threadId: created.threadId,
        name: created.name,
        docs: created.docs,
      };
    } finally {
      draftsInFlight.delete(args.draftId);
    }
  }

  /** Best-effort continuity when rolling a Pilot to a fresh thread: retarget automations and copy explicit notification level. */
  async function migrateRolloverIntegrations(
    oldThreadId: string,
    newThreadId: string,
  ): Promise<void> {
    // 1. Retarget any scheduled automations pointing at the old Pilot thread.
    try {
      const automations = await bb.sdk.plugins.callService({
        service: "automations",
        member: "list",
        input: { targetThreadId: oldThreadId },
        outputSchema: z.array(
          z
            .object({
              id: z.string(),
              projectId: z.string(),
            })
            .passthrough(),
        ),
      });
      for (const item of automations) {
        try {
          await bb.sdk.plugins.callService({
            service: "automations",
            member: "update",
            input: {
              projectId: item.projectId,
              automationId: item.id,
              agent: {
                target: {
                  type: "target-thread",
                  threadId: newThreadId,
                },
              },
            },
            outputSchema: z.unknown(),
          });
        } catch (err) {
          bb.log.warn(
            `Could not retarget automation ${item.id} on rollover: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/not_found|not_running|not found|not running/i.test(msg)) {
        bb.log.warn(`Could not check automations during rollover: ${msg}`);
      }
    }

    // 2. Preserve an explicit per-thread push notification level (skip "inherit").
    try {
      const levelMap = await bb.sdk.plugins.callService({
        service: "push-notifications/delivery",
        member: "levels",
        input: { keys: [oldThreadId] },
        outputSchema: z.record(
          z.string(),
          z
            .object({
              own: z.enum(["inherit", "all", "input-only", "muted"]),
            })
            .passthrough(),
        ),
      });
      const own = levelMap[oldThreadId]?.own;
      if (own && own !== "inherit") {
        await bb.sdk.plugins.callService({
          service: "push-notifications/delivery",
          member: "setLevel",
          input: { threadId: newThreadId, level: own },
          outputSchema: z.unknown(),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/not_found|not_running|not found|not running/i.test(msg)) {
        bb.log.warn(`Could not preserve notification level during rollover: ${msg}`);
      }
    }
  }

  async function rolloverPilotCore(args: { threadId: string; handoffNote?: string }) {
    if (rolloversInFlight.has(args.threadId)) {
      throw new PluginCliError("A fresh session rollover is already in progress for this Pilot.", {
        code: "rollover_in_progress",
      });
    }
    const existing = pilotIndex.get(args.threadId);
    if (!existing) {
      throw new PluginCliError(`Thread ${args.threadId} is not a tracked Pilot.`, {
        code: "pilot_not_found",
      });
    }
    rolloversInFlight.add(args.threadId);
    try {
      const [oldThread, crew, allProjects, execDefaults] = await Promise.all([
        bb.sdk.threads.get({ threadId: args.threadId }),
        listAllCrewThreads(args.threadId),
        refreshProjects(),
        bb.sdk.threads.defaultExecutionOptions({ threadId: args.threadId }).catch(() => null),
      ]);

      if (
        oldThread.status === "active" ||
        oldThread.status === "starting" ||
        oldThread.status === "pending" ||
        oldThread.status === "stopping"
      ) {
        throw new PluginCliError(
          "Wait for this Pilot's current turn to finish before rolling over to a fresh session.",
          { code: "pilot_busy" },
        );
      }

      const targetProjectId = existing.defaultProjectId ?? oldThread.projectId;
      const project = matchProject(allProjects, targetProjectId);
      const paths = resolveDocsPaths(currentSettings.driveRoot, existing.docs);

      const attentionLabels = await resolveAttentionLabels(crew);
      const crewDigest: CrewDigestRow[] = crew.map((c) => {
        const needsAttention = Boolean(c.hasPendingInteraction) || c.status === "error";
        return {
          id: c.id,
          title: c.title || c.id,
          status: c.status,
          projectName: projectCache.get(c.projectId)?.name ?? c.projectId,
          needsAttention,
          attentionLabel: needsAttention ? (attentionLabels.get(c.id) ?? null) : null,
        };
      });
      // Seed pending rollover digest BEFORE spawn so bb.agents.configure injects active crew on turn 1.
      pendingRolloverDigestByDocs.set(existing.docs, crewDigest);

      const activeCrewSummary =
        crew.length > 0
          ? `Active crew threads re-attached to you (${crew.length}): ${crew
              .slice(0, 15)
              .map((c) => `${c.title || c.id} (${c.id}) [${c.status}]`)
              .join(", ")}.`
          : "No active crew threads right now.";

      const handoffKickoff = [
        `Fresh Pilot session started for "${existing.name}" (continuing from previous session ${args.threadId}).`,
        `Your updated PILOT.md and NOTES.md from ${paths.docsDir} are already loaded in your system instructions.`,
        activeCrewSummary,
        args.handoffNote?.trim() ? `Handoff note from user: ${args.handoffNote.trim()}` : "",
        `Do not run tools yet. Reply with one short line (under 15 words) confirming you've picked up smoothly with fresh context.`,
      ]
        .filter(Boolean)
        .join("\n");

      // Preserve the old Pilot's execution environment and model/reasoning/permission settings when available.
      const reuseEnvironment: Parameters<typeof bb.sdk.threads.spawn>[0]["environment"] =
        oldThread.environmentId && oldThread.projectId === project.id
          ? { type: "reuse", environmentId: oldThread.environmentId }
          : resolveEnvironment(currentSettings.defaultEnvironment.trim(), project.defaultHostId);

      const executionInputSources: NonNullable<
        Parameters<typeof bb.sdk.threads.spawn>[0]["executionInputSources"]
      > = {
        providerId: "explicit",
        ...(execDefaults?.model ? { model: "explicit" } : {}),
        ...(execDefaults?.reasoningLevel ? { reasoningLevel: "explicit" } : {}),
        ...(execDefaults?.permissionMode ? { permissionMode: "explicit" } : {}),
        ...(execDefaults?.serviceTier ? { serviceTier: "explicit" } : {}),
      };

      let spawned: Awaited<ReturnType<typeof bb.sdk.threads.spawn>>;
      try {
        spawned = await bb.sdk.threads.spawn({
          projectId: project.id,
          title: existing.name,
          providerId: oldThread.providerId,
          ...(execDefaults?.model ? { model: execDefaults.model } : {}),
          ...(execDefaults?.reasoningLevel ? { reasoningLevel: execDefaults.reasoningLevel } : {}),
          ...(execDefaults?.permissionMode ? { permissionMode: execDefaults.permissionMode } : {}),
          ...(execDefaults?.serviceTier ? { serviceTier: execDefaults.serviceTier } : {}),
          executionInputSources,
          sectionId: oldThread.sectionId ?? null,
          pinned: Boolean(oldThread.pinnedAt),
          environment: reuseEnvironment,
          pluginMetadata: {
            role: "pilot",
            docs: existing.docs,
            name: existing.name,
            icon: compactIcon(existing.icon),
            description: existing.description,
            projectIds: existing.projectIds,
            defaultProjectId: existing.defaultProjectId,
          },
          input: [
            {
              type: "text",
              text: handoffKickoff,
              mentions: [],
              visibility: "agent-only",
            },
          ],
        });
      } catch (err) {
        pendingRolloverDigestByDocs.delete(existing.docs);
        throw err;
      }

      crewDigestCache.set(spawned.id, crewDigest);
      const previousSessionIds = [...(existing.previousSessionIds ?? []), args.threadId].slice(-10);
      await savePilotRecord(spawned.id, {
        ...existing,
        previousSessionIds,
      });

      // Re-list crew right before moving so any child spawned after initial fetch is also transferred.
      const latestCrew = await listAllCrewThreads(args.threadId).catch(() => crew);
      const crewById = new Map<string, ThreadRow>();
      for (const child of crew) crewById.set(child.id, child);
      for (const child of latestCrew) crewById.set(child.id, child);

      let reparentedCrewCount = 0;
      const failedCrewIds: string[] = [];
      for (const child of crewById.values()) {
        try {
          await bb.sdk.threads.update({
            threadId: child.id,
            parentThreadId: spawned.id,
          });
          reparentedCrewCount += 1;
        } catch (err) {
          failedCrewIds.push(child.id);
          bb.log.warn(
            `Could not reparent crew thread ${child.id} during rollover: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      // Never retire or archive the old Pilot if any crew failed to transfer, because BB releases
      // unarchived children when a parent thread is archived.
      if (failedCrewIds.length > 0) {
        bb.realtime.publish("pilots:changed", {
          reason: "rollover-partial",
          oldThreadId: args.threadId,
          threadId: spawned.id,
        });
        throw new PluginCliError(
          `Fresh session ${spawned.id} was created, but ${failedCrewIds.length} crew thread(s) could not be moved (${failedCrewIds.join(", ")}). The previous session was kept intact so no crew were stranded.`,
          { code: "rollover_partial" },
        );
      }

      // Carry over automations targeting the old Pilot and any explicit notification level.
      await migrateRolloverIntegrations(args.threadId, spawned.id);

      // Clear role metadata FIRST so stale metadata can never resurrect the retired Pilot on resume.
      await bb.sdk.threads.updatePluginMetadata({
        threadId: args.threadId,
        remove: ["role"],
      });
      await deletePilotRecord(args.threadId);
      await bb.sdk.threads.update({ threadId: args.threadId, sectionId: null }).catch((err) => {
        bb.log.warn(
          `Could not clear section on retired Pilot ${args.threadId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
      await bb.sdk.threads.archive({ threadId: args.threadId }).catch((err) => {
        bb.log.warn(
          `Could not archive retired Pilot ${args.threadId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });

      bb.realtime.publish("pilots:changed", {
        reason: "rollover",
        oldThreadId: args.threadId,
        threadId: spawned.id,
      });
      return {
        oldThreadId: args.threadId,
        newThreadId: spawned.id,
        reparentedCrewCount,
      };
    } finally {
      rolloversInFlight.delete(args.threadId);
    }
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

    const pilotThreads = activeThreads.filter((t) => pilotIndex.has(t.id));
    const relevantThreads = [
      ...pilotThreads,
      ...pilotThreads.flatMap((t) => crewByPilot.get(t.id) ?? []),
    ];
    const attentionLabels = await resolveAttentionLabels(relevantThreads);

    const pilots = pilotThreads.flatMap((t) => {
      const rec = pilotIndex.get(t.id);
      return rec ? [toPilotSummary(t, rec, crewByPilot.get(t.id) ?? [], attentionLabels)] : [];
    });
    const drafts = [...draftIndex.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((rec) => toDraftPilotSummary(rec));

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
      drafts,
      projects: projectSummaries,
      providers: providerSummaries,
      looseThreads,
      settledThreadIds: [...settledThreads.keys()],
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
        const [thread, crew, docsVault, contextUsage, pilotInteractions] = await Promise.all([
          bb.sdk.threads.get({ threadId }),
          listAllCrewThreads(threadId),
          resolveDocsVaultStatus(),
          readThreadContextUsage(threadId),
          bb.sdk.threads.interactions.list({ threadId }).catch(() => []),
          refreshProjects(),
        ]);
        const activePilotInteraction = pilotInteractions.find((i) => i.status === "pending");
        const pilotThreadWithPending = {
          ...thread,
          hasPendingInteraction: Boolean(activePilotInteraction),
        };
        const attentionLabels = await resolveAttentionLabels(crew);
        if (activePilotInteraction) {
          attentionLabels.set(thread.id, summarizePendingInteraction(activePilotInteraction));
        } else if (thread.status === "error") {
          attentionLabels.set(thread.id, "Run failed");
        }
        return {
          kind: "pilot" as const,
          docsRoot: currentSettings.driveRoot,
          docsVault,
          contextUsage,
          pilot: toPilotSummary(pilotThreadWithPending, rec, crew, attentionLabels),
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
      const pilotContent = readDocsFile(currentSettings.driveRoot, rec.docs, "PILOT.md");
      const crewContent = readDocsFile(currentSettings.driveRoot, rec.docs, "CREW.md");
      const notesContent = readDocsFile(currentSettings.driveRoot, rec.docs, "NOTES.md");
      return {
        docs: rec.docs,
        docsDir: paths.docsDir,
        docsVault,
        files: {
          "PILOT.md": pilotContent,
          "CREW.md": crewContent,
          "NOTES.md": notesContent,
        },
        fileHashes: {
          "PILOT.md": hashDocContent(pilotContent),
          "CREW.md": hashDocContent(crewContent),
          "NOTES.md": hashDocContent(notesContent),
        },
        reports: artifacts.reports,
        skills: artifacts.skills,
        skillEntries: artifacts.skillEntries,
      };
    },
    async saveDocsFile({ threadId, file, content, expectedHash }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) {
        throw new Error(`Pilot not found for thread ${threadId}`);
      }
      const { savedPath, hash } = writeDocsFile(currentSettings.driveRoot, rec.docs, file, content, {
        expectedHash,
      });
      return { file, savedPath, hash };
    },
    async connectDocsVault() {
      return connectDocsVaultCore();
    },
    async createDraftPilot(input) {
      return createDraftPilotCore(input);
    },
    async startDraftPilot(input) {
      return startDraftPilotCore(input);
    },
    async deleteDraftPilot({ draftId }) {
      if (draftsInFlight.has(draftId)) {
        throw new PluginCliError("This draft Pilot is currently starting.", {
          code: "draft_busy",
        });
      }
      draftsInFlight.add(draftId);
      try {
        const deleted = await deleteDraftRecord(draftId);
        if (deleted) {
          bb.realtime.publish("pilots:changed", { reason: "draft-deleted", draftId });
        }
        return { deleted };
      } finally {
        draftsInFlight.delete(draftId);
      }
    },
    async rolloverPilot(input) {
      return rolloverPilotCore(input);
    },
    async settleCrew({ threadId, force }) {
      return settleCrewCore(threadId, Boolean(force));
    },
    async settleFinishedCrew({ pilotThreadId, keepRecent }) {
      return settleFinishedCrewCore(pilotThreadId, keepRecent ?? 0);
    },
    async unsettleCrew({ threadId }) {
      return unsettleCrewCore(threadId);
    },
    async listSettledCrew({ pilotThreadId, limit }) {
      return listSettledCrewCore(pilotThreadId, limit ?? 50);
    },
    async getSkillFile({ threadId, name }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) throw new Error(`Pilot not found for thread ${threadId}`);
      return readSkillFile(currentSettings.driveRoot, rec.docs, name);
    },
    async createSkillFile({ threadId, name, content }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) throw new Error(`Pilot not found for thread ${threadId}`);
      return createSkillFile(currentSettings.driveRoot, rec.docs, name, content);
    },
    async saveSkillFile({ threadId, name, content, expectedHash }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) throw new Error(`Pilot not found for thread ${threadId}`);
      return writeSkillFile(currentSettings.driveRoot, rec.docs, name, content, { expectedHash });
    },
    async deleteSkillFile({ threadId, name }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) throw new Error(`Pilot not found for thread ${threadId}`);
      return { deleted: deleteSkillFile(currentSettings.driveRoot, rec.docs, name) };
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
              description: "Description — what this Pilot owns and keeps moving",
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
            if (payload.description) lines.push(`Description: ${payload.description}`);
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
              description: "Description — what this Pilot owns",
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

        update: cliCommand({
          summary: "Update a Pilot's name, one-line description, or icon (defaults to current thread)",
          options: {
            thread: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread)",
            },
            name: {
              type: "string",
              description: "New Pilot display name",
            },
            description: {
              type: "string",
              description: "Updated one-line description of what this Pilot owns",
            },
            icon: {
              type: "string",
              description: "Emoji or icon:<name>",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            const threadId = options.thread?.trim() || ctx.threadId?.trim();
            if (!threadId) {
              throw new PluginCliError("No Pilot thread specified.", {
                code: "thread_required",
                hint: "Pass --thread <pilot-thread-id> or run from inside a Pilot thread.",
              });
            }
            const icon = parseCliIcon(options.icon);
            const payload = await updatePilotCore({
              threadId,
              ...(options.name !== undefined ? { name: options.name } : {}),
              ...(options.description !== undefined ? { description: options.description } : {}),
              ...(icon !== undefined ? { icon } : {}),
              syncTitle: options.name !== undefined,
            });
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(withCliIcon(payload), null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Updated Pilot "${payload.name}" (${payload.threadId})${payload.description ? ` — ${payload.description}` : ""}.\n`,
            };
          },
        }),

        rollover: cliCommand({
          summary: "Roll a Pilot into a fresh session with updated Docs and reparented crew",
          options: {
            thread: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread)",
            },
            note: {
              type: "string",
              description: "Optional handoff note carried into the fresh session",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            const threadId = options.thread?.trim() || ctx.threadId?.trim();
            if (!threadId) {
              throw new PluginCliError("No Pilot thread specified.", {
                code: "thread_required",
                hint: "Pass --thread <pilot-thread-id> or run from inside a Pilot thread.",
              });
            }
            if (ctx.threadId && ctx.threadId === threadId) {
              throw new PluginCliError(
                "Cannot roll over a Pilot from inside its own active turn.",
                {
                  code: "self_rollover_forbidden",
                  hint: "Ask the user to click Fresh session in the Pilot header, or run `bb pilot rollover --thread <id>` from outside this thread.",
                },
              );
            }
            const payload = await rolloverPilotCore({
              threadId,
              handoffNote: options.note,
            });
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Rolled Pilot ${payload.oldThreadId} → ${payload.newThreadId} (reparented ${payload.reparentedCrewCount} crew thread(s)).\n`,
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

        settle: cliCommand({
          summary: "Settle finished threads out of active lists (keeps them unarchived and alive; auto-wakes on activity)",
          options: {
            thread: {
              type: "string",
              description: "Specific crew thread ID to settle",
            },
            "all-finished": {
              type: "boolean",
              description: "Settle all finished idle crew threads for a Pilot",
            },
            pilot: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread when using --all-finished)",
            },
            "keep-recent": {
              type: "string",
              description: "Number of most recently updated idle crew threads to keep active (default 0)",
            },
            force: {
              type: "boolean",
              description: "Settle a single crew thread even if running or needing attention",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            if (options["all-finished"]) {
              const pilotId = options.pilot?.trim() || ctx.threadId?.trim();
              if (!pilotId) {
                throw new PluginCliError("Pass --pilot <pilot-thread-id> or run inside a Pilot thread.", {
                  code: "missing_pilot",
                });
              }
              const parsedKeep = options["keep-recent"]
                ? Number.parseInt(options["keep-recent"], 10)
                : 0;
              if (!Number.isFinite(parsedKeep) || parsedKeep < 0) {
                throw new PluginCliError("--keep-recent must be a non-negative integer.", {
                  code: "invalid_keep_recent",
                });
              }
              const payload = await settleFinishedCrewCore(pilotId, parsedKeep);
              if (options.json) {
                return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
              }
              return {
                exitCode: 0,
                stdout: `Settled ${payload.settledIds.length} finished crew thread(s) (kept ${payload.keptRecentCount} recent, skipped ${payload.skippedCount} active/attention).\n`,
              };
            }

            const threadId = options.thread?.trim();
            if (!threadId) {
              throw new PluginCliError("Pass --thread <crew-thread-id> or --all-finished.", {
                code: "missing_thread",
              });
            }
            const payload = await settleCrewCore(threadId, Boolean(options.force));
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Settled crew thread ${payload.threadId}.\n`,
            };
          },
        }),

        unsettle: cliCommand({
          summary: "Restore a settled crew thread back to active",
          options: {
            thread: {
              type: "string",
              required: true,
              description: "Settled crew thread ID to restore",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }) {
            const payload = await unsettleCrewCore(options.thread.trim());
            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            return {
              exitCode: 0,
              stdout: `Restored crew thread ${payload.threadId} to active.\n`,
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

  // Prime Docs vault cache so synchronous agent configuration knows whether Pilot Docs is mounted.
  void resolveDocsVaultStatus(true).catch(() => {});
}
