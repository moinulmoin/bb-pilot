import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { PILOT_EMOJI_MAX_CHARS, parsePilotIcon, type PilotIconValue } from "../icon.js";
import { PILOT_GLYPHS, PilotGlyphArt, UploadGlyph, findPilotGlyph } from "./glyphs.js";
import { ICON_IMAGE_ACCEPT, ICON_IMAGE_SIZE, createIconImage, dataUrlBytes } from "./icon-image.js";
import {
  FormError,
  GHOST_BUTTON,
  INPUT,
  PilotIcon,
  SECONDARY_BUTTON,
  errorMessage,
} from "./shared.js";

type PickerTab = "icons" | "emoji" | "upload";

const PICKER_TABS: ReadonlyArray<{ id: PickerTab; label: string }> = [
  { id: "icons", label: "Icons" },
  { id: "emoji", label: "Emoji" },
  { id: "upload", label: "Upload" },
];

const EMOJI: ReadonlyArray<{ text: string; label: string }> = [
  { text: "🧭", label: "Compass" },
  { text: "🚀", label: "Rocket" },
  { text: "🎯", label: "Target" },
  { text: "⚡", label: "Lightning" },
  { text: "🔥", label: "Fire" },
  { text: "🧠", label: "Brain" },
  { text: "🤖", label: "Robot" },
  { text: "💡", label: "Light bulb" },
  { text: "🛠️", label: "Tools" },
  { text: "🏗️", label: "Construction" },
  { text: "📦", label: "Package" },
  { text: "🧩", label: "Puzzle piece" },
  { text: "🐛", label: "Bug" },
  { text: "🧪", label: "Test tube" },
  { text: "🔬", label: "Microscope" },
  { text: "🛡️", label: "Shield" },
  { text: "🔒", label: "Lock" },
  { text: "🌐", label: "Globe" },
  { text: "📋", label: "Clipboard" },
  { text: "📈", label: "Chart" },
  { text: "📚", label: "Books" },
  { text: "🗺️", label: "Map" },
  { text: "🎨", label: "Palette" },
  { text: "✈️", label: "Airplane" },
];

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function optionClass(selected: boolean): string {
  return `inline-flex h-9 items-center justify-center rounded-md transition-colors ${FOCUS_RING} ${
    selected
      ? "bg-accent text-foreground ring-1 ring-inset ring-primary"
      : "text-muted-foreground hover:bg-accent hover:text-foreground"
  }`;
}

function describeIcon(value: PilotIconValue): string {
  switch (value.kind) {
    case "vector":
      return findPilotGlyph(value.name)?.label ?? "Agent default";
    case "image":
      return "Uploaded image";
    case "emoji":
      return EMOJI.find((e) => e.text === value.text)?.label ?? "Custom emoji";
    case "agent":
      return "Agent default";
  }
}

/**
 * Chooses a Pilot's icon. The picker expands in the page flow instead of floating, so a
 * modal scrolls to it rather than clipping it.
 */
