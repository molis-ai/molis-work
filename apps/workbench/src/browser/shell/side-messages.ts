import { sideForward } from "./pane-messages.js";

/** What a side view's own document may ask of the page around it (S-30). `frame` is the block's frame the message came from. */
export function bindSideMessages(side: {
  panel: HTMLElement;
  /** Open or close a block; a view closes only its own. */
  request(detail: { tab?: string | null; view?: string; target?: unknown; focus?: boolean; close?: boolean }): void;
  toggleAll(): void;
  chord(keys: string): void;
  /** The view is working, or has something for the person: said on its tool while the block is out of sight. */
  status(key: string, status: "running" | "attention" | null): void;
  /** Where the person is beside the view, for a record that says where it was written. */
  place(): { url: string; title: string | null };
}) {
  const keyOf = (frame: Element) => frame.closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock ?? "";
  const MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");
  addEventListener("message", (event) => {
    if (event.origin !== location.origin || !event.source || event.source === window) return;
    const frame = sideForward.from(event),
      { type } = event.data ?? {};
    if (type === "molis:side-forward") {
      const made = frame && sideForward.event(event.data.name, event.data.detail);
      if (made) window.dispatchEvent(made);
    } else if (type === "molis:side-open") {
      // Only a visible, active side frame may open a side block, and never with `close` (S-30).
      if (!frame?.checkVisibility({ checkVisibilityCSS: true }) || frame.closest("[inert]")) return;
      const { tab, view, target, focus } = event.data;
      side.request({
        ...(typeof tab === "string" || tab === null ? { tab } : {}),
        ...(typeof view === "string" ? { view } : {}),
        ...(target !== undefined ? { target } : {}),
        ...(typeof focus === "boolean" ? { focus } : {}),
      });
    } else if (type === "molis:side-close" && frame) side.request({ tab: keyOf(frame), close: true });
    else if (type === "molis:side-place?" && frame)
      (event.source as Window).postMessage({ type: "molis:side-place", place: side.place() }, location.origin);
    else if (type === "molis:side-status" && frame) side.status(keyOf(frame), event.data.status ?? null);
    else if (type === "molis:side-key") {
      // Shortcuts from a side view count only while the view is visible and active (S-30).
      if (!frame?.checkVisibility({ checkVisibilityCSS: true }) || frame.closest("[inert]")) return;
      const { keys } = event.data;
      if (keys === "Mod+Backslash") side.toggleAll();
      else if (keys === "Mod+K" || keys === "Mod+F")
        window.dispatchEvent(new KeyboardEvent("keydown", { key: keys.slice(-1), metaKey: MAC, ctrlKey: !MAC, bubbles: true }));
      else if (typeof keys === "string") side.chord(keys);
    }
  });
}
