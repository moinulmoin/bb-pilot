import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ThreadChat,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel as useAppPanel,
  experimental_usePanelTabs as usePanelTabs,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalPanelSurface,
  type ExperimentalPanelTabProps,
  type ExperimentalTabPresentation,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
  type ExperimentalThreadInfoProps,
  type ExperimentalThreadTabProps,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { PilotSummary, ThreadPilotContext, rpcContract } from "../../server.js";

type CrewThreadSummary = PilotSummary["crew"][number];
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

export const TOP_RECENT_CREW_LIMIT = 5;

function isCrewRunning(status: string): boolean {
  return status === "active" || status === "running" || status === "starting";
}

export function partitionCrew(crew: PilotSummary["crew"]) {
  const needsYou: PilotSummary["crew"] = [];
  const running: PilotSummary["crew"] = [];
  const idle: PilotSummary["crew"] = [];
  for (const c of crew) {
    if (c.needsAttention) needsYou.push(c);
    else if (isCrewRunning(c.status)) running.push(c);
    else idle.push(c);
  }
  needsYou.sort((a, b) => b.updatedAt - a.updatedAt);
  running.sort((a, b) => b.updatedAt - a.updatedAt);
  idle.sort((a, b) => b.updatedAt - a.updatedAt);
  return { needsYou, running, idle };
}

interface SharedThreadContextEntry {
  value: ThreadPilotContext | null;
  seq: number;
  lastTriggeredAt: number;
  inflight: Promise<void> | null;
  listeners: Set<() => void>;
}

// Single shared cache per threadId so context banner, card, info, and side-panel tabs deduplicate RPCs.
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

function RolloverSessionModal({
  pilot,
  onClose,
}: {
  pilot: PilotSummary;
  onClose: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [handoffNote, setHandoffNote] = useState("");
  const [rollingOver, setRollingOver] = useState(false);

  const handleRollover = async (e: FormEvent) => {
    e.preventDefault();
    setRollingOver(true);
    try {
      const res = await rpc.call("rolloverPilot", {
        threadId: pilot.threadId,
        ...(handoffNote.trim() ? { handoffNote: handoffNote.trim() } : {}),
      });
      onClose();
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
    <Dialog title="Start fresh session" onClose={() => !rollingOver && onClose()}>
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
            onClick={onClose}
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
  );
}

/**
 * Visibility hook for the above-composer live strip (`experimental_threadContextItem.banner`).
 * Zero pixels when all crew are idle — shows ONLY while crew are running, needing attention,
 * or for an unconfigured thread sitting in the Pilots section.
 */
export function usePilotBannerVisible({ threadId }: ExperimentalThreadContextSegmentInput): boolean {
  const { context } = useThreadPilotContext(threadId);
  if (!context || context.kind === "none" || context.kind === "crew") return false;
  if (context.kind === "unconfigured-in-section") return true;
  const { needsYou, running } = partitionCrew(context.pilot.crew);
  return needsYou.length > 0 || running.length > 0;
}

/**
 * Calm single-line live crew strip above the composer (Capy `CaptainLiveLine` pattern).
 * Only renders running & attention-needing crew; clicking any chip opens it in the right panel.
 */
export function PilotLiveBannerSummary({
  threadId,
  isExpanded,
  onToggle,
  toggleRef,
}: ExperimentalThreadContextSegmentProps) {
  const { context } = useThreadPilotContext(threadId);
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const navigate = useBbNavigate();

  if (!context || context.kind === "none" || context.kind === "crew") return null;

  if (context.kind === "unconfigured-in-section") {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Icon name="Compass" className="size-3.5 shrink-0 text-foreground" aria-hidden />
        <span className="truncate">
          In <span className="font-medium text-foreground">{context.sectionName}</span> without Pilot
          Docs
        </span>
      </div>
    );
  }

  const { pilot } = context;
  const { needsYou, running } = partitionCrew(pilot.crew);
  const liveCrew = [...needsYou, ...running];
  if (liveCrew.length === 0) return null;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <button
        ref={toggleRef}
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        title="Show Pilot controls"
        className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Icon name="Compass" className="size-3 shrink-0" aria-hidden />
        {needsYou.length > 0 ? (
          <span className="text-amber-700 dark:text-amber-300">
            {needsYou.length} need{needsYou.length === 1 ? "s" : ""} you
          </span>
        ) : (
          <span>{running.length} running</span>
        )}
      </button>

      {liveCrew.slice(0, 4).map((c) => {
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
                : "Running · Click to open live in side panel"
            }
            onClick={() => toggleCrewSideTab(panel, navigate, c.id, label)}
            className={`inline-flex max-w-[160px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
              c.needsAttention
                ? "border-amber-500/45 bg-amber-500/10 font-medium text-foreground hover:bg-amber-500/20"
                : tabState.active
                  ? "border-foreground/40 bg-accent font-medium text-foreground"
                  : "border-border bg-card text-foreground hover:bg-accent"
            }`}
          >
            {c.needsAttention ? (
              <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
            ) : (
              <StatusDot status={c.status} />
            )}
            <span className="truncate">{label}</span>
          </button>
        );
      })}
      {liveCrew.length > 4 && (
        <button
          type="button"
          onClick={() => panel.toggleTab({ tab: PILOT_CREW_TAB_REF })}
          className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          +{liveCrew.length - 4} more
        </button>
      )}
    </div>
  );
}

