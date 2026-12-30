import { useEffect, useRef, useState } from "react";
import {
  experimental_useAppPanel as useAppPanel,
  useBbNavigate,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { CreatePilotForm, ModalStateLoader, PromoteThreadForm } from "./modals.js";
import {
  PILOT_MODAL_EVENTS,
  getPilotPanel,
  openCrewSideTab,
  openPilotModal,
  takePendingModal,
  usePilotState,
  type PilotModalRequest,
} from "./shared.js";

const CREATE_BUTTON_ATTR = "data-bb-pilot-create-btn";
const CREATE_BUTTON_LABEL = "New Pilot";
const TOOLTIP_SELECTOR = '[data-radix-popper-content-wrapper], [role="tooltip"]';

/**
 * bb's sidebar offers no hook for a section's "+" button, so this relabels the one on the
 * Pilots section (including its Radix tooltip portal) and opens the New Pilot modal instead
 * of a blank thread.
 */
function useSectionCreateButton(sectionName: string): void {
  useEffect(() => {
    if (!sectionName) return;
    // The server matches section names case-insensitively; bb renders "New thread in <name> section"
    // (or "New thread in <name>" in some versions).
    const base = `new thread in ${sectionName.toLowerCase()}`;
    const nativeLabels = new Set([base, `${base} section`]);
    const selector = `button[aria-label^="New thread in "], button[${CREATE_BUTTON_ATTR}]`;
    const tagged = new Map<Element, { label: string; title: string | null }>();

    const isNative = (el: Element) => {
      const label = el.getAttribute("aria-label")?.toLowerCase();
      return label !== undefined && nativeLabels.has(label);
    };
    const isRelabelled = (el: Element) =>
      el.hasAttribute(CREATE_BUTTON_ATTR) && el.getAttribute("aria-label") === CREATE_BUTTON_LABEL;

    const rewriteTooltips = (root: Element) => {
      const targets = root.closest(TOOLTIP_SELECTOR)
        ? [root]
        : root.querySelectorAll(TOOLTIP_SELECTOR);
      for (const target of targets) {
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode();
        while (textNode) {
          const current = textNode.nodeValue?.trim().toLowerCase();
          if (current && nativeLabels.has(current)) {
            textNode.nodeValue = CREATE_BUTTON_LABEL;
          }
          textNode = walker.nextNode();
        }
      }
    };

    const sweep = () => {
      for (const el of tagged.keys()) if (!el.isConnected) tagged.delete(el);
      for (const el of document.querySelectorAll(selector)) {
        if (isNative(el)) {
          const title = el.getAttribute("title");
          tagged.set(el, { label: el.getAttribute("aria-label")!, title });
          el.setAttribute(CREATE_BUTTON_ATTR, "1");
          el.setAttribute("aria-label", CREATE_BUTTON_LABEL);
          if (title !== null) el.setAttribute("title", CREATE_BUTTON_LABEL);
        } else if (!isRelabelled(el) && el.hasAttribute(CREATE_BUTTON_ATTR)) {
          // bb reused the button for another section.
          el.removeAttribute(CREATE_BUTTON_ATTR);
          tagged.delete(el);
        }
      }
    };

    // Streaming chats add nodes constantly, so only look inside what changed.
    let frame = 0;
    const observer = new MutationObserver((records) => {
      let needsSweep = false;
      for (const r of records) {
        if (r.type === "attributes") {
          needsSweep ||= (r.target as Element).matches(selector);
          continue;
        }
        for (const added of r.addedNodes) {
          const root = added instanceof Element ? added : added.parentElement;
          if (!root) continue;
          rewriteTooltips(root);
          needsSweep ||=
            added === root && (root.matches(selector) || root.querySelector(selector) !== null);
        }
      }
      if (!needsSweep || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sweep();
      });
    });

    const handleClick = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || !(isNative(button) || isRelabelled(button))) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      openPilotModal("create");
    };

    sweep();
    rewriteTooltips(document.body);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label"],
    });
    document.addEventListener("click", handleClick, true);

    return () => {
      document.removeEventListener("click", handleClick, true);
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const [el, original] of tagged) {
        if (isRelabelled(el)) {
          el.setAttribute("aria-label", original.label);
          if (original.title !== null) el.setAttribute("title", original.title);
        }
        el.removeAttribute(CREATE_BUTTON_ATTR);
      }
    };
  }, [sectionName]);
}

