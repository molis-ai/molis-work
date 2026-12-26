import type { UiPageTransfer, UiTransferPull, UiTransferSend, UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { captureTransferSnapshot, pressLook, rememberPresses } from "@molis-ai/molis-work-design-system/browser";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** What the shell's spatial transfer (shell/spatial-transfer.ts) may ask of one mounted frame. Answers are the page's own words: the shell checks them. */
export interface TransferFrame {
  readonly frame: HTMLIFrameElement;
  readonly pluginId: string;
  /** Shown on screen now (a hidden tab's or folded block's frame is not). */
  visible(): boolean;
  /** What the person last pressed in it, within a few seconds, as the page describes it; null when nothing or not in time. */
  source(): Promise<unknown>;
  /** A place the page registered, as the page measures it; null when it has none by that name. */
  anchor(id: string): Promise<unknown>;
  /** What flew to that registered place arrived: the page's own element catches it. */
  landed(id: string): void;
  /** What the page pulled in (its `pull` number) arrived. */
  arrived(id: number): void;
}

/** The shell's side, published by shell/spatial-transfer.ts: this relay is in the frames' shared script, the owner and its checks in the shell's. */
export interface SpatialTransferPort {
  frame(frame: TransferFrame): () => void;
  /** The person pressed something in this frame: what they start next starts there. */
  touched(frame: TransferFrame): void;
  /** The page's own `send` or `pull`, unchecked. */
  received(message: Extract<FrameUp, { type: "transfer-send" | "transfer-pull" }>, origin: TransferFrame): void;
}

declare global {
  // eslint-disable-next-line no-var
  var molisSpatialTransfer: SpatialTransferPort | undefined;
}

const ANSWER_MS = 250;
const letGo = (value: unknown) => { const picture = (value as { thumbnail?: unknown } | null)?.thumbnail; if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close(); };
const isInert = (frame: HTMLElement) =>
  Boolean((frame as { inert?: boolean }).inert) || (typeof frame.closest === "function" && Boolean(frame.closest("[inert]")));
/** True while an unrelated top-level open dialog sits above `frame` (S-30). */
const occludedByDialog = (frame: Element) => {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
  for (const dialog of document.querySelectorAll("dialog[open]")) {
    if (!dialog.contains(frame)) return true;
  }
  return false;
};

/**
 * The shell's end of a frame's spatial transfer, as a relay: it carries the shell's questions to the frame and the frame's answers
 * and requests to the shell's one owner, which checks every field. A page that is not on screen, inert, or occluded moves nothing.
 */
export function pageTransfer(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, pluginId: string, isVisible?: () => boolean) {
  let next = 0;
  /** The names of the places this page registered: the shell asks about these alone, so no other page's words reach it. */
  const places = new Set<string>();
  const asked = new Map<number, (value: unknown) => void>();
  let cancelWait: (() => void) | null = null;
  const clearWait = () => { cancelWait?.(); cancelWait = null; };
  const ask = (message: FrameDown & { id: number }) => new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => { asked.delete(message.id); resolve(null); }, ANSWER_MS);
    asked.set(message.id, (value) => { clearTimeout(timer); resolve(value); });
    port.postMessage(message);
  });
  const self: TransferFrame = {
    frame, pluginId,
    visible: () =>
      scope.alive &&
      scope.visible &&
      (!isVisible || isVisible()) &&
      frame.isConnected &&
      frame.getClientRects().length > 0 &&
      (typeof frame.checkVisibility !== "function" || frame.checkVisibility({ visibilityProperty: true })) &&
      !isInert(frame),
    source: () => self.visible() ? ask({ type: "transfer-source", id: ++next }) : Promise.resolve(null),
    anchor: (id) => self.visible() && places.has(id) ? ask({ type: "transfer-anchor", id: ++next, anchor: id }) : Promise.resolve(null),
    landed: (id) => { if (places.has(id)) port.postMessage({ type: "transfer-landed", anchor: id } satisfies FrameDown); },
    arrived: (id) => port.postMessage({ type: "transfer-arrived", id } satisfies FrameDown),
  };
  const release = globalThis.molisSpatialTransfer?.frame(self);
  scope.own(() => { clearWait(); release?.(); for (const answer of asked.values()) answer(null); asked.clear(); });
  return (message: FrameUp) => {
    const shell = globalThis.molisSpatialTransfer;
    if (message.type === "transfer-pressed") {
      if (!shell || !self.visible() || occludedByDialog(frame)) return;
      if (document.activeElement === frame) { clearWait(); shell.touched(self); return; }
      if (cancelWait) return;
      const take = () => { clearWait(); if (self.visible() && !occludedByDialog(frame)) shell.touched(self); };
      const onBlur = () => queueMicrotask(() => { if (document.activeElement === frame) take(); });
      const late = setTimeout(clearWait, ANSWER_MS);
      frame.addEventListener("focus", take);
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("blur", onBlur);
      cancelWait = () => {
        clearTimeout(late);
        frame.removeEventListener("focus", take);
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("blur", onBlur);
      };
    }
    else if (message.type === "transfer-anchor-set") {
      if (typeof message.anchor !== "string" || !message.anchor || message.anchor.length > 200) return;
      if (message.on && places.size < 200) places.add(message.anchor); else if (!message.on) places.delete(message.anchor);
    }
    else if (message.type === "transfer-source-result" || message.type === "transfer-anchor-result") {
      const answer = asked.get(message.id), value = message.type === "transfer-source-result" ? message.snapshot : message.box;
      asked.delete(message.id);
      if (answer) answer(value); else letGo(value);
    } else if (message.type === "transfer-send" || message.type === "transfer-pull") {
      if (shell && self.visible() && !occludedByDialog(frame)) shell.received(message, self);
      else letGo(message.type === "transfer-send" ? message.snapshot : message);
    }
  };
}