export function PilotLiveBannerAction({ threadId }: ExperimentalThreadContextSegmentProps) {
  const { context, refresh } = useThreadPilotContext(threadId);
  const panel = useAppPanel();
  const [showSetupModal, setShowSetupModal] = useState(false);

  if (!context || context.kind === "none" || context.kind === "crew") return null;

  if (context.kind === "unconfigured-in-section") {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowSetupModal(true)}
          className="shrink-0 whitespace-nowrap rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:opacity-90"
        >
          Set up Pilot
        </button>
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

  return (
    <button
      type="button"
      onClick={() => panel.toggleTab({ tab: PILOT_CREW_TAB_REF })}
      className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      Crew ({context.pilot.crew.length})
    </button>
  );
}

export function PilotLiveBannerDetails({
  threadId,
  isExpanded,
  onToggle,
  collapseRef,
}: ExperimentalThreadContextSegmentProps) {
  const { context } = useThreadPilotContext(threadId);
  const navigate = useBbNavigate();
  const panel = useAppPanel();
  const [showRollover, setShowRollover] = useState(false);

  if (!isExpanded || !context || context.kind !== "pilot") return null;

  const { pilot, docsVault, contextUsage } = context;
  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, pilot.docs, "NOTES.md")
      : null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {docsHref ? (
            <a
              href={docsHref}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground hover:bg-accent"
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
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground hover:bg-accent"
            >
              <Icon name="FileText" className="size-3" aria-hidden />
              Docs
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRollover(true)}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground hover:bg-accent"
          >
            <Icon name="RefreshCw" className="size-3" aria-hidden />
            {contextUsage ? `Fresh session (${contextUsage.percent}%)` : "Fresh session"}
          </button>
          <button
            type="button"
            onClick={() => panel.toggleTab({ tab: PILOT_CREW_TAB_REF })}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-foreground hover:bg-accent"
          >
            <Icon name="Compass" className="size-3" aria-hidden />
            Open Crew tab
          </button>
        </div>
        <button
          ref={collapseRef}
          type="button"
          onClick={onToggle}
          className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          Hide
        </button>
      </div>
      {showRollover && (
        <RolloverSessionModal pilot={pilot} onClose={() => setShowRollover(false)} />
      )}
    </>
  );
}

/**
 * Calm T3-style Thread Details card section (`experimental_threadContextItem.card.section`
 * and `experimental_threadInfoSection` for mobile/narrow Info tab).
 * Keeps Pilot Docs, active + top-5 recent crew, context rollover, and Lineage in ONE quiet place.
 */
