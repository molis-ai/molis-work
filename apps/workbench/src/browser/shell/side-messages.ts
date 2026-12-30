import { mount } from "../contextual/pane.js";
import type { MakeToolbar } from "../contextual/view.js";
import type { TransferFrame } from "../plugin-frame/transfer.js";
import type { FrameUp } from "../plugin-frame/types.js";
import { paneMessages, homeFrameFrom, reportedRecord, sideForward } from "./pane-messages.js";

const SIDE_ANSWER_MS = 350;
const TOUCH_WAIT_MS = 250;
const MAX_SIDE_FRAMES = 8;
const MAX_PENDING = 32;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const bitmapOf = (value: unknown) => {
  const picture = (value as { thumbnail?: unknown } | null)?.thumbnail;
  return typeof ImageBitmap === "function" && picture instanceof ImageBitmap ? picture : undefined;
};
const closeBitmap = (value: unknown) => {
  bitmapOf(value)?.close();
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
const sideKeyOf = (frame: Element) => frame.closest<HTMLElement>("[data-side-block]")?.dataset.sideBlock ?? "";
/** Derive the owning plugin strictly from the outer side block DOM (`plugin:<plugin_id>/<view_id>`), never from postMessage (S-30). */
const sidePluginOf = (frame: Element): string | null => {
  const key = sideKeyOf(frame);
  if (!key.startsWith("plugin:")) return null;
  const rest = key.slice("plugin:".length),
    slash = rest.indexOf("/");
  return slash > 0 ? rest.slice(0, slash) : null;
};

interface SideTransferEntry {
  frame: HTMLIFrameElement;
  sourceWindow: Window;
  proxy: TransferFrame;
  release?: () => void;
  cancelTouch: (() => void) | null;
}

interface SideTransferRelayState {
  sideFrames: Map<HTMLIFrameElement, Map<number, SideTransferEntry>>;
  pending: Map<
    number,
    {
      frame: HTMLIFrameElement;
      sourceWindow: Window;
      resolve: (value: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
  recentFocus: { frame: HTMLIFrameElement; at: number } | null;
  now(): number;
  register(frame: HTMLIFrameElement, sourceWindow: Window, frameId: unknown): void;
  removeEntry(frame: HTMLIFrameElement, frameId: number, expectedSource?: Window): void;
  entryFor(frame: HTMLIFrameElement, sourceWindow: Window, frameId: unknown): SideTransferEntry | null;
}

function handleSideTransferMessage(
  state: SideTransferRelayState,
  type: string,
  frame: HTMLIFrameElement | null,
  source: Window,
  data: Record<string, unknown>,
) {
  if (type === "molis:side-transfer-register") {
    if (frame) state.register(frame, source, data.frameId);
  } else if (type === "molis:side-transfer-unregister") {
    // A frame taken off the page still says goodbye, but no frame has its window any more: what is kept for it is found by the window.
    const from =
      frame ??
      [...state.sideFrames].find(([, held]) => [...held.values()].some((entry) => entry.sourceWindow === source))?.[0];
    if (from && typeof data.frameId === "number") state.removeEntry(from, data.frameId, source);
  } else if (type === "molis:side-transfer-touched") {
    const shell = globalThis.molisSpatialTransfer;
    const entry = frame ? state.entryFor(frame, source, data.frameId) : null;
    if (!frame || !entry || !shell || !sideVisible(frame) || occludedByDialog(frame)) return;
    const recentlyFocused =
      state.recentFocus !== null &&
      state.recentFocus.frame === frame &&
      state.now() - state.recentFocus.at <= TOUCH_WAIT_MS;
    if (document.activeElement === frame || recentlyFocused) {
      entry.cancelTouch?.();
      entry.cancelTouch = null;
      if (recentlyFocused && state.recentFocus?.frame === frame) state.recentFocus = null;
      shell.touched(entry.proxy);
      return;
    }
    if (entry.cancelTouch) return;
    const clearTouch = () => {
      entry.cancelTouch?.();
      entry.cancelTouch = null;
    };
    const take = () => {
      clearTouch();
      if (entry.proxy.visible() && !occludedByDialog(frame)) shell.touched(entry.proxy);
    };
    const onBlur = () =>
      queueMicrotask(() => {
        if (document.activeElement === frame) take();
      });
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
    const entry = frame ? state.entryFor(frame, source, data.frameId) : null;
    if (!frame || !entry || !shell || !sideVisible(frame) || occludedByDialog(frame)) {
      closeBitmap(data.snapshot);
      return;
    }
    shell.received(
      {
        type: "transfer-send",
        snapshot: data.snapshot,
        to: data.to,
        count: data.count,
        coalesceKey: data.coalesceKey,
        tone: data.tone,
      } as Extract<FrameUp, { type: "transfer-send" }>,
      entry.proxy,
    );
  } else if (type === "molis:side-transfer-pull") {
    const shell = globalThis.molisSpatialTransfer;
    const entry = frame ? state.entryFor(frame, source, data.frameId) : null;
    if (
      !frame ||
      !entry ||
      !shell ||
      !sideVisible(frame) ||
      occludedByDialog(frame) ||
      !Number.isSafeInteger(data.id)
    ) {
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
    const waiter = state.pending.get(requestId);
    if (!frame || !waiter || waiter.frame !== frame || waiter.sourceWindow !== source) {
      closeBitmap(value);
      return;
    }
    clearTimeout(waiter.timer);
    state.pending.delete(requestId);
    waiter.resolve(value);
  }
}

function createSideTransferRelay() {
  const sideFrames = new Map<HTMLIFrameElement, Map<number, SideTransferEntry>>();
  const pending: SideTransferRelayState["pending"] = new Map();
  let nextRequestId = 0;
  const now = () =>
    typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
  const noteFocused = (candidate: unknown) => {
    if (candidate && sideFrames.has(candidate as HTMLIFrameElement))
      relay.recentFocus = { frame: candidate as HTMLIFrameElement, at: now() };
  };
  addEventListener("blur", () => {
    if (typeof document !== "undefined") noteFocused(document.activeElement);
  });
  addEventListener("focus", () => {
    relay.recentFocus = null;
  });
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "pointerdown",
      () => {
        relay.recentFocus = null;
      },
      true,
    );
    document.addEventListener(
      "focusin",
      (event) => {
        if (event.target && sideFrames.has(event.target as HTMLIFrameElement)) noteFocused(event.target);
        else relay.recentFocus = null;
      },
      true,
    );
  }
  const askChild = (frame: HTMLIFrameElement, sourceWindow: Window, message: Record<string, unknown>) => {
    if (pending.size >= MAX_PENDING || !sideVisible(frame) || frame.contentWindow !== sourceWindow)
      return Promise.resolve(null);
    const requestId = ++nextRequestId;
    return new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve(null);
      }, SIDE_ANSWER_MS);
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
    const map = sideFrames.get(frame),
      entry = map?.get(frameId);
    if (!entry || (expectedSource && entry.sourceWindow !== expectedSource)) return;
    entry.cancelTouch?.();
    entry.cancelTouch = null;
    entry.release?.();
    map!.delete(frameId);
    if (!map!.size) {
      sideFrames.delete(frame);
      if (relay.recentFocus?.frame === frame) relay.recentFocus = null;
    }
    if (![...(sideFrames.get(frame)?.values() ?? [])].some((other) => other.sourceWindow === entry.sourceWindow)) {
      dropPendingFor(frame, entry.sourceWindow);
    }
  };
  const register = (frame: HTMLIFrameElement, sourceWindow: Window, frameId: unknown) => {
    const pluginId = sidePluginOf(frame);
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
      source: () =>
        proxy.visible()
          ? askChild(frame, sourceWindow, { type: "molis:side-transfer-source", frameId })
          : Promise.resolve(null),
      anchor: (id) =>
        proxy.visible()
          ? askChild(frame, sourceWindow, { type: "molis:side-transfer-anchor", frameId, anchor: id })
          : Promise.resolve(null),
      landed: (id) => {
        if (frame.contentWindow === sourceWindow) {
          try {
            sourceWindow.postMessage({ type: "molis:side-transfer-landed", frameId, anchor: id }, location.origin);
          } catch {
            /* frame navigated */
          }
        }
      },
      arrived: (id) => {
        if (frame.contentWindow === sourceWindow) {
          try {
            sourceWindow.postMessage({ type: "molis:side-transfer-arrived", frameId, id }, location.origin);
          } catch {
            /* frame navigated */
          }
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
    if (!entry.release && globalThis.molisSpatialTransfer)
      entry.release = globalThis.molisSpatialTransfer.frame(entry.proxy);
    return entry;
  };
  const relay: SideTransferRelayState = {
    sideFrames,
    pending,
    recentFocus: null,
    now,
    register,
    removeEntry,
    entryFor,
  };
  return {
    handle: (type: string, frame: HTMLIFrameElement | null, source: Window, data: Record<string, unknown>) =>
      handleSideTransferMessage(relay, type, frame, source, data),
  };
}

/** What a side view's own document may ask of the page around it (S-30). `frame` is the block's frame the message came from. */
export function bindSideMessages(side: {
  panel: HTMLElement;
  request(detail: { tab?: string | null; view?: string; target?: unknown; focus?: boolean; close?: boolean }): void;
  toggleAll(): void;
  chord(keys: string): void;
  status(key: string, status: "running" | "attention" | null): void;
  place(): { url: string; title: string | null };
}) {
  const MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");
  const transfer = createSideTransferRelay();
  addEventListener("message", (event) => {
    const data = (event.data ?? {}) as Record<string, unknown>;
    if (event.origin !== location.origin || !event.source || event.source === window) {
      closeBitmap(data.snapshot);
      closeBitmap(data);
      return;
    }
    const frame = sideForward.from(event),
      home = homeFrameFrom(event),
      { type } = data;
    if (type === "molis:side-forward") {
      const made = (frame || home) && sideForward.event(data.name, data.detail);
      if (made) window.dispatchEvent(made);
    } else if (type === "molis:side-open") {
      // Only a visible, active side frame may open a side block, and never with `close` (S-30).
      if (!sideVisible(frame) && !home) return;
      const { tab, view, target, focus, follow } = data;
      side.request({
        ...(typeof tab === "string" || tab === null ? { tab } : {}),
        ...(typeof view === "string" ? { view } : {}),
        ...(target !== undefined ? { target } : {}),
        ...(typeof focus === "boolean" ? { focus } : {}),
        ...(follow === true ? { follow } : {}),
      });
    } else if (type === "molis:side-close" && frame) side.request({ tab: sideKeyOf(frame), close: true });
    else if (type === "molis:side-place?" && frame)
      (event.source as Window).postMessage({ type: "molis:side-place", place: side.place() }, location.origin);
    else if (type === "molis:side-status" && frame)
      side.status(sideKeyOf(frame), (data.status as "running" | "attention" | null | undefined) ?? null);
    else if (type === "molis:side-key") {
      // Shortcuts from a side view count only while the view is visible and active (S-30).
      if (!sideVisible(frame) && !home) return;
      const { keys } = data;
      if (keys === "Mod+Backslash") side.toggleAll();
      else if (keys === "Mod+K" || keys === "Mod+F")
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: keys.slice(-1), metaKey: MAC, ctrlKey: !MAC, bubbles: true }),
        );
      else if (typeof keys === "string") side.chord(keys);
    } else if (typeof type === "string" && type.startsWith("molis:side-transfer-")) {
      transfer.handle(type, frame, event.source as Window, data);
    }
  });
}