/** The parts of a snapshot that are plain values, as this page describes them; the shell checks every one again. */
const plain = (snapshot: UiTransferVisualSnapshot<unknown>) => {
  const { thumbnail, ...rest } = snapshot;
  return { rest, bitmap: typeof ImageBitmap === "function" && thumbnail instanceof ImageBitmap ? thumbnail : undefined };
};

const boxOf = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left, y: top, width, height };
};

/** A framed page's side of spatial transfer (`host.transfer`, specs/archive/spatial-transfer §4.2). */
export function childTransfer(port: MessagePort, scope: FrameScope): UiPageTransfer<Element> {
  const send = (message: FrameUp, moved: ImageBitmap[] = []) => {
    try { port.postMessage(message, moved); } catch { moved.forEach((picture) => picture.close()); }
  };
  const pressed = rememberPresses((type, handler) => document.addEventListener(type, (event) => {
    const before = pressed();
    handler(event);
    if (pressed() !== before) send({ type: "transfer-pressed" });
  }, { capture: true, passive: true, signal: scope.signal }));
  const MAX_LANDING = 32;
  const LANDING_TTL_MS = 4_000;
  const anchors = new Map<string, Element>();
  const landing = new Map<number, { element: Element; timer: ReturnType<typeof setTimeout> }>();
  const forgetLanding = (id: number) => {
    const entry = landing.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    landing.delete(id);
  };
  let next = 0;
  const describe = async (from: Element | UiTransferVisualSnapshot<unknown>, look: UiTransferSend<Element>["snapshot"]) =>
    plain(typeof (from as Element).getBoundingClientRect === "function" ? await captureTransferSnapshot(from as Element, undefined, look) : { ...(from as UiTransferVisualSnapshot<unknown>), ...look });

  scope.listen(port, "message", ((event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type === "transfer-source") {
      const last = pressed();
      const source = last && performance.now() - last.at < 10_000 ? last : null;
      if (!source) return send({ type: "transfer-source-result", id: message.id, snapshot: null });
      const now = source.element.isConnected ? captureTransferSnapshot(source.element, source.point) : Promise.resolve({ ...pressLook(source), thumbnail: undefined });
      void now.then((snapshot) => {
        const { rest, bitmap } = plain(snapshot);
        if (!scope.alive) return bitmap?.close();
        send({ type: "transfer-source-result", id: message.id, snapshot: { ...rest, ...(bitmap ? { thumbnail: bitmap } : {}) } }, bitmap ? [bitmap] : []);
      }, () => send({ type: "transfer-source-result", id: message.id, snapshot: null }));
    } else if (message.type === "transfer-anchor") {
      const place = anchors.get(message.anchor);
      send({ type: "transfer-anchor-result", id: message.id, box: place?.isConnected ? boxOf(place) : null });
    } else if (message.type === "transfer-landed") {
      const place = anchors.get(message.anchor);
      if (place?.isConnected) globalThis.molisCraft?.transfer(null, place);
    } else if (message.type === "transfer-arrived") {
      const entry = landing.get(message.id);
      forgetLanding(message.id);
      if (entry?.element.isConnected) globalThis.molisCraft?.transfer(null, entry.element);
    }
  }) as EventListener);
  scope.own(() => { anchors.clear(); for (const entry of landing.values()) clearTimeout(entry.timer); landing.clear(); });

  return {
    send(request: UiTransferSend<Element>) {
      void describe(request.from, request.snapshot).then(({ rest, bitmap }) => {
        if (!scope.alive) return bitmap?.close();
        send({ type: "transfer-send", snapshot: { ...rest, ...(bitmap ? { thumbnail: bitmap } : {}) }, to: request.to, count: request.count, coalesceKey: request.coalesceKey, tone: request.tone }, bitmap ? [bitmap] : []);
      }, () => undefined);
    },
    pull(request: UiTransferPull<Element>) {
      if (typeof request.to?.getBoundingClientRect !== "function") return;
      while (landing.size >= MAX_LANDING) {
        const oldest = landing.keys().next().value;
        if (oldest === undefined) break;
        forgetLanding(oldest);
      }
      const id = ++next;
      const timer = setTimeout(() => forgetLanding(id), LANDING_TTL_MS);
      landing.set(id, { element: request.to, timer });
      const { thumbnail, ...look } = request.snapshot ?? {};
      const bitmap = typeof ImageBitmap === "function" && thumbnail instanceof ImageBitmap ? thumbnail : undefined;
      send({ type: "transfer-pull", id, from: request.from, look, ...(bitmap ? { thumbnail: bitmap } : {}), to: boxOf(request.to), count: request.count }, bitmap ? [bitmap] : []);
    },
    registerAnchor(id: string, element: Element) {
      if (typeof id !== "string" || !id || id.length > 200 || typeof element?.getBoundingClientRect !== "function") return () => undefined;
      anchors.set(id, element);
      send({ type: "transfer-anchor-set", anchor: id, on: true });
      return () => {
        if (anchors.get(id) !== element) return;
        anchors.delete(id);
        send({ type: "transfer-anchor-set", anchor: id, on: false });
      };
    },
  };
}
