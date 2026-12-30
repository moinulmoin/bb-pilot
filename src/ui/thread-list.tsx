import { useCallback, useMemo, useState, type MouseEvent } from "react";
import {
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadRowMetadata as ThreadRowMetadata,
  experimental_useAppPanel as useAppPanel,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useRpc,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { PilotSummary, rpcContract } from "../../server.js";
import {
  Icon,
  PilotIcon,
  StatusDot,
  errorMessage,
  formatRelativeTime,
  openCrewSideTab,
  openPilotModal,
  sortPilots,
  usePilotState,
} from "./shared.js";
import { TOP_RECENT_CREW_LIMIT, partitionCrew } from "./thread.js";

function isBusyThread(thread: PluginSidebarThread): boolean {
  return (
    thread.status === "active" ||
    thread.status === "starting" ||
    thread.status === "stopping" ||
    thread.runtimeStatus === "provisioning" ||
    thread.runtimeStatus === "waiting-for-host"
  );
}

function isAttentionThread(thread: PluginSidebarThread): boolean {
  return (
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input" ||
    thread.status === "error"
  );
}

function StandardThreadRow({
  thread,
  activeThreadId,
  onNavigate,
}: {
  thread: PluginSidebarThread;
  activeThreadId: string | null;
  onNavigate: () => void;
}) {
  const navigate = useBbNavigate();
  const { splitProps } = useSidebarThreadSplit(thread.id);
  const isActive = activeThreadId === thread.id;
  const attention = isAttentionThread(thread);
  const busy = isBusyThread(thread);

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate.toThread(thread.id);
    onNavigate();
  };

  return (
    <ThreadActionsContextMenu thread={thread}>
      <a
        href={thread.href}
        data-sidebar-thread-id={thread.id}
        onClick={handleClick}
        {...splitProps}
        className={`group flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent ${
          isActive ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground"
        }`}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {attention ? (
            <span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />
          ) : busy ? (
            <StatusDot status="running" />
          ) : thread.isUnread ? (
            <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
          ) : (
            <span className="size-1.5 rounded-full bg-muted-foreground/30" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span
              className={`truncate text-[13px] leading-snug ${
                thread.isUnread && !isActive ? "font-semibold text-foreground" : ""
              }`}
            >
              {thread.displayTitle}
            </span>
            {thread.isPinned && (
              <Icon
                name="Pin"
                className="size-3 shrink-0 text-muted-foreground/70"
                aria-hidden
              />
            )}
          </div>
          <ThreadRowMetadata thread={thread} />
        </div>
      </a>
    </ThreadActionsContextMenu>
  );
}

function PilotListItem({
  pilot,
  activeThreadId,
  expanded,
  onToggleExpand,
  onNavigate,
}: {
  pilot: PilotSummary;
  activeThreadId: string | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onNavigate: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const panel = useAppPanel();
  const { splitProps } = useSidebarThreadSplit(pilot.threadId);
  const [showAllIdle, setShowAllIdle] = useState(false);
  const [settlingId, setSettlingId] = useState<string | null>(null);

  const isActive = activeThreadId === pilot.threadId;
  const { needsYou, running, idle } = useMemo(() => partitionCrew(pilot.crew), [pilot.crew]);
  const visibleIdle = showAllIdle ? idle : idle.slice(0, TOP_RECENT_CREW_LIMIT);
  const visibleCrew = [...needsYou, ...running, ...visibleIdle];
  const hiddenIdleCount = Math.max(0, idle.length - visibleIdle.length);

  const attentionCount = needsYou.length + (pilot.needsAttention ? 1 : 0);
  const attentionBadge = attentionCount > 99 ? "99+" : String(attentionCount);
  const secondaryLine =
    needsYou[0]?.attentionLabel
      ? `Needs you: ${needsYou[0].attentionLabel}`
      : pilot.needsAttention && pilot.attentionLabel
        ? pilot.attentionLabel
        : running.length > 0
          ? `${running.length} crew running`
          : null;

  const handleSettle = async (e: MouseEvent, crewId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setSettlingId(crewId);
    try {
      await rpc.call("settleCrew", { threadId: crewId });
      toast.success("Crew thread settled");
    } catch (err) {
      toast.error(errorMessage(err, "Could not settle crew thread."));
    } finally {
      setSettlingId(null);
    }
  };

  return (
    <div className="space-y-0.5">
      <ThreadActionsContextMenu thread={{ id: pilot.threadId }}>
        <div
          data-sidebar-thread-id={pilot.threadId}
          className={`group flex items-center gap-1 rounded-md px-1.5 py-1.5 transition-colors hover:bg-sidebar-accent ${
            isActive ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-sidebar-foreground"
          }`}
          {...splitProps}
        >
          <button
            type="button"
            onClick={() => {
              navigate.toThread(pilot.threadId);
              onNavigate();
            }}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate text-[13px] font-medium leading-snug">{pilot.name}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {attentionCount > 0 && (
                    <span
                      title={`${attentionCount} waiting on you`}
                      className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500/20 px-1 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                    >
                      {attentionBadge}
                    </span>
                  )}
                  {running.length > 0 && attentionCount === 0 && <StatusDot status="running" />}
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {formatRelativeTime(pilot.updatedAt)}
                  </span>
                </span>
              </div>
              {secondaryLine && (
                <div
                  className={`truncate text-[11px] leading-tight ${
                    attentionCount > 0
                      ? "text-amber-700 dark:text-amber-300"
                      : "text-muted-foreground"
                  }`}
                >
                  {secondaryLine}
                </div>
              )}
            </div>
          </button>

          {pilot.crew.length > 0 && (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={expanded}
              aria-label={expanded ? `Hide ${pilot.name} crew` : `Show ${pilot.name} crew`}
              title={
                expanded
                  ? "Hide crew"
                  : `Show crew (${pilot.crew.length})`
              }
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <Icon
                name={expanded ? "ChevronDown" : "ChevronRight"}
                className="size-3.5"
                aria-hidden
              />
            </button>
          )}
        </div>
      </ThreadActionsContextMenu>

      {expanded && visibleCrew.length > 0 && (
        <div className="ml-3.5 space-y-0.5 border-l border-sidebar-border/80 pl-2">
          {visibleCrew.map((c) => {
            const label = c.title || c.id;
            const crewActive = activeThreadId === c.id;
            const isIdle = !c.needsAttention && c.status !== "active" && c.status !== "running" && c.status !== "starting";
            return (
              <ThreadActionsContextMenu key={c.id} thread={{ id: c.id }}>
                <div
                  data-sidebar-thread-id={c.id}
                  className={`group flex items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-sidebar-accent ${
                    crewActive
                      ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                      : "text-sidebar-foreground/85"
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      if (
                        activeThreadId === pilot.threadId &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !e.shiftKey &&
                        !e.altKey
                      ) {
                        openCrewSideTab(panel, navigate, c.id, label);
                        onNavigate();
                        return;
                      }
                      navigate.toThread(c.id, e.metaKey || e.ctrlKey ? { split: true } : undefined);
                      onNavigate();
                    }}
                    title={
                      activeThreadId === pilot.threadId
                        ? `${label} · Click to open beside Pilot · Cmd/Ctrl+click for split`
                        : label
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {c.needsAttention ? (
                      <span className="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                    ) : (
                      <StatusDot status={c.status} />
                    )}
                    <span className="truncate text-xs leading-snug">{label}</span>
                  </button>

                  {isIdle ? (
                    <button
                      type="button"
                      disabled={settlingId === c.id}
                      onClick={(e) => void handleSettle(e, c.id)}
                      title="Settle crew thread"
                      className="shrink-0 rounded px-1 py-0.5 text-[10px] text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      {settlingId === c.id ? "…" : "Settle"}
                    </button>
                  ) : (
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {c.needsAttention ? "Ask" : "Live"}
                    </span>
                  )}
                </div>
              </ThreadActionsContextMenu>
            );
          })}

          {hiddenIdleCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllIdle(true)}
              className="w-full rounded px-2 py-0.5 text-left text-[11px] text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              Show {hiddenIdleCount} more
            </button>
          )}
          {showAllIdle && idle.length > TOP_RECENT_CREW_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAllIdle(false)}
              className="w-full rounded px-2 py-0.5 text-left text-[11px] text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              Show top {TOP_RECENT_CREW_LIMIT}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Opt-in Capy + T3 hybrid sidebar thread list (`Settings → Appearance → Thread list → Pilots`):
 * - Pilots-first section with custom icons, Needs-you counts, and active + top-5 crew (opens beside Pilot)
 * - Regular threads grouped cleanly into Pinned → Active → Working → lazy Settled.
 */
export function PilotsThreadList({
  activeThreadId,
  onNavigate,
}: PluginThreadListProps) {
  const navigate = useBbNavigate();
  const { state: pilotState } = usePilotState();

  const [expandedPilots, setExpandedPilots] = useState<ReadonlySet<string>>(() => new Set());
  const [workingOpen, setWorkingOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);

  const activeList = useSidebarThreads({
    experimental_lifecycles: ["active"],
  });

  const archivedList = useSidebarThreads({
    experimental_lifecycles: ["archived"],
    experimental_enabled: settledOpen,
    limit: 40,
  });

  const pilots = useMemo(() => sortPilots(pilotState?.pilots ?? []), [pilotState]);

  const ownedThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const pilot of pilots) {
      ids.add(pilot.threadId);
      for (const c of pilot.crew) ids.add(c.id);
    }
    return ids;
  }, [pilots]);

  const { pinnedThreads, activeThreads, workingThreads } = useMemo(() => {
    const pinned: PluginSidebarThread[] = [];
    const active: PluginSidebarThread[] = [];
    const working: PluginSidebarThread[] = [];

    for (const thread of activeList.threads) {
      if (thread.isHidden || thread.isArchived) continue;
      if (ownedThreadIds.has(thread.id)) continue;
      if (thread.parentThreadId && ownedThreadIds.has(thread.parentThreadId)) continue;

      if (thread.isPinned) {
        pinned.push(thread);
      } else if (isBusyThread(thread) && !isAttentionThread(thread)) {
        working.push(thread);
      } else {
        active.push(thread);
      }
    }
    return { pinnedThreads: pinned, activeThreads: active, workingThreads: working };
  }, [activeList.threads, ownedThreadIds]);

  const settledThreads = useMemo(
    () => archivedList.threads.filter((t) => !t.isHidden && t.isArchived),
    [archivedList.threads],
  );

  const togglePilot = useCallback((pilotId: string) => {
    setExpandedPilots((prev) => {
      const next = new Set(prev);
      if (next.has(pilotId)) next.delete(pilotId);
      else next.add(pilotId);
      return next;
    });
  }, []);

  return (
    <div data-bb-pilot-thread-list="true" className="flex flex-col gap-4 px-1.5 pb-4 text-sidebar-foreground">
      {/* Pilots section (Capy Captains-first) */}
      <section className="space-y-1">
        <div className="flex items-center justify-between px-1.5">
          <button
            type="button"
            onClick={() => {
              navigate.toPluginPanel("pilots");
              onNavigate();
            }}
            className="text-[11px] font-medium tracking-wide text-muted-foreground transition-colors hover:text-foreground"
          >
            Pilots
          </button>
          <button
            type="button"
            onClick={() => openPilotModal("create")}
            title="New Pilot"
            aria-label="New Pilot"
            className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <Icon name="Plus" className="size-3.5" aria-hidden />
          </button>
        </div>

        {pilots.length === 0 ? (
          <button
            type="button"
            onClick={() => openPilotModal("create")}
            className="flex w-full items-center gap-2 rounded-md border border-dashed border-sidebar-border px-2.5 py-2 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <Icon name="Compass" className="size-3.5" aria-hidden />
            <span>Create your first Pilot</span>
          </button>
        ) : (
          <div className="space-y-0.5">
            {pilots.map((pilot) => (
              <PilotListItem
                key={pilot.threadId}
                pilot={pilot}
                activeThreadId={activeThreadId}
                expanded={expandedPilots.has(pilot.threadId)}
                onToggleExpand={() => togglePilot(pilot.threadId)}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        )}
      </section>

      {/* Pinned threads */}
      {pinnedThreads.length > 0 && (
        <section className="space-y-0.5">
          <div className="px-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
            Pinned
          </div>
          {pinnedThreads.map((t) => (
            <StandardThreadRow
              key={t.id}
              thread={t}
              activeThreadId={activeThreadId}
              onNavigate={onNavigate}
            />
          ))}
        </section>
      )}

      {/* Active threads */}
      <section className="space-y-0.5">
        <div className="px-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
          Threads
        </div>
        {activeThreads.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">No active threads</p>
        ) : (
          activeThreads.map((t) => (
            <StandardThreadRow
              key={t.id}
              thread={t}
              activeThreadId={activeThreadId}
              onNavigate={onNavigate}
            />
          ))
        )}
      </section>

      {/* Working shelf (T3 calm triage) */}
      {workingThreads.length > 0 && (
        <section className="space-y-0.5">
          <button
            type="button"
            onClick={() => setWorkingOpen((v) => !v)}
            className="flex w-full items-center justify-between px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <StatusDot status="running" />
              Working ({workingThreads.length})
            </span>
            <Icon
              name={workingOpen ? "ChevronDown" : "ChevronRight"}
              className="size-3"
              aria-hidden
            />
          </button>
          {workingOpen &&
            workingThreads.map((t) => (
              <StandardThreadRow
                key={t.id}
                thread={t}
                activeThreadId={activeThreadId}
                onNavigate={onNavigate}
              />
            ))}
        </section>
      )}

      {/* Settled / Archived shelf (lazy-loaded) */}
      <section className="space-y-0.5 pt-1">
        <button
          type="button"
          onClick={() => setSettledOpen((v) => !v)}
          className="flex w-full items-center justify-between px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <span>
            Settled
            {settledOpen && settledThreads.length > 0 ? ` (${settledThreads.length})` : ""}
          </span>
          <Icon
            name={settledOpen ? "ChevronDown" : "ChevronRight"}
            className="size-3"
            aria-hidden
          />
        </button>

        {settledOpen && (
          <div className="space-y-0.5">
            {archivedList.status === "loading" && settledThreads.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">Loading…</p>
            ) : settledThreads.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">No settled threads</p>
            ) : (
              settledThreads.map((t) => (
                <StandardThreadRow
                  key={t.id}
                  thread={t}
                  activeThreadId={activeThreadId}
                  onNavigate={onNavigate}
                />
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
