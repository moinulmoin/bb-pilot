import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";

const COLLAPSE_MS = 180;
const DONE_MS = 1500;

/** Inset, so rows inside a clipped collapsible keep their whole focus ring. */
export const ROW_FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50";

export function AttentionDot({ className = "size-1.5" }: { className?: string }) {
  return (
    <span className={`shrink-0 rounded-full bg-amber-500 ${className}`} aria-hidden="true" />
  );
}

export function CountBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground/[0.07] px-1 text-[10px] font-medium leading-none tabular-nums text-muted-foreground">
      {children}
    </span>
  );
}

export function DisclosureChevron({
  open,
  className = "size-3",
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <Icon
      name="ChevronRight"
      className={`shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none ${className} ${
        open ? "rotate-90" : ""
      }`}
      aria-hidden
    />
  );
}

/** Heading of a collapsible shelf: icon, label, soft count, then a chevron at the far edge. */
export function DisclosureHeader({
  leading,
  label,
  count,
  trailing,
  open,
  onToggle,
  className = "",
}: {
  leading: ReactNode;
  label: string;
  count?: ReactNode;
  trailing?: ReactNode;
  open: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={`flex w-full items-center gap-2 rounded-md text-left font-medium text-muted-foreground transition-colors hover:text-foreground ${ROW_FOCUS} ${className}`}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{leading}</span>
      <span className="truncate">{label}</span>
      {count !== undefined && <CountBadge>{count}</CountBadge>}
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {trailing}
        <DisclosureChevron open={open} />
      </span>
    </button>
  );
}

/**
 * Height-animated container. Children mount only while open (or closing), so closed shelves
 * cost nothing and stay out of the tab order.
 */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  // Closing often empties the data behind a shelf; keep showing what was there until it is gone.
  const lastOpenChildren = useRef(children);
  if (open) lastOpenChildren.current = children;
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setMounted(false), COLLAPSE_MS);
    return () => clearTimeout(timer);
  }, [open]);

  if (!open && !mounted) return null;
  return (
    <div
      inert={!open}
      className={`grid transition-[grid-template-rows,opacity] duration-[180ms] ease-out motion-reduce:transition-none starting:grid-rows-[0fr] starting:opacity-0 ${
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
      }`}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">
        {open ? children : lastOpenChildren.current}
      </div>
    </div>
  );
}

/** Dims a row while the `RowAction` inside it is working. */
export const ROW_SETTLING = "has-[[data-row-action-busy]]:opacity-55";

/**
 * Small icon action at the end of a row: spins while `run` is pending, then shows a check until
 * the row leaves the list. Each instance tracks its own state, so several rows can be in flight.
 */
export function RowAction({
  icon,
  glyph,
  label,
  title,
  run,
  className = "",
}: {
  icon?: string;
  glyph?: ReactNode;
  /** Accessible name; include the row's title so rows are distinguishable. */
  label: string;
  title: string;
  /** Resolves to whether the action succeeded. */
  run: () => Promise<boolean>;
  className?: string;
}) {
  const [phase, setPhase] = useState<"idle" | "busy" | "done">("idle");

  useEffect(() => {
    if (phase !== "done") return;
    const timer = setTimeout(() => setPhase("idle"), DONE_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  const handleClick = async (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (phase !== "idle") return;
    setPhase("busy");
    setPhase((await run()) ? "done" : "idle");
  };

  return (
    <button
      type="button"
      onClick={(e) => void handleClick(e)}
      // Not `disabled`, which would drop keyboard focus halfway through.
      aria-disabled={phase !== "idle"}
      aria-busy={phase === "busy"}
      data-row-action-busy={phase === "idle" ? undefined : ""}
      aria-label={label}
      title={title}
      className={`inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[opacity,scale,background-color,color] duration-150 ease-out hover:bg-foreground/[0.07] hover:text-foreground active:scale-90 motion-reduce:transition-none motion-reduce:active:scale-100 ${ROW_FOCUS} ${className}`}
    >
      {phase === "busy" ? (
        <Icon name="Spinner" className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
      ) : phase === "done" ? (
        <Icon name="Check" className="size-3.5" aria-hidden />
      ) : glyph ? (
        glyph
      ) : (
        <Icon name={icon ?? "Check"} className="size-3.5" aria-hidden />
      )}
    </button>
  );
}
