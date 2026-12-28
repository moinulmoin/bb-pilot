import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useBbContext, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { LooseThreadSummary, PilotStatePayload, rpcContract } from "../../server.js";
import { PilotIdentityHero } from "./icon-picker.js";
import {
  Dialog,
  FormError,
  GHOST_BUTTON,
  Icon,
  PRIMARY_BUTTON,
  PilotIcon,
  ProjectsProperty,
  PropertySelect,
  QUIET_BUTTON,
  SECONDARY_BUTTON,
  errorMessage,
  type OwnedProjectsValue,
  type SelectOption,
} from "./shared.js";

const FORM = "flex min-h-0 flex-col";
const FORM_BODY = "min-h-0 space-y-3 overflow-y-auto overscroll-contain px-5 pt-1";
/** Unbordered until focused; its placeholder names it, so each one needs an `aria-label`. */
const SOFT_FIELD =
  "block w-full rounded-lg border border-transparent bg-muted/40 px-3 py-2 text-sm text-foreground transition-colors placeholder:text-muted-foreground/60 hover:bg-muted/60 focus-visible:border-border focus-visible:bg-background focus-visible:outline-none";

function FormActions({
  error,
  submitLabel,
  busyLabel,
  busy,
  disabled = false,
  onCancel,
}: {
  error: string | null;
  submitLabel: string;
  busyLabel: string;
  busy: boolean;
  disabled?: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center justify-end gap-2 px-5 pb-5 pt-4">
      <div className="min-w-0 flex-1 break-words">
        <FormError message={error} />
      </div>
      <button type="button" onClick={onCancel} className={QUIET_BUTTON}>
        Cancel
      </button>
      <button type="submit" disabled={busy || disabled} className={PRIMARY_BUTTON}>
        {busy ? busyLabel : submitLabel}
      </button>
    </div>
  );
}

/** Dialog body while the overlay loads Pilot state. */
export function ModalStateLoader({
  title,
  state,
  error,
  onRetry,
  onClose,
  children,
}: {
  title: string;
  state: PilotStatePayload | null;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  children: (state: PilotStatePayload) => ReactNode;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      {state ? (
        children(state)
      ) : error ? (
        <div className="space-y-3 p-5">
          <FormError message={`Could not load projects: ${error}`} />
          <button type="button" onClick={onRetry} className={SECONDARY_BUTTON}>
            Try again
          </button>
        </div>
      ) : (
        <div role="status" aria-label="Loading" className="space-y-4 px-5 pb-5 pt-1">
          {["mx-auto size-[72px] rounded-2xl", "h-32 rounded-lg", "h-14 rounded-lg"].map((shape) => (
            <div key={shape} className={`${shape} animate-pulse bg-muted/60`} />
          ))}
        </div>
      )}
    </Dialog>
  );
}

type PermissionMode = PilotStatePayload["settings"]["defaultPermissionMode"];

const PERMISSION_OPTIONS: ReadonlyArray<SelectOption<PermissionMode>> = [
  { value: "full", label: "Full access" },
  { value: "accept-edits", label: "Accept edits" },
  { value: "auto", label: "Auto" },
];

