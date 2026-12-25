import { useCallback, useEffect, useMemo, useState } from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
  useRpc,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type {
  LooseThreadSummary,
  PilotStatePayload,
  PilotSummary,
  ProjectSummary,
  ProviderSummary,
  rpcContract,
} from "./server.js";

type GetStateResult = PilotStatePayload;
type PilotItem = PilotSummary;
type ProjectItem = ProjectSummary;
type ProviderItem = ProviderSummary;
type LooseThreadItem = LooseThreadSummary;
type DriveFileName = "PILOT.md" | "CREW.md" | "NOTES.md";

const EMOJI_PRESETS = ["🧭", "✈️", "⚡", "🛠️", "🚀", "🎯", "🧠", "📋"];

const DRIVE_FILE_HINTS: Record<DriveFileName, string> = {
  "PILOT.md": "Read ONLY by this Pilot — rules, routing overrides, and guardrails.",
  "CREW.md": "Automatically injected into every child crew thread spawned by this Pilot.",
  "NOTES.md": "Living plan, active decisions, and current handoff state.",
};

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

function formatDrivePath(driveDir: string, driveRoot: string, drive: string): string {
  const cleanRoot = driveRoot.trim().replace(/\/+$/u, "");
  if (cleanRoot.startsWith("~")) {
    return `${cleanRoot}/${drive}`;
  }
  return driveDir.replace(/^\/(?:Users|home)\/[^/]+/u, "~");
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function PilotsPanel({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();

  const [state, setState] = useState<GetStateResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"crew" | "drive" | "settings">("crew");
  const [search, setSearch] = useState("");

  // Modals
  const [showCreate, setShowCreate] = useState(subPath === "new");
  const [showPromote, setShowPromote] = useState(false);

  useEffect(() => {
    if (subPath === "new") setShowCreate(true);
  }, [subPath]);

  const refresh = useCallback(async () => {
    try {
      const data = await rpc.call("getState", null);
      setState(data);
      setLoadError(null);
      setSelectedId((prev) => {
        if (prev && data.pilots.some((p) => p.threadId === prev)) return prev;
        return data.pilots[0]?.threadId ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useRealtime("pilots:changed", () => {
    void refresh();
  });

  const filteredPilots = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    if (!q) return state.pilots;
    return state.pilots.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.projectName.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.drive.toLowerCase().includes(q),
    );
  }, [state, search]);

  const selectedPilot = useMemo(() => {
    if (!state || !selectedId) return null;
    return state.pilots.find((p) => p.threadId === selectedId) ?? null;
  }, [state, selectedId]);

  if (loading && !state) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
        Loading Pilots…
      </div>
    );
  }

  if (loadError && !state) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-sm text-destructive">Failed to load Pilots: {loadError}</p>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
        >
          Retry
        </button>
      </div>
    );
  }

  const pilots = state?.pilots ?? [];
  const projects = state?.projects ?? [];
  const providers = state?.providers ?? [];
  const looseThreads = state?.looseThreads ?? [];

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <h1 className="text-base font-semibold tracking-tight">Pilots</h1>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {pilots.length}
          </span>
          {state?.section && (
            <span className="hidden rounded-full border border-border bg-card px-2 py-0.5 text-xs text-muted-foreground sm:inline-flex">
              Sidebar section: {state.section.name}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowPromote(true)}
            disabled={looseThreads.length === 0}
            className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            Promote thread
          </button>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            + New Pilot
          </button>
        </div>
      </div>

      {/* Body */}
      {pilots.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="max-w-md space-y-4 rounded-xl border border-border bg-card p-6">
            <div className="text-2xl">🧭</div>
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold">No Pilots yet</h2>
              <p className="text-sm text-muted-foreground">
                Create a long-lived Pilot for a project to coordinate worker (“crew”) threads, keep
                plans and rules in an external Drive outside git, and stay organized in a dedicated{" "}
                <span className="font-medium text-foreground">
                  {state?.settings.sectionName || "Pilots"}
                </span>{" "}
                sidebar section.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                Create your first Pilot
              </button>
              {looseThreads.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowPromote(true)}
                  className="rounded-md border border-border bg-background px-4 py-2 text-xs font-medium text-foreground hover:bg-accent"
                >
                  Promote existing thread
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[300px_1fr]">
          {/* Left Pilot list */}
          <div className="flex min-h-0 flex-col border-b border-border md:border-b-0 md:border-r">
            {pilots.length > 3 && (
              <div className="border-b border-border p-2.5">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter Pilots…"
                  className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredPilots.map((pilot) => {
                const isSelected = pilot.threadId === selectedPilot?.threadId;
                return (
                  <button
                    key={pilot.threadId}
                    type="button"
                    onClick={() => setSelectedId(pilot.threadId)}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      isSelected
                        ? "border-border bg-accent text-accent-foreground"
                        : "border-transparent bg-transparent hover:bg-muted/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="shrink-0 text-sm leading-none">
                          {pilot.icon || "🧭"}
                        </span>
                        <span className="truncate text-sm font-medium">{pilot.name}</span>
                      </div>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(pilot.status)}`}
                        title={pilot.status}
                      />
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className="truncate rounded bg-muted px-1.5 py-0.5 font-medium">
                        {pilot.projectName}
                      </span>
                      <span>·</span>
                      <span>{pilot.crew.length} crew</span>
                      <span>·</span>
                      <span>{formatRelativeTime(pilot.updatedAt)}</span>
                    </div>
                    {pilot.description && (
                      <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">
                        {pilot.description}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Pilot workspace */}
          <div className="min-h-0 overflow-y-auto">
            {selectedPilot ? (
              <PilotDetail
                pilot={selectedPilot}
                driveRoot={state?.settings.driveRoot ?? "~/Pilots"}
                looseThreads={looseThreads.filter((t) => t.projectId === selectedPilot.projectId)}
                activeTab={activeTab}
                onTabChange={setActiveTab}
                onOpenThread={(id) => navigate.toThread(id)}
                onChanged={() => void refresh()}
              />
            ) : (
              <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">
                Select a Pilot to inspect its crew, Drive, and settings.
              </div>
            )}
          </div>
        </div>
      )}

      {showCreate && (
        <CreatePilotModal
          projects={projects}
          providers={providers}
          defaultSettings={state?.settings ?? null}
          onClose={() => {
            setShowCreate(false);
            if (subPath === "new") navigate.toPluginPanel("pilots", { replace: true });
          }}
          onCreated={(threadId) => {
            setShowCreate(false);
            void refresh();
            navigate.toThread(threadId);
          }}
        />
      )}

      {showPromote && (
        <PromoteThreadModal
          looseThreads={looseThreads}
          projects={projects}
          onClose={() => setShowPromote(false)}
          onPromoted={(threadId) => {
            setShowPromote(false);
            setSelectedId(threadId);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function PilotDetail({
  pilot,
  driveRoot,
  looseThreads,
  activeTab,
  onTabChange,
  onOpenThread,
  onChanged,
}: {
  pilot: PilotItem;
  driveRoot: string;
  looseThreads: LooseThreadItem[];
  activeTab: "crew" | "drive" | "settings";
  onTabChange: (tab: "crew" | "drive" | "settings") => void;
  onOpenThread: (threadId: string) => void;
  onChanged: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();

  // Crew adoption
  const [adoptId, setAdoptId] = useState("");
  const [busyThreadId, setBusyThreadId] = useState<string | null>(null);

  // Drive editor
  const [driveFile, setDriveFile] = useState<DriveFileName>("PILOT.md");
  const [driveData, setDriveData] = useState<{
    files: Record<DriveFileName, string>;
    reports: string[];
    skills: string[];
  } | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveSaving, setDriveSaving] = useState(false);

  // Settings form
  const [editName, setEditName] = useState(pilot.name);
  const [editIcon, setEditIcon] = useState(pilot.icon);
  const [editDescription, setEditDescription] = useState(pilot.description);
  const [syncTitle, setSyncTitle] = useState(true);
  const [savingMeta, setSavingMeta] = useState(false);
  const [confirmDemote, setConfirmDemote] = useState(false);

  useEffect(() => {
    setEditName(pilot.name);
    setEditIcon(pilot.icon);
    setEditDescription(pilot.description);
    setConfirmDemote(false);
    setAdoptId("");
  }, [pilot.threadId, pilot.name, pilot.icon, pilot.description]);

  const loadDrive = useCallback(async () => {
    setDriveLoading(true);
    try {
      const res = await rpc.call("getDriveFiles", { threadId: pilot.threadId });
      setDriveData({
        files: res.files,
        reports: res.reports,
        skills: res.skills,
      });
      setDraftContent(res.files[driveFile]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to read Drive files");
    } finally {
      setDriveLoading(false);
    }
  }, [rpc, pilot.threadId, driveFile]);

  useEffect(() => {
    if (activeTab === "drive") {
      void loadDrive();
    }
  }, [activeTab, pilot.threadId, loadDrive]);

  const handleSelectDriveFile = (next: DriveFileName) => {
    setDriveFile(next);
    if (driveData) {
      setDraftContent(driveData.files[next]);
    }
  };

  const isDirty = driveData ? draftContent !== driveData.files[driveFile] : false;

  const handleSaveDrive = async () => {
    setDriveSaving(true);
    try {
      await rpc.call("saveDriveFile", {
        threadId: pilot.threadId,
        file: driveFile,
        content: draftContent,
      });
      setDriveData((prev) =>
        prev ? { ...prev, files: { ...prev.files, [driveFile]: draftContent } } : prev,
      );
      toast.success(`Saved ${driveFile}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to save ${driveFile}`);
    } finally {
      setDriveSaving(false);
    }
  };

  const handleAdopt = async () => {
    if (!adoptId) return;
    setBusyThreadId(adoptId);
    try {
      await rpc.call("adoptThread", { pilotThreadId: pilot.threadId, threadId: adoptId });
      setAdoptId("");
      toast.success("Thread added to crew");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to adopt thread");
    } finally {
      setBusyThreadId(null);
    }
  };

  const handleRelease = async (threadId: string) => {
    setBusyThreadId(threadId);
    try {
      await rpc.call("releaseThread", { threadId });
      toast.success("Thread released from crew");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to release thread");
    } finally {
      setBusyThreadId(null);
    }
  };

  const handleSaveMeta = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setSavingMeta(true);
    try {
      await rpc.call("updatePilot", {
        threadId: pilot.threadId,
        name: editName.trim() || "Pilot",
        icon: editIcon.trim(),
        description: editDescription.trim(),
        syncTitle,
      });
      toast.success("Updated Pilot");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update Pilot");
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDemote = async () => {
    try {
      await rpc.call("demotePilot", { threadId: pilot.threadId });
      toast.success("Pilot demoted to an ordinary thread");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to demote Pilot");
    }
  };

  return (
    <div className="flex flex-col">
      {/* Pilot detail header */}
      <div className="border-b border-border px-6 py-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-2.5">
              <span className="text-xl leading-none">{pilot.icon || "🧭"}</span>
              <h2 className="truncate text-lg font-semibold tracking-tight">{pilot.name}</h2>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                {pilot.projectName}
              </span>
            </div>
            {pilot.description ? (
              <p className="text-sm text-muted-foreground">{pilot.description}</p>
            ) : (
              <p className="text-xs italic text-muted-foreground/80">
                No description yet — add one in Settings so this Pilot knows its mandate.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${statusDotClass(pilot.status)}`} />
                {pilot.status}
              </span>
              <span>·</span>
              <span>
                {pilot.providerId}
                {pilot.model ? ` / ${pilot.model}` : ""}
              </span>
              <span>·</span>
              <span className="font-mono text-[11px]">
                {formatDrivePath(pilot.driveDir, driveRoot, pilot.drive)}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenThread(pilot.threadId)}
            className="shrink-0 rounded-md bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Open Thread
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="mt-4 flex gap-1">
          {(
            [
              ["crew", `Crew (${pilot.crew.length})`],
              ["drive", "Drive"],
              ["settings", "Settings"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === id
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab content */}
      <div className="p-6">
        {activeTab === "crew" && (
          <div className="space-y-5">
            {/* Adopt existing thread */}
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="mb-2 text-xs font-medium text-foreground">
                Adopt existing thread into crew
              </div>
              {looseThreads.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No loose threads in <span className="font-medium">{pilot.projectName}</span> right
                  now. Ask the Pilot to spawn crew threads directly, or adopt any thread you start
                  later.
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={adoptId}
                    onChange={(e) => setAdoptId(e.target.value)}
                    className="min-w-[220px] flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  >
                    <option value="">Select a {pilot.projectName} thread…</option>
                    {looseThreads.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title || t.id} ({t.providerId} · {t.status})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!adoptId || busyThreadId !== null}
                    onClick={() => void handleAdopt()}
                    className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    Adopt
                  </button>
                </div>
              )}
            </div>

            {/* Active crew list */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Crew threads
              </h3>
              {pilot.crew.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                  No crew threads yet. Open this Pilot thread and ask it to delegate work — spawned
                  threads appear here and nested under the Pilot in your sidebar.
                </div>
              ) : (
                <div className="divide-y divide-border rounded-lg border border-border bg-card">
                  {pilot.crew.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenThread(c.id)}
                        className="min-w-0 flex-1 text-left hover:opacity-80"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(c.status)}`}
                          />
                          <span className="truncate text-sm font-medium text-foreground">
                            {c.title || c.id}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {c.providerId}
                          {c.model ? ` / ${c.model}` : ""} · {c.status} ·{" "}
                          {formatRelativeTime(c.updatedAt)}
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenThread(c.id)}
                          className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          disabled={busyThreadId === c.id}
                          onClick={() => void handleRelease(c.id)}
                          className="rounded-md border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                        >
                          Release
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === "drive" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(["PILOT.md", "CREW.md", "NOTES.md"] as const).map((file) => (
                  <button
                    key={file}
                    type="button"
                    onClick={() => handleSelectDriveFile(file)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors ${
                      driveFile === file
                        ? "border-border bg-accent font-medium text-accent-foreground"
                        : "border-transparent bg-muted/50 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {file}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                {isDirty && (
                  <span className="text-xs text-muted-foreground">Unsaved changes</span>
                )}
                <button
                  type="button"
                  onClick={() => void loadDrive()}
                  disabled={driveLoading}
                  className="rounded-md border border-border bg-card px-2.5 py-1 text-xs text-foreground hover:bg-accent disabled:opacity-50"
                >
                  Reload
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveDrive()}
                  disabled={!isDirty || driveSaving}
                  className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {driveSaving ? "Saving…" : "Save"}
                </button>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">{DRIVE_FILE_HINTS[driveFile]}</p>

            <textarea
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              rows={16}
              spellCheck={false}
              disabled={driveLoading}
              className="w-full rounded-lg border border-border bg-card p-3.5 font-mono text-xs leading-relaxed text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />

            {driveData && (driveData.reports.length > 0 || driveData.skills.length > 0) && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-card p-3.5">
                  <div className="mb-1.5 text-xs font-semibold text-foreground">
                    reports/ ({driveData.reports.length})
                  </div>
                  {driveData.reports.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No reports yet.</p>
                  ) : (
                    <ul className="space-y-1 font-mono text-xs text-muted-foreground">
                      {driveData.reports.map((f) => (
                        <li key={f} className="truncate">
                          {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-lg border border-border bg-card p-3.5">
                  <div className="mb-1.5 text-xs font-semibold text-foreground">
                    skills/ ({driveData.skills.length})
                  </div>
                  {driveData.skills.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No per-Pilot skills yet.</p>
                  ) : (
                    <ul className="space-y-1 font-mono text-xs text-muted-foreground">
                      {driveData.skills.map((f) => (
                        <li key={f} className="truncate">
                          {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === "settings" && (
          <div className="max-w-xl space-y-6">
            <form
              onSubmit={(e) => void handleSaveMeta(e)}
              className="space-y-4 rounded-lg border border-border bg-card p-5"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_140px]">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-foreground">Pilot name</span>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Pilot"
                    maxLength={80}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-foreground">Emoji / Icon</span>
                  <input
                    type="text"
                    value={editIcon}
                    onChange={(e) => setEditIcon(e.target.value)}
                    placeholder="Optional"
                    maxLength={16}
                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {EMOJI_PRESETS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => setEditIcon(em)}
                    className={`rounded-md border px-2 py-1 text-sm transition-colors ${
                      editIcon === em
                        ? "border-primary bg-accent"
                        : "border-border bg-background hover:bg-muted"
                    }`}
                  >
                    {em}
                  </button>
                ))}
                {editIcon && (
                  <button
                    type="button"
                    onClick={() => setEditIcon("")}
                    className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Clear
                  </button>
                )}
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-foreground">Description / Mandate</span>
                <textarea
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  rows={3}
                  maxLength={600}
                  placeholder="What does this Pilot own and manage?"
                  className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
              </label>

              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={syncTitle}
                  onChange={(e) => setSyncTitle(e.target.checked)}
                  className="rounded border-border"
                />
                Also update the sidebar thread title to match
              </label>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingMeta}
                  className="rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {savingMeta ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>

            {/* Demote */}
            <div className="rounded-lg border border-border bg-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <h3 className="text-sm font-medium text-foreground">Turn back into a thread</h3>
                  <p className="text-xs text-muted-foreground">
                    Removes Pilot status and moves this thread out of the Pilots section. Full chat
                    history and all files in{" "}
                    <span className="font-mono">
                      {formatDrivePath(pilot.driveDir, driveRoot, pilot.drive)}
                    </span>{" "}
                    are
                    preserved.
                  </p>
                </div>
                {!confirmDemote ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDemote(true)}
                    className="rounded-md border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10"
                  >
                    Demote
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDemote(false)}
                      className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDemote()}
                      className="rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:opacity-90"
                    >
                      Confirm demote
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CreatePilotModal({
  projects,
  providers,
  defaultSettings,
  onClose,
  onCreated,
}: {
  projects: ProjectItem[];
  providers: ProviderItem[];
  defaultSettings: GetStateResult["settings"] | null;
  onClose: () => void;
  onCreated: (threadId: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();

  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [name, setName] = useState("Pilot");
  const [icon, setIcon] = useState("");
  const [description, setDescription] = useState("");
  const [drive, setDrive] = useState("");
  const [providerId, setProviderId] = useState(defaultSettings?.defaultProvider ?? "");
  const [model, setModel] = useState(defaultSettings?.defaultModel ?? "");
  const [models, setModels] = useState<
    Array<{ id: string; displayName: string; isDefault: boolean; reasoningEfforts: string[] }>
  >([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [permissionMode, setPermissionMode] = useState<"full" | "accept-edits" | "auto">(
    defaultSettings?.defaultPermissionMode ?? "full",
  );
  const [environment, setEnvironment] = useState(
    defaultSettings?.defaultEnvironment ?? "project-checkout",
  );
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!providerId) {
      setModels([]);
      setModel("");
      return;
    }
    let cancelled = false;
    setLoadingModels(true);
    void rpc
      .call("listProviderModels", {
        providerId,
        ...(projectId ? { projectId } : {}),
      })
      .then((res) => {
        if (cancelled) return;
        setModels(res.models);
        setModel((prev) => {
          if (prev && res.models.some((m) => m.id === prev)) return prev;
          return res.models.find((m) => m.isDefault)?.id ?? res.models[0]?.id ?? "";
        });
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [providerId, projectId, rpc]);

  const handleSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!projectId) {
      toast.error("Select a project first");
      return;
    }
    setSubmitting(true);
    try {
      const res = await rpc.call("createPilot", {
        projectId,
        name: name.trim() || "Pilot",
        permissionMode,
        ...(icon.trim() ? { icon: icon.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(drive.trim() ? { drive: drive.trim() } : {}),
        ...(providerId ? { providerId } : {}),
        ...(model ? { model } : {}),
        ...(environment ? { environment } : {}),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      });
      toast.success(`Created Pilot "${res.title}"`);
      onCreated(res.threadId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create Pilot");
    } finally {
      setSubmitting(false);
    }
  };

  const selectedProject = projects.find((p) => p.id === projectId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">New Pilot</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Close
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {/* Project */}
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">Project</span>
            {projects.length === 0 ? (
              <p className="rounded-md border border-border bg-muted/50 p-3 text-xs text-muted-foreground">
                No projects in bb yet. Add a local folder or GitHub repository in bb first, then
                create a Pilot for it.
              </p>
            ) : (
              <>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {selectedProject?.path && (
                  <p className="truncate font-mono text-[11px] text-muted-foreground">
                    {selectedProject.path.replace(/^\/(?:Users|home)\/[^/]+/u, "~")}
                  </p>
                )}
              </>
            )}
          </label>

          {/* Name & Emoji */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_120px]">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Pilot"
                maxLength={80}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Emoji / Icon</span>
              <input
                type="text"
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                placeholder="Optional"
                maxLength={16}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {EMOJI_PRESETS.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => setIcon(em)}
                className={`rounded-md border px-2 py-0.5 text-sm transition-colors ${
                  icon === em
                    ? "border-primary bg-accent"
                    : "border-border bg-background hover:bg-muted"
                }`}
              >
                {em}
              </button>
            ))}
            {icon && (
              <button
                type="button"
                onClick={() => setIcon("")}
                className="px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
              >
                Clear
              </button>
            )}
          </div>

          {/* Description */}
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={600}
              placeholder="What does this Pilot own? (e.g. Manages feature work, reviews, and releases for this repo)"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </label>

          {/* Provider & Model */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Provider</span>
              <select
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="">Project default</option>
                {providers
                  .filter((p) => p.available)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName} ({p.id})
                    </option>
                  ))}
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">
                Model {loadingModels ? "(loading…)" : ""}
              </span>
              {models.length > 0 ? (
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Provider default"
                  className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
              )}
            </label>
          </div>

          {/* Environment, Permissions & Drive folder */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Environment</span>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="project-checkout">Project checkout</option>
                <option value="project-default">Project default</option>
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Permissions</span>
              <select
                value={permissionMode}
                onChange={(e) =>
                  setPermissionMode(e.target.value as "full" | "accept-edits" | "auto")
                }
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="full">Full</option>
                <option value="accept-edits">Accept edits</option>
                <option value="auto">Auto</option>
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Drive folder</span>
              <input
                type="text"
                value={drive}
                onChange={(e) => setDrive(e.target.value)}
                placeholder="Auto"
                maxLength={64}
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </label>
          </div>

          {/* Optional opening prompt */}
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">
              Opening message <span className="font-normal text-muted-foreground">(optional)</span>
            </span>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={2}
              placeholder="Leave blank to start ready and waiting for instructions."
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border bg-background px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !projectId}
              className="rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? "Creating…" : "Create Pilot"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function PromoteThreadModal({
  looseThreads,
  projects,
  onClose,
  onPromoted,
}: {
  looseThreads: LooseThreadItem[];
  projects: ProjectItem[];
  onClose: () => void;
  onPromoted: (threadId: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

  const [threadId, setThreadId] = useState(looseThreads[0]?.id ?? "");
  const [name, setName] = useState("Pilot");
  const [icon, setIcon] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!threadId) return;
    setSubmitting(true);
    try {
      const res = await rpc.call("promoteThread", {
        threadId,
        name: name.trim() || "Pilot",
        icon: icon.trim(),
        description: description.trim(),
      });
      toast.success(`Promoted thread to Pilot "${res.name}"`);
      onPromoted(res.threadId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to promote thread");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-lg">
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">Promote thread to Pilot</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Close
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">Thread</span>
            <select
              value={threadId}
              onChange={(e) => setThreadId(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            >
              {looseThreads.map((t) => (
                <option key={t.id} value={t.id}>
                  [{projectMap.get(t.projectId) ?? t.projectId}] {t.title || t.id}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Pilot name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Pilot"
                maxLength={80}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-foreground">Emoji</span>
              <input
                type="text"
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                placeholder="Optional"
                maxLength={16}
                className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              maxLength={600}
              placeholder="What does this Pilot own?"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </label>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-border bg-background px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !threadId}
              className="rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? "Promoting…" : "Promote"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "pilots",
    title: "Pilots",
    icon: "Compass",
    path: "pilots",
    component: PilotsPanel,
  });

  app.commands.register({
    id: "open-pilots",
    title: "Open Pilots",
    run({ navigate }) {
      navigate.toPluginPanel("pilots");
    },
  });

  app.commands.register({
    id: "new-pilot",
    title: "New Pilot",
    run({ navigate }) {
      navigate.toPluginPanel("pilots", { subPath: "new" });
    },
  });
});
