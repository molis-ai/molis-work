import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { UiPageView } from "@molis-ai/molis-work-contracts/platform/ui";
import { childPlaces, frameLayout, overFrame } from "./over-frame.js";
import type { FrameBox, FrameDown, FrameHost, FrameScope, FrameUp } from "./types.js";

type EmbedMessage = Extract<FrameUp, { type: "embed-open" | "embed-layout" | "embed-close" }>;
type Target = Extract<EmbedMessage, { type: "embed-open" }>["target"];
type Mount = NonNullable<FrameHost["mountObject"]>;
type Entry = { holder: HTMLDivElement; place: string; box: FrameBox | null; object?: ReturnType<Mount> };

// Only the trusted bridge for this exact root can navigate its slot. Nothing is looked up by surface or window.
const embeddedViews = new WeakMap<HTMLElement, {
  open(target: Target, view?: string): void;
  unavailable(itemId?: string): void;
}>();

export const embeddedView = (root: HTMLElement) => embeddedViews.get(root);

function embedTarget({ surface, itemId, title = "" }: Target) {
  if (typeof surface !== "string" || !WORK_SURFACE.test(surface)
    || typeof itemId !== "string" || !itemId || itemId.length > 1000 || typeof title !== "string" || title.length > 1000) return;
  const target = document.querySelector<HTMLElement>('[data-work-surface="' + CSS.escape(surface) + '"]:not([data-surface-host])');
  // Workflows names a fixed version. Only the shell can build its current-project fragment URL.
  if (surface === "artifacts" && target?.hasAttribute("data-artifact-stage-shell")) {
    if (isUuid(itemId)) return { plugin: "system.artifacts", surface, itemId, title, fragment: true };
    return;
  }
  const plugin = target?.dataset.installedPlugin || target?.dataset.pluginOwner || target?.dataset.pluginClient;
  if (plugin) return { plugin, surface, itemId, title, fragment: false };
}

