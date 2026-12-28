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
  experimental_useAppPanel as useAppPanel,
  experimental_usePanelTabs as usePanelTabs,
  useBbNavigate,
  useRpc,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type {
  DocsVaultStatus,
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
  { name: "NOTES.md", hint: "Living plan: active work, open decisions, and next steps." },
  { name: "PILOT.md", hint: "Rules and guardrails that only this Pilot reads." },
  { name: "CREW.md", hint: "Standing rules automatically injected into every crew thread." },
];

const TABS: ReadonlyArray<{ id: PilotTab; label: string }> = [
  { id: "crew", label: "Crew" },
  { id: "docs", label: "Docs" },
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
  const { pilotId, tab } = parsePilotPath(subPath);
  // A just-created or just-promoted Pilot can be routed to before this page's state has it.
  const [checkedId, setCheckedId] = useState<string | null>(null);

  const pilot = pilotId ? state?.pilots.find((p) => p.threadId === pilotId) : undefined;
  const firstPilotId = useMemo(
    () => (state ? (sortPilots(state.pilots)[0]?.threadId ?? null) : null),
    [state],
  );
  const loaded = state !== null;
  const isNewLink = pilotId === "new";
  const missing = loaded && !pilot && pilotId !== null && !isNewLink;

  useEffect(() => {
    if (!isNewLink) return;
    openPilotModal("create");
    navigate.toPluginPanel("pilots", { replace: true });
  }, [isNewLink, navigate]);

  useEffect(() => {
    if (pilotId === null && firstPilotId) {
      navigate.toPluginPanel("pilots", { subPath: firstPilotId, replace: true });
    }
  }, [pilotId, firstPilotId, navigate]);

  useEffect(() => {
    if (!missing || checkedId === pilotId) return;
    let cancelled = false;
    void refresh().then(() => {
      if (!cancelled) setCheckedId(pilotId);
    });
    return () => {
      cancelled = true;
    };
  }, [missing, checkedId, pilotId, refresh]);

  if (!state && error) {
    return (
      <CenteredMessage title="Could not load Pilots" detail={error}>
        <button type="button" onClick={() => void refresh()} className={SECONDARY_BUTTON}>
          Try again
        </button>
      </CenteredMessage>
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
  if (state && state.pilots.length === 0) return <Onboarding state={state} />;
  if (missing && checkedId === pilotId) {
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
          Give a Pilot a mandate and one or more projects. It delegates work to crew threads across
          any agent, watches them finish, and keeps momentum across sessions.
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
                      Add a mandate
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
  const [file, setFile] = useState<DocsFileName>("NOTES.md");
  const [data, setData] = useState<{
    files: Record<DocsFileName, string>;
    reports: string[];
    skills: string[];
    docsVault: DocsVaultStatus;
  } | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<DocsFileName, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [connectingVault, setConnectingVault] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("getDocsFiles", { threadId: pilot.threadId });
      setData({
        files: res.files,
        reports: res.reports,
        skills: res.skills,
        docsVault: res.docsVault,
      });
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Could not read Pilot Docs."));
    }
  }, [rpc, pilot.threadId]);

  useEffect(() => {
    void load();
  }, [load]);

  const isDirty = (name: DocsFileName) =>
    data !== null && drafts[name] !== undefined && drafts[name] !== data.files[name];
  const dirty = isDirty(file);
  const content = drafts[file] ?? data?.files[file] ?? "";
  const vault = data?.docsVault ?? initialVault;
  const openInDocsHref =
    vault.connected && vault.vaultId ? buildBbDocsHref(vault.vaultId, pilot.docs, file) : null;

  const clearDraft = (name: DocsFileName) =>
    setDrafts((prev) => {
      const { [name]: _discarded, ...rest } = prev;
      return rest;
    });

  const save = async () => {
    setSaving(true);
    try {
      await rpc.call("saveDocsFile", { threadId: pilot.threadId, file, content });
      setData((prev) => prev && { ...prev, files: { ...prev.files, [file]: content } });
      toast.success(`Saved ${file}`);
    } catch (err) {
      toast.error(errorMessage(err, `Could not save ${file}.`));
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
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Pilot Docs" className="flex gap-1">
          {DOCS_FILES.map(({ name }) => (
            <button
              key={name}
              type="button"
              aria-pressed={file === name}
              onClick={() => setFile(name)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                file === name
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              {name}
              {isDirty(name) && (
                <span
                  role="img"
                  aria-label="Unsaved changes"
                  className="size-1.5 rounded-full bg-foreground"
                />
              )}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
          {dirty ? (
            <button type="button" onClick={() => clearDraft(file)} className={GHOST_BUTTON}>
              Discard changes
            </button>
          ) : (
            <button type="button" onClick={() => void load()} className={GHOST_BUTTON}>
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
        </div>
      </div>

      <p className="mt-3 text-sm text-muted-foreground">
        {DOCS_FILES.find((f) => f.name === file)?.hint}
      </p>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <textarea
        aria-label={file}
        value={content}
        onChange={(e) => setDrafts((prev) => ({ ...prev, [file]: e.target.value }))}
        disabled={saving}
        spellCheck={false}
        rows={20}
        className={`${TEXTAREA} mt-3 min-h-64 resize-y p-4 font-mono text-xs leading-relaxed`}
      />

      <div className="mt-8 grid gap-6 @lg:grid-cols-2">
        <DocsFolder
          title="Reports"
          files={data.reports}
          empty="No reports yet."
          vaultId={vault.connected ? vault.vaultId : null}
          pilotDocs={pilot.docs}
          subdir="reports"
        />
        <DocsFolder
          title="Skills"
          files={data.skills}
          empty="No Pilot-specific skills yet."
          vaultId={vault.connected ? vault.vaultId : null}
          pilotDocs={pilot.docs}
          subdir="skills"
        />
      </div>
      <p className="mt-8 break-all text-xs text-muted-foreground">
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

        <Field label="Mandate">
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
