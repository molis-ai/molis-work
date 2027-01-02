import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { UiPageView } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkPageGrant, isSafePositiveId, validBox } from "./port-rpc.js";
import type { Rect } from "./card-cover.js";
import { markLayer } from "./mark-layer.js";
import { SANDBOX_ENDED } from "./sandbox-ended.js";
import type { FrameBox, FrameDown, FrameHost, FrameScope, FrameUp } from "./types.js";

/* ─── Geometry, layout scheduler & child slot tracker ─── */

/** The column observes its descendants. Mark the movable page itself even when it starts in a main tab. */
export function sideHostFrame(frame: HTMLIFrameElement) {
  const outer = frame.ownerDocument.defaultView?.frameElement;
  return outer?.matches("iframe[data-side-frame]") ? outer : frame;
}

export function overFrame(root: HTMLElement, owner: DOMRectReadOnly, holder: HTMLElement, inner: HTMLElement, box: FrameBox, sized = true, clip?: Rect): boolean {
  const bounds = root.getBoundingClientRect();
  const x = owner.left - bounds.left - root.clientLeft + root.scrollLeft;
  const y = owner.top - bounds.top - root.clientTop + root.scrollTop;
  const left = Math.max(0, box.x, clip?.left ?? 0), top = Math.max(0, box.y, clip?.top ?? 0);
  const right = Math.min(owner.width, box.x + box.width, clip?.right ?? owner.width);
  const bottom = Math.min(owner.height, box.y + box.height, clip?.bottom ?? owner.height);
  Object.assign(holder.style, { left: x + left + "px", top: y + top + "px",
    width: Math.max(0, right - left) + "px", height: Math.max(0, bottom - top) + "px" });
  Object.assign(inner.style, { left: box.x - left + "px", top: box.y - top + "px", width: box.width + "px", ...sized ? { height: box.height + "px" } : {} });
  return right > left && bottom > top;
}

// Room sizes the reservation. A framed area also needs the part of that space visible between fixed headers and footers.
export function pageRoom(element: HTMLElement, clip?: Rect): number {
  const root = document.documentElement;
  const known = new Map<Element, boolean>();
  const keyword = (map: StylePropertyMapReadOnly, name: string) => String(map.get(name) ?? "auto");
  const stretched = (self: string, items: string) => self === "stretch" || ((self === "auto" || self === "normal") && (items === "normal" || items === "stretch"));
  const set = (node: Element | null): boolean => {
    if (!node || node === root) return true;
    const seen = known.get(node);
    if (seen !== undefined) return seen;
    known.set(node, false);
    const map = node.computedStyleMap(), style = getComputedStyle(node);
    const height = keyword(map, "height");
    let answer = false;
    if (height !== "auto" && !height.startsWith("fit-content") && !height.endsWith("-content")) answer = !height.includes("%") || set(node.parentElement);
    else if ((style.position === "absolute" || style.position === "fixed") && style.top !== "auto" && style.bottom !== "auto") answer = true;
    else if (node.parentElement) {
      const parent = getComputedStyle(node.parentElement);
      if (parent.display.endsWith("flex")) {
        answer = parent.flexDirection.startsWith("column")
          ? (Number(style.flexGrow) > 0 || keyword(map, "flex-basis") !== "auto") && set(node.parentElement)
          : stretched(style.alignSelf, parent.alignItems) && set(node.parentElement);
      } else if (parent.display.endsWith("grid")) answer = stretched(style.alignSelf, parent.alignItems) && set(node.parentElement);
    }
    known.set(node, answer);
    return answer;
  };
  let tallest = innerHeight;
  for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    if (clip) {
      const bounds = node.getBoundingClientRect();
      const left = bounds.left + node.clientLeft, top = bounds.top + node.clientTop;
      if (style.overflowX !== "visible") {
        clip.left = Math.max(clip.left, left);
        clip.right = Math.min(clip.right, left + node.clientWidth);
      }
      if (style.overflowY !== "visible") {
        clip.top = Math.max(clip.top, top);
        clip.bottom = Math.min(clip.bottom, top + node.clientHeight);
      }
    }
    if (typeof node.computedStyleMap !== "function" || set(node)) { tallest = Math.min(tallest, node.clientHeight); continue; }
    const cap = style.maxHeight.endsWith("px") ? Number.parseFloat(style.maxHeight) : NaN;
    if (!Number.isFinite(cap)) continue;
    tallest = Math.min(tallest, style.boxSizing === "border-box" ? cap - (node.offsetHeight - node.clientHeight)
      : cap + Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom));
  }
  return Math.max(0, Math.floor(tallest));
}