export function IconField({
  icon,
  providerId,
  onChange,
}: {
  icon: string;
  providerId?: string | null;
  onChange: (icon: string) => void;
}) {
  const id = useId();
  const tileRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // Bumped by every choice, so a slow image cannot overwrite a later one.
  const choice = useRef(0);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PickerTab>("icons");
  const [dragging, setDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<{ url: string; label: string } | null>(null);

  const value = parsePilotIcon(icon) ?? { kind: "agent" as const };

  useEffect(() => {
    if (open) panelRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const toggle = () => {
    if (!open) setTab(value.kind === "image" ? "upload" : value.kind === "emoji" ? "emoji" : "icons");
    setOpen(!open);
  };

  const select = (next: string) => {
    choice.current++;
    setProcessing(false);
    setError(null);
    onChange(next);
  };

  const chooseFile = () => fileRef.current?.click();

  const applyFile = async (file: File) => {
    const current = ++choice.current;
    setOpen(true);
    setTab("upload");
    setError(null);
    setProcessing(true);
    try {
      const image = await createIconImage(file);
      if (current !== choice.current) return;
      setSource({
        url: image.dataUrl,
        label: `${file.name}, ${image.sourceWidth} × ${image.sourceHeight}`,
      });
      onChange(image.dataUrl);
    } catch (err) {
      if (current === choice.current) setError(errorMessage(err, "Could not use that image."));
    } finally {
      if (current === choice.current) setProcessing(false);
    }
  };

  const handlePaste = (e: ClipboardEvent) => {
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    void applyFile(file);
  };

  const handleDragOver = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };

  const handleDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void applyFile(file);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    // Close only the picker, not the modal or page around it.
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    tileRef.current?.focus();
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const index = PICKER_TABS.findIndex((t) => t.id === tab);
    const next = PICKER_TABS[(index + step + PICKER_TABS.length) % PICKER_TABS.length]!;
    setTab(next.id);
    document.getElementById(`${id}-tab-${next.id}`)?.focus();
  };

  return (
    <fieldset
      className="min-w-0 space-y-3"
      onPaste={handlePaste}
      onDragOver={handleDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={handleDrop}
      onKeyDown={handleKeyDown}
    >
      <legend className="mb-1.5 text-sm font-medium text-foreground">Icon</legend>
      <div className="flex items-center gap-3">
        <button
          ref={tileRef}
          type="button"
          aria-label={`Icon: ${describeIcon(value)}. Change icon`}
          aria-expanded={open}
          aria-controls={open ? `${id}-picker` : undefined}
          onClick={toggle}
          className={`inline-flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            dragging ? "border-primary bg-accent" : "border-border bg-muted/40"
          }`}
        >
          {value.kind === "image" ? (
            <img src={value.url} alt="" draggable={false} className="size-full object-cover" />
          ) : (
            <PilotIcon providerId={providerId} icon={icon} size="lg" />
          )}
        </button>
        <div className="min-w-0">
          <div className="truncate text-sm text-foreground">{describeIcon(value)}</div>
          <div className="-ml-2 flex flex-wrap">
            <button type="button" onClick={toggle} className={GHOST_BUTTON}>
              {open ? "Done" : "Choose icon"}
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("upload");
                setOpen(true);
                chooseFile();
              }}
              className={GHOST_BUTTON}
            >
              Upload image
            </button>
            {value.kind !== "agent" && (
              <button
                type="button"
                onClick={() => {
                  select("");
                  // This button is about to disappear.
                  tileRef.current?.focus();
                }}
                className={GHOST_BUTTON}
              >
                Reset to agent
              </button>
            )}
          </div>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept={ICON_IMAGE_ACCEPT}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Lets the same file be chosen again.
            e.target.value = "";
            if (file) void applyFile(file);
          }}
          className="hidden"
        />
      </div>

      {open && (
        <div
          ref={panelRef}
          id={`${id}-picker`}
          className={`scroll-my-4 rounded-lg border transition-colors ${
            dragging ? "border-primary bg-accent/50" : "border-border bg-muted/20"
          }`}
        >
          <div
            role="tablist"
            aria-label="Icon type"
            className="flex gap-1 border-b border-border p-1.5"
          >
            {PICKER_TABS.map(({ id: tabId, label }) => (
              <button
                key={tabId}
                id={`${id}-tab-${tabId}`}
                type="button"
                role="tab"
                aria-selected={tab === tabId}
                aria-controls={tab === tabId ? `${id}-panel` : undefined}
                tabIndex={tab === tabId ? 0 : -1}
                onClick={() => setTab(tabId)}
                onKeyDown={handleTabKeyDown}
                className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
                  tab === tabId
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div
            id={`${id}-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${tab}`}
            className="min-h-44 p-2"
          >
            {tab === "icons" && (
              <IconsTab value={value} providerId={providerId} onSelect={select} />
            )}
            {tab === "emoji" && <EmojiTab value={value} onSelect={select} />}
            {tab === "upload" && (
              <UploadTab
                value={value}
                sourceLabel={source?.url === icon ? source.label : null}
                processing={processing}
                error={error}
                onChooseFile={chooseFile}
                onRemove={() => select("")}
              />
            )}
          </div>
        </div>
      )}
    </fieldset>
  );
}

function IconsTab({
  value,
  providerId,
  onSelect,
}: {
  value: PilotIconValue;
  providerId?: string | null;
  onSelect: (icon: string) => void;
}) {
  return (
    <div className="space-y-1">
      <button
        type="button"
        aria-pressed={value.kind === "agent"}
        onClick={() => onSelect("")}
        className={`${optionClass(value.kind === "agent")} gap-2 px-2.5 text-xs font-medium`}
      >
        <PilotIcon providerId={providerId} size="md" />
        Agent default
      </button>
      <div role="group" aria-label="Icons" className="grid grid-cols-8 gap-1">
        {PILOT_GLYPHS.map((glyph) => {
          const selected = value.kind === "vector" && value.name === glyph.name;
          return (
            <button
              key={glyph.name}
              type="button"
              aria-label={glyph.label}
              title={glyph.label}
              aria-pressed={selected}
              onClick={() => onSelect(`icon:${glyph.name}`)}
              className={optionClass(selected)}
            >
              <PilotGlyphArt glyph={glyph} className="size-5" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function EmojiTab({
  value,
  onSelect,
}: {
  value: PilotIconValue;
  onSelect: (icon: string) => void;
}) {
  const current = value.kind === "emoji" ? value.text : null;
  const [custom, setCustom] = useState(() =>
    current && !EMOJI.some((e) => e.text === current) ? current : "",
  );
  const parsed = parsePilotIcon(custom);
  const valid = parsed?.kind === "emoji" || parsed?.kind === "agent";

  return (
    <div className="space-y-2">
      <div role="group" aria-label="Emoji" className="grid grid-cols-8 gap-1">
        {EMOJI.map(({ text, label }) => (
          <button
            key={text}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={current === text}
            onClick={() => {
              setCustom("");
              onSelect(text);
            }}
            className={`${optionClass(current === text)} text-lg leading-none`}
          >
            {text}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <span className="shrink-0">Another emoji</span>
        <input
          type="text"
          value={custom}
          onChange={(e) => {
            const text = e.target.value;
            setCustom(text);
            const next = parsePilotIcon(text);
            if (next?.kind === "emoji") onSelect(next.text);
            else if (next?.kind === "agent") onSelect("");
          }}
          onKeyDown={(e) => {
            // The choice already applied; Enter must not submit the form around it.
            if (e.key === "Enter") e.preventDefault();
          }}
          aria-invalid={!valid}
          placeholder="Type or paste"
          maxLength={PILOT_EMOJI_MAX_CHARS}
          className={`${INPUT} h-8 max-w-40`}
        />
      </label>
      {!valid && <FormError message="Enter an emoji or a few characters." />}
    </div>
  );
}

function UploadTab({
  value,
  sourceLabel,
  processing,
  error,
  onChooseFile,
  onRemove,
}: {
  value: PilotIconValue;
  sourceLabel: string | null;
  processing: boolean;
  error: string | null;
  onChooseFile: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="space-y-2">
      {value.kind === "image" ? (
        <div className="space-y-3 p-2">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex gap-2">
              <PreviewSwatch url={value.url} label="Light" className="bg-white" />
              <PreviewSwatch url={value.url} label="Dark" className="bg-neutral-900" />
            </div>
            <div className="min-w-0 flex-1 text-xs text-muted-foreground">
              {sourceLabel && (
                <div title={sourceLabel} className="truncate text-foreground">
                  {sourceLabel}
                </div>
              )}
              <div aria-live="polite">
                {processing
                  ? "Preparing image…"
                  : `Saved as ${ICON_IMAGE_SIZE} × ${ICON_IMAGE_SIZE}, ${(dataUrlBytes(value.url) / 1024).toFixed(1)} KB`}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onChooseFile} className={SECONDARY_BUTTON}>
              Replace
            </button>
            <button type="button" onClick={onRemove} className={SECONDARY_BUTTON}>
              Remove
            </button>
            <span className="text-xs text-muted-foreground">
              Or drop or paste another image here.
            </span>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={processing}
          onClick={onChooseFile}
          className={`flex min-h-40 w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border px-4 text-center transition-colors hover:bg-accent disabled:opacity-60 ${FOCUS_RING}`}
        >
          <UploadGlyph className="mb-1 size-5 text-muted-foreground" />
          <span aria-live="polite" className="text-sm text-foreground">
            {processing ? "Preparing image…" : "Drop or paste an image, or click to choose"}
          </span>
          <span className="text-xs text-muted-foreground">
            PNG, JPEG, WebP or SVG, cropped to a square
          </span>
        </button>
      )}
      <FormError message={error} />
    </div>
  );
}

/** Shows transparent images on both themes' backgrounds, whichever one is active. */
function PreviewSwatch({
  url,
  label,
  className,
}: {
  url: string;
  label: string;
  className: string;
}): ReactNode {
  return (
    <figure className="space-y-1 text-center">
      <div
        className={`inline-flex size-14 items-center justify-center rounded-lg border border-border ${className}`}
      >
        <img src={url} alt="" draggable={false} className="size-10 rounded-lg object-cover" />
      </div>
      <figcaption className="text-[11px] leading-none text-muted-foreground">{label}</figcaption>
    </figure>
  );
}
