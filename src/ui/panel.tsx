import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useAppPanel as useAppPanel,
  experimental_usePanelTabs as usePanelTabs,
  useBbNavigate,
  useRpc,
  type NewThreadRequest,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type {
  DocsVaultStatus,
  DraftPilotSummary,
  LooseThreadSummary,
  PilotStatePayload,
  PilotSummary,
  ProjectSummary,
  rpcContract,
} from "../../server.js";
import { PilotIdentityRow } from "./icon-picker.js";
import {
  CrewContextMenu,
  DANGER_BUTTON,
  Field,
  GHOST_BUTTON,
  INPUT,
  Icon,
  OwnedProjectsPicker,
  PRIMARY_BUTTON,
  PilotIcon,
  ProjectPill,
  SECONDARY_BUTTON,
  StatusDot,
  TEXTAREA,
  buildBbDocsHref,
  errorMessage,
  formatDocsPath,
  formatRelativeTime,
  getCrewSideTabState,
  openCrewSideTab,
  openPilotModal,
  parsePilotPath,
  sortPilots,
  statusLabel,
  toggleCrewSideTab,
  usePilotState,
  type CrewMenuState,
  type OwnedProjectsValue,
  type PilotTab,
} from "./shared.js";

type DocsFileName = "PILOT.md" | "CREW.md" | "NOTES.md";
type CrewAction = "task" | "adopt" | null;

const DOCS_FILES: ReadonlyArray<{ name: DocsFileName; hint: string }> = [
  { name: "PILOT.md", hint: "Pilot-only rules and guardrails. Crew threads never read this file." },
  { name: "CREW.md", hint: "Standing rules read by every crew thread this Pilot runs." },
  { name: "NOTES.md", hint: "The Pilot's own living plan, active work, and open decisions." },
];

const TABS: ReadonlyArray<{ id: PilotTab; label: string }> = [
  { id: "crew", label: "Crew" },
  { id: "docs", label: "Instructions & Docs" },
  { id: "settings", label: "Settings" },
];

function openPilotPage(
  navigate: ReturnType<typeof useBbNavigate>,
  pilotId: string,
  tab: PilotTab = "crew",
) {
  navigate.toPluginPanel("pilots", { subPath: tab === "crew" ? pilotId : `${pilotId}/${tab}` });
}

