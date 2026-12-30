import type { ReactNode } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";

interface PilotGlyph {
  name: string;
  label: string;
  /** Inline artwork for shapes bb does not ship; the rest are bb's own core icons. */
  art?: ReactNode;
}

/**
 * Icons a Pilot can use, stored as `icon:<name>`; renaming one resets Pilots that use it.
 *
 * Inline artwork is from Lucide (https://lucide.dev), ISC License,
 * Copyright (c) Lucide Contributors; portions Copyright (c) Cole Bemis (Feather, MIT).
 */
export const PILOT_GLYPHS: readonly PilotGlyph[] = [
  {
    name: "Compass",
    label: "Compass",
    art: (
      <>
        <path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" />
        <circle cx="12" cy="12" r="10" />
      </>
    ),
  },
  {
    name: "Rocket",
    label: "Rocket",
    art: (
      <>
        <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
        <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
        <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
        <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
      </>
    ),
  },
  { name: "Target", label: "Target" },
  { name: "Zap", label: "Lightning" },
  {
    name: "Flame",
    label: "Flame",
    art: (
      <path d="M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4" />
    ),
  },
  {
    name: "Sparkles",
    label: "Sparkles",
    art: (
      <>
        <path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" />
        <path d="M20 2v4" />
        <path d="M22 4h-4" />
        <circle cx="4" cy="20" r="2" />
      </>
    ),
  },
  {
    name: "Brain",
    label: "Brain",
    art: (
      <>
        <path d="M12 18V5" />
        <path d="M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4" />
        <path d="M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5" />
        <path d="M17.997 5.125a4 4 0 0 1 2.526 5.77" />
        <path d="M18 18a4 4 0 0 0 2-7.464" />
        <path d="M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517" />
        <path d="M6 18a4 4 0 0 1-2-7.464" />
        <path d="M6.003 5.125a4 4 0 0 0-2.526 5.77" />
      </>
    ),
  },
  { name: "Bot", label: "Robot" },
  { name: "Terminal", label: "Terminal" },
  { name: "Code", label: "Code" },
  { name: "Bug", label: "Bug" },
  {
    name: "Cpu",
    label: "Processor",
    art: (
      <>
        <path d="M12 20v2M12 2v2M17 20v2M17 2v2M2 12h2M2 17h2M2 7h2M20 12h2M20 17h2M20 7h2M7 20v2M7 2v2" />
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <rect x="8" y="8" width="8" height="8" rx="1" />
      </>
    ),
  },
  {
    name: "Database",
    label: "Database",
    art: (
      <>
        <ellipse cx="12" cy="5" rx="9" ry="3" />
        <path d="M3 5V19A9 3 0 0 0 21 19V5" />
        <path d="M3 12A9 3 0 0 0 21 12" />
      </>
    ),
  },
  {
    name: "Layers",
    label: "Layers",
    art: (
      <>
        <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
        <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" />
        <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />
      </>
    ),
  },
  {
    name: "Globe",
    label: "Globe",
    art: (
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
        <path d="M2 12h20" />
      </>
    ),
  },
  {
    name: "Shield",
    label: "Shield",
    art: (
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    ),
  },
  { name: "Workflow", label: "Workflow" },
  { name: "ListTodo", label: "Task list" },
  { name: "Toolbox", label: "Toolbox" },
  { name: "SlidersHorizontal", label: "Controls" },
  { name: "Folder", label: "Folder" },
  { name: "FolderGit", label: "Git repository" },
  {
    name: "BookOpen",
    label: "Open book",
    art: (
      <>
        <path d="M12 7v14" />
        <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
      </>
    ),
  },
  { name: "MessageSquare", label: "Message" },
];

const GLYPHS_BY_NAME = new Map(PILOT_GLYPHS.map((glyph) => [glyph.name, glyph]));

export function findPilotGlyph(name: string): PilotGlyph | undefined {
  return GLYPHS_BY_NAME.get(name);
}

export function PilotGlyphArt({ glyph, className }: { glyph: PilotGlyph; className: string }) {
  return glyph.art ? (
    <GlyphSvg className={className}>{glyph.art}</GlyphSvg>
  ) : (
    <Icon name={glyph.name} className={className} aria-hidden />
  );
}

/** Interface icons that bb's `<Icon />` has no artwork for; it would draw its generic fallback. */
const UI_GLYPHS = {
  Compass: GLYPHS_BY_NAME.get("Compass")?.art,
  Refresh: (
    <>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </>
  ),
  CheckCircle: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="m8.75 12.25 2.25 2.25 4.5-4.75" />
    </>
  ),
  Undo: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export function UiGlyph({
  name,
  className,
}: {
  name: keyof typeof UI_GLYPHS;
  className: string;
}) {
  return <GlyphSvg className={className}>{UI_GLYPHS[name]}</GlyphSvg>;
}

/** Stroke width matches bb's own icons. */
function GlyphSvg({ className, children }: { className: string; children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  );
}
