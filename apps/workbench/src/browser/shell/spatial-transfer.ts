import { PLATFORM_RECEIVE_STATION, UI_VIEW_HUES } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  UI_TRANSFER_ANCHOR_KINDS,
  UI_TRANSFER_LAYOUTS,
  UI_TRANSFER_LIMITS,
  type UiTransferAnchor,
  type UiTransferBox,
  type UiTransferLayout,
  type UiTransferPoint,
  type UiTransferRequest,
  type UiTransferTone,
  type UiTransferVisualSnapshot,
} from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { pressLook, rememberPresses } from "@molis-ai/molis-work-design-system/browser";
import type { TransferFrame } from "../plugin-frame/transfer.js";
import { subscribeShellEvents } from "../shell-event-stream.js";

const PRESS_MS = 10_000;
const FRAME_BURST = 4;
const LONGEST_KEY = 120;

/** A frame's source, checked, as a box of the shell's viewport: plain text, a known icon and hue, a small picture. */
export interface CheckedSource {
  readonly rect: UiTransferBox;
  readonly clickPoint?: UiTransferPoint;
  readonly radius?: number;
  readonly layout: UiTransferLayout;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: string;
  readonly hue?: string;
  readonly thumbnail?: ImageBitmap;
}

/** Where a transfer lands: an element of the page (it catches it), or a box inside a frame (the frame catches it, `arrive`). */
export interface TransferPlace {
  readonly element?: Element;
  readonly box?: UiTransferBox;
  readonly arrive?: () => void;
}

type Box = UiTransferVisualSnapshot<CanvasImageSource>;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const words = (value: unknown, chars: number) =>
  typeof value === "string"
    ? Array.from(
        value
          .slice(0, chars * 8)
          .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
        .slice(0, chars)
        .join("")
    : "";

const shortField = (given: Record<string, unknown>, key: string) => {
  const field = given[key];
  return typeof field === "string" && field && field.length <= 200 ? field : undefined;
};

/** A place named by a frame: one of the twelve kinds, with short string fields only. */
export function checkAnchor(value: unknown): UiTransferAnchor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  if (!(UI_TRANSFER_ANCHOR_KINDS as readonly unknown[]).includes(given.kind)) return null;
  switch (given.kind as UiTransferAnchor["kind"]) {
    case "shelf":
    case "assistant-composer":
    case "attention-stack":
    case "background-tasks":
    case "work-item":
    case "project-switcher":
    case "plugin-launcher":
      return { kind: given.kind as "shelf" };
    case "side-panel": {
      const tab = shortField(given, "tab"),
        plugin_key = shortField(given, "plugin_key");
      return { kind: "side-panel", ...(tab ? { tab } : {}), ...(plugin_key ? { plugin_key } : {}) };
    }
    case "plugin": {
      const plugin_id = shortField(given, "plugin_id");
      if (!plugin_id) return null;
      const surface = shortField(given, "surface"),
        anchor_id = shortField(given, "anchor_id");
      return { kind: "plugin", plugin_id, ...(surface ? { surface } : {}), ...(anchor_id ? { anchor_id } : {}) };
    }
    case "tab-strip": {
      const tab_id = shortField(given, "tab_id"),
        surface = shortField(given, "surface");
      return { kind: "tab-strip", ...(tab_id ? { tab_id } : {}), ...(surface ? { surface } : {}) };
    }
    case "settings-entry": {
      const section = shortField(given, "section");
      return { kind: "settings-entry", ...(section ? { section } : {}) };
    }
    case "anchor": {
      const id = shortField(given, "id");
      return id ? { kind: "anchor", id } : null;
    }
  }
}

function viewOf(frame: HTMLIFrameElement) {
  const box = frame.getBoundingClientRect(),
    scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
  const left = box.left + frame.clientLeft * scale,
    top = box.top + frame.clientTop * scale;
  const right = Math.min(left + frame.clientWidth * scale, innerWidth),
    bottom = Math.min(top + frame.clientHeight * scale, innerHeight);
  return { left, top, scale, shown: { x: Math.max(left, 0), y: Math.max(top, 0), right, bottom } };
}

/** A box in the frame's viewport moved into the shell's and cut to what of the frame is on screen; null when nothing is left. */
export function boxInFrame(value: unknown, frame: HTMLIFrameElement): UiTransferBox | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every(finite) || (width as number) < 0 || (height as number) < 0) return null;
  const { left, top, scale, shown } = viewOf(frame);
  const x0 = Math.max(left + (x as number) * scale, shown.x),
    y0 = Math.max(top + (y as number) * scale, shown.y);
  const x1 = Math.min(left + ((x as number) + (width as number)) * scale, shown.right),
    y1 = Math.min(top + ((y as number) + (height as number)) * scale, shown.bottom);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** A frame's description of its source, checked (C-05, C-10). */