function innerView(frame: HTMLIFrameElement) {
  const box = frame.getBoundingClientRect(),
    scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
  const left = box.left + frame.clientLeft * scale,
    top = box.top + frame.clientTop * scale;
  const right = Math.min(left + frame.clientWidth * scale, innerWidth),
    bottom = Math.min(top + frame.clientHeight * scale, innerHeight);
  return { left, top, scale, shown: { x: Math.max(left, 0), y: Math.max(top, 0), right, bottom } };
}

function boxInInner(value: unknown, frame: HTMLIFrameElement) {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every(finite) || (width as number) < 0 || (height as number) < 0) return null;
  const { left, top, scale, shown } = innerView(frame);
  const x0 = Math.max(left + (x as number) * scale, shown.x),
    y0 = Math.max(top + (y as number) * scale, shown.y);
  const x1 = Math.min(left + ((x as number) + (width as number)) * scale, shown.right),
    y1 = Math.min(top + ((y as number) + (height as number)) * scale, shown.bottom);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

function snapshotInInner(
  value: unknown,
  frame: HTMLIFrameElement,
): { snapshot: Record<string, unknown>; bitmap?: ImageBitmap } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    closeBitmap(value);
    return null;
  }
  const given = value as Record<string, unknown>;
  const bitmap = bitmapOf(given);
  const rect = boxInInner(given.rect, frame);
  if (!rect) {
    bitmap?.close();
    return null;
  }
  const { left, top, scale } = innerView(frame);
  const point = given.clickPoint as Record<string, unknown> | undefined;
  const clickPoint =
    point && finite(point.x) && finite(point.y)
      ? {
          x: clamp(left + point.x * scale, rect.x, rect.x + rect.width),
          y: clamp(top + point.y * scale, rect.y, rect.y + rect.height),
        }
      : undefined;
  const { clickPoint: _drop, ...rest } = given;
  return { snapshot: { ...rest, rect, ...(clickPoint ? { clickPoint } : {}) }, ...(bitmap ? { bitmap } : {}) };
}

