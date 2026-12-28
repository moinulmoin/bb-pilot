import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useBbContext, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { LooseThreadSummary, PilotStatePayload, rpcContract } from "../../server.js";
import { IconField } from "./icon-picker.js";
import {
  Dialog,
  Field,
  FormError,
  GHOST_BUTTON,
  INPUT,
  Icon,
  OwnedProjectsPicker,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  errorMessage,
  type OwnedProjectsValue,
} from "./shared.js";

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
    <div className="space-y-3 pt-1">
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={SECONDARY_BUTTON}>
          Cancel
        </button>
        <button type="submit" disabled={busy || disabled} className={PRIMARY_BUTTON}>
          {busy ? busyLabel : submitLabel}
        </button>
      </div>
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
        <div role="status" aria-label="Loading" className="space-y-4 p-5">
          {["h-14", "h-14", "h-24"].map((height, index) => (
            <div key={index} className={`${height} animate-pulse rounded-md bg-muted/60`} />
          ))}
        </div>
      )}
    </Dialog>
  );
}

type PermissionMode = PilotStatePayload["settings"]["defaultPermissionMode"];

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
  const [showAdvanced, setShowAdvanced] = useState(false);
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
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 p-5">
      <Field label="Name">
        <input
          type="text"
          autoFocus
          data-autofocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={suggestedName}
          maxLength={80}
          className={INPUT}
        />
      </Field>

      <IconField icon={icon} providerId={providerId} onChange={setIcon} />

      <Field label="Mandate" hint="Optional">
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={600}
          placeholder="What should this Pilot own and keep moving?"
          className={INPUT}
        />
      </Field>

      <OwnedProjectsPicker projects={projects} value={owned} onChange={setOwned} />

      <Field label="Agent">
        <select
          value={providerId}
          onChange={(e) => setProviderId(e.target.value)}
          className={INPUT}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Opening message" hint="Optional">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={2}
          maxLength={8000}
          placeholder="Leave blank to have the Pilot review its Drive and wait."
          className={INPUT}
        />
      </Field>

      <div>
        <button
          type="button"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
          className={`${GHOST_BUTTON} -ml-2`}
        >
          <Icon
            name={showAdvanced ? "ChevronDown" : "ChevronRight"}
            className="size-3.5"
            aria-hidden
          />
          Model, permissions and Drive
        </button>

        {showAdvanced && (
          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {models.length > 0 && (
              <Field label="Model">
                <select value={model} onChange={(e) => setModel(e.target.value)} className={INPUT}>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {reasoningEfforts.length > 0 && (
              <Field label="Reasoning">
                <select
                  value={reasoningLevel}
                  onChange={(e) => setReasoningLevel(e.target.value)}
                  className={INPUT}
                >
                  <option value="">Default</option>
                  {reasoningEfforts.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Permissions">
              <select
                value={permissionMode}
                onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                className={INPUT}
              >
                <option value="full">Full access</option>
                <option value="accept-edits">Accept edits</option>
                <option value="auto">Auto</option>
              </select>
            </Field>
            <Field label="Drive folder">
              <input
                type="text"
                value={drive}
                onChange={(e) => setDrive(e.target.value)}
                placeholder="From project and name"
                maxLength={64}
                className={INPUT}
              />
            </Field>
          </div>
        )}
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
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 p-5">
      {threads.length > 1 && (
        <Field label="Thread">
          <select
            autoFocus
            data-autofocus
            value={threadId}
            onChange={(e) => {
              setThreadId(e.target.value);
              setName(threads.find((t) => t.id === e.target.value)?.title || "Pilot");
            }}
            className={INPUT}
          >
            {threads.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title || t.id} ({t.projectName})
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Name">
        <input
          type="text"
          autoFocus={threads.length === 1}
          {...(threads.length === 1 ? { "data-autofocus": true } : {})}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          className={INPUT}
        />
      </Field>
      <IconField
        icon={icon}
        providerId={threads.find((t) => t.id === threadId)?.providerId}
        onChange={setIcon}
      />
      <Field label="Mandate" hint="Optional">
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={600}
          placeholder="What should this Pilot own and keep moving?"
          className={INPUT}
        />
      </Field>
      <Field label="Drive folder" hint="Optional">
        <input
          type="text"
          value={drive}
          onChange={(e) => setDrive(e.target.value)}
          placeholder="From project and name"
          maxLength={64}
          className={INPUT}
        />
      </Field>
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