function affectsPosition(animation: Animation, path: Set<Element>) {
  const effect = animation.effect;
  if (animation.playState !== "running" || !(effect instanceof KeyframeEffect) || !effect.target) return false;
  const ancestor = path.has(effect.target);
  if (!ancestor && !(effect.target.parentElement && path.has(effect.target.parentElement))) return false;
  return effect.getKeyframes().some(key => Object.keys(key).some(property =>
    /^(margin|padding|width|height|minWidth|maxWidth|minHeight|maxHeight|flex|grid|gap|blockSize|inlineSize)/.test(property)
    || ancestor && /^(transform|translate|scale|rotate|offsetPath|offsetDistance|top|bottom|left|right|inset)/.test(property)));
}

type Layout = {
  anchors(): Element[];
  measure(moving: boolean, resized: Set<Element>): void;
  invalidatePage?(records?: MutationRecord[]): void;
};
const layouts = new WeakMap<FrameScope, ReturnType<typeof pageLayout>>();

export function frameLayout(scope: FrameScope, entries: { readonly size: number }, layout: Layout) {
  let update = layouts.get(scope);
  if (!update) { update = pageLayout(scope); layouts.set(scope, update); }
  return () => update(layout, entries.size > 0);
}

function pageLayout(scope: FrameScope) {
  let stop: (() => void) | undefined, scheduled = 0;
  const active = new Set<Layout>(), watched = new Set<Element>(), resized = new Set<Element>();
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) resized.add(entry.target);
    changed();
  });
  const queue = () => {
    if (!scheduled && active.size && scope.visible) scheduled = requestAnimationFrame(sample);
  };
  const changed = () => {
    for (const layout of active) layout.invalidatePage?.();
    queue();
  };
  const nearby = (node: Node) => watched.has(node as Element) || node.parentElement && watched.has(node.parentElement);
  const mutations = new MutationObserver(records => {
    const page = [...active].some(layout => layout.invalidatePage);
    if (page) for (const layout of active) layout.invalidatePage?.(records);
    // The shell marks a settled area without changing its geometry. Keep other mutations in the same batch.
    if (page || records.some(({ target, attributeName }) => attributeName !== "data-unready" && nearby(target))) queue();
  });
  const sample = () => {
    scheduled = 0;
    if (!scope.visible) return;
    const path = new Set<Element>();
    for (const layout of active) for (const anchor of layout.anchors()) {
      for (let node: Element | null = anchor; node && !path.has(node); node = node.parentElement) path.add(node);
    }
    for (const node of watched) if (!path.has(node)) { resize.unobserve(node); watched.delete(node); }
    for (const node of path) if (!watched.has(node)) { watched.add(node); resize.observe(node); }
    const moving = document.getAnimations().some(animation => affectsPosition(animation, path));
    for (const layout of active) layout.measure(moving, resized);
    resized.clear();
    mutations.takeRecords();
    if (moving && stop) queue();
  };
  const watch = (signal: AbortSignal) => {
    const options = { capture: true, signal };
    for (const name of ["scroll", "scrollend", "resize", "load", "error", "toggle", "molis:side-shown", "molis-work:place-changed"])
      window.addEventListener(name, changed, options);
    for (const name of ["transitionrun", "transitionstart", "transitionend", "transitioncancel", "animationstart", "animationend", "animationcancel"])
      window.addEventListener(name, event => { if (event.target instanceof Element && nearby(event.target)) changed(); }, options);
    for (const name of ["resize", "scroll"]) window.visualViewport?.addEventListener(name, changed, options);
    for (const name of ["loadingdone", "loadingerror"]) document.fonts.addEventListener(name, changed, options);
    mutations.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    queue();
    return () => {
      mutations.disconnect(); resize.disconnect(); watched.clear(); resized.clear();
      cancelAnimationFrame(scheduled); scheduled = 0;
    };
  };
  return (layout: Layout, enabled: boolean) => {
    if (enabled) active.add(layout); else active.delete(layout);
    if (!active.size) { stop?.(); stop = undefined; }
    else if (!stop) stop = scope.whenVisible(watch);
    else queue();
  };
}

