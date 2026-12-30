import { memo, useCallback, useMemo, useState, type MouseEvent, type ReactNode } from "react";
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
import { UiGlyph } from "./glyphs.js";
import {
  AttentionDot,
  Collapse,
  DisclosureChevron,
  DisclosureHeader,
  ROW_FOCUS,
  ROW_SETTLING,
  RowAction,
} from "./primitives.js";
import {
  Icon,
  PilotIcon,
  StatusDot,
  errorMessage,
  formatCompactTime,
  getPilotPanel,
  openCrewSideTab,
  openPilotModal,
  sortPilots,
  usePilotState,
} from "./shared.js";
import { TOP_RECENT_CREW_LIMIT, isCrewRunning, partitionCrew } from "./thread.js";

/**
 * bb's own "New thread" button repeats the "+" beside Threads. The rule lives only as long as
 * this list is mounted; the keyboard shortcut does not depend on the button.
 */
const HIDE_NATIVE_NEW_THREAD_CSS =
  "[data-sidebar-header-slot] [data-bb-plugin='navigation'] { display: none !important; }";

/** Hover stays lighter than the current row, so the two never read as the same state. */
function rowTone(active: boolean): string {
  return active
    ? "bg-sidebar-accent text-sidebar-accent-foreground"
    : "text-sidebar-foreground hover:bg-sidebar-accent/60";
}

const MORE_BUTTON = `flex h-6 w-full items-center rounded-md px-2 text-left text-[11px] text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground ${ROW_FOCUS}`;

function SectionHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-6 items-center justify-between pl-2 pr-1 text-[11px] font-medium tracking-wide text-muted-foreground">
      {children}
      {action}
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`flex size-6 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color,scale] duration-150 ease-out hover:bg-sidebar-accent hover:text-foreground active:scale-90 motion-reduce:transition-none motion-reduce:active:scale-100 ${ROW_FOCUS}`}
    >
      <Icon name="Plus" className="size-3.5" aria-hidden />
    </button>
  );
}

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

