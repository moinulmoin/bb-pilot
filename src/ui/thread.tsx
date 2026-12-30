import { useCallback, useEffect, useState, type FormEvent } from "react";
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
import { toast } from "sonner";
import type { PilotSummary, ThreadPilotContext, rpcContract } from "../../server.js";
import { PromoteThreadForm } from "./modals.js";
import {
  CrewContextMenu,
  Dialog,
  GHOST_BUTTON,
  Icon,
  PILOT_CREW_TAB_REF,
  PRIMARY_BUTTON,
  PilotIcon,
  ProjectPill,
  QUIET_BUTTON,
  StatusDot,
  TEXTAREA,
  buildBbDocsHref,
  errorMessage,
  findCrewInState,
  formatDocsPath,
  formatRelativeTime,
  formatTokenCount,
  getCrewSideTabState,
  liveCrewTabStatus,
  openCrewSideTab,
  parseCrewChatParams,
  statusLabel,
  toggleCrewSideTab,
  usePilotState,
  type CrewMenuState,
} from "./shared.js";

function isCrewRunning(status: string): boolean {
  return status === "active" || status === "running" || status === "starting";
}

function partitionCrew(crew: PilotSummary["crew"]) {
  const needsYou: PilotSummary["crew"] = [];
  const running: PilotSummary["crew"] = [];
  const idle: PilotSummary["crew"] = [];
  for (const c of crew) {
    if (c.needsAttention) needsYou.push(c);
    else if (isCrewRunning(c.status)) running.push(c);
    else idle.push(c);
  }
  return { needsYou, running, idle };
}

interface SharedThreadContextEntry {
  value: ThreadPilotContext | null;
  seq: number;
  lastTriggeredAt: number;
  inflight: Promise<void> | null;
  listeners: Set<() => void>;
}

// Single shared cache per threadId so header and side-panel tabs deduplicate getThreadContext RPCs.
const threadContextStore = new Map<string, SharedThreadContextEntry>();

function getOrCreateContextEntry(threadId: string): SharedThreadContextEntry {
  let entry = threadContextStore.get(threadId);
  if (!entry) {
    entry = { value: null, seq: 0, lastTriggeredAt: 0, inflight: null, listeners: new Set() };
    threadContextStore.set(threadId, entry);
  }
  return entry;
}

function fetchSharedThreadContext(
  rpc: ReturnType<typeof useRpc<typeof rpcContract>>,
  threadId: string,
  force = false,
): void {
  const entry = getOrCreateContextEntry(threadId);
  const now = Date.now();
  if (entry.inflight && (!force || now - entry.lastTriggeredAt < 50)) return;
  entry.lastTriggeredAt = now;
  const requestSeq = ++entry.seq;
  const run = rpc
    .call("getThreadContext", { threadId })
    .then((res) => {
      if (entry.seq !== requestSeq) return;
      entry.value = res;
      for (const notify of entry.listeners) notify();
    })
    .catch(() => {
      if (entry.seq !== requestSeq) return;
      entry.value = { kind: "none" };
      for (const notify of entry.listeners) notify();
    })
    .finally(() => {
      if (entry.seq === requestSeq) entry.inflight = null;
    });
  entry.inflight = run;
}

function useThreadPilotContext(threadId: string | null): {
  context: ThreadPilotContext | null;
  refresh: () => void;
} {
  const rpc = useRpc<typeof rpcContract>();
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!threadId) return;
    const entry = getOrCreateContextEntry(threadId);
    const notify = () => setTick((t) => t + 1);
    entry.listeners.add(notify);
    if (entry.value === null) {
      fetchSharedThreadContext(rpc, threadId);
    }
    return () => {
      entry.listeners.delete(notify);
      if (entry.listeners.size === 0) {
        threadContextStore.delete(threadId);
      }
    };
  }, [rpc, threadId]);

  useRealtime("pilots:changed", () => {
    if (!threadId) return;
    fetchSharedThreadContext(rpc, threadId, true);
  });

  const refresh = useCallback(() => {
    if (!threadId) return;
    fetchSharedThreadContext(rpc, threadId, true);
  }, [rpc, threadId]);

  if (!threadId) return { context: { kind: "none" }, refresh };
  const value = threadContextStore.get(threadId)?.value ?? null;
  return { context: value, refresh };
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
 * Slim header row shown inside a Pilot thread (live crew strip + context health + fresh session + Docs jump)
 * or an unconfigured thread sitting in the Pilots section (one-click setup).
 */
