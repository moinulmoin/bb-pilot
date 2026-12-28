import { useMemo, useState } from "react";
import { useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import type { PilotSummary } from "../../server.js";
import {
  GHOST_BUTTON,
  Icon,
  PRIMARY_BUTTON,
  PilotIcon,
  StatusDot,
  openPilotModal,
  parsePilotPath,
  sortPilots,
  usePilotState,
} from "./shared.js";

const SEARCH_THRESHOLD = 6;

function subtitle(pilot: PilotSummary): string {
  const extra = pilot.projectIds.length - 1;
  const project = pilot.projectName
    ? extra > 0
      ? `${pilot.projectName} +${extra}`
      : pilot.projectName
    : "No project";
  return pilot.crew.length > 0 ? `${project} · ${pilot.crew.length} crew` : project;
}

/** Replaces bb's thread list while the Pilots page is open. */
export function PilotsSidebar({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const { state, error, refresh } = usePilotState();
  const [query, setQuery] = useState("");
  const { pilotId: activeId, draftId: activeDraftId } = parsePilotPath(subPath);

  const pilots = useMemo(() => sortPilots(state?.pilots ?? []), [state]);
  const drafts = state?.drafts ?? [];
  const showSearch = pilots.length + drafts.length >= SEARCH_THRESHOLD;
  const q = showSearch ? query.trim().toLowerCase() : "";
  const visible = q
    ? pilots.filter((p) =>
        [p.name, p.description, ...p.projects.map((project) => project.name)].some((text) =>
          text.toLowerCase().includes(q),
        ),
      )
    : pilots;
  const visibleDrafts = q
    ? drafts.filter((d) =>
        [d.name, d.description, ...d.projects.map((project) => project.name)].some((text) =>
          text.toLowerCase().includes(q),
        ),
      )
    : drafts;

  return (
    <div className="mt-1 flex flex-col gap-3 text-sidebar-foreground">
      <div className="space-y-2">
        <div className="flex h-7 items-center px-2">
          <h2 className="text-sm font-medium">Pilots</h2>
        </div>
        <button
          type="button"
          onClick={() => openPilotModal("create")}
          className={`${PRIMARY_BUTTON} w-full`}
        >
          <Icon name="Plus" className="size-4" aria-hidden />
          New Pilot
        </button>
        {showSearch && (
          <div className="relative">
            <Icon
              name="Search"
              className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter Pilots"
              placeholder="Filter"
              className="h-8 w-full rounded-md bg-sidebar-accent/60 pl-7 pr-2 text-sm text-sidebar-foreground placeholder:text-subtle-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            />
          </div>
        )}
      </div>

      <nav aria-label="Pilots">
        {!state && error && (
          <div className="space-y-1 px-2 text-sm text-muted-foreground">
            <p>Could not load Pilots.</p>
            <button
              type="button"
              onClick={() => void refresh()}
              className={`${GHOST_BUTTON} -ml-2`}
            >
              Try again
            </button>
          </div>
        )}
        {state && pilots.length === 0 && drafts.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">Pilots you create appear here.</p>
        )}
        {q && visible.length === 0 && visibleDrafts.length === 0 && (
          <p className="px-2 text-sm text-muted-foreground">No Pilots match “{query.trim()}”.</p>
        )}
        <ul className="space-y-0.5">
          {visibleDrafts.map((draft) => {
            const active = draft.draftId === activeDraftId;
            return (
              <li key={draft.draftId}>
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() =>
                    navigate.toPluginPanel("pilots", {
                      subPath: `draft/${encodeURIComponent(draft.draftId)}`,
                    })
                  }
                  className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                    active ? "bg-sidebar-accent" : ""
                  }`}
                >
                  <PilotIcon providerId={draft.providerId} icon={draft.icon} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{draft.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {draft.projectName ?? "Ready to start"}
                    </span>
                  </span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    New
                  </span>
                </button>
              </li>
            );
          })}
          {visible.map((pilot) => {
            const active = pilot.threadId === activeId;
            const needsCount =
              (pilot.needsAttention ? 1 : 0) +
              pilot.crew.filter((c) => c.needsAttention).length;
            return (
              <li key={pilot.threadId}>
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => navigate.toPluginPanel("pilots", { subPath: pilot.threadId })}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                    active ? "bg-sidebar-accent" : ""
                  }`}
                >
                  <PilotIcon providerId={pilot.providerId} icon={pilot.icon} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{pilot.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {subtitle(pilot)}
                    </span>
                  </span>
                  {needsCount > 0 ? (
                    <span
                      title={`${needsCount} waiting on you`}
                      className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/20 px-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400"
                    >
                      {needsCount}
                    </span>
                  ) : (
                    pilot.status !== "idle" && <StatusDot status={pilot.status} />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