/** Memoized: bb keeps each thread object's identity, so only rows whose thread changed re-render. */
const StandardThreadRow = memo(function StandardThreadRow({
  thread,
  isActive,
  onNavigate,
  muted = false,
  onSettle,
  onUnsettle,
}: {
  thread: PluginSidebarThread;
  isActive: boolean;
  onNavigate: () => void;
  /** Settled rows sit quieter than live ones. */
  muted?: boolean;
  onSettle?: (threadId: string) => Promise<boolean>;
  onUnsettle?: (threadId: string) => Promise<boolean>;
}) {
  const navigate = useBbNavigate();
  const { splitProps } = useSidebarThreadSplit(thread.id);
  const attention = isAttentionThread(thread);
  const busy = isBusyThread(thread);
  const canSettle = Boolean(onSettle && !busy && !attention);

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate.toThread(thread.id);
    onNavigate();
  };

  return (
    <ThreadActionsContextMenu thread={thread}>
      <div
        data-sidebar-thread-id={thread.id}
        className={`group/thread flex min-h-(--bb-sidebar-row-height) min-w-0 items-center gap-1 rounded-md pr-1 transition-[background-color,opacity] duration-150 ${ROW_SETTLING} ${rowTone(
          isActive,
        )} ${isActive ? "font-medium" : muted ? "opacity-75 hover:opacity-100" : ""}`}
      >
        <a
          href={thread.href}
          onClick={handleClick}
          aria-current={isActive ? "page" : undefined}
          {...splitProps}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 pl-2 text-left ${ROW_FOCUS}`}
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            {attention ? (
              <AttentionDot />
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

        {canSettle && onSettle && (
          <RowAction
            glyph={<UiGlyph name="CheckCircle" className="size-3.5" />}
            label={`Settle ${thread.displayTitle}`}
            title="Settle thread (stays alive, wakes on new activity)"
            run={() => onSettle(thread.id)}
            className="scale-90 opacity-0 group-focus-within/thread:scale-100 group-focus-within/thread:opacity-100 group-hover/thread:scale-100 group-hover/thread:opacity-100 data-[row-action-busy]:scale-100 data-[row-action-busy]:opacity-100 [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100"
          />
        )}
        {onUnsettle && (
          <RowAction
            glyph={<UiGlyph name="Undo" className="size-3.5" />}
            label={`Unsettle ${thread.displayTitle}`}
            title="Move back to active Threads"
            run={() => onUnsettle(thread.id)}
            className="scale-90 opacity-0 group-focus-within/thread:scale-100 group-focus-within/thread:opacity-100 group-hover/thread:scale-100 group-hover/thread:opacity-100 data-[row-action-busy]:scale-100 data-[row-action-busy]:opacity-100 [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100"
          />
        )}
      </div>
    </ThreadActionsContextMenu>
  );
});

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

  const isActive = activeThreadId === pilot.threadId;
  const { needsYou, running, idle } = useMemo(() => partitionCrew(pilot.crew), [pilot.crew]);
  const topCrew = [...needsYou, ...running, ...idle.slice(0, TOP_RECENT_CREW_LIMIT)];
  const olderIdle = idle.slice(TOP_RECENT_CREW_LIMIT);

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

  const settle = async (crewId: string): Promise<boolean> => {
    try {
      await rpc.call("settleCrew", { threadId: crewId });
      toast.success("Crew thread settled");
      return true;
    } catch (err) {
      toast.error(errorMessage(err, "Could not settle crew thread."));
      return false;
    }
  };

  const renderCrewRow = (c: PilotSummary["crew"][number]) => {
    const label = c.title || c.id;
    const crewActive = activeThreadId === c.id;
    const isIdle = !c.needsAttention && !isCrewRunning(c.status);
    return (
      <ThreadActionsContextMenu key={c.id} thread={{ id: c.id }}>
        <div
          data-sidebar-thread-id={c.id}
          className={`group/crew flex h-7 items-center gap-1 rounded-md pr-1 transition-[background-color,color,opacity] duration-150 ${rowTone(
            crewActive,
          )} ${crewActive ? "font-medium" : ""} ${ROW_SETTLING}`}
        >
          <button
            type="button"
            aria-current={crewActive ? "page" : undefined}
            onClick={(e) => {
              if (
                activeThreadId === pilot.threadId &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.shiftKey &&
                !e.altKey
              ) {
                openCrewSideTab(getPilotPanel(pilot.threadId) ?? panel, navigate, c.id, label);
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
            className={`flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2 text-left ${ROW_FOCUS}`}
          >
            {c.needsAttention ? <AttentionDot /> : <StatusDot status={c.status} />}
            <span className="truncate text-xs leading-snug">{label}</span>
          </button>

          {isIdle ? (
            // The timestamp and the Settle button share one cell and trade places on hover.
            <span className="grid h-6 min-w-6 shrink-0 items-center justify-items-end *:col-start-1 *:row-start-1">
              <span className="pr-1 text-[10px] tabular-nums text-muted-foreground transition-opacity duration-150 group-focus-within/crew:opacity-0 group-hover/crew:opacity-0 group-has-[[data-row-action-busy]]/crew:opacity-0 motion-reduce:transition-none [@media(hover:none)]:opacity-0">
                {formatCompactTime(c.updatedAt)}
              </span>
              <RowAction
                glyph={<UiGlyph name="CheckCircle" className="size-3.5" />}
                label={`Settle ${label}`}
                title="Settle crew thread (stays alive, wakes on activity)"
                run={() => settle(c.id)}
                className="scale-90 opacity-0 group-focus-within/crew:scale-100 group-focus-within/crew:opacity-100 group-hover/crew:scale-100 group-hover/crew:opacity-100 data-[row-action-busy]:scale-100 data-[row-action-busy]:opacity-100 [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100"
              />
            </span>
          ) : (
            <span
              className={`shrink-0 pr-1 text-[10px] ${
                c.needsAttention
                  ? "font-medium text-amber-700 dark:text-amber-300"
                  : "text-muted-foreground"
              }`}
            >
              {c.needsAttention ? "Ask" : "Live"}
            </span>
          )}
        </div>
      </ThreadActionsContextMenu>
    );
  };

  return (
    <div>
      <ThreadActionsContextMenu thread={{ id: pilot.threadId }}>
        <div
          data-sidebar-thread-id={pilot.threadId}
          className={`group flex min-h-8 items-center gap-0.5 rounded-md pr-1 transition-colors ${rowTone(isActive)}`}
          {...splitProps}
        >
          <button
            type="button"
            aria-current={isActive ? "page" : undefined}
            onClick={() => {
              navigate.toThread(pilot.threadId);
              onNavigate();
            }}
            className={`flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md py-1 pl-2 text-left ${ROW_FOCUS}`}
          >
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-medium leading-snug">{pilot.name}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {attentionCount > 0 && (
                    <span
                      title={`${attentionCount} waiting on you`}
                      className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500/15 px-1 text-[10px] font-semibold leading-none tabular-nums text-amber-700 dark:text-amber-300"
                    >
                      {attentionBadge}
                      <span className="sr-only"> waiting on you</span>
                    </span>
                  )}
                  {running.length > 0 && attentionCount === 0 && <StatusDot status="running" />}
                  <span className="text-[10px] font-normal tabular-nums text-muted-foreground">
                    {formatCompactTime(pilot.updatedAt)}
                  </span>
                </span>
              </span>
              {secondaryLine && (
                <span
                  className={`block truncate text-[11px] font-normal leading-tight ${
                    attentionCount > 0
                      ? "text-amber-700 dark:text-amber-300"
                      : "text-muted-foreground"
                  }`}
                >
                  {secondaryLine}
                </span>
              )}
            </span>
          </button>

          {pilot.crew.length > 0 ? (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={expanded}
              aria-label={expanded ? `Hide ${pilot.name} crew` : `Show ${pilot.name} crew`}
              title={expanded ? "Hide crew" : `Show crew (${pilot.crew.length})`}
              className={`flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground ${ROW_FOCUS}`}
            >
              <DisclosureChevron open={expanded} className="size-3.5" />
            </button>
          ) : (
            // Keeps timestamps in one column whether or not a Pilot has crew.
            <span className="size-6 shrink-0" aria-hidden="true" />
          )}
        </div>
      </ThreadActionsContextMenu>

      <Collapse open={expanded && pilot.crew.length > 0}>
        {/* The rail drops from the centre of the Pilot's icon. */}
        <div className="mb-1 ml-4 mt-0.5 border-l border-sidebar-border pl-1.5">
          {topCrew.map(renderCrewRow)}
          <Collapse open={showAllIdle && olderIdle.length > 0}>
            {olderIdle.map(renderCrewRow)}
          </Collapse>
          {olderIdle.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAllIdle((v) => !v)}
              aria-expanded={showAllIdle}
              className={MORE_BUTTON}
            >
              {showAllIdle ? `Show top ${TOP_RECENT_CREW_LIMIT}` : `Show ${olderIdle.length} more`}
            </button>
          )}
        </div>
      </Collapse>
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
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { state: pilotState, error: pilotError, refresh: refreshPilots } = usePilotState();
  // Until the Pilots are known, crew can't be told apart from ordinary threads.
  const loading = pilotState === null && pilotError === null;

  const [expandedPilots, setExpandedPilots] = useState<ReadonlySet<string>>(() => new Set());
  const [workingOpen, setWorkingOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);

  const activeList = useSidebarThreads({
    experimental_lifecycles: ["active"],
  });

  const pilots = useMemo(() => sortPilots(pilotState?.pilots ?? []), [pilotState]);
  const settledIdSet = useMemo(
    () => new Set(pilotState?.settledThreadIds ?? []),
    [pilotState?.settledThreadIds],
  );

  const pilotThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const pilot of pilots) ids.add(pilot.threadId);
    return ids;
  }, [pilots]);

  const { pinnedThreads, activeThreads, workingThreads, settledThreads } = useMemo(() => {
    const pinned: PluginSidebarThread[] = [];
    const active: PluginSidebarThread[] = [];
    const working: PluginSidebarThread[] = [];
    const settled: PluginSidebarThread[] = [];

    for (const thread of activeList.threads) {
      if (thread.isHidden || thread.isArchived) continue;
      if (pilotThreadIds.has(thread.id)) continue;
      if (thread.parentThreadId && pilotThreadIds.has(thread.parentThreadId)) continue;

      if (thread.isPinned) {
        pinned.push(thread);
      } else if (isBusyThread(thread) && !isAttentionThread(thread)) {
        working.push(thread);
      } else if (settledIdSet.has(thread.id) && !isAttentionThread(thread)) {
        settled.push(thread);
      } else {
        active.push(thread);
      }
    }
    return {
      pinnedThreads: pinned,
      activeThreads: active,
      workingThreads: working,
      settledThreads: settled,
    };
  }, [activeList.threads, pilotThreadIds, settledIdSet]);

  const settleThread = useCallback(
    async (threadId: string): Promise<boolean> => {
      try {
        await rpc.call("settleCrew", { threadId });
        toast.success("Thread settled");
        return true;
      } catch (err) {
        toast.error(errorMessage(err, "Could not settle thread."));
        return false;
      }
    },
    [rpc],
  );

  const unsettleThread = useCallback(
    async (threadId: string): Promise<boolean> => {
      try {
        await rpc.call("unsettleCrew", { threadId });
        toast.success("Thread moved back to active");
        return true;
      } catch (err) {
        toast.error(errorMessage(err, "Could not unsettle thread."));
        return false;
      }
    },
    [rpc],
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
      <style>{HIDE_NATIVE_NEW_THREAD_CSS}</style>

      {/* Pilots section (Capy Captains-first) */}
      <section className="space-y-0.5">
        <SectionHeading action={<AddButton label="New Pilot" onClick={() => openPilotModal("create")} />}>
          <button
            type="button"
            onClick={() => {
              navigate.toPluginPanel("pilots");
              onNavigate();
            }}
            title="Open Pilots page"
            className={`rounded transition-colors hover:text-foreground ${ROW_FOCUS}`}
          >
            Pilots
          </button>
        </SectionHeading>

        {loading ? (
          <div className="mx-2 h-6 animate-pulse rounded-md bg-sidebar-accent/60 motion-reduce:animate-none" />
        ) : pilotState === null ? (
          <button
            type="button"
            onClick={() => void refreshPilots()}
            className={`w-full rounded-md px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground ${ROW_FOCUS}`}
          >
            Could not load Pilots. Try again
          </button>
        ) : pilots.length === 0 ? (
          <button
            type="button"
            onClick={() => openPilotModal("create")}
            className={`flex w-full items-center gap-2 rounded-md border border-dashed border-sidebar-border px-2 py-2 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground ${ROW_FOCUS}`}
          >
            <UiGlyph name="Compass" className="size-3.5" />
            <span>Create your first Pilot</span>
          </button>
        ) : (
          pilots.map((pilot) => (
            <PilotListItem
              key={pilot.threadId}
              pilot={pilot}
              activeThreadId={activeThreadId}
              expanded={expandedPilots.has(pilot.threadId)}
              onToggleExpand={() => togglePilot(pilot.threadId)}
              onNavigate={onNavigate}
            />
          ))
        )}
      </section>

      {/* Pinned threads */}
      {!loading && pinnedThreads.length > 0 && (
        <section className="space-y-0.5">
          <SectionHeading>Pinned</SectionHeading>
          {pinnedThreads.map((t) => (
            <StandardThreadRow
              key={t.id}
              thread={t}
              isActive={activeThreadId === t.id}
              onNavigate={onNavigate}
            />
          ))}
        </section>
      )}

      {/* Active threads */}
      <section className="space-y-0.5">
        <SectionHeading
          action={
            <AddButton
              label="New thread"
              onClick={() => {
                navigate.toCompose({ focusPrompt: true });
                onNavigate();
              }}
            />
          }
        >
          Threads
        </SectionHeading>
        {loading ? null : activeThreads.length === 0 ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">No active threads</p>
        ) : (
          activeThreads.map((t) => (
            <StandardThreadRow
              key={t.id}
              thread={t}
              isActive={activeThreadId === t.id}
              onNavigate={onNavigate}
              onSettle={settleThread}
            />
          ))
        )}
      </section>

      {/* Quiet shelves (Capy/T3 calm triage): Working, then Settled (unarchived, stays live) */}
      {!loading && (workingThreads.length > 0 || settledThreads.length > 0) && (
      <div className="space-y-0.5 border-t border-sidebar-border pt-2">
        {workingThreads.length > 0 && (
          <section>
            <DisclosureHeader
              leading={<StatusDot status="running" />}
              label="Working"
              count={workingThreads.length}
              open={workingOpen}
              onToggle={() => setWorkingOpen((v) => !v)}
              className="h-7 px-2 text-[11px]"
            />
            <Collapse open={workingOpen}>
              <div className="space-y-0.5 pb-1 pt-0.5">
                {workingThreads.map((t) => (
                  <StandardThreadRow
                    key={t.id}
                    thread={t}
                    isActive={activeThreadId === t.id}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
            </Collapse>
          </section>
        )}

        {settledThreads.length > 0 && (
          <section>
            <DisclosureHeader
              leading={<UiGlyph name="CheckCircle" className="size-3.5" />}
              label="Settled"
              count={settledThreads.length}
              open={settledOpen}
              onToggle={() => setSettledOpen((v) => !v)}
              className="h-7 px-2 text-[11px]"
            />
            <Collapse open={settledOpen}>
              <div className="space-y-0.5 pt-0.5">
                {settledThreads.map((t) => (
                  <StandardThreadRow
                    key={t.id}
                    thread={t}
                    isActive={activeThreadId === t.id}
                    onNavigate={onNavigate}
                    muted
                    onUnsettle={unsettleThread}
                  />
                ))}
              </div>
            </Collapse>
          </section>
        )}
      </div>
      )}
    </div>
  );
}