export type PlaceBox = FrameBox & { pending?: "measure" | "motion"; clip?: Rect };

function mayMove(place: Element, { type, target, attributeName, previousSibling }: MutationRecord) {
  const before = (node: Node) => Boolean(node.compareDocumentPosition(place) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (type === "childList") return target.contains(place) && (!previousSibling || !previousSibling.contains(place) && before(previousSibling));
  if (type !== "attributes" || !["class", "style", "hidden", "open", "width", "height"].includes(attributeName!)) return false;
  return target.contains(place) || target.parentElement?.contains(place) && before(target);
}

export function childPlaces(scope: FrameScope, report: (id: number, box: PlaceBox | null) => void, gone: (id: number) => void, kind?: "framed" | "surface-slot") {
  const places = new Map<number, { element: HTMLElement; last?: PlaceBox | null }>();
  const visible = new WeakSet<Element>();
  const intersection = kind ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio > 0) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    schedule();
  }, { threshold: Number.EPSILON }) : null;
  const untrack = (id: number) => {
    const place = places.get(id);
    if (!place) return;
    intersection?.unobserve(place.element);
    visible.delete(place.element); places.delete(id);
    schedule();
  };
  const schedule = frameLayout(scope, places, {
    anchors: () => Array.from(places.values(), place => place.element),
    measure(moving, resized) {
      const covered = document.body.hidden || document.querySelector("dialog[open]");
      for (const [id, place] of places) {
        if (!place.element.isConnected) { untrack(id); gone(id); continue; }
        const inView = !intersection || visible.has(place.element);
        if (!inView && place.last?.inView === false && !resized.has(place.element)) continue;
        const box = place.element.getBoundingClientRect();
        const clip = kind === "surface-slot" ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : undefined;
        const value: PlaceBox | null = covered || !place.element.checkVisibility({ visibilityProperty: true }) || !box.width ? null
          : { x: box.x, y: box.y, width: box.width, height: box.height, room: pageRoom(place.element, clip), clip,
            ...inView ? {} : { inView: false }, ...intersection && moving ? { pending: "motion" } : {} };
        if (JSON.stringify(value) !== JSON.stringify(place.last)) { place.last = value; report(id, value); }
      }
    },
    invalidatePage(records) {
      if (intersection) for (const [id, place] of places) {
        if (!place.last || place.last.inView === false || place.last.pending) continue;
        if (records && place.element.isConnected && !records.some(record => mayMove(place.element, record))) continue;
        place.last = { ...place.last, pending: "measure" };
        report(id, place.last);
      }
    },
  });
  scope.own(() => intersection?.disconnect());
  scope.whenVisible(() => () => {
    for (const [id, place] of places) {
      if (scope.alive && place.last) report(id, null);
      place.last = undefined;
    }
  });
  return {
    track(id: number, element: HTMLElement) { places.set(id, { element }); intersection?.observe(element); schedule(); },
    untrack,
    resend(id: number) { const place = places.get(id); if (place) { place.last = undefined; schedule(); } },
  };
}

/* ─── Child modal backdrop & inert ancestor cover ─── */

export function childModal(port: MessagePort, scope: FrameScope): void {
  let open = false;
  let disconnectWatch: MutationObserver | null = null;
  const stopWatch = () => { disconnectWatch?.disconnect(); disconnectWatch = null; };
  const report = () => {
    const now = document.querySelector("dialog:modal") !== null;
    if (now !== open) {
      open = now;
      port.postMessage({ type: "modal", open } satisfies FrameUp);
      if (open && !disconnectWatch) {
        disconnectWatch = new MutationObserver(report);
        disconnectWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
      } else if (!open) stopWatch();
    }
  };
  const scheduleReport = () => queueMicrotask(() => queueMicrotask(report));
  const proto = HTMLDialogElement.prototype;
  const nativeShowModal = proto.showModal;
  const nativeClose = proto.close;
  proto.showModal = function showModalPatched() { nativeShowModal.call(this); scheduleReport(); };
  proto.close = function closePatched(returnValue?: string) {
    if (arguments.length > 0) nativeClose.call(this, returnValue);
    else nativeClose.call(this);
    scheduleReport();
  };
  const onClose = () => queueMicrotask(report);
  document.addEventListener("close", onClose, true);
  report();
  scope.own(() => {
    proto.showModal = nativeShowModal;
    proto.close = nativeClose;
    document.removeEventListener("close", onClose, true);
    stopWatch();
  });
}

