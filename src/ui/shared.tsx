import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  useRealtime,
  useRpc,
  type BbNavigate,
  type ExperimentalPanelController,
  type ExperimentalPanelTabs,
  type ExperimentalTabReference,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { PilotStatePayload, PilotSummary, ProjectSummary, rpcContract } from "../../server.js";
import { parsePilotIcon } from "../icon.js";
import { PilotGlyphArt, findPilotGlyph } from "./glyphs.js";

export { Icon };

const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
export const PRIMARY_BUTTON = `${BUTTON_BASE} h-8 bg-primary px-3 text-sm text-primary-foreground hover:bg-primary/90`;
export const SECONDARY_BUTTON = `${BUTTON_BASE} h-8 border border-border bg-background px-3 text-sm text-foreground hover:bg-accent`;
export const GHOST_BUTTON = `${BUTTON_BASE} h-7 px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground`;
export const QUIET_BUTTON = `${BUTTON_BASE} h-8 px-3 text-sm text-muted-foreground hover:bg-accent hover:text-foreground`;
export const DANGER_BUTTON = `${BUTTON_BASE} h-8 bg-destructive px-3 text-sm text-destructive-foreground hover:bg-destructive/90`;
/** Look shared by every bordered text field; callers add the height and padding. */
export const CONTROL =
  "w-full rounded-md border border-border bg-background text-sm text-foreground transition-colors placeholder:text-subtle-foreground hover:border-foreground/25 focus-visible:border-foreground/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-50";
export const INPUT = `${CONTROL} h-9 px-3`;
export const TEXTAREA = `${CONTROL} px-3 py-2`;
export const FIELD_LABEL = "text-sm font-medium text-foreground";
/** Borderless value on the right of a property row; opens a popover. */
const PROPERTY_TRIGGER =
  "-mr-2 inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50 aria-expanded:bg-accent";
const OPTION_ROW =
  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground data-active:bg-accent";
const PROPERTY_POPOVER_WIDTH = 280;
/** Wider than the other property popovers, to fit folder paths. */
const PROJECTS_POPOVER_WIDTH = 340;

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function statusDotClass(status: string): string {
  switch (status) {
    case "active":
    case "running":
    case "starting":
      // A soft halo marks live work without a looping animation.
      return "bg-primary ring-2 ring-primary/15";
    case "error":
    case "failed":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/50";
  }
}

function shortenHome(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/u, "~");
}

export function formatDocsPath(docsDir: string, docsRoot: string, docs: string): string {
  const cleanRoot = docsRoot.trim().replace(/\/+$/u, "");
  if (cleanRoot.startsWith("~")) {
    return `${cleanRoot}/${docs}`;
  }
  return shortenHome(docsDir);
}

/** App-relative URL for opening a Pilot doc inside BB's built-in Docs plugin (`simple-notes`). */
export function buildBbDocsHref(
  vaultId: string,
  pilotDocsSlug: string,
  relativePath?: string,
): string {
  const segments = [
    vaultId,
    pilotDocsSlug,
    ...(relativePath ? relativePath.split("/") : []),
  ]
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment));
  return `/plugins/simple-notes/docs/${segments.join("/")}`;
}

export const CREW_CHAT_TAB_REF: ExperimentalTabReference & { availability: "action" } = {
  id: "crew-chat",
  context: { kind: "panel" },
  availability: "action",
};

export const PILOT_CREW_TAB_REF: ExperimentalTabReference & { availability: "fixed" } = {
  id: "pilot-crew",
  context: { kind: "thread" },
  availability: "fixed",
};

export function parseCrewChatParams(
  params: JsonValue | null,
): { childThreadId: string; title?: string } | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const raw = params as Record<string, JsonValue>;
  const childThreadId = typeof raw.childThreadId === "string" ? raw.childThreadId.trim() : "";
  if (!childThreadId) return null;
  const title = typeof raw.title === "string" ? raw.title.trim() : undefined;
  return { childThreadId, title };
}

export function liveCrewTabStatus(status: string): string | null {
  switch (status) {
    case "active":
    case "running":
    case "starting":
      return "running";
    case "error":
    case "failed":
      return "error";
    default:
      return null;
  }
}

function findOpenCrewTab(panel: ExperimentalPanelController, childId: string) {
  const state = panel.getTabs();
  const existing = state.tabs.find(
    (tab) =>
      tab.detail.kind === "plugin" &&
      tab.detail.tab.id === CREW_CHAT_TAB_REF.id &&
      parseCrewChatParams(tab.detail.params)?.childThreadId === childId,
  );
  return { state, existing };
}

/**
 * Side panel controllers of the Pilot panes on screen, by thread id. A controller only opens tabs on
 * the surface its component renders in, so the sidebar and the app overlay must borrow the pane's.
 */
const pilotPanels = new Map<string, ExperimentalPanelController>();

export function registerPilotPanel(
  threadId: string,
  panel: ExperimentalPanelController,
): () => void {
  pilotPanels.set(threadId, panel);
  return () => {
    if (pilotPanels.get(threadId) === panel) pilotPanels.delete(threadId);
  };
}

export function getPilotPanel(threadId: string | null): ExperimentalPanelController | undefined {
  return threadId ? pilotPanels.get(threadId) : undefined;
}

