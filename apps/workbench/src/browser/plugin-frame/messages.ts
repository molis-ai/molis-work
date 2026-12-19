import type { UiPageMessage, UiPageMessages } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

export function childMessages(port: MessagePort): UiPageMessages {
  return {
    send: message => port.postMessage({ type: "page-message", message } satisfies FrameUp),
    listen: receive => {
      const listener = (event: MessageEvent<FrameDown>) => { if (event.data.type === "page-message") receive(event.data.message); };
      port.addEventListener("message", listener); return () => port.removeEventListener("message", listener);
    },
  };
}

/** A side tool receives context from its parent. The command goes to the inspected root alone. */
export function pageMessages(port: MessagePort, scope: FrameScope, pluginId: string, side: boolean, root: HTMLElement) {
  const send = (message: UiPageMessage) => port.postMessage({ type: "page-message", message } satisfies FrameDown);
  if (side) scope.listen(window, "message", event => {
    const received = event as MessageEvent<UiPageMessage>;
    if (parent === window || received.source !== parent || received.origin !== location.origin) return;
    if (["molis:side-context", "molis:side-shown", "molis:side-context-result"].includes(received.data?.type)) send(received.data);
  });
  else scope.listen(root, "molis:side-context-command", event => {
    const detail = (event as CustomEvent<{ context?: { plugin_id?: string; pane_id?: string } }>).detail;
    const ownPane = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
    if (event.target === root && scope.visible && detail?.context?.plugin_id === pluginId && ownPane && detail.context.pane_id === ownPane)
      send({ ...detail, type: "molis:side-context-command" });
  });
  return (message: UiPageMessage): void => {
    if (!message || typeof message !== "object") return;
    if (side && ["molis:side-ready", "molis:side-context-command"].includes(message.type)) {
      if (parent !== window) parent.postMessage(message, location.origin);
    } else if (message.type === "molis:side-open") {
      // Never forward `close` from a framed page; a view may only close itself via `close-side` / `molis:side-close` (S-30).
      const { tab, view, target, focus } = message as { tab?: unknown; view?: unknown; target?: unknown; focus?: unknown };
      const clean: UiPageMessage = {
        type: "molis:side-open",
        ...(typeof tab === "string" || tab === null ? { tab } : {}),
        ...(typeof view === "string" ? { view } : {}),
        ...(target !== undefined ? { target } : {}),
        ...(typeof focus === "boolean" ? { focus } : {}),
      };
      if (side && parent !== window && scope.visible) parent.postMessage(clean, location.origin);
      else if (!side && scope.visible) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: clean }));
    } else if (!side && message.type === "molis:side-context-result") {
      if (scope.visible) root.dispatchEvent(new CustomEvent("molis:side-context-result", { bubbles: true, detail: message }));
    }
  };
}
