import type { TransferFrame } from "../plugin-frame/transfer.js";
import type { FrameUp } from "../plugin-frame/types.js";
import { sideForward } from "./pane-messages.js";

const SIDE_ANSWER_MS = 350;
const TOUCH_WAIT_MS = 250;
const MAX_SIDE_FRAMES = 8;
const MAX_PENDING = 32;

const closeBitmap = (value: unknown) => {
  const picture = (value as { thumbnail?: unknown } | null)?.thumbnail;
  if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close();
};
const sideVisible = (frame: HTMLIFrameElement | null): frame is HTMLIFrameElement =>
  Boolean(
    frame &&
    frame.isConnected &&
    (typeof frame.getClientRects !== "function" || frame.getClientRects().length > 0) &&
    (typeof frame.checkVisibility !== "function" || frame.checkVisibility({ visibilityProperty: true })) &&
    !(frame as { inert?: boolean }).inert &&
    !frame.closest("[inert]"),
  );
const occludedByDialog = (frame: Element) => {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
  for (const dialog of document.querySelectorAll("dialog[open]")) {
    if (!dialog.contains(frame)) return true;
  }
  return false;
};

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
  /** Derive the owning plugin strictly from the outer side block DOM (`plugin:<plugin_id>/<view_id>`), never from postMessage (S-30). */
  const pluginOf = (frame: Element): string | null => {
    const key = keyOf(frame);
    if (!key.startsWith("plugin:")) return null;
    const rest = key.slice("plugin:".length);
    const slash = rest.indexOf("/");
    return slash > 0 ? rest.slice(0, slash) : null;
  };
  const MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");

  type SideTransferEntry = {
    frame: HTMLIFrameElement;
    sourceWindow: Window;
    proxy: TransferFrame;
    release?: () => void;
    cancelTouch: (() => void) | null;
  };
  const sideFrames = new Map<HTMLIFrameElement, Map<number, SideTransferEntry>>();
  const pending = new Map<number, { frame: HTMLIFrameElement; sourceWindow: Window; resolve: (value: unknown) => void; timer: ReturnType<typeof setTimeout> }>();
  let nextRequestId = 0;
  let recentFocus: { frame: HTMLIFrameElement; at: number } | null = null;
  const now = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
  const noteFocused = (candidate: unknown) => {
    if (candidate && sideFrames.has(candidate as HTMLIFrameElement)) {
      recentFocus = { frame: candidate as HTMLIFrameElement, at: now() };
    }
  };
  addEventListener("blur", () => {
    if (typeof document !== "undefined") noteFocused(document.activeElement);
  });
  addEventListener("focus", () => { recentFocus = null; });
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", () => { recentFocus = null; }, true);
    document.addEventListener("focusin", (event) => {
      if (event.target && sideFrames.has(event.target as HTMLIFrameElement)) noteFocused(event.target);
      else recentFocus = null;
    }, true);
  }

  const askChild = (frame: HTMLIFrameElement, sourceWindow: Window, message: Record<string, unknown>) => {
    if (pending.size >= MAX_PENDING || !sideVisible(frame) || frame.contentWindow !== sourceWindow) return Promise.resolve(null);
    const requestId = ++nextRequestId;
    return new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => { pending.delete(requestId); resolve(null); }, SIDE_ANSWER_MS);
      pending.set(requestId, { frame, sourceWindow, resolve, timer });
      try {
        sourceWindow.postMessage({ ...message, requestId }, location.origin);
      } catch {
        clearTimeout(timer);
        pending.delete(requestId);
        resolve(null);
      }
    });
  };

  const dropPendingFor = (frame: HTMLIFrameElement, sourceWindow: Window) => {
    for (const [id, waiter] of [...pending.entries()]) {
      if (waiter.frame === frame && waiter.sourceWindow === sourceWindow) {
        clearTimeout(waiter.timer);
        pending.delete(id);
        waiter.resolve(null);
      }
    }
  };

  const removeEntry = (frame: HTMLIFrameElement, frameId: number, expectedSource?: Window) => {
    const map = sideFrames.get(frame);
    const entry = map?.get(frameId);
    if (!entry || (expectedSource && entry.sourceWindow !== expectedSource)) return;
    entry.cancelTouch?.();
    entry.cancelTouch = null;
    entry.release?.();
    map!.delete(frameId);
    if (!map!.size) {
      sideFrames.delete(frame);
      if (recentFocus?.frame === frame) recentFocus = null;
    }
    if (![...(sideFrames.get(frame)?.values() ?? [])].some((other) => other.sourceWindow === entry.sourceWindow)) {
      dropPendingFor(frame, entry.sourceWindow);
    }
  };

  const registerSideFrame = (frame: HTMLIFrameElement, sourceWindow: Window, frameId: unknown) => {
    const pluginId = pluginOf(frame);
    if (!pluginId || typeof frameId !== "number" || !Number.isSafeInteger(frameId) || frameId <= 0) return;
    const existing = sideFrames.get(frame);
    if (existing) {
      for (const [id, entry] of [...existing.entries()]) {
        if (entry.sourceWindow !== sourceWindow || id === frameId) removeEntry(frame, id);
      }
    }
    const map = sideFrames.get(frame) ?? new Map<number, SideTransferEntry>();
    if (map.size >= MAX_SIDE_FRAMES) return;
    const proxy: TransferFrame = {
      frame,
      pluginId,
      visible: () => sideVisible(frame) && frame.contentWindow === sourceWindow,
      source: () => proxy.visible() ? askChild(frame, sourceWindow, { type: "molis:side-transfer-source", frameId }) : Promise.resolve(null),
      anchor: (id) => proxy.visible() ? askChild(frame, sourceWindow, { type: "molis:side-transfer-anchor", frameId, anchor: id }) : Promise.resolve(null),
      landed: (id) => {
        if (frame.contentWindow === sourceWindow) {
          try { sourceWindow.postMessage({ type: "molis:side-transfer-landed", frameId, anchor: id }, location.origin); } catch { /* frame navigated */ }
        }
      },
      arrived: (id) => {
        if (frame.contentWindow === sourceWindow) {
          try { sourceWindow.postMessage({ type: "molis:side-transfer-arrived", frameId, id }, location.origin); } catch { /* frame navigated */ }
        }
      },
    };
    const release = globalThis.molisSpatialTransfer?.frame(proxy);
    map.set(frameId, { frame, sourceWindow, proxy, ...(release ? { release } : {}), cancelTouch: null });
    sideFrames.set(frame, map);
  };

  const entryFor = (frame: HTMLIFrameElement, sourceWindow: Window, frameId: unknown): SideTransferEntry | null => {
    if (typeof frameId !== "number") return null;
    const entry = sideFrames.get(frame)?.get(frameId);
    if (!entry || entry.sourceWindow !== sourceWindow) return null;
    if (!entry.release && globalThis.molisSpatialTransfer) entry.release = globalThis.molisSpatialTransfer.frame(entry.proxy);
    return entry;
  };

  addEventListener("message", (event) => {
    const data = (event.data ?? {}) as Record<string, unknown>;
    if (event.origin !== location.origin || !event.source || event.source === window) {
      closeBitmap(data.snapshot);
      closeBitmap(data);
      return;
    }
    const frame = sideForward.from(event),
      { type } = data;
    if (type === "molis:side-forward") {
      const made = frame && sideForward.event(data.name, data.detail);
      if (made) window.dispatchEvent(made);
    } else if (type === "molis:side-open") {
      // Only a visible, active side frame may open a side block, and never with `close` (S-30).
      if (!sideVisible(frame)) return;
      const { tab, view, target, focus } = data;
      side.request({
        ...(typeof tab === "string" || tab === null ? { tab } : {}),
        ...(typeof view === "string" ? { view } : {}),
        ...(target !== undefined ? { target } : {}),
        ...(typeof focus === "boolean" ? { focus } : {}),
      });
    } else if (type === "molis:side-close" && frame) side.request({ tab: keyOf(frame), close: true });
    else if (type === "molis:side-place?" && frame)
      (event.source as Window).postMessage({ type: "molis:side-place", place: side.place() }, location.origin);
    else if (type === "molis:side-status" && frame) side.status(keyOf(frame), (data.status as "running" | "attention" | null | undefined) ?? null);
    else if (type === "molis:side-key") {
      // Shortcuts from a side view count only while the view is visible and active (S-30).
      if (!sideVisible(frame)) return;
      const { keys } = data;
      if (keys === "Mod+Backslash") side.toggleAll();
      else if (keys === "Mod+K" || keys === "Mod+F")
        window.dispatchEvent(new KeyboardEvent("keydown", { key: keys.slice(-1), metaKey: MAC, ctrlKey: !MAC, bubbles: true }));
      else if (typeof keys === "string") side.chord(keys);
    } else if (type === "molis:side-transfer-register") {
      if (frame) registerSideFrame(frame, event.source as Window, data.frameId);
    } else if (type === "molis:side-transfer-unregister") {
      if (frame && typeof data.frameId === "number") removeEntry(frame, data.frameId, event.source as Window);
    } else if (type === "molis:side-transfer-touched") {
      const shell = globalThis.molisSpatialTransfer;
      const entry = frame ? entryFor(frame, event.source as Window, data.frameId) : null;
      if (!frame || !entry || !shell || !sideVisible(frame) || occludedByDialog(frame)) return;
      // Allow a two-hop MessageChannel -> postMessage touch arriving just after blur while this frame was the focused active side panel (S-30).
      const recentlyFocused = recentFocus !== null && recentFocus.frame === frame && now() - recentFocus.at <= TOUCH_WAIT_MS;
      if (document.activeElement === frame || recentlyFocused) {
        entry.cancelTouch?.();
        entry.cancelTouch = null;
        if (recentlyFocused && recentFocus?.frame === frame) recentFocus = null;
        shell.touched(entry.proxy);
        return;
      }
      if (entry.cancelTouch) return;
      const clearTouch = () => { entry.cancelTouch?.(); entry.cancelTouch = null; };
      const take = () => { clearTouch(); if (entry.proxy.visible() && !occludedByDialog(frame)) shell.touched(entry.proxy); };
      const onBlur = () => queueMicrotask(() => { if (document.activeElement === frame) take(); });
      const late = setTimeout(clearTouch, TOUCH_WAIT_MS);
      frame.addEventListener("focus", take);
      window.addEventListener("blur", onBlur);
      entry.cancelTouch = () => {
        clearTimeout(late);
        frame.removeEventListener("focus", take);
        window.removeEventListener("blur", onBlur);
      };
    } else if (type === "molis:side-transfer-send") {
      const shell = globalThis.molisSpatialTransfer;
      const entry = frame ? entryFor(frame, event.source as Window, data.frameId) : null;
      if (!frame || !entry || !shell || !sideVisible(frame) || occludedByDialog(frame)) {
        closeBitmap(data.snapshot);
        return;
      }
      shell.received(
        { type: "transfer-send", snapshot: data.snapshot, to: data.to, count: data.count, coalesceKey: data.coalesceKey, tone: data.tone } as Extract<FrameUp, { type: "transfer-send" }>,
        entry.proxy,
      );
    } else if (type === "molis:side-transfer-pull") {
      const shell = globalThis.molisSpatialTransfer;
      const entry = frame ? entryFor(frame, event.source as Window, data.frameId) : null;
      if (!frame || !entry || !shell || !sideVisible(frame) || occludedByDialog(frame) || !Number.isSafeInteger(data.id)) {
        closeBitmap(data);
        return;
      }
      shell.received(
        {
          type: "transfer-pull",
          id: data.id as number,
          from: data.from,
          look: data.look,
          ...(data.thumbnail ? { thumbnail: data.thumbnail } : {}),
          to: data.to,
          count: data.count,
        } as Extract<FrameUp, { type: "transfer-pull" }>,
        entry.proxy,
      );
    } else if (type === "molis:side-transfer-source-result" || type === "molis:side-transfer-anchor-result") {
      const value = type === "molis:side-transfer-source-result" ? data.snapshot : data.box;
      const requestId = typeof data.requestId === "number" ? data.requestId : -1;
      const waiter = pending.get(requestId);
      if (!frame || !waiter || waiter.frame !== frame || waiter.sourceWindow !== event.source) {
        closeBitmap(value);
        return;
      }
      clearTimeout(waiter.timer);
      pending.delete(requestId);
      waiter.resolve(value);
    }
  });
}