export function PilotThreadHeaderRow({ threadId }: ExperimentalThreadHeaderRowProps) {
  const { context, refresh } = useThreadPilotContext(threadId);
  const rpc = useRpc<typeof rpcContract>();
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const navigate = useBbNavigate();

  const [menu, setMenu] = useState<CrewMenuState | null>(null);
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [showRolloverModal, setShowRolloverModal] = useState(false);
  const [handoffNote, setHandoffNote] = useState("");
  const [rollingOver, setRollingOver] = useState(false);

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
        <div className="@container w-full min-w-0 overflow-hidden border-b border-border bg-muted/40 text-xs">
          <div className="flex h-9 items-center justify-between gap-2 px-3 @md:px-4">
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <Icon name="Compass" className="size-3.5 shrink-0 text-foreground" aria-hidden />
              <span className="truncate">
                This thread is in{" "}
                <span className="font-medium text-foreground">{context.sectionName}</span> without
                Pilot Docs yet.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowSetupModal(true)}
              className="shrink-0 whitespace-nowrap rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              Set up as Pilot
            </button>
          </div>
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

  const { pilot, docsRoot, docsVault, contextUsage } = context;
  const { needsYou, running, idle } = partitionCrew(pilot.crew);
  const orderedCrew = [...needsYou, ...running, ...idle];
  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, pilot.docs, "NOTES.md")
      : null;
  const highContext = Boolean(contextUsage && contextUsage.percent >= 70);

  const handleRollover = async (e: FormEvent) => {
    e.preventDefault();
    setRollingOver(true);
    try {
      const res = await rpc.call("rolloverPilot", {
        threadId: pilot.threadId,
        ...(handoffNote.trim() ? { handoffNote: handoffNote.trim() } : {}),
      });
      setShowRolloverModal(false);
      setHandoffNote("");
      toast.success(
        res.reparentedCrewCount > 0
          ? `Fresh session ready · ${res.reparentedCrewCount} crew thread(s) carried over`
          : "Fresh session ready",
      );
      navigate.toThread(res.newThreadId);
    } catch (err) {
      toast.error(errorMessage(err, "Could not start a fresh session."));
    } finally {
      setRollingOver(false);
    }
  };

  return (
    <>
      <div className="@container w-full min-w-0 overflow-hidden border-b border-border bg-muted/25 text-xs">
        <div className="flex h-9 items-center gap-2 px-3 @md:px-4">
          <span
            title={
              pilot.description
                ? `${pilot.description} · ${formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}`
                : formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)
            }
            className="hidden shrink-0 items-center gap-1.5 pr-1 font-medium text-foreground @md:inline-flex"
          >
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="sm" />
            <span className="max-w-[140px] truncate">{pilot.name}</span>
          </span>

          <span className="hidden shrink-0 text-border @md:inline" aria-hidden="true">
            |
          </span>

          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {orderedCrew.length === 0 ? (
              <span className="truncate whitespace-nowrap text-muted-foreground">
                No crew threads yet
              </span>
            ) : (
              orderedCrew.map((c) => {
                const label = c.title || c.id;
                const tabState = getCrewSideTabState(panelTabs, c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={tabState.active}
                    title={
                      c.needsAttention
                        ? `Needs you: ${c.attentionLabel ?? "Waiting"} · Click to open in side panel`
                        : tabState.active
                          ? "Showing in side panel · Click to hide · Right-click for split or full screen"
                          : "Click to open in side panel · Right-click for split or full screen"
                    }
                    onClick={() => toggleChildInSidePanel(c.id, label)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                    }}
                    className={`inline-flex max-w-[150px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs transition-colors @md:max-w-[190px] ${
                      c.needsAttention
                        ? "border-amber-500/45 bg-amber-500/10 font-medium text-foreground hover:bg-amber-500/20"
                        : tabState.active
                          ? "border-foreground/40 bg-accent font-medium text-foreground"
                          : tabState.open
                            ? "border-border bg-accent/50 text-foreground hover:bg-accent"
                            : "border-border bg-card text-foreground hover:bg-accent"
                    }`}
                  >
                    {c.needsAttention ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-amber-500"
                        aria-hidden="true"
                      />
                    ) : (
                      <StatusDot status={c.status} />
                    )}
                    <span className="truncate">{label}</span>
                  </button>
                );
              })
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5 border-l border-border/60 pl-1.5 @md:gap-1 @md:pl-2">
            {contextUsage && (
              <button
                type="button"
                onClick={() => setShowRolloverModal(true)}
                title={`${formatTokenCount(contextUsage.usedTokens)} / ${formatTokenCount(contextUsage.modelContextWindow)} tokens used (${contextUsage.percent}%). Click to roll into a fresh session.`}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] transition-colors @md:px-2 ${
                  highContext
                    ? "bg-amber-500/15 font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <Icon name="RefreshCw" className="size-3 shrink-0" aria-hidden />
                {contextUsage.percent}%
              </button>
            )}
            {!contextUsage && (
              <button
                type="button"
                onClick={() => setShowRolloverModal(true)}
                title="Start a fresh session with updated Pilot Docs and active crew carried over"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground @md:px-2"
              >
                <Icon name="RefreshCw" className="size-3 shrink-0" aria-hidden />
                Fresh
              </button>
            )}
            {docsHref ? (
              <a
                href={docsHref}
                title={`Open ${pilot.docs}/NOTES.md in BB Docs`}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground @md:px-2"
              >
                <Icon name="FileText" className="size-3 shrink-0" aria-hidden />
                Docs
              </a>
            ) : (
              <button
                type="button"
                onClick={() =>
                  navigate.toPluginPanel("pilots", { subPath: `${pilot.threadId}/docs` })
                }
                title={formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground @md:px-2"
              >
                <Icon name="FileText" className="size-3 shrink-0" aria-hidden />
                Docs
              </button>
            )}
            <button
              type="button"
              onClick={() => panel.toggleTab({ tab: PILOT_CREW_TAB_REF })}
              className="whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground @md:px-2"
            >
              Crew ({pilot.crew.length})
            </button>
          </div>
        </div>
      </div>

      {showRolloverModal && (
        <Dialog title="Start fresh session" onClose={() => !rollingOver && setShowRolloverModal(false)}>
          <form onSubmit={(e) => void handleRollover(e)} className="space-y-4 px-5 pb-5 pt-1">
            <p className="text-sm text-muted-foreground">
              Starts a clean session for <span className="font-medium text-foreground">{pilot.name}</span>{" "}
              with your latest <span className="font-mono text-xs">PILOT.md</span> and{" "}
              <span className="font-mono text-xs">NOTES.md</span> loaded automatically.
              {pilot.crew.length > 0
                ? ` All ${pilot.crew.length} active crew thread(s) move over, and this session archives to BB history.`
                : " This session archives cleanly to BB history."}
            </p>
            <textarea
              aria-label="Handoff note (optional)"
              value={handoffNote}
              onChange={(e) => setHandoffNote(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="Optional handoff note to carry into the fresh session…"
              className={TEXTAREA}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={rollingOver}
                onClick={() => setShowRolloverModal(false)}
                className={QUIET_BUTTON}
              >
                Cancel
              </button>
              <button type="submit" disabled={rollingOver} className={PRIMARY_BUTTON}>
                {rollingOver ? "Rolling over…" : "Start fresh session"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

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

      {(() => {
        const { needsYou, running, idle } = partitionCrew(pilot.crew);
        const sections = [
          {
            key: "needs-you",
            label: `Needs you (${needsYou.length})`,
            rows: needsYou,
            highlight: true,
          },
          {
            key: "running",
            label: `In progress (${running.length})`,
            rows: running,
            highlight: false,
          },
          {
            key: "idle",
            label: `Idle (${idle.length})`,
            rows: idle,
            highlight: false,
          },
        ].filter((s) => s.rows.length > 0);

        if (pilot.crew.length === 0) {
          return (
            <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              No crew threads yet. Ask this Pilot to delegate work and child threads will appear here.
            </div>
          );
        }

        return (
          <div className="space-y-3">
            {sections.map((section) => (
              <div key={section.key} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span
                    className={`text-xs font-medium ${
                      section.highlight
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-foreground"
                    }`}
                  >
                    {section.label}
                  </span>
                  <span className="text-[11px] text-muted-foreground">Click to open live</span>
                </div>
                <div
                  className={`divide-y rounded-lg border bg-card ${
                    section.highlight
                      ? "divide-amber-500/20 border-amber-500/40"
                      : "divide-border border-border"
                  }`}
                >
                  {section.rows.map((c) => {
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
                            {c.needsAttention ? (
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-amber-500"
                                aria-hidden="true"
                              />
                            ) : (
                              <StatusDot status={c.status} />
                            )}
                            <span className="truncate text-xs font-medium text-foreground">
                              {label}
                            </span>
                            {pilot.projectIds.length > 1 && <ProjectPill name={c.projectName} />}
                          </div>
                          {c.needsAttention && c.attentionLabel ? (
                            <div className="mt-0.5 truncate pl-4 text-[11px] text-amber-700 dark:text-amber-300">
                              {c.attentionLabel}
                            </div>
                          ) : (
                            <div className="mt-0.5 pl-4 text-[11px] text-muted-foreground">
                              {statusLabel(c.status)} · {c.providerId} ·{" "}
                              {formatRelativeTime(c.updatedAt)}
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {tabState.open ? "Open →" : "Live →"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        );
      })()}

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
