import { existsSync } from "node:fs";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  DRIVE_EDITABLE_FILES,
  buildCrewInstructions,
  buildPilotInstructions,
  ensureDriveScaffold,
  expandHome,
  isValidDriveName,
  listDriveArtifacts,
  readDriveFile,
  resolveDrivePaths,
  sanitizeDriveName,
  writeDriveFile,
} from "./src/drive.js";

const PILOT_INDEX_KV_KEY = "pilot-threads-v1";

interface PilotRecord {
  drive: string;
  projectId: string;
  name: string;
  icon: string;
  description: string;
  createdAt: number;
}

type PilotIndex = Record<string, PilotRecord>;

const crewThreadSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  status: z.string(),
  providerId: z.string(),
  model: z.string().nullable(),
  updatedAt: z.number(),
});

const pilotSummarySchema = z.object({
  threadId: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
  title: z.string().nullable(),
  status: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  providerId: z.string(),
  model: z.string().nullable(),
  sectionId: z.string().nullable(),
  pinned: z.boolean(),
  drive: z.string(),
  driveDir: z.string(),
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
  providerId: z.string(),
  parentThreadId: z.string().nullable(),
  updatedAt: z.number(),
});

const editableFileSchema = z.enum(DRIVE_EDITABLE_FILES);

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
  settings: z.object({
    driveRoot: z.string(),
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
export type PilotStatePayload = z.infer<typeof getStateOutputSchema>;

export const rpcContract = defineRpcContract({
  getState: {
    input: z.null(),
    output: getStateOutputSchema,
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
        projectId: z.string().min(1),
        name: z.string().max(80).optional(),
        icon: z.string().max(16).optional(),
        description: z.string().max(600).optional(),
        drive: z.string().max(64).optional(),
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
      sectionId: z.string().nullable(),
      sectionName: z.string().nullable(),
      drive: z.string(),
      driveDir: z.string(),
      createdFiles: z.array(z.string()),
    }),
  },
  updatePilot: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).max(80).optional(),
        icon: z.string().max(16).optional(),
        description: z.string().max(600).optional(),
        syncTitle: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      threadId: z.string(),
      name: z.string(),
      icon: z.string(),
      description: z.string(),
      title: z.string(),
    }),
  },
  promoteThread: {
    input: z
      .object({
        threadId: z.string().min(1),
        name: z.string().max(80).optional(),
        icon: z.string().max(16).optional(),
        description: z.string().max(600).optional(),
        drive: z.string().max(64).optional(),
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
      sectionId: z.string().nullable(),
      sectionName: z.string().nullable(),
      drive: z.string(),
      driveDir: z.string(),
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
  getDriveFiles: {
    input: z
      .object({
        threadId: z.string().min(1),
      })
      .strict(),
    output: z.object({
      drive: z.string(),
      driveDir: z.string(),
      files: z.object({
        "PILOT.md": z.string(),
        "CREW.md": z.string(),
        "NOTES.md": z.string(),
      }),
      reports: z.array(z.string()),
      skills: z.array(z.string()),
    }),
  },
  saveDriveFile: {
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
});

function composeThreadTitle(name: string, icon: string): string {
  const cleanName = name.trim() || "Pilot";
  const cleanIcon = icon.trim();
  return cleanIcon ? `${cleanIcon} ${cleanName}` : cleanName;
}

export default async function plugin(bb: BbPluginApi) {
  const settingsDef = bb.settings.define({
    driveRoot: {
      type: "string",
      label: "Pilot Drive directory",
      description:
        "Directory outside git storing _global/ and per-Pilot folders (also mountable as a bb Docs vault).",
      default: "~/Pilots",
    },
    docsVaultName: {
      type: "string",
      label: "Docs vault ID",
      description: "Optional bb Docs vault ID pointing at the Pilot Drive directory.",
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
  settingsDef.onChange((next) => {
    currentSettings = next;
    bb.realtime.publish("pilots:changed", { reason: "settings" });
  });

  const pilotIndex = new Map<string, PilotRecord>();

  async function persistPilotIndex(): Promise<void> {
    const snapshot: PilotIndex = Object.fromEntries(pilotIndex.entries());
    await bb.storage.kv.set(PILOT_INDEX_KV_KEY, snapshot);
  }

  async function loadPilotIndex(): Promise<void> {
    const saved = await bb.storage.kv.get<Record<string, Partial<PilotRecord>>>(PILOT_INDEX_KV_KEY);
    if (!saved || typeof saved !== "object") return;
    for (const [threadId, rec] of Object.entries(saved)) {
      if (rec && isValidDriveName(rec.drive) && typeof rec.projectId === "string") {
        pilotIndex.set(threadId, {
          drive: rec.drive,
          projectId: rec.projectId,
          name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Pilot",
          icon: typeof rec.icon === "string" ? rec.icon.trim() : "",
          description: typeof rec.description === "string" ? rec.description.trim() : "",
          createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
        });
      }
    }
  }

  async function savePilotRecord(threadId: string, record: PilotRecord): Promise<void> {
    pilotIndex.set(threadId, record);
    await persistPilotIndex();
  }

  async function deletePilotRecord(threadId: string): Promise<boolean> {
    const existed = pilotIndex.delete(threadId);
    if (existed) {
      await persistPilotIndex();
    }
    return existed;
  }

  await loadPilotIndex();
  bb.log.info(`Pilot plugin loaded (${pilotIndex.size} tracked Pilot thread(s))`);

  // Keep Pilot index & UI live on thread lifecycle events
  const notifyIfRelevant = (thread: { id: string; parentThreadId?: string | null }, reason: string) => {
    if (pilotIndex.has(thread.id) || (thread.parentThreadId && pilotIndex.has(thread.parentThreadId))) {
      bb.realtime.publish("pilots:changed", { reason, threadId: thread.id });
    }
  };

  bb.events.on("thread.active", ({ thread }) => notifyIfRelevant(thread, "active"));
  bb.events.on("thread.idle", ({ thread }) => notifyIfRelevant(thread, "idle"));
  bb.events.on("thread.failed", ({ thread }) => notifyIfRelevant(thread, "failed"));
  bb.events.on("thread.archived", ({ thread }) => notifyIfRelevant(thread, "archived"));
  bb.events.on("thread.unarchived", ({ thread }) => notifyIfRelevant(thread, "unarchived"));
  bb.events.on("thread.created", ({ thread }) => notifyIfRelevant(thread, "created"));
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
    const metaDrive = isValidDriveName(meta.drive) ? meta.drive : null;

    if (role === "pilot" && metaDrive) {
      const existing = pilotIndex.get(context.thread.id);
      const pilotName =
        existing?.name ??
        (typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : "Pilot");
      const pilotDescription =
        existing?.description ??
        (typeof meta.description === "string" ? meta.description.trim() : "");
      if (!existing) {
        pilotIndex.set(context.thread.id, {
          drive: metaDrive,
          projectId: context.project.id,
          name: pilotName,
          icon: typeof meta.icon === "string" ? meta.icon.trim() : "",
          description: pilotDescription,
          createdAt: Date.now(),
        });
      }
      const instructions = buildPilotInstructions({
        driveRoot: currentSettings.driveRoot,
        driveName: metaDrive,
        pilotName,
        pilotDescription,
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
    const crewDrive = role === "crew" && metaDrive ? metaDrive : parentRecord?.drive ?? null;

    if (crewDrive) {
      const instructions = buildCrewInstructions({
        driveRoot: currentSettings.driveRoot,
        driveName: crewDrive,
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

  async function resolveProject(
    projectSelector: string | undefined,
    fallbackProjectId: string | undefined,
  ): Promise<{ id: string; name: string; defaultHostId: string | null }> {
    const target = projectSelector?.trim() || fallbackProjectId?.trim();
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    if (!target) {
      throw new PluginCliError("No project specified.", {
        code: "project_required",
        hint: "Pass --project <project-id-or-name> (run `bb project list` to see available projects).",
      });
    }
    const pickHost = (sources: ReadonlyArray<{ hostId: string; isDefault: boolean }>) =>
      sources.find((s) => s.isDefault)?.hostId ?? sources[0]?.hostId ?? null;
    const byId = projects.find((p) => p.id === target);
    if (byId) return { id: byId.id, name: byId.name, defaultHostId: pickHost(byId.sources) };
    const lower = target.toLowerCase();
    const byName = projects.filter((p) => p.name.toLowerCase() === lower);
    if (byName.length === 1) {
      return {
        id: byName[0]!.id,
        name: byName[0]!.name,
        defaultHostId: pickHost(byName[0]!.sources),
      };
    }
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

  function deriveDriveSlug(projectName: string, pilotName: string, override?: string): string {
    if (override?.trim()) return sanitizeDriveName(override);
    const cleanPilot = pilotName.trim();
    if (!cleanPilot || cleanPilot.toLowerCase() === "pilot") {
      return sanitizeDriveName(projectName);
    }
    if (cleanPilot.toLowerCase().includes(projectName.toLowerCase())) {
      return sanitizeDriveName(cleanPilot);
    }
    return sanitizeDriveName(`${projectName}-${cleanPilot}`);
  }

  async function createPilotCore(args: {
    projectSelector?: string;
    fallbackProjectId?: string;
    name?: string;
    icon?: string;
    description?: string;
    drive?: string;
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
    const project = await resolveProject(args.projectSelector, args.fallbackProjectId);
    const name = args.name?.trim() || "Pilot";
    const icon = args.icon?.trim() || "";
    const description = args.description?.trim() || "";
    const driveName = deriveDriveSlug(project.name, name, args.drive);

    const { paths, created } = ensureDriveScaffold(currentSettings.driveRoot, driveName, {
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
    const title = composeThreadTitle(name, icon);
    const section = await ensurePilotSection(args.sectionName, args.noSection);
    const pinned = args.noPin ? false : args.pin ? true : currentSettings.autoPin;

    const defaultPromptLines = [
      `You are now active as ${title} for project ${project.name}.`,
      description ? `Role & scope: ${description}` : "",
      `Confirm you can see your external Pilot Drive at ${paths.driveDir}, review NOTES.md, and wait for instructions.`,
    ].filter(Boolean);
    const prompt = args.prompt?.trim() || defaultPromptLines.join("\n");

    const environment = args.composerEnvironment
      ? (args.composerEnvironment as Parameters<typeof bb.sdk.threads.spawn>[0]["environment"])
      : !envProvider || envProvider === "project-default" || !project.defaultHostId
        ? ({ type: "project-default" } as const)
        : ({
            type: "provider",
            environmentProviderId: envProvider,
            inputs: {},
            machine: { type: "existing", hostId: project.defaultHostId },
          } as const);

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
        drive: driveName,
        name,
        icon,
        description,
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
        : await bb.sdk.threads.spawn({
            ...spawnBase,
            prompt,
          });

    await savePilotRecord(spawned.id, {
      drive: driveName,
      projectId: project.id,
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
      providerId: providerId ?? null,
      model: model ?? null,
      sectionId: section?.id ?? null,
      sectionName: section?.name ?? null,
      pinned,
      drive: driveName,
      driveDir: paths.driveDir,
      createdFiles: created,
    };
  }

  async function promoteThreadCore(args: {
    threadId: string;
    name?: string;
    icon?: string;
    description?: string;
    drive?: string;
    sectionName?: string;
    noSection?: boolean;
    pin?: boolean;
    noPin?: boolean;
  }) {
    const thread = await bb.sdk.threads.get({ threadId: args.threadId });
    const project = await resolveProject(thread.projectId, undefined);
    const existing = pilotIndex.get(args.threadId);
    const name = args.name?.trim() || existing?.name || thread.title?.trim() || "Pilot";
    const icon = args.icon !== undefined ? args.icon.trim() : existing?.icon ?? "";
    const description =
      args.description !== undefined ? args.description.trim() : existing?.description ?? "";
    const driveName = args.drive?.trim()
      ? sanitizeDriveName(args.drive)
      : existing?.drive ?? deriveDriveSlug(project.name, name);

    const { paths, created } = ensureDriveScaffold(currentSettings.driveRoot, driveName, {
      projectName: project.name,
      pilotName: name,
      description,
    });
    const section = await ensurePilotSection(args.sectionName, args.noSection);

    await bb.sdk.threads.updatePluginMetadata({
      threadId: args.threadId,
      set: { role: "pilot", drive: driveName, name, icon, description },
    });

    const updatePayload: {
      threadId: string;
      sectionId?: string;
      title?: string;
    } = { threadId: args.threadId };
    if (section) updatePayload.sectionId = section.id;
    if (args.name !== undefined || args.icon !== undefined) {
      updatePayload.title = composeThreadTitle(name, icon);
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
      drive: driveName,
      projectId: project.id,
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
      sectionId: section?.id ?? null,
      sectionName: section?.name ?? null,
      drive: driveName,
      driveDir: paths.driveDir,
      createdFiles: created,
    };
  }

  async function updatePilotCore(args: {
    threadId: string;
    name?: string;
    icon?: string;
    description?: string;
    syncTitle?: boolean;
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
    const title = composeThreadTitle(name, icon);

    await bb.sdk.threads.updatePluginMetadata({
      threadId: args.threadId,
      set: { role: "pilot", drive: existing.drive, name, icon, description },
    });

    if (args.syncTitle !== false) {
      await bb.sdk.threads.update({ threadId: args.threadId, title });
    }

    await savePilotRecord(args.threadId, {
      ...existing,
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
    };
  }

  async function demotePilotCore(threadId: string, keepSection = false) {
    const existed = await deletePilotRecord(threadId);
    try {
      await bb.sdk.threads.updatePluginMetadata({
        threadId,
        remove: ["role", "drive", "name", "icon", "description"],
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
    if (thread.projectId !== pilot.projectId) {
      throw new PluginCliError("Crew thread must belong to the same project as the Pilot.", {
        code: "project_mismatch",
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

  async function releaseThreadCore(threadId: string) {
    await bb.sdk.threads.update({
      threadId,
      parentThreadId: null,
    });
    bb.realtime.publish("pilots:changed", { reason: "released", threadId });
    return { threadId };
  }

  async function getFullState() {
    const [projects, providers, allThreads, section] = await Promise.all([
      bb.sdk.projects.list({}),
      bb.sdk.providers.list({}),
      bb.sdk.threads.list({ limit: 200 }),
      findPilotSection(),
    ]);

    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const activeThreads = allThreads.filter((t) => !t.archivedAt);

    // Group active child threads by parentThreadId
    const childrenByParent = new Map<string, typeof activeThreads>();
    for (const t of activeThreads) {
      if (t.parentThreadId) {
        const list = childrenByParent.get(t.parentThreadId) ?? [];
        list.push(t);
        childrenByParent.set(t.parentThreadId, list);
      }
    }

    const pilotIds = [...pilotIndex.keys()];
    const pilotThreads =
      pilotIds.length > 0
        ? (await bb.sdk.threads.list({ threadIds: pilotIds.slice(0, 200), limit: 200 })).filter(
            (t) => !t.archivedAt,
          )
        : [];

    const pilots = pilotThreads
      .map((t) => {
        const rec = pilotIndex.get(t.id)!;
        const proj = projectMap.get(t.projectId);
        const crew = (childrenByParent.get(t.id) ?? [])
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((c) => ({
            id: c.id,
            title: c.title,
            status: c.status,
            providerId: c.providerId,
            model: null as string | null,
            updatedAt: c.updatedAt,
          }));
        return {
          threadId: t.id,
          name: rec.name,
          icon: rec.icon,
          description: rec.description,
          title: t.title,
          status: t.status,
          projectId: t.projectId,
          projectName: proj?.name ?? t.projectId,
          providerId: t.providerId,
          model: null as string | null,
          sectionId: t.sectionId ?? null,
          pinned: Boolean(t.pinnedAt),
          drive: rec.drive,
          driveDir: resolveDrivePaths(currentSettings.driveRoot, rec.drive).driveDir,
          createdAt: rec.createdAt,
          updatedAt: t.updatedAt,
          crew,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const looseThreads = activeThreads
      .filter((t) => !pilotIndex.has(t.id) && !t.parentThreadId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 80)
      .map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        projectId: t.projectId,
        providerId: t.providerId,
        parentThreadId: t.parentThreadId ?? null,
        updatedAt: t.updatedAt,
      }));

    const projectSummaries = projects.map((p) => {
      const def = p.sources.find((s) => s.isDefault) ?? p.sources[0];
      return {
        id: p.id,
        name: p.name,
        defaultHostId: def?.hostId ?? null,
        path: def && "path" in def && typeof def.path === "string" ? def.path : null,
      };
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
      settings: {
        driveRoot: currentSettings.driveRoot,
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
        projectSelector: input.projectId,
        name: input.name,
        icon: input.icon,
        description: input.description,
        drive: input.drive,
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
        sectionId: res.sectionId,
        sectionName: res.sectionName,
        drive: res.drive,
        driveDir: res.driveDir,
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
    async releaseThread({ threadId }) {
      return releaseThreadCore(threadId);
    },
    async getDriveFiles({ threadId }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) {
        throw new Error(`Pilot not found for thread ${threadId}`);
      }
      const paths = resolveDrivePaths(currentSettings.driveRoot, rec.drive);
      const artifacts = listDriveArtifacts(currentSettings.driveRoot, rec.drive);
      return {
        drive: rec.drive,
        driveDir: paths.driveDir,
        files: {
          "PILOT.md": readDriveFile(currentSettings.driveRoot, rec.drive, "PILOT.md"),
          "CREW.md": readDriveFile(currentSettings.driveRoot, rec.drive, "CREW.md"),
          "NOTES.md": readDriveFile(currentSettings.driveRoot, rec.drive, "NOTES.md"),
        },
        reports: artifacts.reports,
        skills: artifacts.skills,
      };
    },
    async saveDriveFile({ threadId, file, content }) {
      const rec = pilotIndex.get(threadId);
      if (!rec) {
        throw new Error(`Pilot not found for thread ${threadId}`);
      }
      const savedPath = writeDriveFile(currentSettings.driveRoot, rec.drive, file, content);
      return { file, savedPath };
    },
  });

  bb.cli.register(
    defineCli({
      name: "pilot",
      summary: "Manage long-lived Pilot threads and their external Drives",
      commands: {
        start: cliCommand({
          summary: "Start a Pilot thread with an external Drive folder in the Pilots section",
          options: {
            project: {
              type: "string",
              description: "Project ID or exact project name (defaults to current thread project)",
            },
            name: {
              type: "string",
              description: "Pilot name (defaults to 'Pilot')",
            },
            icon: {
              type: "string",
              description: "Optional emoji or icon prefix for this Pilot",
            },
            description: {
              type: "string",
              description: "Short description of what this Pilot owns and manages",
            },
            drive: {
              type: "string",
              description: "External Drive folder name under driveRoot (auto-derived if omitted)",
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
              projectSelector: options.project,
              fallbackProjectId: ctx.projectId,
              name: options.name,
              icon: options.icon,
              description: options.description,
              drive: options.drive,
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
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }

            const lines = [
              `Started Pilot thread: ${payload.threadId} (${payload.title})`,
              `Project: ${payload.projectName} (${payload.projectId})`,
              `Provider: ${payload.providerId ?? "(project default)"}${payload.model ? ` · ${payload.model}` : ""}`,
              `Section: ${payload.sectionName ? `${payload.sectionName} (${payload.sectionId})` : "(none)"}`,
              `Drive: ${payload.driveDir}`,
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
          summary: "Promote an existing thread into a Pilot with an external Drive",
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
              description: "Optional emoji or icon prefix",
            },
            description: {
              type: "string",
              description: "Short description of what this Pilot owns",
            },
            drive: {
              type: "string",
              description: "External Drive folder name (defaults to project slug)",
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
              icon: options.icon,
              description: options.description,
              drive: options.drive,
              sectionName: options.section,
              noSection: options["no-section"],
              pin: options.pin,
              noPin: options["no-pin"],
            });

            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
            }
            const sectionSuffix = payload.sectionName ? `, section: ${payload.sectionName}` : "";
            return {
              exitCode: 0,
              stdout: `Promoted ${threadId} to Pilot "${payload.name}" (drive: ${payload.driveDir}${sectionSuffix})\nNote: updated instructions take effect on the next session start/resume.\n`,
            };
          },
        }),

        demote: cliCommand({
          summary: "Turn a Pilot back into an ordinary thread (preserves history and Drive files)",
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
              stdout: `Demoted ${threadId} back to an ordinary thread (chat history and Drive files preserved).\n`,
            };
          },
        }),

        adopt: cliCommand({
          summary: "Add an existing same-project thread into a Pilot's crew",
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
          summary: "List active Pilot threads and their external Drives",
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
              ? await resolveProject(options.project, undefined)
              : null;
            const state = await getFullState();
            const rows = state.pilots.filter(
              (p) => !filterProject || p.projectId === filterProject.id,
            );

            if (options.json) {
              return { exitCode: 0, stdout: `${JSON.stringify({ pilots: rows }, null, 2)}\n` };
            }
            if (rows.length === 0) {
              return { exitCode: 0, stdout: "No active Pilot threads.\n" };
            }
            const lines = rows.map((r) => {
              const label = r.icon ? `${r.icon} ${r.name}` : r.name;
              const desc = r.description ? ` — ${r.description}` : "";
              return `${r.threadId}  [${r.status}]  ${label} (${r.projectName})  crew=${r.crew.length}  drive=${r.drive} (${r.providerId})${desc}`;
            });
            return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
          },
        }),

        drive: cliCommand({
          summary: "Show a Pilot's external Drive path and files",
          options: {
            thread: {
              type: "string",
              description: "Pilot thread ID (defaults to current thread)",
            },
            drive: {
              type: "string",
              description: "Explicit Drive folder name",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run({ options }, ctx) {
            let driveName: string | null = null;
            if (options.drive) {
              driveName = sanitizeDriveName(options.drive);
            } else {
              const tid = options.thread?.trim() || ctx.threadId?.trim();
              if (tid) {
                const rec = pilotIndex.get(tid);
                if (rec) {
                  driveName = rec.drive;
                } else {
                  const meta = await bb.sdk.threads.getPluginMetadata({ threadId: tid });
                  const rawMeta = meta.metadata;
                  if (
                    rawMeta &&
                    typeof rawMeta === "object" &&
                    "drive" in rawMeta &&
                    isValidDriveName(rawMeta.drive)
                  ) {
                    driveName = rawMeta.drive;
                  }
                }
              }
            }

            if (!driveName) {
              const root = expandHome(currentSettings.driveRoot);
              const payload = {
                driveRoot: root,
                docsVaultName: currentSettings.docsVaultName.trim() || null,
              };
              if (options.json) {
                return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n` };
              }
              return {
                exitCode: 0,
                stdout: `Pilot Drive root: ${root}\nPass --thread <pilot-id> or --drive <name> to inspect a specific Pilot.\n`,
              };
            }

            const paths = resolveDrivePaths(currentSettings.driveRoot, driveName);
            const artifacts = listDriveArtifacts(currentSettings.driveRoot, driveName);
            const payload = {
              drive: driveName,
              driveDir: paths.driveDir,
              docsVaultName: currentSettings.docsVaultName.trim() || null,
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
              `Drive: ${driveName}`,
              `Path: ${paths.driveDir}`,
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