/** Spatial transfer relay for a side view's document (S-30). */
export function installSideTransferBridge(): void {
  if (window.parent === window || globalThis.molisSpatialTransfer) return;
  let nextFrameId = 0;
  const byId = new Map<number, TransferFrame>();
  const idByFrame = new Map<TransferFrame, number>();
  const postParent = (message: Record<string, unknown>, moved: ImageBitmap[] = []) => {
    try {
      window.parent.postMessage(message, location.origin, moved);
    } catch {
      moved.forEach((picture) => picture.close());
    }
  };
  globalThis.molisSpatialTransfer = {
    frame(frame) {
      const frameId = ++nextFrameId;
      byId.set(frameId, frame);
      idByFrame.set(frame, frameId);
      postParent({ type: "molis:side-transfer-register", frameId });
      return () => {
        if (byId.get(frameId) !== frame) return;
        byId.delete(frameId);
        idByFrame.delete(frame);
        postParent({ type: "molis:side-transfer-unregister", frameId });
      };
    },
    touched(frame) {
      const frameId = idByFrame.get(frame);
      if (frameId !== undefined && frame.visible()) postParent({ type: "molis:side-transfer-touched", frameId });
    },
    received(message, origin) {
      const frameId = idByFrame.get(origin);
      if (frameId === undefined || !origin.visible()) {
        closeBitmap(message.type === "transfer-send" ? message.snapshot : message);
        return;
      }
      if (message.type === "transfer-send") {
        const moved = snapshotInInner(message.snapshot, origin.frame);
        if (!moved) return;
        postParent(
          {
            type: "molis:side-transfer-send",
            frameId,
            snapshot: moved.snapshot,
            to: message.to,
            count: message.count,
            coalesceKey: message.coalesceKey,
            tone: message.tone,
          },
          moved.bitmap ? [moved.bitmap] : [],
        );
      } else {
        const to = boxInInner(message.to, origin.frame),
          bitmap = bitmapOf(message);
        if (!to) {
          bitmap?.close();
          return;
        }
        postParent(
          {
            type: "molis:side-transfer-pull",
            frameId,
            id: message.id,
            from: message.from,
            look: message.look,
            ...(bitmap ? { thumbnail: bitmap } : {}),
            to,
            count: message.count,
          },
          bitmap ? [bitmap] : [],
        );
      }
    },
  };
  addEventListener("message", (event) => {
    if (!paneMessages.fromParent(event)) return;
    const { type, frameId, requestId } = event.data as {
      type: string;
      frameId?: unknown;
      requestId?: unknown;
      anchor?: unknown;
      id?: unknown;
    };
    if (type === "molis:side-transfer-source" && typeof frameId === "number" && typeof requestId === "number") {
      const inner = byId.get(frameId);
      if (!inner || !inner.visible()) {
        postParent({ type: "molis:side-transfer-source-result", requestId, snapshot: null });
        return;
      }
      void inner.source().then(
        (raw) => {
          const moved = inner.visible() ? snapshotInInner(raw, inner.frame) : (closeBitmap(raw), null);
          postParent(
            { type: "molis:side-transfer-source-result", requestId, snapshot: moved ? moved.snapshot : null },
            moved?.bitmap ? [moved.bitmap] : [],
          );
        },
        () => postParent({ type: "molis:side-transfer-source-result", requestId, snapshot: null }),
      );
    } else if (
      type === "molis:side-transfer-anchor" &&
      typeof frameId === "number" &&
      typeof requestId === "number" &&
      typeof event.data.anchor === "string"
    ) {
      const inner = byId.get(frameId);
      if (!inner || !inner.visible()) {
        postParent({ type: "molis:side-transfer-anchor-result", requestId, box: null });
        return;
      }
      void inner.anchor(event.data.anchor).then(
        (raw) =>
          postParent({
            type: "molis:side-transfer-anchor-result",
            requestId,
            box: inner.visible() ? boxInInner(raw, inner.frame) : null,
          }),
        () => postParent({ type: "molis:side-transfer-anchor-result", requestId, box: null }),
      );
    } else if (
      type === "molis:side-transfer-landed" &&
      typeof frameId === "number" &&
      typeof event.data.anchor === "string"
    ) {
      byId.get(frameId)?.landed(event.data.anchor);
    } else if (
      type === "molis:side-transfer-arrived" &&
      typeof frameId === "number" &&
      typeof event.data.id === "number"
    ) {
      byId.get(frameId)?.arrived(event.data.id);
    }
  });
  addEventListener("pagehide", () => {
    for (const frameId of [...byId.keys()]) postParent({ type: "molis:side-transfer-unregister", frameId });
    byId.clear();
    idByFrame.clear();
  });
}