export function PilotContextCardSection({
  threadId,
}: ExperimentalThreadContextCardProps | ExperimentalThreadInfoProps) {
  const { context, refresh } = useThreadPilotContext(threadId);
  const rpc = useRpc<typeof rpcContract>();
  const panel = useAppPanel();
  const navigate = useBbNavigate();

  const [showRollover, setShowRollover] = useState(false);
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [showLineage, setShowLineage] = useState(false);
  const [settling, setSettling] = useState(false);

  if (!context || context.kind === "none" || context.kind === "crew") return null;

  if (context.kind === "unconfigured-in-section") {
    return (
      <>
        <InfoSection label="Pilot">
          <ThreadContextCardRow
            icon="Compass"
            label="Set up as Pilot"
            trailing={context.sectionName}
            onClick={() => setShowSetupModal(true)}
          />
        </InfoSection>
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
  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, pilot.docs, "NOTES.md")
      : null;

  const handleSettleFinished = async () => {
    setSettling(true);
    try {
      const res = await rpc.call("settleFinishedCrew", {
        pilotThreadId: pilot.threadId,
        keepRecent: 0,
      });
      if (res.settledIds.length > 0) {
        toast.success(`Settled ${res.settledIds.length} finished crew thread(s)`);
      } else {
        toast.info("No finished crew threads to settle.");
      }
      refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Could not settle finished crew threads."));
    } finally {
      setSettling(false);
    }
  };

  return (
    <>
      <InfoSection
        label="Pilot"
        trailing={
          idle.length > 0 ? (
            <button
              type="button"
              disabled={settling}
              onClick={() => void handleSettleFinished()}
              title="Archive finished idle crew threads out of active lists"
              className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {settling ? "Settling…" : "Settle idle"}
            </button>
          ) : undefined
        }
      >
        <ThreadContextCardRow
          leading={<Icon name="FileText" className="size-3.5 text-muted-foreground" aria-hidden />}
          label="Pilot Docs"
          trailing={pilot.docs}
          title={formatDocsPath(pilot.docsDir, docsRoot, pilot.docs)}
          onClick={() => {
            if (docsHref) {
              window.location.assign(docsHref);
            } else {
              navigate.toPluginPanel("pilots", { subPath: `${pilot.threadId}/docs` });
            }
          }}
        />

        <ThreadContextCardRow
          leading={<Icon name="RefreshCw" className="size-3.5 text-muted-foreground" aria-hidden />}
          label="Fresh session"
          trailing={contextUsage ? `${contextUsage.percent}%` : "Roll over"}
          title={
            contextUsage
              ? `${formatTokenCount(contextUsage.usedTokens)} / ${formatTokenCount(contextUsage.modelContextWindow)} tokens used (${contextUsage.percent}%)`
              : "Roll into a fresh session with updated Pilot Docs and crew carried over"
          }
          onClick={() => setShowRollover(true)}
        />

        <ThreadContextCardRow
          leading={<Icon name="Compass" className="size-3.5 text-muted-foreground" aria-hidden />}
          label="Crew panel"
          trailing={
            needsYou.length > 0
              ? `${needsYou.length} need you`
              : running.length > 0
                ? `${running.length} running`
                : `${pilot.crew.length} active`
          }
          title="Open Crew tab beside this Pilot (recent top 5, Settle, and Settled history)"
          onClick={() => panel.toggleTab({ tab: PILOT_CREW_TAB_REF })}
        />

        {needsYou.map((c) => {
          const label = c.title || c.id;
          return (
            <ThreadContextCardRow
              key={c.id}
              leading={<span className="size-1.5 rounded-full bg-amber-500" aria-hidden="true" />}
              label={label}
              trailing="Needs you"
              title={`${label} · ${c.attentionLabel ?? "Needs you"} · Click to open in side panel`}
              onClick={() => openCrewSideTab(panel, navigate, c.id, label)}
            />
          );
        })}

        {pilot.previousSessionIds.length > 0 && (
          <>
            <ThreadContextCardRow
              leading={<Icon name="Clock" className="size-3.5 text-muted-foreground" aria-hidden />}
              label="Previous sessions"
              trailing={`${pilot.previousSessionIds.length}`}
              onClick={() => setShowLineage((v) => !v)}
            />
            {showLineage &&
              [...pilot.previousSessionIds].reverse().map((prevId, idx) => (
                <ThreadContextCardRow
                  key={prevId}
                  leading={
                    <Icon name="ExternalLink" className="size-3 text-muted-foreground" aria-hidden />
                  }
                  label={`Session #${pilot.previousSessionIds.length - idx}`}
                  trailing={prevId.slice(0, 10)}
                  title={`Open previous Pilot session ${prevId}`}
                  onClick={() => navigate.toThread(prevId)}
                />
              ))}
          </>
        )}
      </InfoSection>

      {showRollover && (
        <RolloverSessionModal pilot={pilot} onClose={() => setShowRollover(false)} />
      )}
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
        Select a crew thread from the Crew tab, sidebar, or Pilots page to watch and steer it here.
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
 * Fixed right-side panel "Crew" tab on Pilot threads — lists active + top-5 recent crew,
 * 1-click Settle, lazy-loaded Settled history, and Rollover Lineage.
 */
export function PilotCrewTab({ threadId }: ExperimentalThreadTabProps) {
  const { context, refresh } = useThreadPilotContext(threadId);
  const rpc = useRpc<typeof rpcContract>();
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const navigate = useBbNavigate();

  const [menu, setMenu] = useState<CrewMenuState | null>(null);
  const [showAllIdle, setShowAllIdle] = useState(false);
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [settlingAll, setSettlingAll] = useState(false);

  const [settledOpen, setSettledOpen] = useState(false);
  const [settledLoading, setSettledLoading] = useState(false);
  const [settledCrew, setSettledCrew] = useState<CrewThreadSummary[] | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const [lineageOpen, setLineageOpen] = useState(false);
  const [showRollover, setShowRollover] = useState(false);

  const openChildInSidePanel = useCallback(
    (childId: string, childTitle: string) => {
      openCrewSideTab(panel, navigate, childId, childTitle);
    },
    [navigate, panel],
  );

  const loadSettled = useCallback(
    async (pilotId: string) => {
      setSettledLoading(true);
      try {
        const res = await rpc.call("listSettledCrew", { pilotThreadId: pilotId, limit: 50 });
        setSettledCrew(res.crew);
      } catch (err) {
        toast.error(errorMessage(err, "Could not load settled crew threads."));
      } finally {
        setSettledLoading(false);
      }
    },
    [rpc],
  );

  useEffect(() => {
    if (settledOpen && context?.kind === "pilot") {
      void loadSettled(context.pilot.threadId);
    }
  }, [settledOpen, context?.kind === "pilot" ? context.pilot.threadId : null, loadSettled]);

  if (!context || context.kind !== "pilot") {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        Crew list is available on Pilot threads.
      </div>
    );
  }

  const { pilot, docsRoot, docsVault, contextUsage } = context;
  const docsHref =
    docsVault.connected && docsVault.vaultId
      ? buildBbDocsHref(docsVault.vaultId, pilot.docs, "NOTES.md")
      : null;

  const { needsYou, running, idle } = partitionCrew(pilot.crew);
  const displayedIdle = showAllIdle ? idle : idle.slice(0, TOP_RECENT_CREW_LIMIT);
  const hiddenIdleCount = Math.max(0, idle.length - displayedIdle.length);

  const handleSettleOne = async (crewId: string) => {
    setSettlingId(crewId);
    try {
      await rpc.call("settleCrew", { threadId: crewId });
      toast.success("Crew thread settled");
      refresh();
      if (settledOpen) void loadSettled(pilot.threadId);
    } catch (err) {
      toast.error(errorMessage(err, "Could not settle crew thread."));
    } finally {
      setSettlingId(null);
    }
  };

  const handleSettleAllFinished = async () => {
    setSettlingAll(true);
    try {
      const res = await rpc.call("settleFinishedCrew", {
        pilotThreadId: pilot.threadId,
        keepRecent: 0,
      });
      if (res.settledIds.length > 0) {
        toast.success(`Settled ${res.settledIds.length} finished crew thread(s)`);
      } else {
        toast.info("No finished crew threads to settle.");
      }
      refresh();
      if (settledOpen) void loadSettled(pilot.threadId);
    } catch (err) {
      toast.error(errorMessage(err, "Could not settle finished crew threads."));
    } finally {
      setSettlingAll(false);
    }
  };

  const handleUnsettle = async (crewId: string) => {
    setRestoringId(crewId);
    try {
      await rpc.call("unsettleCrew", { threadId: crewId });
      toast.success("Crew thread restored to active");
      refresh();
      void loadSettled(pilot.threadId);
    } catch (err) {
      toast.error(errorMessage(err, "Could not restore crew thread."));
    } finally {
      setRestoringId(null);
    }
  };

  const sections = [
    {
      key: "needs-you",
      label: `Needs you (${needsYou.length})`,
      rows: needsYou,
      highlight: true,
      canSettle: false,
    },
    {
      key: "running",
      label: `In progress (${running.length})`,
      rows: running,
      highlight: false,
      canSettle: false,
    },
    {
      key: "recent",
      label: `Recent (${idle.length})`,
      rows: displayedIdle,
      highlight: false,
      canSettle: true,
    },
  ].filter((s) => s.rows.length > 0);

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
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowRollover(true)}
            title={
              contextUsage
                ? `${formatTokenCount(contextUsage.usedTokens)} / ${formatTokenCount(contextUsage.modelContextWindow)} tokens (${contextUsage.percent}%) · Start fresh session`
                : "Start a fresh session with updated Pilot Docs"
            }
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
          >
            <Icon name="RefreshCw" className="size-3" aria-hidden />
            {contextUsage ? `${contextUsage.percent}%` : "Fresh"}
          </button>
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

      {pilot.crew.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          No active crew threads. Ask this Pilot to delegate work and child threads will appear here.
        </div>
      ) : (
        <div className="space-y-3">
          {sections.map((section) => (
            <div key={section.key} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-xs font-medium ${
                    section.highlight
                      ? "text-amber-700 dark:text-amber-300"
                      : "text-foreground"
                  }`}
                >
                  {section.label}
                </span>
                {section.canSettle && idle.length > 0 ? (
                  <button
                    type="button"
                    disabled={settlingAll}
                    onClick={() => void handleSettleAllFinished()}
                    className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                  >
                    {settlingAll ? "Settling…" : "Settle finished"}
                  </button>
                ) : (
                  <span className="text-[11px] text-muted-foreground">Opens beside</span>
                )}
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
                    <div
                      key={c.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                      }}
                      className={`group flex w-full items-center justify-between gap-2 px-3 py-2.5 transition-colors hover:bg-accent/60 ${
                        tabState.open ? "bg-accent/35" : ""
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => openChildInSidePanel(c.id, label)}
                        className="min-w-0 flex-1 text-left"
                      >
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
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {section.canSettle && (
                          <button
                            type="button"
                            disabled={settlingId === c.id}
                            onClick={() => void handleSettleOne(c.id)}
                            title="Settle (archive out of active lists)"
                            className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                          >
                            {settlingId === c.id ? "…" : "Settle"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openChildInSidePanel(c.id, label)}
                          className="text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          {tabState.open ? "Open →" : "Live →"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {section.key === "recent" && hiddenIdleCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllIdle(true)}
                  className="w-full rounded-md py-1 text-center text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  Show {hiddenIdleCount} more
                </button>
              )}
              {section.key === "recent" && showAllIdle && idle.length > TOP_RECENT_CREW_LIMIT && (
                <button
                  type="button"
                  onClick={() => setShowAllIdle(false)}
                  className="w-full rounded-md py-1 text-center text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  Show top {TOP_RECENT_CREW_LIMIT}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="space-y-1.5 border-t border-border/70 pt-3">
        <button
          type="button"
          onClick={() => setSettledOpen((v) => !v)}
          className="flex w-full items-center justify-between text-left text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <span className="inline-flex items-center gap-1.5">
            <Icon
              name={settledOpen ? "ChevronDown" : "ChevronRight"}
              className="size-3.5"
              aria-hidden
            />
            Settled crew
            {settledCrew ? ` (${settledCrew.length})` : ""}
          </span>
          {settledOpen && settledLoading && <span className="text-[11px]">Loading…</span>}
        </button>

        {settledOpen && settledCrew && settledCrew.length === 0 && !settledLoading && (
          <p className="pl-5 text-[11px] text-muted-foreground">No settled crew threads yet.</p>
        )}

        {settledOpen && settledCrew && settledCrew.length > 0 && (
          <div className="divide-y divide-border rounded-lg border border-border bg-card/60">
            {settledCrew.map((c) => {
              const label = c.title || c.id;
              return (
                <div
                  key={c.id}
                  className="group flex items-center justify-between gap-2 px-3 py-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => openChildInSidePanel(c.id, label)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-foreground/85">{label}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {c.providerId} · {formatRelativeTime(c.updatedAt)}
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={restoringId === c.id}
                    onClick={() => void handleUnsettle(c.id)}
                    className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                  >
                    {restoringId === c.id ? "…" : "Restore"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {pilot.previousSessionIds.length > 0 && (
        <div className="space-y-1.5 border-t border-border/70 pt-3">
          <button
            type="button"
            onClick={() => setLineageOpen((v) => !v)}
            className="flex w-full items-center justify-between text-left text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <Icon
                name={lineageOpen ? "ChevronDown" : "ChevronRight"}
                className="size-3.5"
                aria-hidden
              />
              Previous sessions ({pilot.previousSessionIds.length})
            </span>
          </button>
          {lineageOpen && (
            <div className="divide-y divide-border rounded-lg border border-border bg-card/60">
              {[...pilot.previousSessionIds].reverse().map((prevId, idx) => (
                <button
                  key={prevId}
                  type="button"
                  onClick={() => navigate.toThread(prevId)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-accent/60"
                >
                  <span className="text-foreground">
                    Session #{pilot.previousSessionIds.length - idx}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {prevId.slice(0, 12)} →
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {showRollover && (
        <RolloverSessionModal pilot={pilot} onClose={() => setShowRollover(false)} />
      )}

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