/** Opens or focuses a crew thread in the right side panel; falls back to split pane if unavailable. */
export function openCrewSideTab(
  panel: ExperimentalPanelController,
  navigate: BbNavigate,
  childId: string,
  childTitle: string,
): void {
  const { existing } = findOpenCrewTab(panel, childId);
  if (existing && panel.selectTab(existing.key)) return;
  const opened = panel.openTab({
    tab: CREW_CHAT_TAB_REF,
    key: childId,
    params: { childThreadId: childId, title: childTitle },
    title: childTitle || "Crew thread",
  });
  if (!opened) {
    navigate.toThread(childId, { split: true });
  }
}

/** Toggles a crew thread in the right side panel when it is already active, or opens/focuses it. */
export function toggleCrewSideTab(
  panel: ExperimentalPanelController,
  navigate: BbNavigate,
  childId: string,
  childTitle: string,
): void {
  const { state, existing } = findOpenCrewTab(panel, childId);
  if (existing) {
    if (state.open && state.selectedKey === existing.key) {
      if (panel.close()) return;
    } else if (panel.selectTab(existing.key)) {
      return;
    }
  }
  const toggled = panel.toggleTab({
    tab: CREW_CHAT_TAB_REF,
    key: childId,
    params: { childThreadId: childId, title: childTitle },
    title: childTitle || "Crew thread",
  });
  if (!toggled) {
    navigate.toThread(childId, { split: true });
  }
}

/** Reports whether a crew thread is currently open (and/or selected) in the surface's side panel. */
export function getCrewSideTabState(
  panelTabs: ExperimentalPanelTabs,
  childThreadId: string,
): { open: boolean; active: boolean } {
  for (const tab of panelTabs.tabs) {
    if (tab.detail.kind !== "plugin" || tab.detail.tab.id !== CREW_CHAT_TAB_REF.id) continue;
    const parsed = parseCrewChatParams(tab.detail.params);
    if (parsed?.childThreadId === childThreadId) {
      return {
        open: true,
        active: panelTabs.open && panelTabs.selectedKey === tab.key,
      };
    }
  }
  return { open: false, active: false };
}

export function findCrewInState(
  state: PilotStatePayload | null,
  childThreadId: string,
): { crew: PilotSummary["crew"][number]; pilot: PilotSummary } | null {
  if (!state) return null;
  for (const pilot of state.pilots) {
    const crew = pilot.crew.find((c) => c.id === childThreadId);
    if (crew) return { crew, pilot };
  }
  return null;
}

export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

/** `formatRelativeTime` for tight rows: "now", "3m", "2h", "5d". */
export function formatCompactTime(ts: number): string {
  const text = formatRelativeTime(ts);
  return text === "just now" ? "now" : text.replace(" ago", "");
}

/**
 * Dedicated icon slot for a Pilot — ALWAYS separate from the title text.
 * Shows the chosen icon, image or emoji, and otherwise the Pilot's agent.
 */