export function checkSource(value: unknown, frame: HTMLIFrameElement): CheckedSource | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  const rect = boxInFrame(given.rect, frame);
  const picture =
    typeof ImageBitmap === "function" && given.thumbnail instanceof ImageBitmap ? given.thumbnail : undefined;
  const side = UI_TRANSFER_LIMITS.thumbnailPx;
  const thumbnail =
    picture && picture.width <= side && picture.height <= side ? picture : (picture?.close(), undefined);
  if (!rect) {
    thumbnail?.close();
    return null;
  }
  const { left, top, scale } = viewOf(frame);
  const point = given.clickPoint as Record<string, unknown> | undefined;
  const clickPoint =
    point && finite(point.x) && finite(point.y)
      ? {
          x: clamp(left + point.x * scale, rect.x, rect.x + rect.width),
          y: clamp(top + point.y * scale, rect.y, rect.y + rect.height),
        }
      : undefined;
  const { min, max } = UI_TRANSFER_LIMITS.radius;
  const layout = (UI_TRANSFER_LAYOUTS as readonly unknown[]).includes(given.layout)
    ? (given.layout as UiTransferLayout)
    : "card";
  const subtitle = words(given.subtitle, UI_TRANSFER_LIMITS.subtitleChars);
  const icon = typeof given.icon === "string" && /^[a-z0-9-]{1,40}$/.test(given.icon) ? given.icon : undefined;
  const hue = (UI_VIEW_HUES as readonly unknown[]).includes(given.hue) ? (given.hue as string) : undefined;
  return {
    rect,
    layout,
    title: words(given.title, UI_TRANSFER_LIMITS.titleChars),
    ...(clickPoint ? { clickPoint } : {}),
    ...(finite(given.radius) ? { radius: clamp(given.radius, min, max) } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(icon ? { icon } : {}),
    ...(hue ? { hue } : {}),
    ...(thumbnail ? { thumbnail } : {}),
  };
}

export const countOf = (value: unknown) => (finite(value) ? clamp(Math.floor(value), 1, 999) : undefined);
export const keyOf = (value: unknown, pluginId: string) =>
  typeof value === "string" && value && value.length <= LONGEST_KEY ? `${pluginId}:${value}` : undefined;
export const release = (value: unknown) => {
  const picture = (value as { thumbnail?: unknown } | null)?.thumbnail;
  if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close();
};

/** On screen now: drawn, not hidden or folded away into the bar's 「更多」, and at least partly in the window. */
export function shown(element: Element | null | undefined): element is HTMLElement {
  if (!element?.isConnected || element.closest("[hidden], [data-tucked], [inert]")) return false;
  const box = element.getBoundingClientRect();
  return (
    box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight
  );
}

const firstShown = (...candidates: Array<() => Element | null | undefined>) => {
  for (const candidate of candidates) {
    const element = candidate();
    if (shown(element)) return element;
  }
  return null;
};
const oneEl = (selector: string) => () => document.querySelector(selector);
const eachShown = (selector: string) => [...document.querySelectorAll(selector)].find(shown);
const quoted = (value: string) => `"${CSS.escape(value)}"`;
const composerEl = () =>
  firstShown(
    oneEl("[data-assistant-context-strip]"),
    oneEl("[data-assistant-composer] .mw-composer__box"),
    oneEl("[data-assistant-composer]"),
  );
const launcherEl = () => firstShown(oneEl('[data-bar-menu="plugins"]'), () => eachShown("[data-tab-add]"));
const switcherEl = () => firstShown(oneEl('[data-bar-menu="projects"]'));
const sideKeyOf = (plugin: string) =>
  document.querySelector<HTMLElement>(`[data-side-tools] [data-side-plugin^=${quoted(plugin + "/")}]`)?.dataset
    .sideTool;
const surfaceSelector = (plugin: string) =>
  `[data-work-surface][data-plugin-owner=${quoted(plugin)}], [data-work-surface=${quoted(plugin)}]`;
const surfaceOf = (plugin: string) =>
  [...document.querySelectorAll<HTMLElement>(surfaceSelector(plugin))].reverse().find(shown);

function sideTarget(key: string | undefined, folded = true) {
  const block = key ? document.querySelector(`[data-side-panel] [data-side-block=${quoted(key)}]`) : null;
  return firstShown(
    () => block?.querySelector(".mw-side-block__title") ?? block,
    () => (key ? document.querySelector(`[data-side-tools] [data-side-tool=${quoted(key)}]`) : null),
    folded ? oneEl("[data-side-tools] [data-side-more]") : () => null,
  );
}

