import {
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { PILOT_EMOJI_MAX_CHARS, parsePilotIcon, type PilotIconValue } from "../icon.js";
import { PILOT_GLYPHS, PilotGlyphArt, findPilotGlyph } from "./glyphs.js";
import { ICON_IMAGE_ACCEPT, ICON_IMAGE_SIZE, createIconImage, dataUrlBytes } from "./icon-image.js";
import {
  CONTROL,
  FIELD_LABEL,
  FloatingPopover,
  FormError,
  GHOST_BUTTON,
  Icon,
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
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40";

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

interface PilotIdentityProps {
  icon: string;
  providerId?: string | null;
  onIconChange: (icon: string) => void;
  name: string;
  onNameChange: (name: string) => void;
}

/** Large centered icon with the name under it, at the top of a modal. */
export function PilotIdentityHero({
  icon,
  providerId,
  onIconChange,
  name,
  onNameChange,
  placeholder,
}: PilotIdentityProps & { placeholder: string }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <IconPicker icon={icon} providerId={providerId} onChange={onIconChange} hero />
      <input
        type="text"
        autoFocus
        data-autofocus
        aria-label="Name"
        value={name}
        onChange={(e) => onNameChange(e.target.value)}
        placeholder={placeholder}
        maxLength={80}
        className="h-9 w-full border-none bg-transparent text-center text-lg font-medium text-foreground placeholder:text-muted-foreground/50 focus-visible:outline-none"
      />
    </div>
  );
}

/** The same icon and name side by side, for a settings page. */
export function PilotIdentityRow({
  icon,
  providerId,
  onIconChange,
  name,
  onNameChange,
}: PilotIdentityProps) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className={`block ${FIELD_LABEL}`}>
        Name
      </label>
      <div className="flex items-center gap-2.5">
        <IconPicker icon={icon} providerId={providerId} onChange={onIconChange} />
        <input
          id={id}
          type="text"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          maxLength={80}
          className={`${CONTROL} h-10 min-w-0 flex-1 px-3 font-medium`}
        />
      </div>
    </div>
  );
}

function IconPicker({
  icon,
  providerId,
  onChange,
  hero = false,
}: {
  icon: string;
  providerId?: string | null;
  onChange: (icon: string) => void;
  hero?: boolean;
}) {
  const id = useId();
  const tileRef = useRef<HTMLButtonElement | null>(null);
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

  const close = () => setOpen(false);

  const toggle = () => {
    if (!open) {
      setTab(value.kind === "image" ? "upload" : value.kind === "emoji" ? "emoji" : "icons");
      setError(null);
    }
    setOpen(!open);
  };

  const select = (next: string) => {
    choice.current++;
    setProcessing(false);
    setError(null);
    onChange(next);
  };

  const pick = (next: string) => {
    select(next);
    close();
  };

  const chooseFile = () => fileRef.current?.click();

  const applyFile = async (file: File) => {
    const current = ++choice.current;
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
      if (current !== choice.current) return;
      setError(errorMessage(err, "Could not use that image."));
      // An image dropped on the closed picker has nowhere else to show the problem.
      setOpen(true);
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
    <div
      className="flex shrink-0"
      onPaste={handlePaste}
      onDragOver={handleDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <button
        ref={tileRef}
        type="button"
        title="Change icon"
        aria-label={`Icon: ${describeIcon(value)}. Change icon`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-picker` : undefined}
        onClick={toggle}
        className={`group relative inline-flex items-center justify-center border transition-colors hover:border-foreground/30 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${
          hero ? "size-[72px] rounded-2xl" : "size-10 rounded-lg"
        } ${
          dragging
            ? "border-primary bg-accent"
            : open
              ? "border-foreground/30 bg-muted"
              : "border-border/60 bg-muted/60"
        }`}
      >
        <span
          className={`inline-flex size-full items-center justify-center overflow-hidden rounded-[inherit] ${
            processing ? "animate-pulse" : ""
          }`}
        >
          {value.kind === "image" ? (
            <img src={value.url} alt="" draggable={false} className="size-full object-cover" />
          ) : (
            <PilotIcon providerId={providerId} icon={icon} size={hero ? "xl" : "lg"} />
          )}
        </span>
        <span
          aria-hidden="true"
          className={`absolute -bottom-1 -right-1 inline-flex items-center justify-center rounded-full border border-border bg-background text-muted-foreground transition-colors group-hover:text-foreground ${
            hero ? "size-5" : "size-3.5"
          }`}
        >
          <Icon name="ChevronDown" className={hero ? "size-3" : "size-2.5"} aria-hidden />
        </span>
      </button>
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

      {open && (
        <FloatingPopover
          anchorRef={tileRef}
          onClose={close}
          width={296}
          align={hero ? "center" : "start"}
          id={`${id}-picker`}
          role="dialog"
          aria-label="Choose an icon"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/60 p-2">
            <div
              role="tablist"
              aria-label="Icon type"
              className="flex rounded-lg bg-muted/70 p-0.5"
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
                  data-autofocus={tab === tabId || undefined}
                  onClick={() => setTab(tabId)}
                  onKeyDown={handleTabKeyDown}
                  className={`h-6 rounded-md px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
                    tab === tabId
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {value.kind !== "agent" && (
              <button
                type="button"
                title="Use the agent's icon"
                onClick={() => pick("")}
                className={GHOST_BUTTON}
              >
                <Icon name="RotateCcw" className="size-3" aria-hidden />
                Reset
              </button>
            )}
          </div>
          <div
            id={`${id}-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${tab}`}
            className={`p-2 transition-colors ${dragging ? "bg-accent/50" : ""}`}
          >
            {tab === "icons" && <IconsTab value={value} onPick={pick} />}
            {tab === "emoji" && (
              <EmojiTab value={value} onPick={pick} onType={select} onClose={close} />
            )}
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
        </FloatingPopover>
      )}
    </div>
  );
}