export function CreatePilotForm({
  state,
  onClose,
  onCreated,
}: {
  state: PilotStatePayload;
  onClose: () => void;
  onCreated: (threadId: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const { projectId: currentProjectId } = useBbContext();
  const { projects, settings } = state;

  const providers = useMemo(() => {
    const available = state.providers.filter((p) => p.available);
    return available.length > 0 ? available : state.providers;
  }, [state.providers]);

  const [owned, setOwned] = useState<OwnedProjectsValue>(() => {
    const initial = projects.find((p) => p.id === currentProjectId) ?? projects[0];
    return { projectIds: initial ? [initial.id] : [], defaultProjectId: initial?.id ?? null };
  });
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("");
  const [description, setDescription] = useState("");
  const [drive, setDrive] = useState("");
  const [providerId, setProviderId] = useState(settings.defaultProvider || providers[0]?.id || "");
  const [models, setModels] = useState<
    Array<{ id: string; displayName: string; isDefault: boolean; reasoningEfforts: string[] }>
  >([]);
  const [model, setModel] = useState(settings.defaultModel);
  const [reasoningLevel, setReasoningLevel] = useState(settings.defaultReasoningLevel);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    settings.defaultPermissionMode,
  );
  const [prompt, setPrompt] = useState("");
  const [showMore, setShowMore] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { defaultProjectId } = owned;
  const defaultProject = projects.find((p) => p.id === defaultProjectId);
  const suggestedName = defaultProject ? `${defaultProject.name} Pilot` : "Pilot";

  useEffect(() => {
    if (!providerId) return;
    let cancelled = false;
    rpc
      .call("listProviderModels", { providerId, projectId: defaultProjectId ?? undefined })
      .then((res) => {
        if (cancelled) return;
        setModels(res.models);
        setModel((prev) =>
          res.models.some((m) => m.id === prev)
            ? prev
            : (res.models.find((m) => m.isDefault)?.id ?? res.models[0]?.id ?? ""),
        );
      })
      .catch(() => {
        // Without a model list, bb picks the provider's default model.
        if (!cancelled) setModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, [providerId, defaultProjectId, rpc]);

  const reasoningEfforts = models.find((m) => m.id === model)?.reasoningEfforts ?? [];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!defaultProjectId) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await rpc.call("createPilot", {
        projectIds: owned.projectIds,
        defaultProjectId,
        name: name.trim() || suggestedName,
        icon: icon.trim(),
        description: description.trim(),
        permissionMode,
        ...(drive.trim() ? { drive: drive.trim() } : {}),
        ...(providerId ? { providerId } : {}),
        ...(model ? { model } : {}),
        ...(reasoningLevel ? { reasoningLevel } : {}),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      });
      toast.success(`Created ${res.name}`);
      onCreated(res.threadId);
    } catch (err) {
      setError(errorMessage(err, "Could not create the Pilot."));
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className={FORM}>
      <div className={FORM_BODY}>
        <PilotIdentityHero
          icon={icon}
          providerId={providerId}
          onIconChange={setIcon}
          name={name}
          onNameChange={setName}
          placeholder={suggestedName}
        />

        <div>
          <ProjectsProperty projects={projects} value={owned} onChange={setOwned} />
          <PropertySelect
            label="Agent"
            value={providerId}
            options={providers.map((p) => ({
              value: p.id,
              label: p.displayName,
              icon: <PilotIcon providerId={p.id} size="sm" />,
            }))}
            onChange={setProviderId}
          />
          {models.length > 0 && (
            <PropertySelect
              label="Model"
              value={model}
              options={models.map((m) => ({ value: m.id, label: m.displayName }))}
              onChange={setModel}
            />
          )}
          {reasoningEfforts.length > 0 && (
            <PropertySelect
              label="Reasoning"
              value={reasoningLevel}
              options={[
                { value: "", label: "Default" },
                ...reasoningEfforts.map((r) => ({
                  value: r,
                  label: r.charAt(0).toUpperCase() + r.slice(1),
                })),
              ]}
              onChange={setReasoningLevel}
            />
          )}
          <PropertySelect
            label="Permissions"
            value={permissionMode}
            options={PERMISSION_OPTIONS}
            onChange={setPermissionMode}
          />
        </div>

        <div className="space-y-2 border-t border-border/60 pt-3">
          <textarea
            aria-label="Mandate"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            maxLength={600}
            placeholder="Mandate (optional) — what should this Pilot own?"
            className={SOFT_FIELD}
          />
          <button
            type="button"
            aria-expanded={showMore}
            onClick={() => setShowMore(!showMore)}
            className={`${GHOST_BUTTON} -ml-2`}
          >
            <Icon
              name={showMore ? "ChevronDown" : "ChevronRight"}
              className="size-3.5"
              aria-hidden
            />
            More options
          </button>
          {showMore && (
            <>
              <textarea
                aria-label="Opening message"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={2}
                maxLength={8000}
                placeholder="Opening message — leave blank to have the Pilot review its Drive and wait"
                className={SOFT_FIELD}
              />
              <input
                type="text"
                aria-label="Drive folder"
                value={drive}
                onChange={(e) => setDrive(e.target.value)}
                placeholder="Drive folder — named after the project and Pilot"
                maxLength={64}
                className={SOFT_FIELD}
              />
            </>
          )}
        </div>
      </div>

      <FormActions
        error={error}
        submitLabel="Create Pilot"
        busyLabel="Creating…"
        busy={submitting}
        disabled={!defaultProjectId}
        onCancel={onClose}
      />
    </form>
  );
}

/** Turns a thread into a Pilot; with several candidates, asks which one first. */
export function PromoteThreadForm({
  threads,
  onClose,
  onPromoted,
}: {
  threads: ReadonlyArray<
    Pick<LooseThreadSummary, "id" | "title" | "projectName"> &
      Partial<Pick<LooseThreadSummary, "providerId">>
  >;
  onClose: () => void;
  onPromoted: (threadId: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [threadId, setThreadId] = useState(threads[0]?.id ?? "");
  const [name, setName] = useState(threads[0]?.title || "Pilot");
  const [icon, setIcon] = useState("");
  const [description, setDescription] = useState("");
  const [drive, setDrive] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await rpc.call("promoteThread", {
        threadId,
        name: name.trim() || "Pilot",
        icon: icon.trim(),
        description: description.trim(),
        ...(drive.trim() ? { drive: drive.trim() } : {}),
      });
      toast.success(`${res.name} is now a Pilot`);
      onPromoted(threadId);
    } catch (err) {
      setError(errorMessage(err, "Could not promote the thread."));
      setSubmitting(false);
    }
  };

  if (threads.length === 0) {
    return (
      <p className="p-5 text-sm text-muted-foreground">
        There are no threads to promote. Every open thread is already a Pilot or part of a crew.
      </p>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className={FORM}>
      <div className={FORM_BODY}>
        <PilotIdentityHero
          icon={icon}
          providerId={threads.find((t) => t.id === threadId)?.providerId}
          onIconChange={setIcon}
          name={name}
          onNameChange={setName}
          placeholder="Pilot"
        />
        {threads.length > 1 && (
          <PropertySelect
            label="Thread"
            value={threadId}
            options={threads.map((t) => ({
              value: t.id,
              label: t.title || t.id,
              detail: t.projectName,
            }))}
            onChange={(id) => {
              setThreadId(id);
              setName(threads.find((t) => t.id === id)?.title || "Pilot");
            }}
          />
        )}
        <div className="space-y-2 border-t border-border/60 pt-3">
          <textarea
            aria-label="Mandate"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            maxLength={600}
            placeholder="Mandate (optional) — what should this Pilot own?"
            className={SOFT_FIELD}
          />
          <input
            type="text"
            aria-label="Drive folder"
            value={drive}
            onChange={(e) => setDrive(e.target.value)}
            placeholder="Drive folder (optional) — named after the project and Pilot"
            maxLength={64}
            className={SOFT_FIELD}
          />
        </div>
      </div>
      <FormActions
        error={error}
        submitLabel="Promote to Pilot"
        busyLabel="Promoting…"
        busy={submitting}
        onCancel={onClose}
      />
    </form>
  );
}
