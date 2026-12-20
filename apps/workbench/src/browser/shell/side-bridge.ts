import { mount } from "../contextual/pane.js";
import type { MakeToolbar } from "../contextual/view.js";
import type { TransferFrame } from "../plugin-frame/transfer.js";
import { paneMessages, sideForward } from "./pane-messages.js";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const bitmapOf = (value: unknown) => {
  const picture = (value as { thumbnail?: unknown } | null)?.thumbnail;
  return typeof ImageBitmap === "function" && picture instanceof ImageBitmap ? picture : undefined;
};
const closeBitmap = (value: unknown) => { bitmapOf(value)?.close(); };

function innerView(frame: HTMLIFrameElement) {
  const box = frame.getBoundingClientRect(), scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
  const left = box.left + frame.clientLeft * scale, top = box.top + frame.clientTop * scale;
  const right = Math.min(left + frame.clientWidth * scale, innerWidth), bottom = Math.min(top + frame.clientHeight * scale, innerHeight);
  return { left, top, scale, shown: { x: Math.max(left, 0), y: Math.max(top, 0), right, bottom } };
}

function boxInInner(value: unknown, frame: HTMLIFrameElement) {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every(finite) || (width as number) < 0 || (height as number) < 0) return null;
  const { left, top, scale, shown } = innerView(frame);
  const x0 = Math.max(left + (x as number) * scale, shown.x), y0 = Math.max(top + (y as number) * scale, shown.y);
  const x1 = Math.min(left + ((x as number) + (width as number)) * scale, shown.right), y1 = Math.min(top + ((y as number) + (height as number)) * scale, shown.bottom);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

function snapshotInInner(value: unknown, frame: HTMLIFrameElement): { snapshot: Record<string, unknown>; bitmap?: ImageBitmap } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) { closeBitmap(value); return null; }
  const given = value as Record<string, unknown>;
  const bitmap = bitmapOf(given);
  const rect = boxInInner(given.rect, frame);
  if (!rect) { bitmap?.close(); return null; }
  const { left, top, scale } = innerView(frame);
  const point = given.clickPoint as Record<string, unknown> | undefined;
  const clickPoint = point && finite(point.x) && finite(point.y)
    ? { x: clamp(left + point.x * scale, rect.x, rect.x + rect.width), y: clamp(top + point.y * scale, rect.y, rect.y + rect.height) }
    : undefined;
  const { clickPoint: _drop, ...rest } = given;
  return { snapshot: { ...rest, rect, ...(clickPoint ? { clickPoint } : {}) }, ...(bitmap ? { bitmap } : {}) };
}