const THREAD_PATH_RE = /\/threads\/([^/?#]+)/u;

function threadIdFromPath(pathname: string): string | null {
  const match = THREAD_PATH_RE.exec(pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/** The thread a link or mention chip inside a chat timeline points at, and the chat it sits in. */
function timelineThreadLink(
  target: Element,
): { threadId: string; title: string; chatThreadId: string } | null {
  const link = target.closest<HTMLAnchorElement>("a[href]");
  const row = link?.closest("[data-timeline-row-id]");
  if (!link || !row || link.origin !== window.location.origin) return null;
  const threadId = threadIdFromPath(link.pathname);
  if (!threadId) return null;
  // Row ids are "<threadId>:<item>".
  const chatThreadId = row.getAttribute("data-timeline-row-id")!.split(":", 1)[0]!;
  return { threadId, title: link.textContent?.trim() ?? "", chatThreadId };
}

/**
 * bb's icons for routine crew traffic: finished, sent to, message from. Failed, interrupted,
 * needs-attention and batch rows use other icons and keep their normal weight.
 */
const QUIET_ROW_ICONS = ["CircleCheck", "Sent", "MessageSquare"]
  .map((name) => `[data-icon="${name}"]`)
  .join(", ");

/**
 * Turns routine crew rows in Pilot chats into one faint line each, so the Pilot's own messages
 * carry the feed. Expanding a row is still bb's: only the collapsed preview is hidden.
 */
function QuietPilotFeed() {
  const { state } = usePilotState();
  const rows = (state?.pilots ?? [])
    .map((pilot) => `[data-timeline-row-id^="${CSS.escape(pilot.threadId)}:"]`)
    .join(", ");
  if (!rows) return null;
  const header = `:is(${rows}) button[aria-expanded]:has(${QUIET_ROW_ICONS})`;
  // The text only changes when Pilots are added or removed, so React leaves the DOM alone otherwise.
  const css = `
${header} { opacity: 0.6; }
${header}:is(:hover, :focus-visible, [aria-expanded="true"]) { opacity: 1; }
${header} * { font-size: 12px !important; font-weight: 400 !important; text-decoration: none !important; }
${header} a { opacity: 1; }
${header} a:hover { text-decoration: underline !important; }
${header} [data-prompt-mention] { border-color: transparent; background: none; padding: 0; }
${header} [data-prompt-mention] [data-icon] { display: none; }
:is(${rows}) div:has(> button[aria-expanded="false"] :is(${QUIET_ROW_ICONS})) ~ div:has(> div > [role="button"][aria-expanded="false"]) { display: none; }
:is(${rows}) [data-markdown-preview] [data-prompt-mention] { max-width: 15rem; }
`;
  return <style>{css}</style>;
}

/**
 * While a Pilot is on screen, plain-clicking a crew row in bb's sidebar, or any thread link in a
 * chat, opens that thread in the side panel instead of replacing the Pilot conversation.
 * Cmd/Ctrl/Shift/Alt+click still opens normally.
 */
function useCrewRightPanelRedirect(): void {
  const { state } = usePilotState();
  const panel = useAppPanel();
  const navigate = useBbNavigate();

  const crewByPilotRef = useRef<Map<string, Map<string, string>>>(new Map());
  const panelRef = useRef(panel);
  const navigateRef = useRef(navigate);
  panelRef.current = panel;
  navigateRef.current = navigate;

  useEffect(() => {
    const map = new Map<string, Map<string, string>>();
    for (const pilot of state?.pilots ?? []) {
      const crewMap = new Map<string, string>();
      for (const c of pilot.crew) {
        crewMap.set(c.id, c.title || c.id);
      }
      map.set(pilot.threadId, crewMap);
    }
    crewByPilotRef.current = map;
  }, [state]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-bb-pilot-thread-list]")) return;

      const activeThreadId = threadIdFromPath(window.location.pathname);
      const crewMap = activeThreadId ? crewByPilotRef.current.get(activeThreadId) : undefined;

      const chatLink = timelineThreadLink(target);
      if (chatLink) {
        // With split panes the clicked chat can differ from the thread in the URL.
        const pilotCrew = crewByPilotRef.current.get(chatLink.chatThreadId) ?? crewMap;
        if (!pilotCrew || chatLink.threadId === activeThreadId) return;
        event.preventDefault();
        event.stopPropagation();
        openCrewSideTab(
          getPilotPanel(chatLink.chatThreadId) ?? getPilotPanel(activeThreadId) ?? panelRef.current,
          navigateRef.current,
          chatLink.threadId,
          pilotCrew.get(chatLink.threadId) ?? chatLink.title,
        );
        return;
      }
      if (!crewMap) return;
      const sidebarRow = target.closest<HTMLElement>("[data-sidebar-thread-id]");
      if (!sidebarRow) return;

      // Ignore clicks on hover action controls (archive, menu, chevron) inside the row.
      const nestedInteractive = target.closest<HTMLElement>(
        "button, [role='button'], [role='menuitem']",
      );
      if (
        nestedInteractive &&
        nestedInteractive !== sidebarRow &&
        !nestedInteractive.contains(sidebarRow) &&
        nestedInteractive.getAttribute("data-sidebar-thread-id") === null &&
        (nestedInteractive.getAttribute("aria-haspopup") !== null ||
          nestedInteractive.getAttribute("aria-expanded") !== null ||
          nestedInteractive.getAttribute("aria-label") !== null)
      ) {
        return;
      }

      const clickedThreadId = sidebarRow.getAttribute("data-sidebar-thread-id");
      if (!clickedThreadId) return;
      const crewTitle = crewMap.get(clickedThreadId);
      if (crewTitle === undefined) return;

      event.preventDefault();
      event.stopPropagation();
      openCrewSideTab(
        getPilotPanel(activeThreadId) ?? panelRef.current,
        navigateRef.current,
        clickedThreadId,
        crewTitle,
      );
    };

    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
    };
  }, []);
}