function tabTarget(match: (ear: HTMLElement) => boolean) {
  const ears = [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].filter(match);
  return firstShown(
    () => ears.reverse().find(shown),
    () => eachShown("[data-tab-all]"),
    () => eachShown("[data-tab-add]"),
  );
}

export const inFront = (plugin: string) => Boolean(surfaceOf(plugin));
export const hasPlace = (plugin: string) =>
  inFront(plugin) ||
  [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].some(
    (ear) => (ear.dataset.plugin === plugin || ear.dataset.tabOwner === plugin) && shown(ear),
  );

export const nameOf = (plugin: string) => {
  const fromSurface =
    surfaceOf(plugin)?.dataset.workSurfaceLabel ??
    document.querySelector<HTMLElement>(surfaceSelector(plugin))?.dataset.workSurfaceLabel;
  if (fromSurface) return fromSurface;
  const tabs = [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].filter(
    (ear) => ear.dataset.plugin === plugin || ear.dataset.tabOwner === plugin,
  );
  const ear = tabs.find((one) => one.dataset.tabKind === "plugin") ?? tabs[0];
  return (
    ear?.querySelector<HTMLElement>(".tab-item-name")?.textContent?.trim() || ear?.getAttribute("title")?.trim() || ""
  );
};

export async function placeOf(
  anchor: UiTransferAnchor,
  frames: ReadonlySet<TransferFrame>,
  origin?: TransferFrame,
): Promise<TransferPlace | null> {
  const at = (element: Element | null | undefined): TransferPlace | null => (element ? { element } : null);
  const inFrame = async (frame: TransferFrame, id: string): Promise<TransferPlace | null> => {
    const box = boxInFrame(await frame.anchor(id), frame.frame);
    return box ? { box, arrive: () => frame.landed(id) } : null;
  };
  switch (anchor.kind) {
    case "shelf":
      return at(sideTarget(sideKeyOf(PLATFORM_RECEIVE_STATION)));
    case "side-panel": {
      const key = anchor.tab ?? (anchor.plugin_key ? sideKeyOf(anchor.plugin_key) : undefined);
      return at(
        key
          ? sideTarget(key)
          : firstShown(
              () => eachShown("[data-side-panel] .mw-side-block__title"),
              oneEl("[data-side-tools] [data-side-more]"),
            ),
      );
    }
    case "work-item":
      return at(firstShown(() => sideTarget("item-contents", false), switcherEl));
    case "assistant-composer":
      return at(composerEl());
    case "attention-stack":
      return at(firstShown(oneEl('[data-assistant-block="attention"]'), oneEl("[data-work-state]"), composerEl));
    case "background-tasks":
      return at(firstShown(oneEl("[data-work-state]"), composerEl));
    case "project-switcher":
      return at(switcherEl());
    case "plugin-launcher":
      return at(launcherEl());
    case "settings-entry":
      return at(firstShown(oneEl("[data-bar-you]"), switcherEl));
    case "tab-strip":
      return at(
        tabTarget((ear) =>
          anchor.tab_id
            ? ear.dataset.tabId === anchor.tab_id
            : !anchor.surface || ear.dataset.plugin === anchor.surface || ear.dataset.tabOwner === anchor.surface,
        ),
      );
    case "anchor":
      return origin ? inFrame(origin, anchor.id) : null;
    case "plugin": {
      if (anchor.anchor_id) {
        for (const frame of [...frames].filter(
          (one) => one.frame.isConnected && one.pluginId === anchor.plugin_id && one.visible(),
        )) {
          const precise = await inFrame(frame, anchor.anchor_id);
          if (precise) return precise;
        }
      }
      const page = surfaceOf(anchor.plugin_id),
        paneTab = page?.dataset.paneTab;
      const ear = paneTab ? document.querySelector(`.tab-item[data-tab-id=${quoted(paneTab)}]`) : null;
      if (page) {
        const title = page.closest("[data-side-block]")?.querySelector(".mw-side-block__title");
        if (shown(ear) || shown(title)) return at(shown(ear) ? ear : title);
        const box = page.getBoundingClientRect();
        return {
          box: { x: box.left + box.width / 2 - 60, y: box.top + 12, width: 120, height: 32 },
          arrive: () => undefined,
        };
      }
      return at(
        firstShown(
          () =>
            [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")]
              .reverse()
              .find((one) => one.dataset.plugin === anchor.plugin_id && shown(one)),
          () => sideTarget(sideKeyOf(anchor.plugin_id)),
          launcherEl,
        ),
      );
    }
  }
}

const isAnchor = (value: unknown): value is UiTransferAnchor =>
  !!value &&
  typeof value === "object" &&
  (UI_TRANSFER_ANCHOR_KINDS as readonly unknown[]).includes((value as { kind?: unknown }).kind);
const isElement = (value: unknown): value is Element =>
  typeof (value as Element | null)?.getBoundingClientRect === "function" &&
  typeof (value as Element).closest === "function";
const isBox = (value: unknown): value is UiTransferBox =>
  !!value &&
  typeof value === "object" &&
  !isElement(value) &&
  !isAnchor(value) &&
  ["x", "y", "width", "height"].every((key) => Number.isFinite((value as Record<string, unknown>)[key]));
const occludedByDialog = (frame: Element) => {
  for (const dialog of document.querySelectorAll("dialog[open]")) if (!dialog.contains(frame)) return true;
  return false;
};
const placeAt = (box: UiTransferBox) => ({ getBoundingClientRect: () => DOMRect.fromRect(box) });
const boxOf = (place: TransferPlace): UiTransferBox =>
  place.box ??
  (() => {
    const { left, top, width, height } = place.element!.getBoundingClientRect();
    return { x: left, y: top, width, height };
  })();

interface SpatialRequest {
  from?: Element | UiTransferVisualSnapshot<unknown> | UiTransferAnchor | CheckedSource;
  to: UiTransferAnchor | Element | UiTransferBox;
  look?: CheckedSource;
  snapshot?: UiTransferRequest<Element>["snapshot"];
  count?: number;
  coalesceKey?: string;
  tone?: UiTransferTone;
  arrive?: () => void;
  still?: boolean;
}

async function runSpatialTransfer(
  request: SpatialRequest,
  frames: Set<TransferFrame>,
  pressed: ReturnType<typeof rememberPresses>,
  pressedSource: () => Promise<Element | Box | null>,
  origin?: TransferFrame,
) {
  let from: Element | Box | null = null;
  try {
    const craft = globalThis.molisCraft;
    if (!craft || document.visibilityState !== "visible") return;
    const place: TransferPlace | null = isAnchor(request.to)
      ? await placeOf(request.to, frames, origin)
      : isElement(request.to)
        ? { element: request.to }
        : isBox(request.to) && request.arrive
          ? { box: request.to, arrive: request.arrive }
          : null;
    if (!place) return;
    if (request.still) from = null;
    else if (isAnchor(request.from)) {
      let start = await placeOf(request.from, frames, origin);
      if (start?.element && start.element === place.element) start = null;
      const { rect: _landing, clickPoint: _pressed, ...look } = request.look ?? { layout: "chip" as const, title: "" };
      from = start ? ({ ...look, rect: boxOf(start) } as Box) : null;
    } else from = (request.from as Element | Box | undefined) ?? (await pressedSource());
    const press = pressed(),
      point = isElement(from) && press?.element === from ? press.point : undefined;
    craft.transfer(
      from as Element,
      (place.element ?? placeAt(place.box!)) as Element,
      {
        ...(point ? { point } : {}),
        ...(request.snapshot && !isAnchor(request.from) ? { snapshot: request.snapshot } : {}),
        ...(request.count ? { count: request.count } : {}),
        ...(request.coalesceKey ? { coalesceKey: request.coalesceKey } : {}),
        ...(request.tone ? { tone: request.tone } : {}),
        ...(place.arrive ? { arrive: place.arrive } : {}),
      } as Parameters<typeof craft.transfer>[2],
    );
  } finally {
    for (const picture of [
      (from as CheckedSource | null)?.thumbnail,
      (request.from as CheckedSource | undefined)?.thumbnail,
      request.look?.thumbnail,
      (request.snapshot as { thumbnail?: unknown } | undefined)?.thumbnail,
    ])
      if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close();
  }
}

/** The one owner of spatial transfer in the Workbench page (`spatial-transfer` in dom-events.ts; specs/spatial-transfer §5). */
export function installSpatialTransfer(): void {
  if (globalThis.molisSpatialTransfer) return;
  const stage = document.createElement("div");
  stage.className = "mw-transfer-stage";
  stage.setAttribute("aria-hidden", "true");
  stage.setAttribute("popover", "manual");
  document.body.append(stage);

  const frames = new Set<TransferFrame>();
  const pressed = rememberPresses((type, handler) =>
    document.addEventListener(type, handler, { capture: true, passive: true }),
  );
  let touched: { at: number; frame: TransferFrame } | null = null;
  const pruneFrames = () => {
    for (const entry of [...frames]) {
      if (!entry.frame.isConnected) {
        frames.delete(entry);
        if (touched?.frame === entry) touched = null;
      }
    }
    if (touched && !touched.frame.frame.isConnected) touched = null;
  };
  const budgets = new WeakMap<TransferFrame, { tokens: number; at: number }>();
  const allowed = (frame: TransferFrame) => {
    const now = performance.now(),
      held = budgets.get(frame) ?? { tokens: FRAME_BURST, at: now };
    held.tokens = Math.min(FRAME_BURST, held.tokens + ((now - held.at) / 1000) * FRAME_BURST);
    held.at = now;
    budgets.set(frame, held);
    if (held.tokens < 1) return false;
    held.tokens -= 1;
    return true;
  };
  const pressedSource = async (): Promise<Element | Box | null> => {
    pruneFrames();
    const now = performance.now(),
      press = pressed();
    const page = press && now - press.at < PRESS_MS ? press : null;
    const frame = touched && now - touched.at < PRESS_MS && (!page || touched.at > page.at) ? touched.frame : null;
    const framed = frame ? (checkSource(await frame.source(), frame.frame) as Box | null) : null;
    if (framed || !page) return framed;
    return shown(page.element) ? page.element : pressLook(page);
  };
  const start = (request: SpatialRequest, origin?: TransferFrame) => {
    pruneFrames();
    void runSpatialTransfer(request, frames, pressed, pressedSource, origin).catch(() => undefined);
  };

  globalThis.molisSpatialTransfer = {
    frame(frame) {
      pruneFrames();
      if (!frame.frame.isConnected) return () => {};
      frames.add(frame);
      return () => {
        frames.delete(frame);
        if (touched?.frame === frame) touched = null;
      };
    },
    touched: (frame) => {
      pruneFrames();
      if (frame.frame.isConnected) touched = { at: performance.now(), frame };
    },
    received(message, origin) {
      pruneFrames();
      if (!origin.frame.isConnected || !origin.visible() || occludedByDialog(origin.frame) || !allowed(origin))
        return release(message.type === "transfer-send" ? message.snapshot : message);
      if (message.type === "transfer-send") {
        const from = checkSource(message.snapshot, origin.frame),
          to = checkAnchor(message.to);
        if (!from || !to) return release(from ?? message.snapshot);
        start(
          {
            from,
            to,
            count: countOf(message.count),
            coalesceKey: keyOf(message.coalesceKey, origin.pluginId),
            ...(message.tone === "ask" ? { tone: "ask" as const } : {}),
          },
          origin,
        );
      } else {
        const from = checkAnchor(message.from),
          to = boxInFrame(message.to, origin.frame);
        const look = checkSource(
          {
            ...(message.look && typeof message.look === "object" ? message.look : {}),
            rect: message.to,
            thumbnail: message.thumbnail,
          },
          origin.frame,
        );
        if (!from || !to || !look) return release(look ?? message);
        start({ from, to, look, count: countOf(message.count), arrive: () => origin.arrived(message.id) }, origin);
      }
    },
  };
  document.addEventListener("molis-work:transfer-animate", (event) => {
    const request = (event as CustomEvent<UiTransferRequest<Element>>).detail;
    if (!request || !(isAnchor(request.to) || isElement(request.to))) return;
    start(
      isAnchor(request.from)
        ? { ...request, look: { layout: "chip", title: "", ...request.snapshot } as CheckedSource }
        : request,
    );
  });
  subscribeShellEvents({
    frame(frame) {
      if (frame.kind !== "transfer_hint" || frame.partition_id !== document.body.dataset.projectId) return;
      const { from, to, tone } = frame.hint;
      if (from.kind !== "plugin" || to.kind !== "plugin" || !hasPlace(to.plugin_id)) return;
      const seen = hasPlace(from.plugin_id) && (inFront(from.plugin_id) || inFront(to.plugin_id));
      start({
        from,
        to,
        look: { layout: "chip", title: nameOf(from.plugin_id) } as CheckedSource,
        ...(tone ? { tone } : {}),
        ...(seen ? {} : { still: true }),
        coalesceKey: from.plugin_id + ">" + to.plugin_id,
      });
    },
  });
}

export function requestTransfer(request: UiTransferRequest<Element>): void {
  document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: request }));
}

export function placeOfObject(
  open: { readonly surface?: string; readonly project_id?: string } | null | undefined,
  here: string | null,
): UiTransferAnchor | null {
  if (!open) return null;
  if (open.project_id && here && open.project_id !== here) return { kind: "project-switcher" };
  return open.surface ? { kind: "plugin", plugin_id: open.surface } : null;
}
