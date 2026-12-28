import { useCallback, useEffect, useState } from "react";
import {
  ThreadChat,
  experimental_useAppPanel as useAppPanel,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalTabReference,
  type ExperimentalThreadHeaderRowProps,
  type ExperimentalThreadTabProps,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import type { ThreadPilotContext, rpcContract } from "../../server.js";
import { PromoteThreadForm } from "./modals.js";
import {
  CrewContextMenu,
  Dialog,
  PilotIcon,
  ProjectPill,
  StatusDot,
  formatDrivePath,
  formatRelativeTime,
  type CrewMenuState,
} from "./shared.js";

const CREW_CHAT_TAB_REF: ExperimentalTabReference & { availability: "action" } = {
  id: "crew-chat",
  context: { kind: "thread" },
  availability: "action",
};

const PILOT_CREW_TAB_REF: ExperimentalTabReference & { availability: "fixed" } = {
  id: "pilot-crew",
  context: { kind: "thread" },
  availability: "fixed",
};

function useThreadPilotContext(threadId: string): {
  context: ThreadPilotContext | null;
  refresh: () => void;
} {
  const rpc = useRpc<typeof rpcContract>();
  const [context, setContext] = useState<ThreadPilotContext | null>(null);

  const fetchContext = useCallback(async () => {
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

function parseCrewChatParams(params: JsonValue | null): { childThreadId: string; title?: string } | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const raw = params as Record<string, JsonValue>;
  const childThreadId = typeof raw.childThreadId === "string" ? raw.childThreadId.trim() : "";
  if (!childThreadId) return null;
  const title = typeof raw.title === "string" ? raw.title.trim() : undefined;
  return { childThreadId, title };
}

/**
 * Slim header row shown inside a Pilot thread (crew strip) or an unconfigured
 * thread sitting in the Pilots section (one-click "Set up as Pilot").
 */
export function PilotThreadHeaderRow({ threadId }: ExperimentalThreadHeaderRowProps) {
  const { context, refresh } = useThreadPilotContext(threadId);
  const panel = useAppPanel();
  const navigate = useBbNavigate();

  const [menu, setMenu] = useState<CrewMenuState | null>(null);
  const [showSetupModal, setShowSetupModal] = useState(false);

  const openChildInRightPanel = useCallback(
    (childId: string, childTitle: string) => {
      const opened = panel.openTab({
        tab: CREW_CHAT_TAB_REF,
        params: { childThreadId: childId, title: childTitle },
        title: childTitle || "Crew thread",
      });
      if (!opened) {
        navigate.toThread(childId, { split: true });
      }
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
            <span className="inline-flex size-4 items-center justify-center text-foreground">🧭</span>
            <span>
              This thread is in <span className="font-medium text-foreground">{context.sectionName}</span>{" "}
              without a Pilot Drive yet.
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

  const { pilot, driveRoot } = context;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-1.5 text-xs">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 pr-1 font-medium text-foreground">
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="sm" />
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatDrivePath(pilot.driveDir, driveRoot, pilot.drive)}
            </span>
          </span>

          <span className="text-border">|</span>

          {pilot.crew.length === 0 ? (
            <span className="text-muted-foreground">No crew threads yet</span>
          ) : (
            pilot.crew.map((c) => {
              const label = c.title || c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  title="Click to open in right panel · Right-click for split or full screen"
                  onClick={() => openChildInRightPanel(c.id, label)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                  }}
                  className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 text-xs text-foreground transition-colors hover:bg-accent"
                >
                  <StatusDot status={c.status} />
                  <span className="truncate">{label}</span>
                </button>
              );
            })
          )}
        </div>

        <button
          type="button"
          onClick={() => panel.openTab({ tab: PILOT_CREW_TAB_REF })}
          className="shrink-0 rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          Crew ({pilot.crew.length})
        </button>
      </div>

      <CrewContextMenu
        menu={menu}
        canOpenInRightPanel
        onClose={() => setMenu(null)}
        onOpenRightPanel={openChildInRightPanel}
        onOpenSplit={(id) => navigate.toThread(id, { split: true })}
        onOpenFull={(id) => navigate.toThread(id)}
      />
    </>
  );
}

/**
 * Right-side panel action tab showing an individual child crew thread live beside the Pilot.
 */
export function CrewChatTab({
  params,
}: ExperimentalThreadTabProps & { params: JsonValue | null }) {
  const navigate = useBbNavigate();
  const parsed = parseCrewChatParams(params);
  const [menu, setMenu] = useState<CrewMenuState | null>(null);

  if (!parsed) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
        Select a crew thread from the Pilot header or Crew tab to inspect it here.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({
            x: e.clientX,
            y: e.clientY,
            threadId: parsed.childThreadId,
            title: parsed.title || "Crew thread",
          });
        }}
        title="Right-click for split pane or full screen"
        className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
      >
        <span className="truncate font-medium text-foreground">
          {parsed.title || parsed.childThreadId}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">Right-click for split</span>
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
 * Fixed right-side panel "Crew" tab on Pilot threads — lists crew threads + quick Drive access.
 */
export function PilotCrewTab({ threadId }: ExperimentalThreadTabProps) {
  const { context } = useThreadPilotContext(threadId);
  const panel = useAppPanel();
  const navigate = useBbNavigate();
  const [menu, setMenu] = useState<CrewMenuState | null>(null);

  const openChildInRightPanel = useCallback(
    (childId: string, childTitle: string) => {
      const opened = panel.openTab({
        tab: CREW_CHAT_TAB_REF,
        params: { childThreadId: childId, title: childTitle },
        title: childTitle || "Crew thread",
      });
      if (!opened) {
        navigate.toThread(childId, { split: true });
      }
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

  const { pilot, driveRoot } = context;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="md" />
            <h3 className="truncate text-sm font-semibold text-foreground">{pilot.name}</h3>
          </div>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {formatDrivePath(pilot.driveDir, driveRoot, pilot.drive)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate.toPluginPanel("pilots", { subPath: pilot.threadId })}
          className="shrink-0 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
        >
          Drive and settings
        </button>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-foreground">
            Crew ({pilot.crew.length})
          </span>
          <span className="text-[11px] text-muted-foreground">Right-click for split</span>
        </div>

        {pilot.crew.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            No crew threads yet. Ask this Pilot to delegate work and child threads will appear here.
          </div>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border bg-card">
            {pilot.crew.map((c) => {
              const label = c.title || c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => openChildInRightPanel(c.id, label)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, threadId: c.id, title: label });
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-accent/60"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <StatusDot status={c.status} />
                      <span className="truncate text-xs font-medium text-foreground">{label}</span>
                      {pilot.projectIds.length > 1 && <ProjectPill name={c.projectName} />}
                    </div>
                    <div className="mt-0.5 pl-4 text-[11px] text-muted-foreground">
                      {c.providerId} · {c.status} · {formatRelativeTime(c.updatedAt)}
                    </div>
                  </div>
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
        onOpenRightPanel={openChildInRightPanel}
        onOpenSplit={(id) => navigate.toThread(id, { split: true })}
        onOpenFull={(id) => navigate.toThread(id)}
      />
    </div>
  );
}
