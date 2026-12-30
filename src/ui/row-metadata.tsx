import type {
  ExperimentalThreadRowMetadataDataInput,
  ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { Icon, usePilotState } from "./shared.js";
import { partitionCrew } from "./thread.js";

export interface PilotRowMetaBadge {
  kind: "needs-you" | "running";
  label: string;
  tooltip: string;
}

export type PilotRowMetadataMap = ReadonlyMap<string, PilotRowMetaBadge>;

/**
 * Single batched data hook called once by BB across all sidebar rows.
 * Surfaces calm attention/running badges on Pilot rows and blocked crew rows.
 */
export function usePilotRowMetadataData(
  _input: ExperimentalThreadRowMetadataDataInput,
): PilotRowMetadataMap {
  const { state } = usePilotState();

  return useMemo(() => {
    const map = new Map<string, PilotRowMetaBadge>();
    for (const pilot of state?.pilots ?? []) {
      const { needsYou, running } = partitionCrew(pilot.crew);
      if (needsYou.length > 0) {
        const firstReason = needsYou[0]?.attentionLabel;
        const countLabel = needsYou.length > 99 ? "99+" : String(needsYou.length);
        map.set(pilot.threadId, {
          kind: "needs-you",
          label: `${countLabel} need${needsYou.length === 1 ? "s" : ""} you`,
          tooltip: firstReason
            ? `${needsYou.length} crew thread(s) waiting on you · ${firstReason}`
            : `${needsYou.length} crew thread(s) waiting on you`,
        });
      } else if (running.length > 0) {
        map.set(pilot.threadId, {
          kind: "running",
          label: `${running.length} crew running`,
          tooltip: running.map((c) => c.title || c.id).join(", "),
        });
      }

      for (const c of needsYou) {
        map.set(c.id, {
          kind: "needs-you",
          label: c.attentionLabel ? `Needs you · ${c.attentionLabel}` : "Needs you",
          tooltip: c.attentionLabel
            ? `${c.title || c.id}: ${c.attentionLabel}`
            : `${c.title || c.id} is waiting on you`,
        });
      }
    }
    return map;
  }, [state]);
}

export function PilotRowMetadata({
  thread,
  data,
}: ExperimentalThreadRowMetadataProps<PilotRowMetadataMap>) {
  const badge = data?.get(thread.id);
  if (!badge) return null;

  return (
    <span
      title={badge.tooltip}
      className={`inline-flex max-w-full items-center gap-1 truncate text-[11px] ${
        badge.kind === "needs-you"
          ? "font-medium text-amber-700 dark:text-amber-300"
          : "text-muted-foreground"
      }`}
    >
      <Icon
        name={badge.kind === "needs-you" ? "AlertCircle" : "Activity"}
        className="size-3 shrink-0"
        aria-hidden
      />
      <span className="truncate">{badge.label}</span>
    </span>
  );
}