/**
 * Spatial transfer relay for a side view's document (S-30): side plugin views run an opaque `srcdoc` frame inside
 * `<iframe data-side-frame>`, which does not load the top workbench bundle. Translates boxes from the inner plugin frame into
 * this side document's viewport and relays over same-origin `postMessage` to the top page (`side-messages.ts`), where the top
 * shell adds the outer side frame's offset and runs every `C-05`/`C-10` check.
 */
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
          { type: "molis:side-transfer-send", frameId, snapshot: moved.snapshot, to: message.to, count: message.count, coalesceKey: message.coalesceKey, tone: message.tone },
          moved.bitmap ? [moved.bitmap] : [],
        );
      } else {
        const to = boxInInner(message.to, origin.frame);
        const bitmap = bitmapOf(message);
        if (!to) { bitmap?.close(); return; }
        postParent(
          { type: "molis:side-transfer-pull", frameId, id: message.id, from: message.from, look: message.look, ...(bitmap ? { thumbnail: bitmap } : {}), to, count: message.count },
          bitmap ? [bitmap] : [],
        );
      }
    },
  };
  addEventListener("message", (event) => {
    if (!paneMessages.fromParent(event)) return;
    const { type, frameId, requestId } = event.data as { type: string; frameId?: unknown; requestId?: unknown; anchor?: unknown; id?: unknown };
    if (type === "molis:side-transfer-source" && typeof frameId === "number" && typeof requestId === "number") {
      const inner = byId.get(frameId);
      if (!inner || !inner.visible()) {
        postParent({ type: "molis:side-transfer-source-result", requestId, snapshot: null });
        return;
      }
      void inner.source().then(
        (raw) => {
          const moved = inner.visible() ? snapshotInInner(raw, inner.frame) : (closeBitmap(raw), null);
          postParent({ type: "molis:side-transfer-source-result", requestId, snapshot: moved ? moved.snapshot : null }, moved?.bitmap ? [moved.bitmap] : []);
        },
        () => postParent({ type: "molis:side-transfer-source-result", requestId, snapshot: null }),
      );
    } else if (type === "molis:side-transfer-anchor" && typeof frameId === "number" && typeof requestId === "number" && typeof event.data.anchor === "string") {
      const inner = byId.get(frameId);
      if (!inner || !inner.visible()) {
        postParent({ type: "molis:side-transfer-anchor-result", requestId, box: null });
        return;
      }
      void inner.anchor(event.data.anchor).then(
        (raw) => postParent({ type: "molis:side-transfer-anchor-result", requestId, box: inner.visible() ? boxInInner(raw, inner.frame) : null }),
        () => postParent({ type: "molis:side-transfer-anchor-result", requestId, box: null }),
      );
    } else if (type === "molis:side-transfer-landed" && typeof frameId === "number" && typeof event.data.anchor === "string") {
      byId.get(frameId)?.landed(event.data.anchor);
    } else if (type === "molis:side-transfer-arrived" && typeof frameId === "number" && typeof event.data.id === "number") {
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
  // This document and the side panel around it (S-30): the page events the view may
  // hand up (sideForward) go to the page; an item the panel was asked to open here comes down as
  // molis:side-target and is handed, as it is, to the view's surface: the view finds it, nobody else reads the id.
  // What the person selects here is in hand (specs/context-program §21.4 W3-C): this document draws
  // the toolbar the top document sends it and sends the choices back, through the same checks.
  const messages = paneMessages,
    forwarded = sideForward,
    bridgeRoute = document.body.dataset.routePrefix || "";
  mount({ translate: globalThis.t.text, paneMessages: messages, route: (path) => bridgeRoute + path }, toolbar);
  if (window.parent !== window)
    for (const name of forwarded.names)
      addEventListener(name, (event) => {
        try {
          window.parent.postMessage({ type: "molis:side-forward", name, detail: (event as CustomEvent<unknown>).detail }, location.origin);
        } catch {
          /* a detail that cannot be copied stays in this document */
        }
      });
  const surface = document.querySelector("[data-side-view-root] > [data-work-surface]");
  let pendingItem: string | null;
  const pendingShelf: { name: string; detail: unknown }[] = [];
  const dispatchShelf = (name: string, detail: unknown) => {
    const init = detail !== null && detail !== undefined ? { detail } : undefined;
    if (name === "molis:shelf-refresh") window.dispatchEvent(new CustomEvent("molis:shelf-refresh", init));
    else if (name === "molis:shelf-notice") window.dispatchEvent(new CustomEvent("molis:shelf-notice", init));
  };
  const flush = () => {
    if (!surface || surface.hasAttribute("data-deferred-surface")) return;
    if (pendingItem) {
      const itemId = pendingItem;
      pendingItem = null;
      surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId } }));
    }
    while (pendingShelf.length) {
      const next = pendingShelf.shift()!;
      dispatchShelf(next.name, next.detail);
    }
  };
  if (surface) new MutationObserver(flush).observe(surface, { attributes: true, attributeFilter: ["data-deferred-surface"] });
  addEventListener("message", (event) => {
    if (!messages.fromParent(event)) return;
    if (event.data.type === "molis:side-target") {
      const item = event.data.target && event.data.target.item;
      if (typeof item === "string" && item) {
        pendingItem = item;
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