export function pageModal(scope: FrameScope, frame: HTMLIFrameElement, visible: () => boolean) {
  let open = false;
  let aside: HTMLElement[] = [], parents: HTMLElement[] = [], cover: HTMLElement | null = null;
  let dimmed: Element | null = null, parentWatch: MutationObserver | null = null, box = "";
  const stopParentWatch = () => { parentWatch?.disconnect(); parentWatch = null; };
  const ancestors = (): HTMLElement[] | null => {
    const list: HTMLElement[] = [];
    let node: HTMLElement | null = frame;
    for (; node && node !== document.body; node = node.parentElement) list.push(node);
    return node === document.body ? list : null;
  };
  const sameParents = (nodes: HTMLElement[]) => nodes.length === parents.length && nodes.every((node, at) => node === parents[at]);
  const clearAside = () => {
    for (const element of aside) element.inert = false;
    aside = []; parents = []; dimmed?.removeAttribute("data-page-dialog"); dimmed = null;
  };
  const applyAside = (nodes: HTMLElement[]) => {
    dimmed = frame.closest("[data-work-surface]");
    dimmed?.setAttribute("data-page-dialog", "");
    parents = nodes;
    for (const node of nodes) {
      for (const sibling of node.parentElement?.children ?? []) {
        // The shell's own cards stay in reach: one may be asking for the press this page's dialog is waiting on (`pageOutput`).
        if (sibling !== node && sibling !== cover && sibling instanceof HTMLElement && !sibling.inert && !sibling.classList.contains("placement-toasts")) {
          sibling.inert = true; aside.push(sibling);
        }
      }
    }
  };
  const watchParents = (nodes: HTMLElement[]) => {
    stopParentWatch();
    if (!cover) return;
    const observer = new MutationObserver(() => { if (cover && refreshAside()) schedule(); });
    const observed = new Set<HTMLElement>();
    for (const node of nodes) {
      const parent = node.parentElement;
      if (parent && !observed.has(parent)) { observed.add(parent); observer.observe(parent, { childList: true }); }
    }
    parentWatch = observer;
  };
  const refreshAside = (): boolean => {
    if (!open || !cover) return false;
    if (!visible()) { release(); return false; }
    const nodes = ancestors();
    if (!nodes) { release(); return false; }
    if (sameParents(nodes)) return false;
    clearAside(); applyAside(nodes); watchParents(nodes);
    return true;
  };
  const position = () => {
    if (!cover) return;
    const { left, top, right, bottom } = frame.getBoundingClientRect();
    const x = Math.max(0, left), y = Math.max(0, top);
    const now = `"above above above" ${y}px "left . right" ${Math.max(0, bottom - y)}px "below below below" auto / ${x}px ${Math.max(0, right - x)}px auto`;
    if (now !== box) cover.style.gridTemplate = box = now;
  };
  const schedule = frameLayout(scope, { get size() { return cover ? 1 : 0; } }, {
    anchors: () => (cover ? [frame] : []),
    measure: () => { if (cover) { refreshAside(); position(); } },
  });
  const release = () => { stopParentWatch(); clearAside(); cover?.remove(); cover = null; box = ""; schedule(); };
  const lay = (nodes: HTMLElement[]) => {
    const shade = cover = Object.assign(document.createElement("div"), { className: "mw-modal-cover", popover: "manual" });
    for (const area of ["above", "left", "right", "below"]) {
      const strip = document.createElement("div"); strip.style.gridArea = area; shade.append(strip);
    }
    document.body.append(shade); shade.showPopover();
    watchParents(nodes); box = ""; position(); schedule();
  };
  scope.own(release);
  const sync = (shown: boolean) => {
    if (!open || !shown) return release();
    const nodes = ancestors();
    if (!nodes) return release();
    if (cover) {
      if (sameParents(nodes)) return;
      clearAside(); applyAside(nodes); watchParents(nodes); schedule();
      return;
    }
    applyAside(nodes); lay(nodes);
  };
  return { sync, report(value: unknown) { open = value === true; sync(visible()); } };
}

/* ─── Embedded object views ─── */