export function createSidePlace() {
  let place: unknown = null;
  if (window.parent !== window)
    addEventListener("message", (event) => {
      if (event.source === window.parent && event.origin === location.origin && event.data?.type === "molis:side-place")
        place = event.data.place ?? null;
    });
  return {
    ask: () => {
      if (window.parent !== window) parent.postMessage({ type: "molis:side-place?" }, location.origin);
    },
    current: () => place,
  };
}

export function bindSideBridge(toolbar: MakeToolbar) {
  installSideTransferBridge();
  const messages = paneMessages,
    forwarded = sideForward,
    bridgeRoute = document.body.dataset.routePrefix || "";
  mount({ translate: globalThis.t.text, paneMessages: messages, route: (path) => bridgeRoute + path }, toolbar);
  if (window.parent !== window) {
    for (const name of forwarded.names) {
      addEventListener(name, (event) => {
        try {
          window.parent.postMessage(
            { type: "molis:side-forward", name, detail: (event as CustomEvent<unknown>).detail },
            location.origin,
          );
        } catch {
          /* a detail that cannot be copied stays in this document */
        }
      });
    }
  }
  const surface = document.querySelector("[data-side-view-root] > [data-work-surface]");
  let pendingItem: { itemId: string; page?: number } | null;
  const pendingShelf: { name: string; detail: unknown }[] = [];
  const dispatchShelf = (name: string, detail: unknown) => {
    const init = detail !== null && detail !== undefined ? { detail } : undefined;
    if (name === "molis:shelf-refresh") window.dispatchEvent(new CustomEvent("molis:shelf-refresh", init));
    else if (name === "molis:shelf-notice") window.dispatchEvent(new CustomEvent("molis:shelf-notice", init));
  };
  const flush = () => {
    if (!surface || surface.hasAttribute("data-deferred-surface")) return;
    if (pendingItem) {
      const detail = pendingItem;
      pendingItem = null;
      surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail }));
    }
    while (pendingShelf.length) {
      const next = pendingShelf.shift()!;
      dispatchShelf(next.name, next.detail);
    }
  };
  if (surface) {
    const frame = window.frameElement;
    // Only the selected identity crosses into the layout. The host already knows which tool owns the frame.
    const sync = () => {
      flush();
      if (!frame?.matches("iframe[data-side-frame]")) return;
      const ready = !surface.matches("[hidden], [data-deferred-surface]");
      const id = ready && surface.getAttribute("data-expanded") === "true" ? reportedRecord(surface) : undefined;
      if ((id ?? null) === frame.getAttribute("data-side-detail")) return;
      if (id) frame.setAttribute("data-side-detail", id);
      else frame.removeAttribute("data-side-detail");
    };
    new MutationObserver(sync).observe(surface, {
      attributes: true, attributeFilter: ["data-deferred-surface", "data-assistant-context", "data-expanded", "hidden"],
    });
    sync();
  }
  addEventListener("message", (event) => {
    if (!messages.fromParent(event)) return;
    if (event.data.type === "molis:side-target") {
      const item = event.data.target && event.data.target.item;
      if (typeof item === "string" && item) {
        const page = event.data.target.page;
        pendingItem = { itemId: item, ...(Number.isSafeInteger(page) && page > 0 && { page }) };
        flush();
      }
      return;
    }
    if (event.data.type === "molis:shelf-desktop-event") {
      const name = event.data.name;
      if (name !== "molis:shelf-refresh" && name !== "molis:shelf-notice") return;
      if (surface && surface.hasAttribute("data-deferred-surface")) {
        pendingShelf.push({ name, detail: event.data.detail });
        return;
      }
      dispatchShelf(name, event.data.detail);
    }
  });
}