export function PilotIcon({
  providerId,
  icon,
  size = "md",
}: {
  providerId?: string | null;
  icon?: string | null;
  size?: "sm" | "md" | "lg" | "xl";
}) {
  const { providers } = useProviders();
  const value = parsePilotIcon(icon ?? "");
  const boxClass =
    size === "sm"
      ? "size-4 text-xs"
      : size === "lg"
        ? "size-7 text-2xl"
        : size === "xl"
          ? "size-10 text-4xl"
          : "size-5 text-sm";
  const glyphClass =
    size === "sm" ? "size-3.5" : size === "lg" ? "size-6" : size === "xl" ? "size-9" : "size-4";

  if (value?.kind === "image") {
    const radiusClass =
      size === "sm" ? "rounded" : size === "lg" || size === "xl" ? "rounded-lg" : "rounded-md";
    return (
      <img
        src={value.url}
        alt=""
        draggable={false}
        className={`shrink-0 object-cover ${boxClass} ${radiusClass}`}
      />
    );
  }
  if (value?.kind === "emoji") {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden whitespace-nowrap leading-none ${boxClass}`}
      >
        {value.text}
      </span>
    );
  }
  const glyph = value?.kind === "vector" ? findPilotGlyph(value.name) : undefined;
  if (glyph) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center text-muted-foreground ${boxClass}`}
      >
        <PilotGlyphArt glyph={glyph} className={glyphClass} />
      </span>
    );
  }

  const targetId = providerId?.trim() || "codex";
  const resolved = providers.find((p) => p.id === targetId);

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center text-muted-foreground ${boxClass}`}
    >
      <ProviderIcon
        providerKind="agent"
        provider={
          resolved
            ? {
                id: resolved.id,
                logoUrl: resolved.logoUrl ?? null,
                icon: resolved.icon ?? null,
                strings: resolved.strings ?? null,
              }
            : { id: targetId }
        }
        fallback="Bot"
        className={glyphClass}
      />
    </span>
  );
}
export interface CrewMenuState {
  x: number;
  y: number;
  threadId: string;
  title: string;
}

export function CrewContextMenu({
  menu,
  canOpenInRightPanel,
  onClose,
  onOpenRightPanel,
  onOpenSplit,
  onOpenFull,
}: {
  menu: CrewMenuState | null;
  canOpenInRightPanel: boolean;
  onClose: () => void;
  onOpenRightPanel?: (threadId: string, title: string) => void;
  onOpenSplit: (threadId: string) => void;
  onOpenFull: (threadId: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const clampedX = typeof window !== "undefined" ? Math.min(menu.x, window.innerWidth - 208) : menu.x;
  const clampedY = typeof window !== "undefined" ? Math.min(menu.y, window.innerHeight - 140) : menu.y;

  return (
    <div
      ref={ref}
      role="menu"
      style={{ left: Math.max(8, clampedX), top: Math.max(8, clampedY) }}
      className="fixed z-50 w-48 rounded-lg border border-border bg-background p-1 shadow-lg"
    >
      {canOpenInRightPanel && onOpenRightPanel && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenRightPanel(menu.threadId, menu.title);
            onClose();
          }}
          className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-foreground hover:bg-accent"
        >
          Open in right panel
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenSplit(menu.threadId);
          onClose();
        }}
        className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
      >
        Open in split pane
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenFull(menu.threadId);
          onClose();
        }}
        className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
      >
        Open full screen
      </button>
    </div>
  );
}
export function statusLabel(status: string): string {
  switch (status) {
    case "active":
    case "starting":
      return "Working";
    case "pending":
      return "Queued";
    case "stopping":
      return "Stopping";
    case "error":
      return "Failed";
    default:
      return "Idle";
  }
}

export function StatusDot({ status }: { status: string }) {
  const label = statusLabel(status);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`size-1.5 shrink-0 rounded-full ${statusDotClass(status)}`}
    />
  );
}

export function ProjectPill({ name }: { name: string }) {
  return (
    <span className="max-w-40 shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] leading-none text-muted-foreground">
      {name}
    </span>
  );
}

/** Pilots in the order every list and redirect uses, so live updates never reshuffle navigation. */
export function sortPilots(pilots: readonly PilotSummary[]): PilotSummary[] {
  return [...pilots].sort((a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt);
}

export type PilotTab = "crew" | "docs" | "settings";

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export function parsePilotPath(subPath: string): {
  pilotId: string | null;
  draftId: string | null;
  tab: PilotTab;
} {
  const parts = subPath.split("/").filter(Boolean);
  if (parts[0] === "draft" && parts[1]) {
    return { pilotId: null, draftId: decodeURIComponent(parts[1]), tab: "crew" };
  }
  const [rawId, rawTab] = parts;
  const tab: PilotTab =
    rawTab === "docs" || rawTab === "drive"
      ? "docs"
      : rawTab === "settings"
        ? "settings"
        : "crew";
  return { pilotId: rawId ? decodeURIComponent(rawId) : null, draftId: null, tab };
}

type PilotStateRpc = ReturnType<typeof useRpc<typeof rpcContract>>;

type PilotStateSnapshot = {
  state: PilotStatePayload | null;
  error: string | null;
};

const pilotStateStore = {
  snapshot: { state: null, error: null } as PilotStateSnapshot,
  dirty: false,
  inflight: null as Promise<void> | null,
  listeners: new Set<() => void>(),
};

function notifyPilotStateListeners(): void {
  for (const listener of pilotStateStore.listeners) listener();
}

function fetchSharedPilotState(rpc: PilotStateRpc): Promise<void> {
  pilotStateStore.dirty = true;
  pilotStateStore.inflight ??= (async () => {
    // Absorb same-tick calls from all mounted consumers before sending one RPC.
    await null;
    try {
      while (pilotStateStore.dirty) {
        pilotStateStore.dirty = false;
        try {
          const next = await rpc.call("getState", null);
          pilotStateStore.snapshot = { state: next, error: null };
        } catch (err) {
          pilotStateStore.snapshot = {
            state: pilotStateStore.snapshot.state,
            error: errorMessage(err, "Could not reach bb."),
          };
        }
        notifyPilotStateListeners();
      }
    } finally {
      pilotStateStore.inflight = null;
    }
  })();
  return pilotStateStore.inflight;
}

export function usePilotState(): {
  state: PilotStatePayload | null;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const rpc = useRpc<typeof rpcContract>();

  const subscribe = useCallback(
    (listener: () => void) => {
      const wasEmpty = pilotStateStore.listeners.size === 0;
      pilotStateStore.listeners.add(listener);
      // Refetch on first subscriber or after all consumers previously unmounted.
      if (wasEmpty || pilotStateStore.snapshot.state === null) {
        void fetchSharedPilotState(rpc);
      }
      return () => {
        pilotStateStore.listeners.delete(listener);
      };
    },
    [rpc],
  );

  const snapshot = useSyncExternalStore(
    subscribe,
    () => pilotStateStore.snapshot,
    () => pilotStateStore.snapshot,
  );

  useRealtime("pilots:changed", () => {
    void fetchSharedPilotState(rpc);
  });

  const refresh = useCallback((): Promise<void> => {
    return fetchSharedPilotState(rpc);
  }, [rpc]);

  return { state: snapshot.state, error: snapshot.error, refresh };
}

export type PilotModalKind = "create" | "promote";

export type PilotModalRequest = {
  kind: PilotModalKind;
  threadId?: string;
};

export const PILOT_MODAL_EVENTS: Record<PilotModalKind, string> = {
  create: "bb-pilot:open-create-modal",
  promote: "bb-pilot:open-promote-modal",
};

let pendingModal: PilotModalRequest | null = null;

/** Opens a modal in the app-wide overlay, or queues it when the overlay has not mounted yet. */
export function openPilotModal(kind: PilotModalKind, options?: { threadId?: string }): void {
  const request: PilotModalRequest = options?.threadId
    ? { kind, threadId: options.threadId }
    : { kind };
  const unhandled = window.dispatchEvent(
    new CustomEvent<PilotModalRequest>(PILOT_MODAL_EVENTS[kind], {
      cancelable: true,
      detail: request,
    }),
  );
  if (unhandled) pendingModal = request;
}

export function takePendingModal(): PilotModalRequest | null {
  const request = pendingModal;
  pendingModal = null;
  return request;
}

/**
 * Modal in the browser's top layer, so it covers every pane wherever it is mounted
 * and keeps the plugin's scoped styles (a body portal would lose them).
 */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        // Dismissing a file chooser inside the dialog bubbles its own cancel event.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        // The browser may close the dialog itself on a repeated Escape.
        if (!ref.current?.open) onClose();
      }}
      onKeyDown={(e) => {
        // Keep Escape from also triggering bb's "Back to app".
        if (e.key === "Escape") e.stopPropagation();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto max-h-[min(88dvh,780px)] w-[calc(100%-2rem)] max-w-[440px] flex-col overflow-hidden rounded-2xl border border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/50 open:flex"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className={`${GHOST_BUTTON} -my-1 -mr-1.5 w-7 px-0`}
        >
          <Icon name="X" className="size-4" aria-hidden />
        </button>
      </div>
      {children}
    </dialog>
  );
}

const POPOVER_GAP = 6;
const POPOVER_EDGE = 12;

/**
 * Panel floating beside its anchor. It stays where it is in the DOM, which keeps the plugin's
 * scoped styles and a modal's focus scope, but shows in the browser's top layer: scroll areas
 * cannot clip it and container queries cannot offset it. Focuses `[data-autofocus]` on open.
 */
export function FloatingPopover({
  anchorRef,
  onClose,
  width,
  align = "start",
  children,
  ...rest
}: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Defaults to the anchor's width. */
  width?: number;
  /** Which part of the anchor to line up with. */
  align?: "start" | "center" | "end";
  children: ReactNode;
} & Pick<HTMLAttributes<HTMLDivElement>, "id" | "role" | "aria-label">) {
  const ref = useRef<HTMLDivElement | null>(null);
  const above = useRef(false);

  const place = useCallback(() => {
    const popover = ref.current;
    const anchor = anchorRef.current?.getBoundingClientRect();
    if (!popover || !anchor) return;
    const boxWidth = Math.min(width ?? anchor.width, window.innerWidth - 2 * POPOVER_EDGE);
    popover.style.width = `${boxWidth}px`;
    const height = popover.scrollHeight + popover.offsetHeight - popover.clientHeight;
    const roomAbove = anchor.top - POPOVER_GAP - POPOVER_EDGE;
    const roomBelow = window.innerHeight - anchor.bottom - POPOVER_GAP - POPOVER_EDGE;
    // Keep the current side while it fits, so filtering a list never makes it jump across.
    if (height > (above.current ? roomAbove : roomBelow)) above.current = roomAbove > roomBelow;
    const maxHeight = Math.max(0, above.current ? roomAbove : roomBelow);
    const top = above.current
      ? anchor.top - POPOVER_GAP - Math.min(height, maxHeight)
      : anchor.bottom + POPOVER_GAP;
    const spare = anchor.width - boxWidth;
    const left = anchor.left + (align === "end" ? spare : align === "center" ? spare / 2 : 0);
    const maxLeft = window.innerWidth - boxWidth - POPOVER_EDGE;
    popover.style.maxHeight = `${maxHeight}px`;
    popover.style.top = `${top}px`;
    popover.style.left = `${Math.max(POPOVER_EDGE, Math.min(left, maxLeft))}px`;
  }, [anchorRef, width, align]);

  useLayoutEffect(() => {
    const popover = ref.current;
    const anchor = anchorRef.current;
    if (!popover || !anchor) return;
    popover.showPopover();
    place();
    popover.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(popover);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      const hadFocus = popover.contains(document.activeElement);
      popover.hidePopover();
      if (hadFocus) {
        const trigger = anchor.matches("button") ? anchor : anchor.querySelector("button");
        trigger?.focus({ preventScroll: true });
      }
    };
  }, [anchorRef, place]);

  // The anchor can move whenever the form around it changes.
  useLayoutEffect(place);

  useEffect(() => {
    const isInside = (target: Node) =>
      Boolean(ref.current?.contains(target) || anchorRef.current?.contains(target));
    const handleMouseDown = (event: MouseEvent) => {
      if (isInside(event.target as Node)) return;
      // A click on the modal's backdrop closes only the popover, not the modal as well.
      if (event.target instanceof HTMLDialogElement) event.stopPropagation();
      onClose();
    };
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      if (!isInside(target) && !target.contains(ref.current)) onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Close only the popover, not the modal or page around it.
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("focusin", handleFocusIn);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [anchorRef, onClose]);

  return (
    <div
      ref={ref}
      popover="manual"
      className="fixed inset-auto z-50 m-0 overflow-y-auto overscroll-contain rounded-xl border border-border bg-background p-0 text-left text-foreground shadow-xl"
      {...rest}
    >
      {children}
    </div>
  );
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  detail?: string;
  icon?: ReactNode;
}

const TYPEAHEAD_RESET_MS = 600;

/** Property row with a dropdown. Focus stays on the trigger, as with a native select. */
export function PropertySelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];

  const scrollToOption = (index: number) =>
    document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: "nearest" });

  useLayoutEffect(() => {
    if (open) scrollToOption(active);
    // Later moves scroll from the key handler, so hovering a row never scrolls the list.
  }, [open]);

  const show = (index: number) => {
    setActive(index);
    setOpen(true);
    scrollToOption(index);
  };

  const choose = (index: number) => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
    setOpen(false);
  };

  const handleKeyDown = (e: ReactKeyboardEvent) => {
    const { key } = e;
    const last = options.length - 1;
    if (key === "Tab") {
      setOpen(false);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      e.preventDefault();
      if (!open) show(Math.max(0, selectedIndex));
      else show(key === "ArrowDown" ? Math.min(last, active + 1) : Math.max(0, active - 1));
    } else if (key === "Home" || key === "End") {
      e.preventDefault();
      show(key === "Home" ? 0 : last);
    } else if (key.length === 1 && key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const { text, at } = typed.current;
      const next = (e.timeStamp - at < TYPEAHEAD_RESET_MS ? text : "") + key.toLowerCase();
      typed.current = { text: next, at: e.timeStamp };
      const index = options.findIndex((o) => o.label.toLowerCase().startsWith(next));
      if (index >= 0) show(index);
    }
  };

  return (
    // Not a <label>: it would turn every click inside the list into a click on the trigger.
    <div className="flex h-9 items-center justify-between gap-6">
      <span id={`${id}-label`} className="shrink-0 text-sm text-muted-foreground">
        {label}
      </span>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-labelledby={`${id}-label`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onKeyDown={handleKeyDown}
        onClick={(e) => {
          if (!open) show(Math.max(0, selectedIndex));
          // Enter and Space arrive as clicks without a pointer.
          else if (e.detail === 0) choose(active);
          else setOpen(false);
        }}
        className={PROPERTY_TRIGGER}
      >
        {selected?.icon}
        <span className="truncate">{selected?.label ?? (value || "Choose…")}</span>
        <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open && (
        <FloatingPopover
          anchorRef={triggerRef}
          onClose={() => setOpen(false)}
          width={PROPERTY_POPOVER_WIDTH}
          align="end"
        >
          <ul
            id={`${id}-list`}
            role="listbox"
            aria-labelledby={`${id}-label`}
            tabIndex={-1}
            // Keeps focus on the trigger, which handles the keyboard.
            onMouseDown={(e) => e.preventDefault()}
            className="max-h-60 overflow-y-auto p-1"
          >
            {options.map((option, index) => (
              <li
                key={option.value}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === selectedIndex}
                data-active={index === active || undefined}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(index)}
                className={OPTION_ROW}
              >
                {option.icon}
                <span title={option.label} className="min-w-0 flex-1 truncate">
                  {option.label}
                </span>
                {option.detail && (
                  <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                    {option.detail}
                  </span>
                )}
                <Icon
                  name="Check"
                  className={`size-3.5 shrink-0 ${index === selectedIndex ? "" : "invisible"}`}
                  aria-hidden
                />
              </li>
            ))}
          </ul>
        </FloatingPopover>
      )}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0 space-y-1.5">
      <span className={`block ${FIELD_LABEL}`}>
        {label}
        {hint && <span className="ml-1.5 font-normal text-muted-foreground">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

const DEFAULT_PROJECT_HINT = "New crew threads start here unless you choose another project";

export interface OwnedProjectsValue {
  projectIds: string[];
  defaultProjectId: string | null;
}

interface OwnedProjectsProps {
  projects: readonly ProjectSummary[];
  value: OwnedProjectsValue;
  onChange: (value: OwnedProjectsValue) => void;
}

/** Attaches or detaches a project, so that a Pilot with projects always has a default. */
function toggleProject(value: OwnedProjectsValue, id: string): OwnedProjectsValue {
  if (!value.projectIds.includes(id)) {
    return {
      projectIds: [...value.projectIds, id],
      defaultProjectId: value.defaultProjectId ?? id,
    };
  }
  const projectIds = value.projectIds.filter((p) => p !== id);
  return {
    projectIds,
    defaultProjectId:
      value.defaultProjectId === id ? (projectIds[0] ?? null) : value.defaultProjectId,
  };
}

interface ProjectFolders {
  /** Known projects, including ones added here that `projects` does not list yet. */
  allProjects: readonly ProjectSummary[];
  /** Attaches the project for a folder, creating it in bb first when needed. */
  attachFolder: (path: string) => Promise<ProjectSummary | null>;
  /** Attaches a folder chosen in the system's own folder dialog. */
  chooseFolder: () => Promise<void>;
  choosingFolder: boolean;
}

function useProjectFolders({ projects, value, onChange }: OwnedProjectsProps): ProjectFolders {
  const rpc = useRpc<typeof rpcContract>();
  const [extraProjects, setExtraProjects] = useState<ProjectSummary[]>([]);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const mounted = useRef(false);
  // Adding a folder can take minutes in the system dialog, and the selection may change meanwhile.
  const latest = useRef({ value, onChange });

  useLayoutEffect(() => {
    latest.current = { value, onChange };
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const allProjects = useMemo(() => {
    const known = new Set(projects.map((p) => p.id));
    return [...projects, ...extraProjects.filter((p) => !known.has(p.id))];
  }, [projects, extraProjects]);

  const attachFolder = async (path: string): Promise<ProjectSummary | null> => {
    try {
      const { project, created } = await rpc.call("ensureProjectFromPath", { path });
      setExtraProjects((prev) => [...prev.filter((p) => p.id !== project.id), project]);
      const current = latest.current;
      if (!current.value.projectIds.includes(project.id)) {
        current.onChange(toggleProject(current.value, project.id));
      }
      if (created) toast.success(`Added project ${project.name}`);
      return project;
    } catch (err) {
      toast.error(errorMessage(err, "Could not add that folder."));
      return null;
    }
  };

  const chooseFolder = async () => {
    setChoosingFolder(true);
    try {
      const { path } = await rpc.call("pickProjectFolder", null);
      // Nothing to attach it to once the form is gone.
      if (path && mounted.current) await attachFolder(path);
    } catch (err) {
      toast.error(errorMessage(err, "Could not open folder picker."));
    } finally {
      setChoosingFolder(false);
    }
  };

  return { allProjects, attachFolder, chooseFolder, choosingFolder };
}

/** Compact property row for a Pilot's projects; several projects also show as chips below it. */
export function ProjectsProperty({ projects, value, onChange }: OwnedProjectsProps) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const folders = useProjectFolders({ projects, value, onChange });
  const { projectIds, defaultProjectId } = value;
  const names = new Map(folders.allProjects.map((p) => [p.id, p.name]));

  return (
    <div role="group" aria-labelledby={`${id}-label`}>
      <div className="flex h-9 items-center justify-between gap-6">
        <span id={`${id}-label`} className="shrink-0 text-sm text-muted-foreground">
          Projects
        </span>
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={PROPERTY_TRIGGER}
        >
          <Icon name="Folder" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {folders.choosingFolder ? (
            <span className="truncate text-muted-foreground">Choosing folder…</span>
          ) : defaultProjectId ? (
            <span className="truncate">{names.get(defaultProjectId) ?? defaultProjectId}</span>
          ) : (
            <span className="truncate text-muted-foreground">Choose a project</span>
          )}
          {projectIds.length > 1 && !folders.choosingFolder && (
            <span className="shrink-0 text-muted-foreground">+{projectIds.length - 1}</span>
          )}
          <Icon
            name="ChevronDown"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </button>
        {open && (
          <FloatingPopover
            anchorRef={triggerRef}
            onClose={() => setOpen(false)}
            width={PROJECTS_POPOVER_WIDTH}
            align="end"
          >
            <ProjectMenu
              folders={folders}
              value={value}
              onChange={onChange}
              onClose={() => setOpen(false)}
            />
          </FloatingPopover>
        )}
      </div>
      {projectIds.length > 1 && (
        <ul className="flex flex-wrap justify-end gap-1.5 pb-1.5">
          {projectIds.map((projectId) => {
            const name = names.get(projectId) ?? projectId;
            return (
              <li
                key={projectId}
                className="inline-flex h-6 max-w-full items-center rounded-full bg-muted/60 pl-2.5 pr-1 text-xs"
              >
                {projectId === defaultProjectId ? (
                  <>
                    <span className="truncate text-foreground">{name}</span>
                    <span
                      title={DEFAULT_PROJECT_HINT}
                      className="ml-1.5 shrink-0 text-muted-foreground"
                    >
                      Default
                    </span>
                  </>
                ) : (
                  <button
                    type="button"
                    title="Make default"
                    aria-label={`Make ${name} the default project`}
                    onClick={() => onChange({ ...value, defaultProjectId: projectId })}
                    className="truncate rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    {name}
                  </button>
                )}
                <button
                  type="button"
                  title="Remove"
                  aria-label={`Remove ${name}`}
                  onClick={() => onChange(toggleProject(value, projectId))}
                  className="ml-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <Icon name="X" className="size-3" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Attach several projects to a Pilot and choose the one new threads use by default. */
export function OwnedProjectsPicker({ projects, value, onChange }: OwnedProjectsProps) {
  const id = useId();
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const folders = useProjectFolders({ projects, value, onChange });
  const { allProjects, choosingFolder } = folders;
  const byId = useMemo(() => new Map(allProjects.map((p) => [p.id, p])), [allProjects]);

  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <div ref={headerRef} className="flex items-center justify-between gap-2">
        <span id={`${id}-label`} className={FIELD_LABEL}>
          Projects
        </span>
        {value.projectIds.length > 0 && (
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={`${GHOST_BUTTON} -my-1 -mr-2`}
          >
            <Icon name="Plus" className="size-3.5" aria-hidden />
            {choosingFolder ? "Choosing folder…" : "Add project"}
          </button>
        )}
      </div>

      {value.projectIds.length === 0 ? (
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className={`${CONTROL} flex h-9 items-center gap-2 px-3 text-left text-muted-foreground`}
        >
          <Icon name="Folder" className="size-3.5 shrink-0" aria-hidden />
          {choosingFolder ? "Choosing folder…" : "Click to attach a project…"}
        </button>
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border bg-background">
          {value.projectIds.map((projectId) => {
            const project = byId.get(projectId);
            const name = project?.name ?? projectId;
            return (
              <li key={projectId} className="group flex items-center gap-2 py-1.5 pl-3 pr-1.5">
                <Icon
                  name="Folder"
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">{name}</div>
                  <div
                    className="truncate text-xs text-muted-foreground"
                    title={project?.path ?? undefined}
                  >
                    {project
                      ? project.path
                        ? shortenHome(project.path)
                        : "No local folder"
                      : "No longer in bb"}
                  </div>
                </div>
                {value.defaultProjectId === projectId ? (
                  <span
                    title={DEFAULT_PROJECT_HINT}
                    className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground"
                  >
                    Default
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Make ${name} the default project`}
                    onClick={() => onChange({ ...value, defaultProjectId: projectId })}
                    className={`${GHOST_BUTTON} opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100`}
                  >
                    Set default
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  title="Remove"
                  onClick={() => onChange(toggleProject(value, projectId))}
                  className={`${GHOST_BUTTON} w-7 px-0 opacity-60 hover:opacity-100 focus-visible:opacity-100`}
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {open && (
        <FloatingPopover anchorRef={headerRef} onClose={() => setOpen(false)}>
          <ProjectMenu
            folders={folders}
            value={value}
            onChange={onChange}
            onClose={() => setOpen(false)}
            showPaths
          />
        </FloatingPopover>
      )}
    </div>
  );
}

