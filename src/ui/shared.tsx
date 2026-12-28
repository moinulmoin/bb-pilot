import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { PilotStatePayload, PilotSummary, ProjectSummary, rpcContract } from "../../server.js";

export { Icon };

export const EMOJI_PRESETS = ["🧭", "✈️", "⚡", "🛠️", "🚀", "🎯", "🧠", "📋"];

const BUTTON_BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
export const PRIMARY_BUTTON = `${BUTTON_BASE} h-8 bg-primary px-3 text-sm text-primary-foreground hover:bg-primary/90`;
export const SECONDARY_BUTTON = `${BUTTON_BASE} h-8 border border-border bg-background px-3 text-sm text-foreground hover:bg-accent`;
export const GHOST_BUTTON = `${BUTTON_BASE} h-7 px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground`;
export const DANGER_BUTTON = `${BUTTON_BASE} h-8 bg-destructive px-3 text-sm text-destructive-foreground hover:bg-destructive/90`;
export const INPUT =
  "w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground placeholder:text-subtle-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function statusDotClass(status: string): string {
  switch (status) {
    case "active":
    case "running":
    case "starting":
      return "bg-primary";
    case "error":
    case "failed":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/50";
  }
}

export function formatDrivePath(driveDir: string, driveRoot: string, drive: string): string {
  const cleanRoot = driveRoot.trim().replace(/\/+$/u, "");
  if (cleanRoot.startsWith("~")) {
    return `${cleanRoot}/${drive}`;
  }
  return driveDir.replace(/^\/(?:Users|home)\/[^/]+/u, "~");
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
/**
 * Dedicated icon slot for a Pilot — ALWAYS separate from the title text.
 * Defaults to the Pilot's agent/provider icon; shows a custom icon when chosen.
 */
export function PilotIcon({
  providerId,
  icon,
  size = "md",
}: {
  providerId?: string | null;
  icon?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  const { providers } = useProviders();
  const cleanIcon = icon?.trim() ?? "";
  const boxClass =
    size === "sm"
      ? "size-4 text-xs"
      : size === "lg"
        ? "size-7 text-2xl"
        : "size-5 text-sm";
  const glyphClass = size === "sm" ? "size-3.5" : size === "lg" ? "size-6" : "size-4";

  if (cleanIcon) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center leading-none ${boxClass}`}
      >
        {cleanIcon}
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
        fallback="Compass"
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

export type PilotTab = "crew" | "drive" | "settings";

export function parsePilotPath(subPath: string): { pilotId: string | null; tab: PilotTab } {
  const [rawId, rawTab] = subPath.split("/").filter(Boolean);
  const tab = rawTab === "drive" || rawTab === "settings" ? rawTab : "crew";
  return { pilotId: rawId ? decodeURIComponent(rawId) : null, tab };
}

export function usePilotState(): {
  state: PilotStatePayload | null;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<PilotStatePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const latest = useRef<Promise<void>>(Promise.resolve());

  // Resolves once the newest request has landed, even when this one was superseded.
  const refresh = useCallback((): Promise<void> => {
    const id = ++requestId.current;
    const run = async () => {
      try {
        const next = await rpc.call("getState", null);
        if (id !== requestId.current) return latest.current;
        setState(next);
        setError(null);
      } catch (err) {
        if (id !== requestId.current) return latest.current;
        setError(errorMessage(err, "Could not reach bb."));
      }
    };
    latest.current = run();
    return latest.current;
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useRealtime("pilots:changed", () => void refresh());

  return { state, error, refresh };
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
      className="m-auto max-h-[min(90dvh,860px)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <div>
        <div className="flex items-center justify-between gap-3 px-5 pt-4">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className={`${GHOST_BUTTON} w-7 px-0`}>
            <Icon name="X" className="size-4" aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </dialog>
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
      <span className="block text-sm font-medium text-foreground">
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

/** Emoji presets plus free text; empty means the agent's own icon. */
export function IconField({
  icon,
  providerId,
  onChange,
}: {
  icon: string;
  providerId?: string | null;
  onChange: (icon: string) => void;
}) {
  const optionClass = (selected: boolean) =>
    `inline-flex size-8 items-center justify-center rounded-md text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      selected ? "bg-accent ring-1 ring-border" : "hover:bg-accent"
    }`;
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium text-foreground">Icon</legend>
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          aria-label="Use the agent's icon"
          title="Use the agent's icon"
          aria-pressed={!icon.trim()}
          onClick={() => onChange("")}
          className={optionClass(!icon.trim())}
        >
          <PilotIcon providerId={providerId} size="md" />
        </button>
        {EMOJI_PRESETS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-pressed={icon === emoji}
            onClick={() => onChange(emoji)}
            className={optionClass(icon === emoji)}
          >
            {emoji}
          </button>
        ))}
        <input
          type="text"
          value={icon}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Custom emoji"
          placeholder="Custom"
          maxLength={16}
          className={`${INPUT} ml-1 h-8 max-w-24`}
        />
      </div>
    </fieldset>
  );
}

export interface OwnedProjectsValue {
  projectIds: string[];
  defaultProjectId: string | null;
}

/** Attach several projects to a Pilot and choose the one new threads use by default. */
export function OwnedProjectsPicker({
  projects,
  value,
  onChange,
}: {
  projects: readonly ProjectSummary[];
  value: OwnedProjectsValue;
  onChange: (value: OwnedProjectsValue) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const q = query.trim().toLowerCase();
  const available = projects.filter((p) => !value.projectIds.includes(p.id));
  const matches = available.filter(
    (p) => !q || p.name.toLowerCase().includes(q) || p.path?.toLowerCase().includes(q),
  );

  const add = (id: string) => {
    onChange({
      projectIds: [...value.projectIds, id],
      defaultProjectId: value.defaultProjectId ?? id,
    });
    setQuery("");
    if (available.length === 1) setAdding(false);
  };

  const remove = (id: string) => {
    const projectIds = value.projectIds.filter((p) => p !== id);
    onChange({
      projectIds,
      defaultProjectId:
        value.defaultProjectId === id ? (projectIds[0] ?? null) : value.defaultProjectId,
    });
  };

  return (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="text-sm font-medium text-foreground">Owned projects</legend>
      <p className="text-xs text-muted-foreground">
        New crew threads start in the default project unless you choose another.
      </p>

      <div className="overflow-hidden rounded-md border border-border">
        {value.projectIds.length === 0 && (
          <p className="px-3 py-2.5 text-sm text-muted-foreground">No projects attached.</p>
        )}
        <ul className="divide-y divide-border">
          {value.projectIds.map((id) => {
            const project = byId.get(id);
            const name = project?.name ?? id;
            return (
              <li key={id} className="flex items-center gap-2 py-1.5 pl-3 pr-1.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm text-foreground">{name}</div>
                  <div className="truncate text-xs text-muted-foreground" title={project?.path ?? undefined}>
                    {project ? (project.path ?? "No local folder") : "No longer in bb"}
                  </div>
                </div>
                {value.defaultProjectId === id ? (
                  <span className="px-2 text-xs font-medium text-foreground">Default</span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Make ${name} the default project`}
                    onClick={() => onChange({ ...value, defaultProjectId: id })}
                    className={GHOST_BUTTON}
                  >
                    Make default
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  title="Remove"
                  onClick={() => remove(id)}
                  className={`${GHOST_BUTTON} w-7 px-0`}
                >
                  <Icon name="X" className="size-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>

        {adding ? (
          <div className="border-t border-border bg-muted/30 p-1.5">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (matches[0]) add(matches[0].id);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setAdding(false);
                  }
                }}
                aria-label="Find a project"
                placeholder="Find a project"
                className={INPUT}
              />
              <button type="button" onClick={() => setAdding(false)} className={GHOST_BUTTON}>
                Done
              </button>
            </div>
            <ul className="mt-1.5 max-h-44 overflow-y-auto">
              {matches.map((project) => (
                <li key={project.id}>
                  <button
                    type="button"
                    onClick={() => add(project.id)}
                    className="flex w-full min-w-0 items-baseline gap-2 rounded px-2 py-1.5 text-left text-sm text-foreground hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                  >
                    <span className="max-w-[60%] shrink-0 truncate">{project.name}</span>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {project.path}
                    </span>
                  </button>
                </li>
              ))}
              {matches.length === 0 && (
                <li className="px-2 py-1.5 text-sm text-muted-foreground">
                  {available.length === 0 ? "Every project is attached." : "No matching projects."}
                </li>
              )}
            </ul>
          </div>
        ) : (
          <button
            type="button"
            disabled={available.length === 0}
            onClick={() => {
              setQuery("");
              setAdding(true);
            }}
            className="flex w-full items-center gap-1.5 border-t border-border px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
          >
            <Icon name="Plus" className="size-3.5" aria-hidden />
            Add project
          </button>
        )}
      </div>
    </fieldset>
  );
}