/** Mounted once per app window: owns the Create and Promote modals over any page. */
export function PilotOverlay() {
  const { values } = useSettings();
  const [modal, setModal] = useState<PilotModalRequest | null>(null);

  useSectionCreateButton(String(values?.sectionName ?? "Pilots").trim());
  useCrewRightPanelRedirect();

  useEffect(() => {
    const openCreate = (event: Event) => {
      event.preventDefault();
      setModal({ kind: "create" });
    };
    const openPromote = (event: Event) => {
      event.preventDefault();
      const detail = (event as CustomEvent<PilotModalRequest | undefined>).detail;
      setModal({ kind: "promote", ...(detail?.threadId ? { threadId: detail.threadId } : {}) });
    };
    window.addEventListener(PILOT_MODAL_EVENTS.create, openCreate);
    window.addEventListener(PILOT_MODAL_EVENTS.promote, openPromote);
    const pending = takePendingModal();
    if (pending) setModal(pending);
    return () => {
      window.removeEventListener(PILOT_MODAL_EVENTS.create, openCreate);
      window.removeEventListener(PILOT_MODAL_EVENTS.promote, openPromote);
    };
  }, []);

  return (
    <>
      {values?.quietFeed !== false && <QuietPilotFeed />}
      {modal && (
        <PilotModal
          key={`${modal.kind}:${modal.threadId ?? ""}`}
          request={modal}
          onClose={() => setModal(null)}
        />
      )}
    </>
  );
}

function PilotModal({ request, onClose }: { request: PilotModalRequest; onClose: () => void }) {
  const navigate = useBbNavigate();
  const { state, error, refresh } = usePilotState();

  return (
    <ModalStateLoader
      title={request.kind === "create" ? "New Pilot" : "Promote to Pilot"}
      state={state}
      error={error}
      onRetry={() => void refresh()}
      onClose={onClose}
    >
      {(loaded) => {
        if (request.kind === "create") {
          return (
            <CreatePilotForm
              state={loaded}
              onClose={onClose}
              onCreated={(draftId) => {
                onClose();
                navigate.toPluginPanel("pilots", { subPath: `draft/${encodeURIComponent(draftId)}` });
              }}
            />
          );
        }
        const matched = request.threadId
          ? loaded.looseThreads.find((t) => t.id === request.threadId)
          : undefined;
        const threads = request.threadId
          ? [matched ?? { id: request.threadId, title: "", projectName: "" }]
          : loaded.looseThreads;
        return (
          <PromoteThreadForm
            threads={threads}
            onClose={onClose}
            onPromoted={(threadId) => {
              onClose();
              navigate.toPluginPanel("pilots", { subPath: threadId });
            }}
          />
        );
      }}
    </ModalStateLoader>
  );
}