type EmbedMessage = Extract<FrameUp, { type: "embed-open" | "embed-layout" | "embed-close" | "embed-mark" | "embed-mark-end" }>;
type EmbedTarget = Extract<EmbedMessage, { type: "embed-open" }>["target"];
type EmbedMount = NonNullable<FrameHost["mountObject"]>;
type EmbedEntry = { holder: HTMLDivElement; place: string; box: FrameBox | null; object?: Pick<ReturnType<EmbedMount>, "root" | "ready" | "dispose" | "setVisible"> };

const embeddedViews = new WeakMap<HTMLElement, { open(target: EmbedTarget, view?: string): void; unavailable(itemId?: string): void }>();
export const embeddedView = (root: HTMLElement) => embeddedViews.get(root);

/** The sandbox's own pages and nothing else of the workbench: a draft's preview, on a copy of a space or not (`copy-`), or what QA looks at, each at its signed address. */
const SANDBOX_VIEW = /^\/studio-(?:sandbox\/[0-9a-f-]{36}\?i=(?:copy-)?[0-9a-f-]{36}&k=[0-9a-f]{64}|qa\/[0-9a-f-]{36}\/view\?v=[0-9a-f-]{36}&k=[0-9a-f]{64})$/u;

/** A draft's sandbox page in a frame of its own. It is served by the Host, which holds the draft's code in a frame with no origin (S-studio-sandbox-contained). `ended`: the page says that what it shows is gone. */
function sandboxView(holder: HTMLElement, address: string, title: string, ended: () => void): NonNullable<EmbedEntry["object"]> {
  const root = document.createElement("div"), frame = document.createElement("iframe");
  root.dataset.sandboxView = "";
  frame.title = title; frame.referrerPolicy = "no-referrer";
  frame.style.cssText = "display:block;width:100%;height:100%;border:0;background:var(--surface)";
  const ready = new Promise<boolean>(resolve => { frame.addEventListener("load", () => resolve(true), { once: true }); });
  frame.src = address;
  root.append(frame); holder.append(root);
  const life = new AbortController();
  addEventListener("message", ({ isTrusted, source, origin, data }: MessageEvent<{ type?: unknown } | null>) => {
    if (isTrusted && source === frame.contentWindow && origin === location.origin && data?.type === SANDBOX_ENDED) ended();
  }, { signal: life.signal });
  return { root, ready, setVisible() {}, dispose() { life.abort(); frame.removeAttribute("src"); root.remove(); } };
}

function resolveEmbedTarget({ surface, itemId, title = "" }: Extract<EmbedTarget, { surface: string }>) {
  if (typeof surface !== "string" || !WORK_SURFACE.test(surface)
    || itemId !== undefined && (typeof itemId !== "string" || !itemId || itemId.length > 1000) || typeof title !== "string" || title.length > 1000) return;
  const target = document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(surface) + '"]:not([data-surface-host])');
  if (surface === "artifacts" && target?.hasAttribute("data-artifact-stage-shell")) {
    return itemId !== undefined && isUuid(itemId) ? { plugin: "system.artifacts", surface, itemId, title, fragment: true } : undefined;
  }
  const plugin = target?.dataset.installedPlugin || target?.dataset.pluginOwner || target?.dataset.pluginClient;
  if (plugin) return { plugin, surface, itemId: itemId ?? null, title, fragment: false };
}

