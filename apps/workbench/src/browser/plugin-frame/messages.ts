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
export function pageMessages(port: MessagePort, scope: FrameScope, pluginId: string, side: boolean, root: HTMLElement, frame?: HTMLIFrameElement) {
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
  // A reading a page hands the side panel comes with a number in place of its `origin` (child.ts): here it gets an origin whose `back`
  // goes to this frame's port alone, and which ends when the page ends the reading or the frame goes away (`endAll`, parent.ts).
  const readings = new Map<number, AbortController>();
  const reading = (target: unknown): unknown => {
    const preview = (target as { preview?: unknown } | null)?.preview as { reading?: unknown } & Record<string, unknown> | undefined;
    if (!preview || typeof preview !== "object" || !("reading" in preview)) return target;
    const { reading: number, ...plain } = preview;
    if (side || !Number.isSafeInteger(number) || readings.has(number as number)) return { ...(target as object), preview: plain };
    const controller = new AbortController();
    readings.set(number as number, controller);
    controller.signal.addEventListener("abort", () => readings.delete(number as number), { once: true });
    // Focus goes back into the page first, as when a task it opened closes (task-parent.ts); the page then puts it on its own element.
    const back = () => {
      if (controller.signal.aborted || !scope.alive) return;
      if (scope.visible) frame?.focus({ preventScroll: true });
      port.postMessage({ type: "side-reading-back", reading: number as number } satisfies FrameDown);
      controller.abort(); // Come back once: the reading is over.
    };
    return { ...(target as object), preview: { ...plain, origin: { signal: controller.signal, back } } };
  };
  const receive = (message: UiPageMessage): void => {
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
        ...(target !== undefined ? { target: reading(target) } : {}),
        ...(typeof focus === "boolean" ? { focus } : {}),
      };
      if (side && parent !== window && scope.visible) parent.postMessage(clean, location.origin);
      else if (!side && scope.visible) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: clean }));
    } else if (!side && message.type === "molis:side-context-result") {
      if (scope.visible) root.dispatchEvent(new CustomEvent("molis:side-context-result", { bubbles: true, detail: message }));
    }
  };
  return Object.assign(receive, {
    endReading: (number: unknown) => { if (Number.isSafeInteger(number)) readings.get(number as number)?.abort(); },
    endAll: () => { for (const each of [...readings.values()]) each.abort(); },
  });
}