interface FolderRow {
  name: string;
  path: string;
  projectId: string | null;
  /** The folder being browsed, rather than one inside it. */
  isCurrent: boolean;
}

interface FolderListing {
  /** The text these rows answer; they are out of date once it changes. */
  query: string;
  rows: FolderRow[];
  error: string | null;
}

const PATH_DEBOUNCE_MS = 100;
/** Keeps the folders in view below projects that also match a typed path. */
const MAX_PROJECTS_ABOVE_FOLDERS = 3;
const MENU_SECTION =
  "flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground";

/** Lists the folders on disk that complete `path`, or nothing while it is null. */
function useFolderListing(path: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [listing, setListing] = useState<FolderListing | null>(null);

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    const load = async () => {
      let next: FolderListing;
      try {
        const res = await rpc.call("listHostDirectory", { query: path });
        const rows: FolderRow[] = res.folders.map((f) => ({ ...f, isCurrent: false }));
        const { exactDirPath } = res;
        if (exactDirPath && !rows.some((r) => r.path === exactDirPath)) {
          rows.unshift({
            name: exactDirPath.slice(exactDirPath.lastIndexOf("/") + 1),
            path: exactDirPath,
            projectId: res.exactProjectId,
            isCurrent: true,
          });
        }
        next = { query: path, rows, error: null };
      } catch (err) {
        next = { query: path, rows: [], error: errorMessage(err, "Could not list folders.") };
      }
      if (!cancelled) setListing(next);
    };
    const timer = setTimeout(() => void load(), PATH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [rpc, path]);

  return { listing: path === null ? null : listing, setListing };
}

