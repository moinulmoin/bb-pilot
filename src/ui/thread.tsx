import { useCallback, useEffect, useState } from "react";
import {
  ThreadChat,
  experimental_useAppPanel as useAppPanel,
  experimental_usePanelTabs as usePanelTabs,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalPanelSurface,
  type ExperimentalPanelTabProps,
  type ExperimentalTabPresentation,
  type ExperimentalThreadHeaderRowProps,
  type ExperimentalThreadTabProps,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import type { ThreadPilotContext, rpcContract } from "../../server.js";
import { PromoteThreadForm } from "./modals.js";
import {
  CrewContextMenu,
  Dialog,
  GHOST_BUTTON,
  Icon,
  PILOT_CREW_TAB_REF,
  PilotIcon,
  ProjectPill,
  StatusDot,
  buildBbDocsHref,
  findCrewInState,
  formatDocsPath,
  formatRelativeTime,
  getCrewSideTabState,
  liveCrewTabStatus,
  openCrewSideTab,
  parseCrewChatParams,
  statusLabel,
  toggleCrewSideTab,
  usePilotState,
  type CrewMenuState,
} from "./shared.js";

function useThreadPilotContext(threadId: string | null): {
  context: ThreadPilotContext | null;
  refresh: () => void;
} {
  const rpc = useRpc<typeof rpcContract>();
  const [context, setContext] = useState<ThreadPilotContext | null>(null);

  const fetchContext = useCallback(async () => {
    if (!threadId) {
      setContext({ kind: "none" });
      return;
    }
    try {
      const res = await rpc.call("getThreadContext", { threadId });
      setContext(res);
    } catch {
      setContext({ kind: "none" });
    }
  }, [rpc, threadId]);

  useEffect(() => {
    void fetchContext();
  }, [fetchContext]);

  useRealtime("pilots:changed", () => {
    void fetchContext();
  });

  return { context, refresh: () => void fetchContext() };
}

export function useIsPilotThread(threadId: string): boolean {
  const { context } = useThreadPilotContext(threadId);
  return context?.kind === "pilot";
}

export function useIsCrewPanelSurface(surface: ExperimentalPanelSurface): boolean {
  const threadId = surface.kind === "thread" ? surface.threadId : null;
  const { context } = useThreadPilotContext(threadId);
  if (surface.kind === "plugin-page" && surface.panelId === "pilots") {
    return true;
  }
  return surface.kind === "thread" && context?.kind === "pilot";
}

/** Keeps each open side-panel crew tab's title and running status live in BB's tab strip. */
export function useCrewChatPresentation({
  params,
}: ExperimentalPanelTabProps & { params: JsonValue | null }): ExperimentalTabPresentation {
  const { state } = usePilotState();
  const parsed = parseCrewChatParams(params);
  const found = parsed ? findCrewInState(state, parsed.childThreadId) : null;
  const title = found?.crew.title || parsed?.title || "Crew thread";
  const status = found ? liveCrewTabStatus(found.crew.status) : null;
  return { title, status, icon: "MessageSquare" };
}

/**
 * Slim header row shown inside a Pilot thread (live crew strip + Docs jump)
 * or an unconfigured thread sitting in the Pilots section (one-click setup).
 */
export function PilotThreadHeaderRow({ threadId }: ExperimentalThreadHeaderRowProps) {
  const { context, refresh } = useThreadPilotContext(threadId);
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const navigate = useBbNavigate();

  const [menu, setMenu] = useState<CrewMenuState | null>(null);
  const [showSetupModal, setShowSetupModal] = useState(false);

  const openChildInSidePanel = useCallback(
    (childId: string, childTitle: string) => {
      openCrewSideTab(panel, navigate, childId, childTitle);
    },
    [navigate, panel],
  );

  const toggleChildInSidePanel = useCallback(
    (childId: string, childTitle: string) => {
      toggleCrewSideTab(panel, navigate, childId, childTitle);
    },
    [navigate, panel],
  );

  if (!context || context.kind === "none" || context.kind === "crew") {
    return null;
  }

  if (context.kind === "unconfigured-in-section") {
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Icon name="Compass" className="size-3.5 text-foreground" aria-hidden />
            <span>
              This thread is in{" "}
              <span className="font-medium text-foreground">{context.sectionName}</span> without
              Pilot Docs yet.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowSetupModal(true)}
            className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Set up as Pilot
          </button>
        </div>

        {showSetupModal && (
          <Dialog title="Set up Pilot" onClose={() => setShowSetupModal(false)}>
            <PromoteThreadForm
              threads={[
                {
                  id: context.threadId,
                  title: context.title,
                  projectName: "",
                  providerId: context.providerId,
                },
              ]}
              onClose={() => setShowSetupModal(false)}
              onPromoted={() => {
                setShowSetupModal(false);
                refresh();
              }}
            />
          </Dialog>
        )}
      </>
    );
  }

  const { pilot, docsRoot, docsVault } = context;
  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, pilot.docs, "NOTES.md")
      : null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span
            title={formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}
            className="inline-flex items-center gap-1.5 pr-1 font-medium text-foreground"
          >
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="sm" />
            <span className="max-w-[140px] truncate">{pilot.name}</span>
          </span>

          <span className="text-border" aria-hidden="true">
            |
          </span>

          {pilot.crew.length === 0 ? (
            <span className="text-muted-foreground">No crew threads yet</span>
          ) : (
            pilot.crew.map((c) => {
              const label = c.title || c.id;
              const tabState = getCrewSideTabState(panelTabs, c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={tabState.active}
                  title={
                    tabState.active
                      ? "Showing in side panel · Click to hide · Right-click for split or full screen"
                      : "Click to open in side panel · Right-click for split or full screen"
                  }
                  onClick={() => toggleChildInSidePanel(c.id, label)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                  }}
                  className={`inline-flex max-w-[200px] items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs transition-colors ${
                    tabState.active
                      ? "border-foreground/40 bg-accent font-medium text-foreground"
                      : tabState.open
                        ? "border-border bg-accent/50 text-foreground hover:bg-accent"
                        : "border-border bg-card text-foreground hover:bg-accent"
                  }`}
                >
                  <StatusDot status={c.status} />
                  <span className="truncate">{label}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {docsHref ? (
            <a
              href={docsHref}
              title={`Open ${pilot.docs}/NOTES.md in BB Docs`}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Icon name="FileText" className="size-3" aria-hidden />
              Docs
            </a>
          ) : (
            <button
              type="button"
              onClick={() =>
                navigate.toPluginPanel("pilots", { subPath: `${pilot.threadId}/docs` })
              }
              title={formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Icon name="FileText" className="size-3" aria-hidden />
              Docs
            </button>
          )}
          <button
            type="button"
            onClick={() => panel.toggleTab({ tab: PILOT_CREW_TAB_REF })}
            className="rounded px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Crew ({pilot.crew.length})
          </button>
        </div>
      </div>

      <CrewContextMenu
        menu={menu}
        canOpenInRightPanel
        onClose={() => setMenu(null)}
        onOpenRightPanel={openChildInSidePanel}
        onOpenSplit={(id) => navigate.toThread(id, { split: true })}
        onOpenFull={(id) => navigate.toThread(id)}
      />
    </>
  );
}

/**
 * Right-side panel action tab showing an individual crew thread live beside the Pilot
 * or the Pilots page.
 */
export function CrewChatTab({
  params,
}: ExperimentalPanelTabProps & { params: JsonValue | null }) {
  const navigate = useBbNavigate();
  const { state } = usePilotState();
  const parsed = parseCrewChatParams(params);
  const [menu, setMenu] = useState<CrewMenuState | null>(null);

  if (!parsed) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
        Select a crew thread from the Pilot header, Crew tab, or Pilots page to watch and steer it
        here.
      </div>
    );
  }

  const found = findCrewInState(state, parsed.childThreadId);
  const title = found?.crew.title || parsed.title || parsed.childThreadId;
  const status = found?.crew.status ?? "idle";
  const showProject = Boolean(found && found.pilot.projectIds.length > 1);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({
            x: e.clientX,
            y: e.clientY,
            threadId: parsed.childThreadId,
            title,
          });
        }}
        className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-xs"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <StatusDot status={status} />
          <span className="truncate font-medium text-foreground">{title}</span>
          {showProject && found && <ProjectPill name={found.crew.projectName} />}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title="Open in split pane"
            aria-label="Open in split pane"
            onClick={() => navigate.toThread(parsed.childThreadId, { split: true })}
            className={`${GHOST_BUTTON} h-6 w-6 px-0`}
          >
            <Icon name="Columns2" className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            title="Open full thread"
            aria-label="Open full thread"
            onClick={() => navigate.toThread(parsed.childThreadId)}
            className={`${GHOST_BUTTON} h-6 w-6 px-0`}
          >
            <Icon name="ExternalLink" className="size-3.5" aria-hidden />
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <ThreadChat
          threadId={parsed.childThreadId}
          variant="compact"
          permissionPolicy="editable"
          className="h-full"
        />
      </div>
      <CrewContextMenu
        menu={menu}
        canOpenInRightPanel={false}
        onClose={() => setMenu(null)}
        onOpenSplit={(id) => navigate.toThread(id, { split: true })}
        onOpenFull={(id) => navigate.toThread(id)}
      />
    </div>
  );
}

