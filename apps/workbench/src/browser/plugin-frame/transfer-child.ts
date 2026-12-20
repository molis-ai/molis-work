import { captureTransferSnapshot, pressLook, rememberPresses } from "@molis-ai/molis-work-design-system/browser";
import type { UiPageTransfer, UiTransferPull, UiTransferSend, UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** The parts of a snapshot that are plain values, as this page describes them; the shell checks every one again. */
const plain = (snapshot: UiTransferVisualSnapshot<unknown>) => {
  const { thumbnail, ...rest } = snapshot;
  return { rest, bitmap: typeof ImageBitmap === "function" && thumbnail instanceof ImageBitmap ? thumbnail : undefined };
};

const boxOf = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left, y: top, width, height };
};

/**
 * A framed page's side of spatial transfer (`host.transfer`, specs/spatial-transfer §4.2). The page never reaches outside its
 * frame: it describes its source (plain text, an icon name, a small raster picture) and names a place; the shell checks the
 * description, adds the frame's offset and draws the flight above every page. It also answers the shell's questions about this
 * page: what the person last pressed here (for a platform action this page started) and where a place it registered is.
 */
export function childTransfer(port: MessagePort, scope: FrameScope): UiPageTransfer<Element> {
  // What the page passes that cannot be copied (a function in `to`) is dropped, with the picture it carried.
  const send = (message: FrameUp, moved: ImageBitmap[] = []) => {
    try { port.postMessage(message, moved); } catch { moved.forEach((picture) => picture.close()); }
  };
  // Capturing, so a page that stops a press on its way up still tells what was pressed; the shell hears that this page was pressed
  // last (not what), and asks for it only when a change it started is confirmed.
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
      // A card still on screen is read as it is now, with its picture; one that has gone, as it was when it was pressed.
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
      // The place catches what came: a small one springs, a larger one washes (molisCraft in this page).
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
      // The shell asks this page only about the names it registered.
      send({ type: "transfer-anchor-set", anchor: id, on: true });
      return () => {
        if (anchors.get(id) !== element) return;
        anchors.delete(id);
        send({ type: "transfer-anchor-set", anchor: id, on: false });
      };
    },
  };
}