export function pageEmbeds(port: MessagePort, scope: FrameScope, root: HTMLElement, owner: HTMLIFrameElement,
  pageId: string, route: (path: string) => string, placeKey: () => string, mountObject: FrameHost["mountObject"], consume: (credential?: unknown) => boolean) {
  const entries = new Map<number, EmbedEntry>();
  let marking: { readonly id: number; readonly mark: number; readonly over: AbortController } | null = null;
  const slot = embeddedView(root);
  if (slot) scope.listen(root, "molis-work:item-unreadable", event => {
    if (event.target === root) slot.unavailable((event as CustomEvent<{ itemId: string }>).detail.itemId);
  });
  const show = ({ holder, object }: EmbedEntry, shown: boolean) => {
    if (holder.hidden === !shown) return;
    holder.hidden = !shown; object?.setVisible(shown);
  };
  const layout = frameLayout(scope, entries, {
    anchors: () => [owner],
    measure() {
      const bounds = owner.getBoundingClientRect();
      for (const entry of entries.values()) {
        if (entry.object) show(entry, !owner.hidden && !!entry.box && overFrame(root, bounds, entry.holder, entry.object.root, entry.box));
      }
    },
  });
  const close = (id: number) => {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id); if (marking?.id === id) marking.over.abort(); entry.object?.dispose(); entry.holder.remove(); layout();
  };
  /** The person's press in the owner page lets it ask for a look at a view it holds; what they then show on the view goes back to it. */
  const mark = async ({ id, mark, way, credential }: Extract<EmbedMessage, { type: "embed-mark" }>) => {
    const answer = (rest: Omit<Extract<FrameDown, { type: "embed-marked" }>, "type" | "mark">) => { if (scope.alive) port.postMessage({ type: "embed-marked", mark, ...rest } satisfies FrameDown); };
    const over = entries.get(id)?.object?.root, frame = over?.querySelector<HTMLIFrameElement>(":scope > iframe");
    if (!over || !frame || over.parentElement!.hidden || marking || way !== "part" && way !== "drawing" || !consume(credential)) { answer({ shown: null }); return; }
    const mine = marking = { id, mark, over: new AbortController() }, leave = scope.whenVisible(() => () => mine.over.abort());
    try { answer({ shown: await markLayer(over, frame, way, owner.title, mine.over.signal) }); }
    catch (error) { answer({ error: error instanceof Error ? error.message : "" }); }
    finally { leave(); marking = null; }
  };
  const failed = (id: number, error = uiText.text("workbench.browser-ui.content-unavailable")) => {
    close(id);
    if (scope.alive) port.postMessage({ type: "embedded", id, error } satisfies FrameDown);
  };
  scope.own(() => { for (const id of entries.keys()) close(id); });
  scope.whenVisible(() => () => { for (const entry of entries.values()) { entry.box = null; show(entry, false); } });
  scope.listen(document, "molis-work:plugins-changed", () => {
    for (const [id, entry] of entries) if (entry.object && !entry.object.root.isConnected) failed(id);
  });
  const freePlace = () => {
    const prefix = `embed:${placeKey()}/`;
    const occupied = new Set(Array.from(entries.values(), entry => entry.place));
    let index = 0;
    while (occupied.has(prefix + index)) index++;
    return prefix + index;
  };
  const openSandbox = async (id: number, { sandbox, title = "" }: Extract<EmbedTarget, { sandbox: string }>) => {
    if (typeof sandbox !== "string" || !SANDBOX_VIEW.test(sandbox) || typeof title !== "string" || title.length > 1000) { failed(id); return; }
    const entry: EmbedEntry = { holder: document.createElement("div"), place: freePlace(), box: null }, current = () => entries.get(id) === entry;
    entries.set(id, entry);
    try {
      await checkPageGrant(route, pageId, scope);
      scope.assertCurrent(); if (!current()) return;
      const { holder } = entry;
      holder.dataset.pluginEmbedded = "sandbox";
      holder.style.cssText = "position:absolute;overflow:hidden;z-index:1";
      holder.hidden = true;
      root.append(holder);
      const object = entry.object = sandboxView(holder, sandbox, title, () => { if (current()) failed(id); });
      object.root.style.cssText = "position:absolute;overflow:hidden;background:var(--surface)";
      layout();
      await object.ready;
      if (scope.alive && current()) port.postMessage({ type: "embedded", id } satisfies FrameDown);
    } catch { if (current()) failed(id); }
  };
  const open = async (id: number, target: EmbedTarget, previous?: EmbedEntry, view?: string) => {
    if (target && "sandbox" in target) { if (!previous) await openSandbox(id, target); return; }
    const next = target && resolveEmbedTarget(target);
    if (!next || !mountObject) { if (!previous) failed(id); return; }
    const entry: EmbedEntry = previous ? { ...previous } : { holder: document.createElement("div"), place: freePlace(), box: null };
    const current = () => entries.get(id) === entry;
    entries.set(id, entry);
    try {
      const caller = previous ? previous.object?.root.dataset.pluginPage : pageId;
      if (!caller) { failed(id); return; }
      await checkPageGrant(route, caller, scope);
      scope.assertCurrent(); if (!current()) return;
      const { holder } = entry;
      entry.object?.dispose();
      holder.dataset.pluginEmbedded = next.surface;
      holder.style.cssText = "position:absolute;overflow:hidden;z-index:1;opacity:0";
      holder.hidden = true; holder.inert = true;
      if (!previous) root.append(holder);
      const { plugin, surface, itemId, title } = next;
      const object = entry.object = mountObject(holder, { plugin, surface, itemId, view, placeKey: entry.place, reason: previous ? "open" : "initial" });
      object.root.style.cssText = "position:absolute;overflow:hidden;padding:0;background:var(--surface)";
      embeddedViews.set(object.root, {
        open(nextTarget, nextView) { if (current() && scope.visible) void open(id, nextTarget, entry, nextView); },
        unavailable(item) { if (current() && (item === undefined || item === itemId)) failed(id); },
      });
      layout();
      const ready = await object.ready;
      scope.assertCurrent(); if (!current()) return;
      const grant = object.root.dataset.pluginPage;
      if (!ready || (!next.fragment && !grant)) { failed(id); return; }
      await Promise.all([checkPageGrant(route, pageId, scope), grant && checkPageGrant(route, grant, scope)]);
      scope.assertCurrent(); if (!current()) return;
      if (!object.root.isConnected || object.root.dataset.pluginPage !== grant) { failed(id); return; }
      const frame = object.root.querySelector<HTMLIFrameElement>(":scope > iframe[data-plugin-frame]");
      if (title && frame) frame.title = title;
      holder.style.removeProperty("opacity"); holder.inert = false;
      port.postMessage({ type: "embedded", id } satisfies FrameDown);
    } catch (error) {
      if (current()) failed(id, error instanceof DOMException && error.name === "HierarchyRequestError" ? uiText.text("workbench.plugin-frame.embed-cycle") : undefined);
    }
  };
  const receive = (message: EmbedMessage) => {
    const { id } = message;
    if (!isSafePositiveId(id)) return;
    if (message.type === "embed-close") { close(id); return; }
    if (message.type === "embed-mark") { void mark(message); return; }
    if (message.type === "embed-mark-end") { if (marking?.id === id && marking.mark === message.mark) marking.over.abort(); return; }
    if (message.type === "embed-layout") {
      const entry = entries.get(id); if (!entry) return;
      entry.box = scope.visible && validBox(message.box) && message.box.height > 0 ? message.box : null;
      if (!entry.box) show(entry, false);
      layout();
      return;
    }
    if (!entries.has(id)) void open(id, message.target);
  };
  return { receive, revoke() { slot?.unavailable(); for (const id of entries.keys()) failed(id); } };
}