/** Only a clipping box shares the owner's surface. The workbench mounts the target from its own declaration. */
export function pageEmbeds(port: MessagePort, scope: FrameScope, root: HTMLElement, owner: HTMLIFrameElement,
  pageId: string, route: (path: string) => string, placeKey: () => string, mountObject: FrameHost["mountObject"]) {
  const entries = new Map<number, Entry>();
  const slot = embeddedView(root);
  if (slot) scope.listen(root, "molis-work:item-unreadable", event => {
    if (event.target === root) slot.unavailable((event as CustomEvent<{ itemId: string }>).detail.itemId);
  });
  const show = ({ holder, object }: Entry, shown: boolean) => {
    if (holder.hidden === !shown) return;
    holder.hidden = !shown;
    object?.setVisible(shown);
  };
  const layout = frameLayout(scope, entries, {
    anchors: () => [owner],
    measure() {
      const bounds = owner.getBoundingClientRect();
      for (const entry of entries.values()) {
        const { box, holder, object } = entry;
        if (object) show(entry, !owner.hidden && !!box && overFrame(root, bounds, holder, object.root, box));
      }
    },
  });
  const close = (id: number) => {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    entry.object?.dispose();
    entry.holder.remove();
    layout();
  };
  const failed = (id: number, error = uiText.text("workbench.browser-ui.content-unavailable")) => {
    close(id);
    if (scope.alive) port.postMessage({ type: "embedded", id, error } satisfies FrameDown);
  };
  scope.own(() => { for (const id of entries.keys()) close(id); });
  scope.whenVisible(() => () => {
    for (const entry of entries.values()) { entry.box = null; show(entry, false); }
  });
  scope.listen(document, "molis-work:plugins-changed", () => {
    for (const [id, entry] of entries) if (entry.object && !entry.object.root.isConnected) failed(id);
  });
  const check = (page: string) => molisWorkRequest(route("/api/host/plugin-page-check"), {
    body: {}, scope, headers: { "x-molis-plugin-page": page },
  });
  const freePlace = () => {
    const prefix = `embed:${placeKey()}/`;
    const occupied = new Set(Array.from(entries.values(), entry => entry.place));
    let index = 0;
    while (occupied.has(prefix + index)) index++;
    return prefix + index;
  };
  const open = async (id: number, target: Target, previous?: Entry, view?: string) => {
    const next = target && embedTarget(target);
    if (!next || !mountObject) { if (!previous) failed(id); return; }
    // Reserve before the first await. A navigation reuses the place and clip but supersedes the old opening.
    const entry: Entry = previous ? { ...previous } : { holder: document.createElement("div"), place: freePlace(), box: null };
    const current = () => entries.get(id) === entry;
    entries.set(id, entry);
    try {
      const caller = previous ? previous.object?.root.dataset.pluginPage : pageId;
      if (!caller) { failed(id); return; }
      await check(caller);
      scope.assertCurrent();
      if (!current()) return;
      const { holder } = entry;
      entry.object?.dispose();
      holder.dataset.pluginEmbedded = next.surface;
      holder.style.cssText = "position:absolute;overflow:hidden;z-index:1;opacity:0";
      holder.hidden = true;
      holder.inert = true;
      if (!previous) root.append(holder);
      const { plugin, surface, itemId, title } = next;
      const object = entry.object = mountObject(holder, { plugin, surface, itemId, view, placeKey: entry.place, reason: previous ? "open" : "initial" });
      object.root.style.cssText = "position:absolute;overflow:hidden;padding:0;background:var(--surface)";
      embeddedViews.set(object.root, {
        open(target, view) { if (current() && scope.visible) void open(id, target, entry, view); },
        unavailable(item) { if (current() && (item === undefined || item === itemId)) failed(id); },
      });
      layout();
      const ready = await object.ready;
      scope.assertCurrent();
      if (!current()) return;
      const grant = object.root.dataset.pluginPage;
      if (!ready || (!next.fragment && !grant)) { failed(id); return; }
      // Either page can be revoked during load. A shell fragment is authorised by its own version request.
      await Promise.all([check(pageId), grant && check(grant)]);
      scope.assertCurrent();
      if (!current()) return;
      if (!object.root.isConnected || object.root.dataset.pluginPage !== grant) { failed(id); return; }
      const frame = object.root.querySelector<HTMLIFrameElement>(":scope > iframe[data-plugin-frame]");
      if (title && frame) frame.title = title;
      holder.style.removeProperty("opacity");
      holder.inert = false;
      port.postMessage({ type: "embedded", id } satisfies FrameDown);
    } catch (error) {
      if (current()) failed(id, error instanceof DOMException && error.name === "HierarchyRequestError"
        ? uiText.text("workbench.plugin-frame.embed-cycle") : undefined);
    }
  };
  const receive = (message: EmbedMessage) => {
    const { id } = message;
    if (!Number.isSafeInteger(id) || id < 1) return;
    if (message.type === "embed-close") { close(id); return; }
    if (message.type === "embed-layout") {
      const entry = entries.get(id); if (!entry) return;
      const box = message.box;
      entry.box = scope.visible && box && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0 ? box : null;
      if (!entry.box) show(entry, false);
      layout();
      return;
    }
    if (!entries.has(id)) void open(id, message.target);
  };
  return { receive, revoke() {
    slot?.unavailable();
    for (const id of entries.keys()) failed(id);
  } };
}

/** Slots report geometry only. The content remains inaccessible to the plugin and moves with the visible slot. */
export function childEmbeds(port: MessagePort, scope: FrameScope): UiPageView<HTMLElement>["embed"] {
  let sequence = 0;
  const entries = new Map<number, { element: HTMLElement; shown?: boolean; resolve(): void; reject(error: Error): void }>();
  const send = (message: FrameUp) => port.postMessage(message);
  const close = (id: number) => {
    const entry = entries.get(id); if (!entry) return;
    entry.reject(new Error("View closed")); entries.delete(id); places.untrack(id); send({ type: "embed-close", id });
  };
  const places = childPlaces(scope, (id, box) => send({ type: "embed-layout", id, box }), id => close(id));
  scope.own(() => { for (const id of entries.keys()) close(id); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "embedded") return;
    const entry = entries.get(event.data.id); if (!entry) return;
    places.resend(event.data.id);
    if (event.data.error) {
      // A later navigation can fail after the caller's ready promise has already resolved.
      if (entry.shown) entry.element.textContent = event.data.error;
      else entry.reject(new Error(event.data.error));
      close(event.data.id);
    } else {
      entry.shown = true;
      entry.resolve();
    }
  });
  return (element, target) => {
    scope.assertCurrent();
    for (const [prior, entry] of entries) if (entry.element === element || !entry.element.isConnected) close(prior);
    const id = ++sequence;
    const ready = new Promise<void>((resolve, reject) => entries.set(id, { element, resolve, reject }));
    send({ type: "embed-open", id, target });
    places.track(id, element);
    return { ready, dispose: () => close(id) };
  };
}