/**
 * Fixed right-side panel "Crew" tab on Pilot threads — lists crew threads + quick Docs access.
 */
export function PilotCrewTab({ threadId }: ExperimentalThreadTabProps) {
  const { context } = useThreadPilotContext(threadId);
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const navigate = useBbNavigate();
  const [menu, setMenu] = useState<CrewMenuState | null>(null);

  const openChildInSidePanel = useCallback(
    (childId: string, childTitle: string) => {
      openCrewSideTab(panel, navigate, childId, childTitle);
    },
    [navigate, panel],
  );

  if (!context || context.kind !== "pilot") {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        Crew list is available on Pilot threads.
      </div>
    );
  }

  const { pilot, docsRoot, docsVault } = context;
  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, pilot.docs, "NOTES.md")
      : null;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="md" />
            <h3 className="truncate text-sm font-semibold text-foreground">{pilot.name}</h3>
          </div>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {docsHref && (
            <a
              href={docsHref}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
            >
              <Icon name="FileText" className="size-3" aria-hidden />
              Docs
            </a>
          )}
          <button
            type="button"
            onClick={() => navigate.toPluginPanel("pilots", { subPath: pilot.threadId })}
            className="rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
          >
            Manage
          </button>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-foreground">Crew ({pilot.crew.length})</span>
          <span className="text-[11px] text-muted-foreground">Click to open live tab</span>
        </div>

        {pilot.crew.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            No crew threads yet. Ask this Pilot to delegate work and child threads will appear here.
          </div>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border bg-card">
            {pilot.crew.map((c) => {
              const label = c.title || c.id;
              const tabState = getCrewSideTabState(panelTabs, c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => openChildInSidePanel(c.id, label)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                  }}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-accent/60 ${
                    tabState.open ? "bg-accent/35" : ""
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <StatusDot status={c.status} />
                      <span className="truncate text-xs font-medium text-foreground">{label}</span>
                      {pilot.projectIds.length > 1 && <ProjectPill name={c.projectName} />}
                    </div>
                    <div className="mt-0.5 pl-4 text-[11px] text-muted-foreground">
                      {statusLabel(c.status)} · {c.providerId} · {formatRelativeTime(c.updatedAt)}
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {tabState.open ? "Open →" : "Live →"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <CrewContextMenu
        menu={menu}
        canOpenInRightPanel
        onClose={() => setMenu(null)}
        onOpenRightPanel={openChildInSidePanel}
        onOpenSplit={(id) => navigate.toThread(id, { split: true })}
        onOpenFull={(id) => navigate.toThread(id)}
      />
    </div>
  );
}
