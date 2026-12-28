import { useEffect, useState } from "react";
import { useBbNavigate, useSettings } from "@get-bb/plugin-sdk/app";
import { CreatePilotForm, ModalStateLoader, PromoteThreadForm } from "./modals.js";
import {
  PILOT_MODAL_EVENTS,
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

    const rewriteTooltipNode = (root: Node) => {
      if (!(root instanceof Element)) return;
      const targets = root.matches(TOOLTIP_SELECTOR)
        ? [root]
        : Array.from(root.querySelectorAll(TOOLTIP_SELECTOR));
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
      rewriteTooltipNode(document.body);
    };

    let frame = 0;
    const observer = new MutationObserver((records) => {
      let needsSweep = false;
      for (const r of records) {
        if (r.type === "attributes") {
          needsSweep = true;
        } else if (r.addedNodes.length > 0) {
          needsSweep = true;
          for (const added of r.addedNodes) {
            rewriteTooltipNode(added);
          }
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

/** Mounted once per app window: owns the Create and Promote modals over any page. */
export function PilotOverlay() {
  const { values } = useSettings();
  const [modal, setModal] = useState<PilotModalRequest | null>(null);

  useSectionCreateButton(String(values?.sectionName ?? "Pilots").trim());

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

  return modal ? (
    <PilotModal
      key={`${modal.kind}:${modal.threadId ?? ""}`}
      request={modal}
      onClose={() => setModal(null)}
    />
  ) : null;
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
