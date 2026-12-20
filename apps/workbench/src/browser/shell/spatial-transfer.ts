import { pressLook, rememberPresses } from "@molis-ai/molis-work-design-system/browser";
import { UI_TRANSFER_ANCHOR_KINDS, type UiTransferAnchor, type UiTransferBox, type UiTransferRequest, type UiTransferTone, type UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import type { TransferFrame } from "../plugin-frame/transfer.js";
import { boxInFrame, checkAnchor, checkSource, countOf, keyOf, release, type CheckedSource } from "./transfer-check.js";
import { hasPlace, inFront, nameOf, placeOf, shown, type TransferPlace } from "./transfer-places.js";
import { subscribeShellEvents } from "../shell-event-stream.js";

/** A press this long before the change was confirmed is still what started it (a write that took a while). */
const PRESS_MS = 10_000;
/** A framed page may start this many flights at once and this many more each second; the rest only lose the picture. */
const FRAME_BURST = 4;

type Box = UiTransferVisualSnapshot<CanvasImageSource>;

const isAnchor = (value: unknown): value is UiTransferAnchor =>
  !!value && typeof value === "object" && (UI_TRANSFER_ANCHOR_KINDS as readonly unknown[]).includes((value as { kind?: unknown }).kind);
const isElement = (value: unknown): value is Element => typeof (value as Element | null)?.getBoundingClientRect === "function" && typeof (value as Element).closest === "function";
const isBox = (value: unknown): value is UiTransferBox => !!value && typeof value === "object" && !isElement(value) && !isAnchor(value) && ["x", "y", "width", "height"].every((key) => Number.isFinite((value as Record<string, unknown>)[key]));
const occludedByDialog = (frame: Element) => {
  for (const dialog of document.querySelectorAll("dialog[open]")) {
    if (!dialog.contains(frame)) return true;
  }
  return false;
};
const placeAt = (box: UiTransferBox) => ({ getBoundingClientRect: () => DOMRect.fromRect(box) });
const boxOf = (place: TransferPlace): UiTransferBox => place.box ?? (() => {
  const { left, top, width, height } = place.element!.getBoundingClientRect();
  return { x: left, y: top, width, height };
})();

/**
 * The one owner of spatial transfer in the Workbench page (`spatial-transfer` in dom-events.ts; specs/spatial-transfer §5):
 * the stage the flights are drawn on, where each named place is on screen now (transfer-places.ts), and what the person last
 * pressed, in the page or in a plugin's frame, which a change confirmed a moment later flies from.
 *
 * Parts of the page ask with `molis-work:transfer-animate` when the platform confirmed a move (placed, opened beside or behind,
 * handed to the Assistant, put in the Shelf); a framed plugin asks through its frame (`host.transfer`), relayed by the frame's
 * bridge (plugin-frame/transfer.ts) and checked here (transfer-check.ts) before anything of it is used. What nobody pressed comes as
 * a `UiTransferHint`: the conversation's steps ask with the page event, one plugin's output reaching another is heard here on the
 * shell's event stream and flies only when the person has one of the two in front. It holds no record and
 * changes nothing else: the change is said in its own words where it happened, and with reduced motion, a hidden page or no place
 * on screen nothing flies.
 */
export function installSpatialTransfer(): void {
  if (globalThis.molisSpatialTransfer) return;
  // A manual popover, so the kernel can lift it into the top layer above a dialog, open or still closing, and only then (transfer.ts).
  const stage = document.createElement("div");
  stage.className = "mw-transfer-stage";
  stage.setAttribute("aria-hidden", "true");
  stage.setAttribute("popover", "manual");
  document.body.append(stage);

  const frames = new Set<TransferFrame>();
  const pressed = rememberPresses((type, handler) => document.addEventListener(type, handler, { capture: true, passive: true }));
  /** The last frame the person pressed something in, and when (its bridge reports it while the person is in it): a press in the page after it wins. */
  let touched: { at: number; frame: TransferFrame } | null = null;
  const touch = (frame: TransferFrame) => { touched = { at: performance.now(), frame }; };
  const budgets = new WeakMap<TransferFrame, { tokens: number; at: number }>();
  const allowed = (frame: TransferFrame) => {
    const now = performance.now(), held = budgets.get(frame) ?? { tokens: FRAME_BURST, at: now };
    held.tokens = Math.min(FRAME_BURST, held.tokens + (now - held.at) / 1000 * FRAME_BURST);
    held.at = now;
    budgets.set(frame, held);
    if (held.tokens < 1) return false;
    held.tokens -= 1;
    return true;
  };

  /** What the person last pressed to start this: in the frame they pressed in last, else (or when it has nothing) in the page. */
  const pressedSource = async (): Promise<Element | Box | null> => {
    const now = performance.now(), press = pressed();
    const page = press && now - press.at < PRESS_MS ? press : null;
    const frame = touched && now - touched.at < PRESS_MS && (!page || touched.at > page.at) ? touched.frame : null;
    const framed = frame ? checkSource(await frame.source(), frame.frame) as Box | null : null;
    if (framed || !page) return framed;
    return shown(page.element) ? page.element : pressLook(page);
  };

  type Request = { from?: Element | UiTransferVisualSnapshot<unknown> | UiTransferAnchor | CheckedSource; to: UiTransferAnchor | Element | UiTransferBox; look?: CheckedSource; snapshot?: UiTransferRequest<Element>["snapshot"]; count?: number; coalesceKey?: string; tone?: UiTransferTone; arrive?: () => void; /** Nothing flies: the place only answers. */ still?: boolean };
  const show = async (request: Request, origin?: TransferFrame) => {
    let from: Element | Box | null = null;
    try {
      const craft = globalThis.molisCraft;
      if (!craft || document.visibilityState !== "visible") return;
      const place: TransferPlace | null = isAnchor(request.to) ? await placeOf(request.to, frames, origin)
        : isElement(request.to) ? { element: request.to } : isBox(request.to) && request.arrive ? { box: request.to, arrive: request.arrive } : null;
      if (!place) return;
      if (request.still) from = null;
      else if (isAnchor(request.from)) {
        // A pull, or a hint: it comes from the place named, looking as the frame or the page described it.
        let start = await placeOf(request.from, frames, origin);
        // Both ends fell back to the same part of the bar: there is no way between them to show.
        if (start?.element && start.element === place.element) start = null;
        const { rect: _landing, clickPoint: _pressed, ...look } = request.look ?? { layout: "chip" as const, title: "" };
        from = start ? { ...look, rect: boxOf(start) } as Box : null;
      } else from = (request.from as Element | Box | undefined) ?? await pressedSource();
      const press = pressed(), point = isElement(from) && press?.element === from ? press.point : undefined;
      // The kernel takes a place that is only a box (a point in a frame) and an `arrive` of the shell's own, beyond the public type.
      craft.transfer(from as Element, (place.element ?? placeAt(place.box!)) as Element, {
        ...(point ? { point } : {}),
        ...(request.snapshot && !isAnchor(request.from) ? { snapshot: request.snapshot } : {}),
        ...(request.count ? { count: request.count } : {}),
        ...(request.coalesceKey ? { coalesceKey: request.coalesceKey } : {}),
        ...(request.tone ? { tone: request.tone } : {}),
        ...(place.arrive ? { arrive: place.arrive } : {}),
      } as Parameters<typeof craft.transfer>[2]);
    } finally {
      // A frame's picture is drawn into the flight at once, or not at all: the copy it sent is never kept.
      for (const picture of [(from as CheckedSource | null)?.thumbnail, (request.from as CheckedSource | undefined)?.thumbnail, request.look?.thumbnail, (request.snapshot as { thumbnail?: unknown } | undefined)?.thumbnail])
        if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close();
    }
  };
  const start = (request: Request, origin?: TransferFrame) => void show(request, origin).catch(() => undefined);

  globalThis.molisSpatialTransfer = {
    frame(frame) {
      frames.add(frame);
      return () => {
        frames.delete(frame);
        if (touched?.frame === frame) touched = null;
      };
    },
    touched: touch,
    // A framed page's own request: every field is checked, and nothing of a refused one is kept.
    received(message, origin) {
      if (!origin.visible() || occludedByDialog(origin.frame) || !allowed(origin)) return release(message.type === "transfer-send" ? message.snapshot : message);
      if (message.type === "transfer-send") {
        const from = checkSource(message.snapshot, origin.frame), to = checkAnchor(message.to);
        if (!from || !to) return release(from ?? message.snapshot);
        start({ from, to, count: countOf(message.count), coalesceKey: keyOf(message.coalesceKey, origin.pluginId), ...(message.tone === "ask" ? { tone: "ask" as const } : {}) }, origin);
      } else {
        const from = checkAnchor(message.from), to = boxInFrame(message.to, origin.frame);
        const look = checkSource({ ...(message.look && typeof message.look === "object" ? message.look : {}), rect: message.to, thumbnail: message.thumbnail }, origin.frame);
        if (!from || !to || !look) return release(look ?? message);
        start({ from, to, look, count: countOf(message.count), arrive: () => origin.arrived(message.id) }, origin);
      }
    },
  };
  document.addEventListener("molis-work:transfer-animate", (event) => {
    const request = (event as CustomEvent<UiTransferRequest<Element>>).detail;
    if (!request || !(isAnchor(request.to) || isElement(request.to))) return;
    start(isAnchor(request.from) ? { ...request, look: { layout: "chip", title: "", ...request.snapshot } as CheckedSource } : request);
  });
  subscribeShellEvents({
    frame(frame) {
      if (frame.kind !== "transfer_hint" || frame.partition_id !== document.body.dataset.projectId) return;
      const { from, to, tone } = frame.hint;
      // Work going on by itself is never thrown across the screen (D-5): with neither plugin in front, the tab it reached answers.
      if (from.kind !== "plugin" || to.kind !== "plugin" || !hasPlace(to.plugin_id)) return;
      const seen = hasPlace(from.plugin_id) && (inFront(from.plugin_id) || inFront(to.plugin_id));
      // The hint says only where: it flies under the name of the plugin it left.
      start({ from, to, look: { layout: "chip", title: nameOf(from.plugin_id) } as CheckedSource, ...(tone ? { tone } : {}), ...(seen ? {} : { still: true }), coalesceKey: from.plugin_id + ">" + to.plugin_id });
    },
  });
}

/**
 * Ask for a transfer from anywhere in the page (`molis-work:transfer-animate`): call it where the platform confirmed the move.
 * With no `from`, it flies from what the person pressed to start it.
 */
export function requestTransfer(request: UiTransferRequest<Element>): void {
  document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: request }));
}

/** Where an object a change put somewhere now is: its plugin in this space, or the space switcher when it went to another space. */
export function placeOfObject(open: { readonly surface?: string; readonly project_id?: string } | null | undefined, here: string | null): UiTransferAnchor | null {
  if (!open) return null;
  if (open.project_id && here && open.project_id !== here) return { kind: "project-switcher" };
  return open.surface ? { kind: "plugin", plugin_id: open.surface } : null;
}