export function PilotsPanel({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const { state, error, refresh } = usePilotState();
  const { pilotId, draftId, tab } = parsePilotPath(subPath);
  // A just-created or just-promoted Pilot can be routed to before this page's state has it.
  const [checkedKey, setCheckedKey] = useState<string | null>(null);

  const pilot = pilotId ? state?.pilots.find((p) => p.threadId === pilotId) : undefined;
  const draft = draftId ? state?.drafts.find((d) => d.draftId === draftId) : undefined;
  const firstPilotId = useMemo(
    () => (state ? (sortPilots(state.pilots)[0]?.threadId ?? null) : null),
    [state],
  );
  const firstDraftId = state?.drafts[0]?.draftId ?? null;
  const loaded = state !== null;
  const isNewLink = pilotId === "new";
  const targetKey = draftId ? `draft:${draftId}` : pilotId;
  const missing = loaded && !pilot && !draft && targetKey !== null && !isNewLink;

  useEffect(() => {
    if (!isNewLink) return;
    openPilotModal("create");
    navigate.toPluginPanel("pilots", { replace: true });
  }, [isNewLink, navigate]);

  useEffect(() => {
    if (pilotId === null && draftId === null) {
      if (firstDraftId) {
        navigate.toPluginPanel("pilots", {
          subPath: `draft/${encodeURIComponent(firstDraftId)}`,
          replace: true,
        });
      } else if (firstPilotId) {
        navigate.toPluginPanel("pilots", { subPath: firstPilotId, replace: true });
      }
    }
  }, [pilotId, draftId, firstDraftId, firstPilotId, navigate]);

  useEffect(() => {
    if (!missing || checkedKey === targetKey) return;
    let cancelled = false;
    void refresh().then(() => {
      if (!cancelled) setCheckedKey(targetKey);
    });
    return () => {
      cancelled = true;
    };
  }, [missing, checkedKey, targetKey, refresh]);

  if (!state && error) {
    return (
      <CenteredMessage title="Could not load Pilots" detail={error}>
        <button type="button" onClick={() => void refresh()} className={SECONDARY_BUTTON}>
          Try again
        </button>
      </CenteredMessage>
    );
  }
  if (draft && state) {
    return (
      <DraftPilotRoom
        key={draft.draftId}
        draft={draft}
        docsRoot={state.settings.docsRoot}
        docsVault={state.docsVault}
        onChanged={refresh}
      />
    );
  }
  if (pilot && state) {
    return (
      <PilotDetail
        key={pilot.threadId}
        pilot={pilot}
        state={state}
        tab={tab}
        onChanged={refresh}
      />
    );
  }
  if (state && state.pilots.length === 0 && state.drafts.length === 0) {
    return <Onboarding state={state} />;
  }
  if (missing && checkedKey === targetKey) {
    return (
      <CenteredMessage
        title="This Pilot is no longer here"
        detail="Its thread was archived, deleted or turned back into an ordinary thread."
      >
        <button
          type="button"
          onClick={() => navigate.toPluginPanel("pilots", { replace: true })}
          className={SECONDARY_BUTTON}
        >
          Show another Pilot
        </button>
      </CenteredMessage>
    );
  }
  return <PanelSkeleton />;
}

/**
 * Zero-turn empty Pilot room: displays the new Pilot's identity and BB's native composer.
 * No LLM turn runs until the user sends their first real message, which spawns the thread
 * straight into the native Pilots section.
 */
function DraftPilotRoom({
  draft,
  docsRoot,
  docsVault,
  onChanged,
}: {
  draft: DraftPilotSummary;
  docsRoot: string;
  docsVault: DocsVaultStatus;
  onChanged: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [discarding, setDiscarding] = useState(false);

  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, draft.docs, "NOTES.md")
      : null;

  const handleSubmit = async (request: NewThreadRequest) => {
    const res = await rpc.call("startDraftPilot", {
      draftId: draft.draftId,
      projectId: request.projectId,
      providerId: request.providerId,
      model: request.model,
      reasoningLevel: request.reasoningLevel,
      permissionMode: request.permissionMode,
      composerInput: request.input,
      composerEnvironment: request.environment as unknown as Record<string, unknown>,
      executionInputSources: request.executionInputSources as unknown as Record<string, unknown>,
      ...(request.serviceTier ? { serviceTier: request.serviceTier } : {}),
      ...(request.sessionOptions
        ? { sessionOptions: request.sessionOptions as Record<string, unknown> }
        : {}),
      ...(request.sendAt !== undefined ? { sendAt: request.sendAt } : {}),
      ...(request.pluginSubmission ? { pluginSubmission: request.pluginSubmission } : {}),
    });
    toast.success(`${res.name} started`);
    void onChanged();
    navigate.toThread(res.threadId);
  };

  const handleDiscard = async () => {
    setDiscarding(true);
    try {
      await rpc.call("deleteDraftPilot", { draftId: draft.draftId });
      await onChanged();
      navigate.toPluginPanel("pilots", { replace: true });
    } catch (err) {
      toast.error(errorMessage(err, "Could not discard draft Pilot."));
      setDiscarding(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <div className="flex items-center justify-between gap-2 border-b border-border px-6 py-3 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
            Ready
          </span>
          <span className="truncate font-mono">
            {formatDocsPath(draft.docsDir, docsRoot, draft.docs)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {docsHref && (
            <a href={docsHref} className={GHOST_BUTTON}>
              <Icon name="FileText" className="size-3.5" aria-hidden />
              Pilot Docs
            </a>
          )}
          <button
            type="button"
            disabled={discarding}
            onClick={() => void handleDiscard()}
            className={GHOST_BUTTON}
          >
            {discarding ? "Discarding…" : "Discard"}
          </button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-10">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-3 flex size-14 items-center justify-center rounded-2xl border border-border bg-card shadow-xs">
            <PilotIcon providerId={draft.providerId} icon={draft.icon} size="lg" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">{draft.name}</h1>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
            {draft.projects.map((project) => (
              <ProjectPill key={project.id} name={project.name} />
            ))}
          </div>
          <p className="mt-3 max-w-md text-sm text-muted-foreground">
            Tell <span className="text-foreground">{draft.name}</span> what it owns and what to
            tackle first. It will save its own rules and plan into Pilot Docs as you go.
          </p>
        </div>

        <NewThreadComposer
          defaultProjectId={draft.defaultProjectId ?? undefined}
          defaultProviderId={draft.providerId || undefined}
          defaultModel={draft.model || undefined}
          defaultReasoningLevel={
            (draft.reasoningLevel || undefined) as NewThreadRequest["reasoningLevel"]
          }
          defaultPermissionMode={draft.permissionMode}
          defaultEnvironment={
            (draft.defaultEnvironment ?? undefined) as NewThreadRequest["environment"] | undefined
          }
          placeholder={`Tell ${draft.name} what it owns and what to work on first…`}
          draftKey={`bb-pilot-draft:${draft.draftId}`}
          layout="contained"
          onSubmit={handleSubmit}
        />
      </div>
    </div>
  );
}

function CenteredMessage({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center bg-background p-8 text-center text-foreground">
      <h1 className="text-base font-semibold">{title}</h1>
      <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">{detail}</p>
      <div className="mt-5">{children}</div>
    </div>
  );
}

function PanelSkeleton() {
  return (
    <div role="status" aria-label="Loading Pilots" className="h-full bg-background">
      <div className="mx-auto max-w-4xl animate-pulse px-6 py-8 motion-reduce:animate-none">
        <div className="h-7 w-48 rounded-md bg-muted" />
        <div className="mt-3 h-4 w-80 max-w-full rounded bg-muted/60" />
        <div className="mt-10 space-y-3">
          <div className="h-12 rounded-md bg-muted/60" />
          <div className="h-12 rounded-md bg-muted/60" />
          <div className="h-12 rounded-md bg-muted/60" />
        </div>
      </div>
    </div>
  );
}

function Onboarding({ state }: { state: PilotStatePayload }) {
  return (
    <div className="flex h-full overflow-y-auto bg-background text-foreground">
      <div className="m-auto w-full max-w-md px-6 py-12">
        <h1 className="text-xl font-semibold tracking-tight">Put a Pilot in charge</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Give a Pilot one or more projects and a description of what it owns. It delegates work to
          crew threads across any agent, watches them finish, and keeps momentum across sessions.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          Its rules, plan, and reports live as plain Markdown in{" "}
          <span className="font-mono text-xs text-foreground">{state.settings.docsRoot}</span> —
          outside git and ready for BB Docs.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => openPilotModal("create")}
            className={PRIMARY_BUTTON}
          >
            <Icon name="Plus" className="size-4" aria-hidden />
            Create your first Pilot
          </button>
          {state.looseThreads.length > 0 && (
            <button
              type="button"
              onClick={() => openPilotModal("promote")}
              className={SECONDARY_BUTTON}
            >
              Promote a thread
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function PilotDetail({
  pilot,
  state,
  tab,
  onChanged,
}: {
  pilot: PilotSummary;
  state: PilotStatePayload;
  tab: PilotTab;
  onChanged: () => Promise<void>;
}) {
  const navigate = useBbNavigate();
  const panel = useAppPanel();
  const [crewAction, setCrewAction] = useState<CrewAction>(null);
  const [menu, setMenu] = useState<CrewMenuState | null>(null);
  // Tabs stay mounted once opened so switching between them keeps unsaved edits.
  const [visited, setVisited] = useState<ReadonlySet<PilotTab>>(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));

  const startCrewAction = (action: CrewAction) => {
    setCrewAction(action);
    if (action === "adopt") void onChanged();
    if (tab !== "crew") openPilotPage(navigate, pilot.threadId);
  };

  return (
    <>
      <div className="@container h-full overflow-y-auto bg-background text-foreground">
        <div className="mx-auto max-w-4xl px-4 pb-16 pt-6 @lg:px-8 @lg:pt-8">
          <header>
            <div className="flex flex-col gap-4 @2xl:flex-row @2xl:items-start @2xl:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="lg" />
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                    <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight">
                      {pilot.name}
                    </h1>
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <StatusDot status={pilot.status} />
                      {statusLabel(pilot.status)}
                    </span>
                  </div>
                  {pilot.description ? (
                    <p className="mt-1 max-w-[65ch] text-sm text-muted-foreground">
                      {pilot.description}
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openPilotPage(navigate, pilot.threadId, "settings")}
                      className="mt-1 rounded text-left text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Add a description
                    </button>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => navigate.toThread(pilot.threadId)}
                  className={PRIMARY_BUTTON}
                >
                  Open Pilot thread
                </button>
                <button
                  type="button"
                  onClick={() => startCrewAction("task")}
                  className={SECONDARY_BUTTON}
                >
                  New crew task
                </button>
                <button
                  type="button"
                  onClick={() => startCrewAction("adopt")}
                  className={SECONDARY_BUTTON}
                >
                  Adopt thread
                </button>
              </div>
            </div>

            <ul aria-label="Owned projects" className="mt-4 flex flex-wrap items-center gap-1.5">
              {pilot.projects.map((project) => (
                <li
                  key={project.id}
                  title={project.path ?? undefined}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
                >
                  <Icon name="Folder" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{project.name}</span>
                  {project.isDefault && pilot.projects.length > 1 && (
                    <span className="text-muted-foreground">Default</span>
                  )}
                  {!project.available && <span className="text-destructive">Missing</span>}
                </li>
              ))}
              {pilot.projects.length === 0 && (
                <li className="text-sm text-muted-foreground">No projects attached</li>
              )}
            </ul>
          </header>

          <nav aria-label="Pilot sections" className="mt-7 flex gap-5 border-b border-border">
            {TABS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-current={tab === id ? "page" : undefined}
                onClick={() => openPilotPage(navigate, pilot.threadId, id)}
                className={`-mb-px border-b-2 pb-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  tab === id
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
                {id === "crew" && pilot.crew.length > 0 && (
                  <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">
                    {pilot.crew.length}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="pt-6">
            {visited.has("crew") && (
              <div hidden={tab !== "crew"}>
                <CrewTab
                  pilot={pilot}
                  looseThreads={state.looseThreads}
                  action={crewAction}
                  onAction={startCrewAction}
                  onOpenMenu={setMenu}
                  onChanged={onChanged}
                />
              </div>
            )}
            {visited.has("docs") && (
              <div hidden={tab !== "docs"}>
                <DocsTab
                  pilot={pilot}
                  docsRoot={state.settings.docsRoot}
                  initialVault={state.docsVault}
                  onChanged={onChanged}
                />
              </div>
            )}
            {visited.has("settings") && (
              <div hidden={tab !== "settings"}>
                <SettingsTab
                  key={JSON.stringify([
                    pilot.name,
                    pilot.icon,
                    pilot.description,
                    pilot.projectIds,
                    pilot.defaultProjectId,
                  ])}
                  pilot={pilot}
                  projects={state.projects}
                  onChanged={onChanged}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Outside the @container element, whose containment would offset fixed positioning. */}
      <CrewContextMenu
        menu={menu}
        canOpenInRightPanel
        onClose={() => setMenu(null)}
        onOpenRightPanel={(id, title) => openCrewSideTab(panel, navigate, id, title)}
        onOpenSplit={(id) => navigate.toThread(id, { split: true })}
        onOpenFull={(id) => navigate.toThread(id)}
      />
    </>
  );
}

function CrewTab({
  pilot,
  looseThreads,
  action,
  onAction,
  onOpenMenu,
  onChanged,
}: {
  pilot: PilotSummary;
  looseThreads: LooseThreadSummary[];
  action: CrewAction;
  onAction: (action: CrewAction) => void;
  onOpenMenu: (menu: CrewMenuState) => void;
  onChanged: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const showProjects = pilot.projectIds.length > 1;

  const release = async (threadId: string) => {
    setReleasingId(threadId);
    try {
      await rpc.call("releaseThread", { threadId });
      toast.success("Released from crew");
      void onChanged();
    } catch (err) {
      toast.error(errorMessage(err, "Could not release the thread."));
    } finally {
      setReleasingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {action !== null && pilot.projectIds.length === 0 && (
        <section className="rounded-lg bg-muted/40 p-4">
          <p className="text-sm text-foreground">
            Attach a project before you start or adopt crew threads.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => openPilotPage(navigate, pilot.threadId, "settings")}
              className={PRIMARY_BUTTON}
            >
              Attach a project
            </button>
            <button type="button" onClick={() => onAction(null)} className={SECONDARY_BUTTON}>
              Cancel
            </button>
          </div>
        </section>
      )}
      {action === "task" && pilot.projectIds.length > 0 && (
        <CrewTaskForm pilot={pilot} onClose={() => onAction(null)} onChanged={onChanged} />
      )}
      {action === "adopt" && pilot.projectIds.length > 0 && (
        <AdoptPicker
          pilot={pilot}
          threads={looseThreads.filter((t) => pilot.projectIds.includes(t.projectId))}
          onClose={() => onAction(null)}
          onChanged={onChanged}
        />
      )}

      {pilot.crew.length === 0 ? (
        action === null && (
          <div className="py-10 text-center">
            <h2 className="text-sm font-medium text-foreground">No crew yet</h2>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
              Ask the Pilot to delegate work, start a task yourself, or adopt a thread that is
              already running.
            </p>
          </div>
        )
      ) : (
        <ul aria-label="Crew threads" className="divide-y divide-border">
          {pilot.crew.map((c) => {
            const label = c.title || c.id;
            const tabState = getCrewSideTabState(panelTabs, c.id);
            return (
              <li
                key={c.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onOpenMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                }}
                className="flex items-center gap-2 py-1"
              >
                <button
                  type="button"
                  aria-pressed={tabState.active}
                  title={
                    tabState.active
                      ? "Showing in side panel · Click to hide · Right-click for split or full screen"
                      : "Open live in side panel · Right-click for split or full screen"
                  }
                  onClick={() => toggleCrewSideTab(panel, navigate, c.id, label)}
                  className={`-ml-2 flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    tabState.active ? "bg-accent" : tabState.open ? "bg-accent/40" : ""
                  }`}
                >
                  <StatusDot status={c.status} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm text-foreground">{label}</span>
                      {showProjects && <ProjectPill name={c.projectName} />}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {statusLabel(c.status)} · {c.providerId} · {formatRelativeTime(c.updatedAt)}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={releasingId === c.id}
                  aria-label={`Release ${label} from crew`}
                  onClick={() => void release(c.id)}
                  className={GHOST_BUTTON}
                >
                  Release
                </button>
                <button
                  type="button"
                  aria-label={`Open options for ${label}`}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    onOpenMenu({ x: rect.left, y: rect.bottom + 4, threadId: c.id, title: label });
                  }}
                  className={`${GHOST_BUTTON} w-7 px-0`}
                >
                  <Icon name="MoreHorizontal" className="size-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CrewTaskForm({
  pilot,
  onClose,
  onChanged,
}: {
  pilot: PilotSummary;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [prompt, setPrompt] = useState("");
  const [projectId, setProjectId] = useState(pilot.defaultProjectId ?? "");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await rpc.call("spawnCrew", {
        pilotThreadId: pilot.threadId,
        prompt: prompt.trim(),
        // The project may have been detached while this form was open.
        ...(pilot.projectIds.includes(projectId) ? { projectId } : {}),
      });
      toast.success("Crew task started");
      void onChanged();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Could not start the task."));
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 rounded-lg bg-muted/40 p-4">
      <Field label="New crew task">
        <textarea
          autoFocus
          required
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={4}
          maxLength={8000}
          placeholder="Describe the outcome you want. The Pilot is told when it finishes."
          className={TEXTAREA}
        />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {pilot.projects.length > 1 ? (
          <select
            aria-label="Project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className={`${INPUT} max-w-60`}
          >
            {pilot.projects.map((project) => (
              <option key={project.id} value={project.id} disabled={!project.available}>
                {project.name}
                {project.isDefault ? " (default)" : ""}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-xs text-muted-foreground">Runs in {pilot.projectName}</span>
        )}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
            Cancel
          </button>
          <button type="submit" disabled={submitting || !prompt.trim()} className={PRIMARY_BUTTON}>
            {submitting ? "Starting…" : "Start task"}
          </button>
        </div>
      </div>
    </form>
  );
}

function AdoptPicker({
  pilot,
  threads,
  onClose,
  onChanged,
}: {
  pilot: PilotSummary;
  threads: LooseThreadSummary[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [query, setQuery] = useState("");
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const showProjects = pilot.projectIds.length > 1;

  const q = query.trim().toLowerCase();
  const visible = q
    ? threads.filter((t) => `${t.title ?? t.id} ${t.projectName}`.toLowerCase().includes(q))
    : threads;

  const adopt = async (threadId: string) => {
    setAdoptingId(threadId);
    try {
      await rpc.call("adoptThread", { pilotThreadId: pilot.threadId, threadId });
      toast.success("Added to crew");
      void onChanged();
    } catch (err) {
      toast.error(errorMessage(err, "Could not adopt the thread."));
    } finally {
      setAdoptingId(null);
    }
  };

  return (
    <section aria-label="Adopt a thread" className="rounded-lg bg-muted/40 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-foreground">Adopt a thread</h2>
        <button type="button" onClick={onClose} className={GHOST_BUTTON}>
          Done
        </button>
      </div>
      {threads.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">
          {showProjects
            ? "This Pilot's projects have no unattached threads."
            : `${pilot.projectName} has no unattached threads.`}
        </p>
      ) : (
        <>
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Find a thread"
            placeholder={showProjects ? "Find by title or project" : "Find by title"}
            className={`${INPUT} mt-3`}
          />
          <ul className="-mx-2 mt-2 max-h-80 overflow-y-auto">
            {visible.map((t) => (
              <li key={t.id} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent">
                <StatusDot status={t.status} />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {t.title || t.id}
                </span>
                {showProjects && <ProjectPill name={t.projectName} />}
                <span className="hidden shrink-0 text-xs text-muted-foreground @lg:inline">
                  {formatRelativeTime(t.updatedAt)}
                </span>
                <button
                  type="button"
                  disabled={adoptingId !== null}
                  aria-label={`Adopt ${t.title || t.id}`}
                  onClick={() => void adopt(t.id)}
                  className={GHOST_BUTTON}
                >
                  {adoptingId === t.id ? "Adopting…" : "Adopt"}
                </button>
              </li>
            ))}
            {visible.length === 0 && (
              <li className="px-2 py-1.5 text-sm text-muted-foreground">No matching threads.</li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

type InstructionSelection =
  | { kind: "doc"; file: DocsFileName }
  | { kind: "skill"; name: string };

function DocsTab({
  pilot,
  docsRoot,
  initialVault,
  onChanged,
}: {
  pilot: PilotSummary;
  docsRoot: string;
  initialVault: DocsVaultStatus;
  onChanged: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [selected, setSelected] = useState<InstructionSelection>({ kind: "doc", file: "PILOT.md" });
  const [data, setData] = useState<{
    files: Record<DocsFileName, string>;
    fileHashes: Record<DocsFileName, string>;
    reports: string[];
    skills: string[];
    skillEntries: Array<{ name: string; storage: "dir" | "flat"; relPath: string }>;
    docsVault: DocsVaultStatus;
  } | null>(null);
  const [docDrafts, setDocDrafts] = useState<
    Partial<Record<DocsFileName, { text: string; baseHash: string | undefined }>>
  >({});
  const [skillContents, setSkillContents] = useState<Record<string, string>>({});
  const [skillHashes, setSkillHashes] = useState<Record<string, string>>({});
  const [skillDrafts, setSkillDrafts] = useState<
    Record<string, { text: string; baseHash: string | undefined }>
  >({});
  const loadingSkill = selected.kind === "skill" && skillContents[selected.name] === undefined;
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [newSkillName, setNewSkillName] = useState("");
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState(false);
  const [conflict, setConflict] = useState<{ key: string; message: string } | null>(null);
  const [editingNotes, setEditingNotes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [connectingVault, setConnectingVault] = useState(false);

  const selectedKey =
    selected.kind === "doc" ? `doc:${selected.file}` : `skill:${selected.name}`;

  const load = useCallback(
    async (reloadSkillName?: string) => {
      try {
        const res = await rpc.call("getDocsFiles", { threadId: pilot.threadId });
        const validSkills = new Set(res.skills);
        setData({
          files: res.files,
          fileHashes: res.fileHashes,
          reports: res.reports,
          skills: res.skills,
          skillEntries: res.skillEntries,
          docsVault: res.docsVault,
        });
        // Drop any draft whose content already matches what's on disk after reload.
        setDocDrafts((prev) => {
          const next: Partial<Record<DocsFileName, { text: string; baseHash: string | undefined }>> =
            {};
          for (const [k, draft] of Object.entries(prev) as Array<
            [DocsFileName, { text: string; baseHash: string | undefined }]
          >) {
            if (draft && draft.text !== res.files[k]) next[k] = draft;
          }
          return next;
        });
        setSkillContents((prev) => {
          const next: Record<string, string> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (validSkills.has(k)) next[k] = v;
          }
          return next;
        });
        setSkillHashes((prev) => {
          const next: Record<string, string> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (validSkills.has(k)) next[k] = v;
          }
          return next;
        });
        setSkillDrafts((prev) => {
          const next: Record<string, { text: string; baseHash: string | undefined }> = {};
          for (const [k, draft] of Object.entries(prev)) {
            if (validSkills.has(k)) next[k] = draft;
          }
          return next;
        });
        if (reloadSkillName && validSkills.has(reloadSkillName)) {
          const refreshed = await rpc.call("getSkillFile", {
            threadId: pilot.threadId,
            name: reloadSkillName,
          });
          setSkillContents((prev) => ({ ...prev, [refreshed.name]: refreshed.content }));
          setSkillHashes((prev) => ({ ...prev, [refreshed.name]: refreshed.hash }));
          setSkillDrafts((prev) => {
            if (prev[refreshed.name]?.text === refreshed.content) {
              const { [refreshed.name]: _matched, ...rest } = prev;
              return rest;
            }
            return prev;
          });
        }
        setError(null);
      } catch (err) {
        setError(errorMessage(err, "Could not read Pilot Docs."));
      }
    },
    [rpc, pilot.threadId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const openSkill = useCallback(
    async (name: string) => {
      setSelected({ kind: "skill", name });
      setConfirmDeleteSkill(false);
      if (skillContents[name] !== undefined) return;
      try {
        const res = await rpc.call("getSkillFile", { threadId: pilot.threadId, name });
        setSkillContents((prev) => ({ ...prev, [res.name]: res.content }));
        setSkillHashes((prev) => ({ ...prev, [res.name]: res.hash }));
      } catch (err) {
        toast.error(errorMessage(err, `Could not read skill ${name}.`));
        // Leave the unread skill, so an empty editor can never be saved over it.
        setSelected((prev) =>
          prev.kind === "skill" && prev.name === name ? { kind: "doc", file: "PILOT.md" } : prev,
        );
      }
    },
    [rpc, pilot.threadId, skillContents],
  );

  const isDocDirty = (name: DocsFileName) =>
    data !== null && docDrafts[name] !== undefined && docDrafts[name]!.text !== data.files[name];
  const isSkillDirty = (name: string) =>
    skillDrafts[name] !== undefined && skillDrafts[name]!.text !== (skillContents[name] ?? "");

  const dirty =
    selected.kind === "doc" ? isDocDirty(selected.file) : isSkillDirty(selected.name);
  const content =
    selected.kind === "doc"
      ? (docDrafts[selected.file]?.text ?? data?.files[selected.file] ?? "")
      : (skillDrafts[selected.name]?.text ?? skillContents[selected.name] ?? "");
  const isReadOnlyNotes = selected.kind === "doc" && selected.file === "NOTES.md" && !editingNotes;
  const activeConflictMessage = conflict?.key === selectedKey ? conflict.message : null;

  const vault = data?.docsVault ?? initialVault;
  const selectedSkillEntry =
    selected.kind === "skill"
      ? data?.skillEntries.find((entry) => entry.name === selected.name)
      : undefined;
  const openInDocsRelPath =
    selected.kind === "doc"
      ? selected.file
      : (selectedSkillEntry?.relPath ?? `skills/${selected.name}/SKILL.md`);
  const openInDocsHref =
    vault.connected && vault.vaultId
      ? buildBbDocsHref(vault.vaultId, pilot.docs, openInDocsRelPath)
      : null;

  const clearCurrentDraft = () => {
    if (selected.kind === "doc") {
      setDocDrafts((prev) => {
        const { [selected.file]: _discarded, ...rest } = prev;
        return rest;
      });
    } else {
      setSkillDrafts((prev) => {
        const { [selected.name]: _discarded, ...rest } = prev;
        return rest;
      });
    }
  };

  const save = async (forceOverwrite = false) => {
    const target = selected;
    const targetKey = selectedKey;
    const targetContent = content;
    setSaving(true);
    try {
      if (target.kind === "doc") {
        const baseHash = docDrafts[target.file]?.baseHash ?? data?.fileHashes[target.file];
        const res = await rpc.call("saveDocsFile", {
          threadId: pilot.threadId,
          file: target.file,
          content: targetContent,
          ...(forceOverwrite ? {} : { expectedHash: baseHash }),
        });
        setData(
          (prev) =>
            prev && {
              ...prev,
              files: { ...prev.files, [target.file]: targetContent },
              fileHashes: { ...prev.fileHashes, [target.file]: res.hash },
            },
        );
        setConflict((prev) => (prev?.key === targetKey ? null : prev));
        setDocDrafts((prev) => {
          const { [target.file]: _discarded, ...rest } = prev;
          return rest;
        });
        toast.success(`Saved ${target.file}`);
      } else {
        const baseHash = skillDrafts[target.name]?.baseHash ?? skillHashes[target.name];
        const res = await rpc.call("saveSkillFile", {
          threadId: pilot.threadId,
          name: target.name,
          content: targetContent,
          ...(forceOverwrite ? {} : { expectedHash: baseHash }),
        });
        setSkillContents((prev) => ({ ...prev, [res.name]: targetContent }));
        setSkillHashes((prev) => ({ ...prev, [res.name]: res.hash }));
        setConflict((prev) => (prev?.key === targetKey ? null : prev));
        setSkillDrafts((prev) => {
          const { [target.name]: _discarded, ...rest } = prev;
          return rest;
        });
        toast.success(`Saved skill ${res.name}`);
      }
    } catch (err) {
      const msg = errorMessage(err, "Could not save changes.");
      if (msg.includes("changed on disk")) {
        setConflict({ key: targetKey, message: msg });
      } else {
        toast.error(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const createSkill = async (e: FormEvent) => {
    e.preventDefault();
    const raw = newSkillName.trim();
    if (!raw) return;
    setSaving(true);
    try {
      const starter = `# ${raw}\n\nStep-by-step procedure for this Pilot and its crew.\n`;
      const res = await rpc.call("createSkillFile", {
        threadId: pilot.threadId,
        name: raw,
        content: starter,
      });
      setSkillContents((prev) => ({ ...prev, [res.name]: starter }));
      setSkillHashes((prev) => ({ ...prev, [res.name]: res.hash }));
      setSkillDrafts((prev) => {
        const { [res.name]: _discarded, ...rest } = prev;
        return rest;
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              skills: [...new Set([...prev.skills, res.name])].sort(),
              skillEntries: [
                ...prev.skillEntries.filter((entry) => entry.name !== res.name),
                { name: res.name, storage: "dir" as const, relPath: res.relPath },
              ].sort((a, b) => a.name.localeCompare(b.name)),
            }
          : prev,
      );
      setNewSkillName("");
      setCreatingSkill(false);
      setConfirmDeleteSkill(false);
      setConflict(null);
      setSelected({ kind: "skill", name: res.name });
      toast.success(`Created skill ${res.name}`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not create skill."));
    } finally {
      setSaving(false);
    }
  };

  const removeSkill = async (name: string) => {
    setSaving(true);
    try {
      await rpc.call("deleteSkillFile", { threadId: pilot.threadId, name });
      setSkillContents((prev) => {
        const { [name]: _removed, ...rest } = prev;
        return rest;
      });
      setSkillHashes((prev) => {
        const { [name]: _removed, ...rest } = prev;
        return rest;
      });
      setSkillDrafts((prev) => {
        const { [name]: _removed, ...rest } = prev;
        return rest;
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              skills: prev.skills.filter((s) => s !== name),
              skillEntries: prev.skillEntries.filter((entry) => entry.name !== name),
            }
          : prev,
      );
      setConfirmDeleteSkill(false);
      setConflict((prev) => (prev?.key === `skill:${name}` ? null : prev));
      setSelected({ kind: "doc", file: "PILOT.md" });
      toast.success(`Deleted skill ${name}`);
    } catch (err) {
      toast.error(errorMessage(err, `Could not delete skill ${name}.`));
    } finally {
      setSaving(false);
    }
  };

  const connectVault = async () => {
    setConnectingVault(true);
    try {
      const nextVault = await rpc.call("connectDocsVault", null);
      setData((prev) => (prev ? { ...prev, docsVault: nextVault } : prev));
      toast.success(`Connected ${nextVault.vaultName ?? "Pilots"} vault in BB Docs`);
      void onChanged();
    } catch (err) {
      toast.error(errorMessage(err, "Could not connect to BB Docs."));
    } finally {
      setConnectingVault(false);
    }
  };

  if (!data) {
    return error ? (
      <div className="space-y-3 py-6 text-sm">
        <p className="text-destructive">{error}</p>
        <button type="button" onClick={() => void load()} className={SECONDARY_BUTTON}>
          Try again
        </button>
      </div>
    ) : (
      <div
        role="status"
        aria-label="Loading Docs"
        className="h-80 animate-pulse rounded-lg bg-muted/60 motion-reduce:animate-none"
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 @2xl:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="space-y-4">
          <div className="space-y-1">
            <div className="px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Instructions
            </div>
            {DOCS_FILES.map(({ name }) => {
              const active = selected.kind === "doc" && selected.file === name;
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSelected({ kind: "doc", file: name });
                    setConfirmDeleteSkill(false);
                    if (name === "NOTES.md" && !isDocDirty("NOTES.md")) {
                      void load();
                    }
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left font-mono text-xs transition-colors ${
                    active
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  }`}
                >
                  <span className="truncate">{name}</span>
                  {name === "NOTES.md" ? (
                    <span className="rounded bg-muted px-1 py-0.5 font-sans text-[10px] text-muted-foreground">
                      Pilot
                    </span>
                  ) : isDocDirty(name) ? (
                    <span className="size-1.5 rounded-full bg-foreground" aria-label="Unsaved" />
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between px-2">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Skills ({data.skills.length})
              </span>
              <button
                type="button"
                onClick={() => setCreatingSkill((v) => !v)}
                className="rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                + New
              </button>
            </div>
            {creatingSkill && (
              <form onSubmit={(e) => void createSkill(e)} className="space-y-1.5 px-1 pt-1">
                <input
                  type="text"
                  autoFocus
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  placeholder="release-checklist"
                  maxLength={64}
                  className={`${INPUT} h-8 text-xs`}
                />
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingSkill(false);
                      setNewSkillName("");
                    }}
                    className={GHOST_BUTTON}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || !newSkillName.trim()}
                    className="h-7 rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  >
                    Create
                  </button>
                </div>
              </form>
            )}
            {data.skills.length === 0 && !creatingSkill ? (
              <p className="px-2 text-xs text-muted-foreground">
                Reusable procedures shared with crew.
              </p>
            ) : (
              data.skills.map((skillName) => {
                const active = selected.kind === "skill" && selected.name === skillName;
                return (
                  <button
                    key={skillName}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void openSkill(skillName)}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left font-mono text-xs transition-colors ${
                      active
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                    }`}
                  >
                    <span className="truncate">{skillName}</span>
                    {isSkillDirty(skillName) && (
                      <span className="size-1.5 rounded-full bg-foreground" aria-label="Unsaved" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-mono text-sm font-medium text-foreground">
                {openInDocsRelPath}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {selected.kind === "doc"
                  ? DOCS_FILES.find((f) => f.name === selected.file)?.hint
                  : "Loaded on demand by this Pilot and its crew threads."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {openInDocsHref ? (
                <a href={openInDocsHref} className={SECONDARY_BUTTON}>
                  <Icon name="ExternalLink" className="size-3.5" aria-hidden />
                  Open in Docs
                </a>
              ) : vault.available ? (
                <button
                  type="button"
                  disabled={connectingVault}
                  onClick={() => void connectVault()}
                  className={SECONDARY_BUTTON}
                >
                  <Icon name="FileText" className="size-3.5" aria-hidden />
                  {connectingVault ? "Connecting…" : "Connect BB Docs"}
                </button>
              ) : null}

              {selected.kind === "doc" && selected.file === "NOTES.md" && !editingNotes ? (
                <>
                  <button type="button" onClick={() => void load()} className={GHOST_BUTTON}>
                    Reload
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void load();
                      setEditingNotes(true);
                    }}
                    className={GHOST_BUTTON}
                  >
                    Edit manually
                  </button>
                </>
              ) : (
                <>
                  {dirty ? (
                    <button type="button" onClick={clearCurrentDraft} className={GHOST_BUTTON}>
                      Discard
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void load(selected.kind === "skill" ? selected.name : undefined)
                      }
                      className={GHOST_BUTTON}
                    >
                      Reload
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void save()}
                    disabled={!dirty || saving}
                    className={PRIMARY_BUTTON}
                  >
                    {saving ? "Saving…" : "Save"}
                  </button>
                </>
              )}

              {selected.kind === "skill" &&
                (confirmDeleteSkill ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void removeSkill(selected.name)}
                      className="h-8 rounded-md bg-destructive px-2.5 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                    >
                      Confirm delete
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setConfirmDeleteSkill(false)}
                      className={GHOST_BUTTON}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setConfirmDeleteSkill(true)}
                    className={GHOST_BUTTON}
                  >
                    Delete
                  </button>
                ))}
            </div>
          </div>

          {activeConflictMessage && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
              <span className="text-foreground">{activeConflictMessage}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    clearCurrentDraft();
                    setConflict(null);
                    void load(selected.kind === "skill" ? selected.name : undefined);
                  }}
                  className={SECONDARY_BUTTON}
                >
                  Reload latest
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void save(true)}
                  className="h-8 rounded-md bg-destructive px-2.5 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                >
                  Overwrite
                </button>
              </div>
            </div>
          )}

          {error && <p className="mt-2 text-sm text-destructive">{error}</p>}

          {loadingSkill ? (
            <div className="mt-3 h-64 animate-pulse rounded-lg bg-muted/60" />
          ) : isReadOnlyNotes ? (
            <pre className="mt-3 max-h-[480px] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/25 p-4 font-mono text-xs leading-relaxed text-foreground">
              {content || "No notes yet — the Pilot updates NOTES.md as it works."}
            </pre>
          ) : (
            <textarea
              aria-label={selected.kind === "doc" ? selected.file : selected.name}
              value={content}
              onChange={(e) => {
                const next = e.target.value;
                if (selected.kind === "doc") {
                  setDocDrafts((prev) => {
                    const baseHash = prev[selected.file]?.baseHash ?? data?.fileHashes[selected.file];
                    if (data && next === data.files[selected.file] && baseHash === data.fileHashes[selected.file]) {
                      const { [selected.file]: _clean, ...rest } = prev;
                      return rest;
                    }
                    return { ...prev, [selected.file]: { text: next, baseHash } };
                  });
                } else {
                  setSkillDrafts((prev) => {
                    const baseHash = prev[selected.name]?.baseHash ?? skillHashes[selected.name];
                    if (next === (skillContents[selected.name] ?? "") && baseHash === skillHashes[selected.name]) {
                      const { [selected.name]: _clean, ...rest } = prev;
                      return rest;
                    }
                    return { ...prev, [selected.name]: { text: next, baseHash } };
                  });
                }
              }}
              disabled={saving}
              spellCheck={false}
              rows={20}
              className={`${TEXTAREA} mt-3 min-h-64 resize-y p-4 font-mono text-xs leading-relaxed`}
            />
          )}
        </div>
      </div>

      <DocsFolder
        title="Crew reports"
        files={data.reports}
        empty="Crew threads save structured reports here so the Pilot stays thin."
        vaultId={vault.connected ? vault.vaultId : null}
        pilotDocs={pilot.docs}
        subdir="reports"
      />

      <p className="break-all text-xs text-muted-foreground">
        Stored in{" "}
        <span className="font-mono">{formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}</span>
        {vault.connected && vault.vaultName ? (
          <>
            {" "}
            · synced with BB Docs vault <span className="text-foreground">{vault.vaultName}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}

function DocsFolder({
  title,
  files,
  empty,
  vaultId,
  pilotDocs,
  subdir,
}: {
  title: string;
  files: string[];
  empty: string;
  vaultId: string | null;
  pilotDocs: string;
  subdir: string;
}) {
  return (
    <section>
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      {files.length === 0 ? (
        <p className="mt-1.5 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="mt-1.5 space-y-1 font-mono text-xs text-muted-foreground">
          {files.map((name) => (
            <li key={name} title={name} className="truncate">
              {vaultId ? (
                <a
                  href={buildBbDocsHref(vaultId, pilotDocs, `${subdir}/${name}`)}
                  className="hover:text-foreground hover:underline"
                >
                  {name}
                </a>
              ) : (
                name
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SettingsTab({
  pilot,
  projects,
  onChanged,
}: {
  pilot: PilotSummary;
  projects: ProjectSummary[];
  onChanged: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [name, setName] = useState(pilot.name);
  const [icon, setIcon] = useState(pilot.icon);
  const [description, setDescription] = useState(pilot.description);
  const [owned, setOwned] = useState<OwnedProjectsValue>({
    projectIds: pilot.projectIds,
    defaultProjectId: pilot.defaultProjectId,
  });
  const [syncTitle, setSyncTitle] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmDemote, setConfirmDemote] = useState(false);
  const [demoting, setDemoting] = useState(false);

  const nameChanged = name.trim() !== pilot.name;
  const dirty =
    nameChanged ||
    icon.trim() !== pilot.icon ||
    description.trim() !== pilot.description ||
    owned.defaultProjectId !== pilot.defaultProjectId ||
    owned.projectIds.join("\n") !== pilot.projectIds.join("\n");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await rpc.call("updatePilot", {
        threadId: pilot.threadId,
        name: name.trim() || "Pilot",
        icon: icon.trim(),
        description: description.trim(),
        projectIds: owned.projectIds,
        defaultProjectId: owned.defaultProjectId,
        syncTitle: nameChanged && syncTitle,
      });
      toast.success("Pilot updated");
      void onChanged();
    } catch (err) {
      toast.error(errorMessage(err, "Could not update the Pilot."));
    } finally {
      setSaving(false);
    }
  };

  const demote = async () => {
    setDemoting(true);
    try {
      await rpc.call("demotePilot", { threadId: pilot.threadId });
      toast.success(`${pilot.name} is an ordinary thread again`);
      // Refresh first so the redirect cannot land on the Pilot that was just demoted.
      await onChanged();
      navigate.toPluginPanel("pilots", { replace: true });
    } catch (err) {
      toast.error(errorMessage(err, "Could not demote the Pilot."));
      setDemoting(false);
    }
  };

  return (
    <div className="max-w-xl">
      <form onSubmit={(e) => void save(e)} className="space-y-5">
        <div className="space-y-2">
          <PilotIdentityRow
            icon={icon}
            providerId={pilot.providerId}
            onIconChange={setIcon}
            name={name}
            onNameChange={setName}
          />
          {nameChanged && (
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={syncTitle}
                onChange={(e) => setSyncTitle(e.target.checked)}
                className="accent-primary"
              />
              Rename the thread too
            </label>
          )}
        </div>

        <Field label="Description">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            maxLength={600}
            placeholder="What should this Pilot own and keep moving?"
            className={TEXTAREA}
          />
        </Field>

        <OwnedProjectsPicker projects={projects} value={owned} onChange={setOwned} />

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={!dirty || saving} className={PRIMARY_BUTTON}>
            {saving ? "Saving…" : "Save changes"}
          </button>
          <span className="text-xs text-muted-foreground">
            The Pilot picks up changes the next time its session starts.
          </span>
        </div>
      </form>

      <section className="mt-12 border-t border-border pt-6">
        <h2 className="text-sm font-medium text-foreground">Turn back into a thread</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The conversation and all Pilot Docs are kept. Crew threads stay nested under it.
        </p>
        <div className="mt-3 flex gap-2">
          {confirmDemote ? (
            <>
              <button
                type="button"
                disabled={demoting}
                onClick={() => void demote()}
                className={DANGER_BUTTON}
              >
                {demoting ? "Demoting…" : `Demote ${pilot.name}`}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDemote(false)}
                className={SECONDARY_BUTTON}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDemote(true)}
              className={SECONDARY_BUTTON}
            >
              Demote Pilot
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
