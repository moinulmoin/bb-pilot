import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server.js";
import { PilotOverlay } from "./src/ui/overlay.js";
import { PilotsPanel } from "./src/ui/panel.js";
import { PilotRowMetadata, usePilotRowMetadataData } from "./src/ui/row-metadata.js";
import { errorMessage, openPilotModal, usePilotState } from "./src/ui/shared.js";
import { PilotsSidebar } from "./src/ui/sidebar.js";
import {
  CrewChatTab,
  PilotContextCardSection,
  PilotCrewTab,
  PilotLiveBannerAction,
  PilotLiveBannerDetails,
  PilotLiveBannerSummary,
  PilotPanelBridge,
  useCrewChatPresentation,
  useIsCrewPanelSurface,
  useIsPilotThread,
  usePilotBannerVisible,
} from "./src/ui/thread.js";
import { PilotsThreadList } from "./src/ui/thread-list.js";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "pilots",
    title: "Pilots",
    icon: "Compass",
    path: "pilots",
    component: PilotsPanel,
    experimental_sidebar: PilotsSidebar,
  });

  app.slots.experimental_appOverlay({
    id: "create-pilot-overlay",
    component: PilotOverlay,
  });

  app.slots.experimental_threadList({
    id: "pilots",
    title: "Pilots",
    description:
      "Pilots-first sidebar with custom icons, active + top-5 crew that open beside the Pilot, and T3-style Working/Settled threads.",
    component: PilotsThreadList,
  });

  app.slots.experimental_threadRowMetadata({
    id: "pilot-status",
    order: 10,
    useData: usePilotRowMetadataData,
    component: PilotRowMetadata,
  });

  app.slots.experimental_threadAction({
    id: "promote-to-pilot",
    title: "Promote to Pilot",
    icon: "Compass",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 80,
    useData() {
      const { state } = usePilotState();
      const pilotIds = new Set<string>();
      for (const pilot of state?.pilots ?? []) {
        pilotIds.add(pilot.threadId);
      }
      return pilotIds;
    },
    item({ thread, data }) {
      if (thread.isHidden || thread.archivedAt !== null || thread.parentThreadId !== null) {
        return null;
      }
      if (data.has(thread.id)) return null;
      return {
        label: "Promote to Pilot",
        icon: "Compass",
        run() {
          openPilotModal("promote", { threadId: thread.id });
        },
      };
    },
  });

  app.slots.experimental_threadAction({
    id: "settle-crew-thread",
    title: "Settle / Unsettle thread",
    icon: "Check",
    group: experimental_THREAD_ACTION_GROUPS.state,
    order: 20,
    useData() {
      const { state } = usePilotState();
      const rpc = useRpc<typeof rpcContract>();
      const pilotIds = new Set<string>();
      for (const pilot of state?.pilots ?? []) {
        pilotIds.add(pilot.threadId);
      }
      const settledIds = new Set<string>(state?.settledThreadIds ?? []);
      return { pilotIds, settledIds, rpc };
    },
    item({ thread, data }) {
      if (thread.isHidden || thread.archivedAt !== null || data.pilotIds.has(thread.id)) {
        return null;
      }
      const isSettled = data.settledIds.has(thread.id);
      return {
        label: isSettled ? "Unsettle thread" : "Settle thread",
        icon: "Check",
        async run() {
          try {
            if (isSettled) {
              await data.rpc.call("unsettleCrew", { threadId: thread.id });
              toast.success("Thread unsettled");
            } else {
              await data.rpc.call("settleCrew", { threadId: thread.id });
              toast.success("Thread settled");
            }
          } catch (err) {
            toast.error(
              errorMessage(err, isSettled ? "Could not unsettle thread." : "Could not settle thread."),
            );
          }
        },
      };
    },
  });

  // Replaces the old top header ribbon:
  // - banner: above-composer live strip, ONLY visible when crew are running or need you (0px when idle)
  // - card: desktop upper-right Thread Context Card section (Docs, Fresh session, active + top-5 crew, Lineage)
  app.slots.experimental_threadContextItem({
    id: "pilot-context",
    title: "Pilot",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 10,
    banner: {
      useVisible: usePilotBannerVisible,
      summary: PilotLiveBannerSummary,
      action: PilotLiveBannerAction,
      details: PilotLiveBannerDetails,
    },
    card: {
      section: PilotContextCardSection,
    },
  });

  // Also mount the same calm Pilot section in the Info tab for mobile / narrow viewports.
  app.slots.experimental_threadInfoSection({
    id: "pilot-details",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 10,
    component: PilotContextCardSection,
  });

  app.slots.experimental_threadHeaderRow({
    id: "pilot-panel-bridge",
    component: PilotPanelBridge,
  });

  app.slots.experimental_tab({
    id: "pilot-crew",
    title: "Crew",
    icon: "Compass",
    tooltip: "Inspect and open this Pilot's crew threads",
    layout: "padded",
    context: { kind: "thread" },
    availability: "fixed",
    useVisible: ({ threadId }) => useIsPilotThread(threadId),
    component: PilotCrewTab,
  });

  app.slots.experimental_tab({
    id: "crew-chat",
    title: "Crew thread",
    icon: "MessageSquare",
    tooltip: "Watch and steer a crew thread live in the side panel",
    layout: "flush",
    context: { kind: "panel" },
    availability: "action",
    useVisible: ({ surface }) => useIsCrewPanelSurface(surface),
    usePresentation: useCrewChatPresentation,
    component: CrewChatTab,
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
    run() {
      openPilotModal("create");
    },
  });
});