export function childEmbeds(port: MessagePort, scope: FrameScope, takeCredential: () => string | undefined): UiPageView<HTMLElement>["embed"] {
  let sequence = 0, marks = 0;
  const marking = new Map<number, (answer: Extract<FrameDown, { type: "embed-marked" }>) => void>();
  const entries = new Map<number, { element: HTMLElement; shown?: boolean; resolve(): void; reject(error: Error): void }>();
  const send = (message: FrameUp) => port.postMessage(message);
  const close = (id: number) => {
    const entry = entries.get(id); if (!entry) return;
    entry.reject(new Error("View closed")); entries.delete(id); places.untrack(id); send({ type: "embed-close", id });
  };
  const places = childPlaces(scope, (id, box) => send({ type: "embed-layout", id, box }), id => close(id));
  scope.own(() => { for (const id of entries.keys()) close(id); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type === "embed-marked") { marking.get(event.data.mark)?.(event.data); return; }
    if (event.data.type !== "embedded") return;
    const entry = entries.get(event.data.id); if (!entry) return;
    places.resend(event.data.id);
    if (event.data.error) {
      if (entry.shown) entry.element.textContent = event.data.error;
      else entry.reject(new Error(event.data.error));
      close(event.data.id);
    } else { entry.shown = true; entry.resolve(); }
  });
  return (element, target) => {
    scope.assertCurrent();
    for (const [prior, entry] of entries) if (entry.element === element || !entry.element.isConnected) close(prior);
    const id = ++sequence;
    const ready = new Promise<void>((resolve, reject) => entries.set(id, { element, resolve, reject }));
    send({ type: "embed-open", id, target });
    places.track(id, element);
    return { ready, dispose: () => close(id), mark: (way, signal) => new Promise((resolve, reject) => {
      const mark = ++marks, credential = takeCredential();
      marking.set(mark, ({ shown, error }) => { marking.delete(mark); if (error === undefined) resolve(shown ?? null); else reject(new Error(error)); });
      signal?.addEventListener("abort", () => send({ type: "embed-mark-end", id, mark }), { once: true });
      send({ type: "embed-mark", id, mark, way, ...(credential === undefined ? {} : { credential }) });
    }) };
  };
}