function IconsTab({
  value,
  onPick,
}: {
  value: PilotIconValue;
  onPick: (icon: string) => void;
}) {
  return (
    <div role="group" aria-label="Icons" className="grid grid-cols-6 gap-1">
      {PILOT_GLYPHS.map((glyph) => {
        const selected = value.kind === "vector" && value.name === glyph.name;
        return (
          <button
            key={glyph.name}
            type="button"
            aria-label={glyph.label}
            title={glyph.label}
            aria-pressed={selected}
            onClick={() => onPick(`icon:${glyph.name}`)}
            className={optionClass(selected)}
          >
            <PilotGlyphArt glyph={glyph} className="size-5" />
          </button>
        );
      })}
    </div>
  );
}

function EmojiTab({
  value,
  onPick,
  onType,
  onClose,
}: {
  value: PilotIconValue;
  onPick: (icon: string) => void;
  /** Applies a typed emoji while the picker stays open. */
  onType: (icon: string) => void;
  onClose: () => void;
}) {
  const current = value.kind === "emoji" ? value.text : null;
  const [custom, setCustom] = useState(() =>
    current && !EMOJI.some((e) => e.text === current) ? current : "",
  );
  const parsed = parsePilotIcon(custom);
  const valid = parsed?.kind === "emoji" || parsed?.kind === "agent";

  return (
    <div className="space-y-2">
      <div role="group" aria-label="Emoji" className="grid grid-cols-6 gap-1">
        {EMOJI.map(({ text, label }) => (
          <button
            key={text}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={current === text}
            onClick={() => onPick(text)}
            className={`${optionClass(current === text)} text-lg leading-none`}
          >
            {text}
          </button>
        ))}
      </div>
      <input
        type="text"
        value={custom}
        onChange={(e) => {
          const text = e.target.value;
          setCustom(text);
          const next = parsePilotIcon(text);
          if (next?.kind === "emoji") onType(next.text);
          else if (next?.kind === "agent") onType("");
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          // The choice already applied; Enter must not submit the form around it.
          e.preventDefault();
          if (valid) onClose();
        }}
        aria-label="Custom emoji"
        aria-invalid={!valid}
        placeholder="Custom emoji…"
        maxLength={PILOT_EMOJI_MAX_CHARS}
        className={`${CONTROL} h-8 px-2.5`}
      />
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
        <div className="space-y-3 p-1">
          <div className="flex items-center gap-3">
            <div className="flex shrink-0 gap-1.5">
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
                  : `${ICON_IMAGE_SIZE}×${ICON_IMAGE_SIZE} · ${(dataUrlBytes(value.url) / 1024).toFixed(1)} KB`}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={onChooseFile} className={SECONDARY_BUTTON}>
              Replace
            </button>
            <button type="button" onClick={onRemove} className={SECONDARY_BUTTON}>
              Remove
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={processing}
          onClick={onChooseFile}
          className={`flex h-32 w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border px-4 text-center transition-colors hover:border-foreground/30 hover:bg-accent/60 disabled:opacity-60 ${FOCUS_RING}`}
        >
          <Icon name="Plus" className="mb-1 size-5 text-muted-foreground" aria-hidden />
          <span aria-live="polite" className="text-sm text-foreground">
            {processing ? "Preparing image…" : "Upload PNG, JPG, WebP, or SVG"}
          </span>
          <span className="text-xs text-muted-foreground">Drop, paste, or browse</span>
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
        className={`flex size-11 items-center justify-center rounded-lg border border-border ${className}`}
      >
        <img src={url} alt="" draggable={false} className="size-8 rounded-md object-cover" />
      </div>
      <figcaption className="text-[11px] leading-none text-muted-foreground">{label}</figcaption>
    </figure>
  );
}