/**
 * Searchable list that attaches and detaches projects in place. Typing a path browses folders
 * on disk instead, which become bb projects once attached.
 */
function ProjectMenu({
  folders: { allProjects, attachFolder, chooseFolder, choosingFolder },
  value,
  onChange,
  onClose,
  showPaths = false,
}: Omit<OwnedProjectsProps, "projects"> & {
  folders: ProjectFolders;
  onClose: () => void;
  /** Otherwise paths show only while searching, when they explain a match. */
  showPaths?: boolean;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  /** Row the user moved to; null leaves the best match active. */
  const [moved, setMoved] = useState<number | null>(null);
  const [addingPath, setAddingPath] = useState<string | null>(null);

  const trimmed = query.trim();
  const isPath =
    trimmed.startsWith("/") || trimmed.startsWith("~") || /^[A-Za-z]:[/\\]/u.test(trimmed);
  const { listing, setListing } = useFolderListing(isPath ? trimmed : null);
  // Earlier rows stay visible while newer ones load, but cannot be chosen.
  const loading = isPath && listing?.query !== trimmed;
  const folderRows = listing?.rows ?? [];

  const q = trimmed.toLowerCase();
  let matches = q
    ? allProjects.filter((p) =>
        [p.name, p.path, p.path && shortenHome(p.path)].some((text) =>
          text?.toLowerCase().includes(q),
        ),
      )
    : allProjects;
  if (isPath) {
    const listed = new Set(folderRows.map((r) => r.projectId));
    matches = matches.filter((p) => !listed.has(p.id)).slice(0, MAX_PROJECTS_ABOVE_FOLDERS);
  }

  const rowCount = matches.length + folderRows.length;
  const active = moved ?? (folderRows.length > 0 ? matches.length : loading ? -1 : 0);
  const activeFolder = loading ? undefined : folderRows[active - matches.length];

  // Results arrive after the typing that asked for them, so a row chosen before is meaningless.
  useLayoutEffect(() => {
    setMoved(null);
    document.getElementById(`${id}-list`)?.scrollTo({ top: 0 });
  }, [id, listing?.query]);

  const search = (text: string) => {
    setQuery(text);
    setMoved(null);
  };

  const browse = (path: string) => {
    search(`${path}/`);
    // Browsers keep showing the start of a long value set from code.
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input) input.scrollLeft = input.scrollWidth;
    });
  };

  const chooseFolderRow = async (row: FolderRow) => {
    if (loading || addingPath !== null) return;
    if (row.projectId && allProjects.some((p) => p.id === row.projectId)) {
      onChange(toggleProject(value, row.projectId));
      return;
    }
    setAddingPath(row.path);
    const project = await attachFolder(row.path);
    setAddingPath(null);
    if (!project) return;
    setListing(
      (prev) =>
        prev && {
          ...prev,
          rows: prev.rows.map((r) => (r.path === row.path ? { ...r, projectId: project.id } : r)),
        },
    );
  };

  const handleKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      // Never submits the form around it.
      e.preventDefault();
      const match = matches[active];
      if (match) onChange(toggleProject(value, match.id));
      else if (activeFolder) void chooseFolderRow(activeFolder);
    } else if (e.key === "Tab" && !e.shiftKey && (loading || activeFolder)) {
      // Completes the path; focus must not leave the field while a completion is on its way.
      e.preventDefault();
      if (activeFolder && !activeFolder.isCurrent) browse(activeFolder.path);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rowCount === 0) return;
      const next =
        e.key === "ArrowDown" ? (active + 1) % rowCount : active <= 0 ? rowCount - 1 : active - 1;
      setMoved(next);
      document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-border/60 px-3">
        <Icon name="Search" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={inputRef}
          type="text"
          data-autofocus
          role="combobox"
          aria-label="Search projects or type a path"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={`${id}-list`}
          aria-activedescendant={active >= 0 && active < rowCount ? `${id}-${active}` : undefined}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search projects or type a path…"
          maxLength={1024}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-subtle-foreground"
        />
      </div>
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label="Projects"
        aria-multiselectable="true"
        tabIndex={-1}
        // Keeps focus in the search field.
        onMouseDown={(e) => e.preventDefault()}
        className={`${isPath ? "max-h-72" : "max-h-56"} overflow-y-auto p-1`}
      >
        {isPath && matches.length > 0 && (
          <li role="presentation" className={MENU_SECTION}>
            Projects
          </li>
        )}
        {matches.map((project, index) => {
          const attached = value.projectIds.includes(project.id);
          const path = project.path ? shortenHome(project.path) : "No local folder";
          return (
            <li
              key={project.id}
              id={`${id}-${index}`}
              role="option"
              aria-selected={attached}
              data-active={index === active || undefined}
              title={path}
              onMouseMove={() => setMoved(index)}
              onClick={() => onChange(toggleProject(value, project.id))}
              className={OPTION_ROW}
            >
              <Icon name="Folder" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{project.name}</span>
                {(showPaths || q) && (
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {path}
                  </span>
                )}
              </span>
              {value.projectIds.length > 1 && value.defaultProjectId === project.id && (
                <span className="shrink-0 text-xs text-muted-foreground">Default</span>
              )}
              <Icon
                name="Check"
                className={`size-3.5 shrink-0 ${attached ? "" : "invisible"}`}
                aria-hidden
              />
            </li>
          );
        })}
        {isPath && (
          <li role="presentation" className={MENU_SECTION}>
            Folders
            {loading && <Icon name="Spinner" className="size-3 animate-spin" aria-hidden />}
          </li>
        )}
        {folderRows.map((row, folderIndex) => {
          const index = matches.length + folderIndex;
          const attached = row.projectId !== null && value.projectIds.includes(row.projectId);
          return (
            <li
              key={row.path}
              id={`${id}-${index}`}
              role="option"
              aria-selected={attached}
              aria-disabled={loading || undefined}
              data-active={index === active || undefined}
              title={row.path}
              onMouseMove={() => setMoved(index)}
              onClick={() => void chooseFolderRow(row)}
              className={`${OPTION_ROW} transition-opacity ${loading ? "opacity-60" : ""}`}
            >
              <Icon name="Folder" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{row.name}</span>
                <span className="block truncate font-mono text-xs text-muted-foreground">
                  {shortenHome(row.path)}
                </span>
              </span>
              {addingPath === row.path ? (
                <Icon
                  name="Spinner"
                  className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                  aria-label="Adding project"
                />
              ) : (
                attached && <Icon name="Check" className="size-3.5 shrink-0" aria-hidden />
              )}
              {!row.isCurrent && (
                <button
                  type="button"
                  // Tab in the search field does the same.
                  tabIndex={-1}
                  title="Open folder"
                  aria-label={`Browse inside ${row.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    browse(row.path);
                  }}
                  className="-my-1 -mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                >
                  <Icon name="ChevronRight" className="size-3.5" aria-hidden />
                </button>
              )}
            </li>
          );
        })}
        {(isPath ? folderRows : matches).length === 0 && !loading && (
          <li className="px-2 py-1.5 text-sm text-muted-foreground">
            {listing?.error ??
              (isPath
                ? "No matching folders."
                : q
                  ? "No matching projects."
                  : "No projects yet. Type a path or choose a folder.")}
          </li>
        )}
      </ul>
      <div className="border-t border-border/60 p-1">
        <button
          type="button"
          disabled={choosingFolder}
          onClick={() => {
            // The system dialog takes focus, which would leave this popover open behind it.
            onClose();
            void chooseFolder();
          }}
          className={`${OPTION_ROW} w-full text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50`}
        >
          <Icon name="FolderPlus" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          Choose folder…
        </button>
      </div>
    </>
  );
}
