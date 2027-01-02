import type { UiTransferBox } from "@molis-ai/molis-work-contracts/platform/ui-transfer";

/** S-30. A tool in its own side document only hears the same-origin page around it. */
export const paneMessages = {
  fromParent: (event: MessageEvent) =>
    window.parent !== window &&
    event.source === window.parent &&
    event.origin === location.origin &&
    typeof event.data?.type === "string",
};

/**
 * On the page, the side panel's plugin frame (`#side-panel iframe[data-side-frame]`) a message came from, when it came from
 * this origin and from the window of one of those frames, else null (S-30). One check: `sideForward.from`, and the
 * context bus for what a side view has in hand (browser/contextual/bus.ts).
 */
export const sideFrameFrom = (event: MessageEvent) =>
  (event.origin === location.origin &&
    typeof event.data?.type === "string" &&
    [...document.querySelectorAll<HTMLIFrameElement>("#side-panel iframe[data-side-frame]")].find(
      (node) => node.contentWindow === event.source,
    )) ||
  null;

/** A side view or home block can stay mounted while its contents are hidden or set aside for editing. */
export const panelFrameActive = (frame: HTMLIFrameElement | null): frame is HTMLIFrameElement =>
  Boolean(
    frame &&
      frame.isConnected &&
      (typeof frame.getClientRects !== "function" || frame.getClientRects().length > 0) &&
      (typeof frame.checkVisibility !== "function" || frame.checkVisibility({ visibilityProperty: true })) &&
      !(frame as { inert?: boolean }).inert &&
      !frame.closest("[inert]"),
  );

/** The frame of a plugin's own block on the person's home a message came from, by the same two checks: it is served as a side view is, and asks the page for the same few things. */
export const homeFrameFrom = (event: MessageEvent) =>
  (event.origin === location.origin &&
    typeof event.data?.type === "string" &&
    [...document.querySelectorAll<HTMLIFrameElement>("[data-home-cell] iframe.home-view")].find((node) => node.contentWindow === event.source && typeof node.checkVisibility === "function" && panelFrameActive(node))) ||
  null;

/**
 * The page events a plugin's side view may hand to the page (S-30): a side view is its own document, so the shared dialogs
 * and cards that live on the page (placement) would not hear what it dispatches. Its document sends each of these names
 * up as `{ type: "molis:side-forward", name, detail }`. On the page, `from(event)` is `sideFrameFrom`;
 * `event(name, detail)` makes the event to dispatch on the page's window, or null for a
 * name not listed here. One list, read by both ends: `names` to listen, `event` to dispatch.
 */
export const sideForward = /* @__PURE__ */ (() => {
  const make: Record<string, (detail: unknown) => CustomEvent> = {
    "molis:surface-interaction": (at) => new CustomEvent("molis:surface-interaction", { detail: Number.isFinite(at) ? at : null }),
    "molis:placement-convert": (detail) => new CustomEvent("molis:placement-convert", { detail }),
    // `plugin_id` is what a frame's own port vouches for; a side view's word for it is dropped, so its request keeps the dialog.
    "molis:placement-request": (detail) => new CustomEvent("molis:placement-request", { detail: { ...(detail as object), plugin_id: undefined } }),
    "molis:placement-result": (detail) => new CustomEvent("molis:placement-result", { detail }),
    "molis:assistant-message": (detail) => new CustomEvent("molis:assistant-message", { detail }),
  };
  return {
    names: Object.keys(make),
    from: sideFrameFrom,
    event: (name: unknown, detail: unknown) =>
      typeof name === "string" && Object.hasOwn(make, name) ? make[name](detail) : null,
  };
})();

/** Where an element stands in the workbench's own window, also when it is drawn in a frame of it. */
export function anchorRect(anchor: HTMLElement): { left: number; right: number; bottom: number } {
  let { left, right, bottom } = anchor.getBoundingClientRect(),
    owner = anchor.ownerDocument.defaultView;
  while (owner && owner !== window) {
    const frame = owner.frameElement;
    if (!frame) break;
    const box = frame.getBoundingClientRect();
    left += box.left;
    right += box.left;
    bottom += box.top;
    owner = frame.ownerDocument.defaultView;
  }
  return { left, right, bottom };
}

/** Desktop panel and tool strip size independently. A protected view keeps 280px plus insets. */
export const SIDE_GAP = 10;
const WORKBENCH_MIN = 209, ARRIVAL_MIN = 288, READING_WIDTH = 320;
export const sideMin = (workbench: boolean, needsArea = false) =>
  needsArea ? READING_WIDTH : workbench ? WORKBENCH_MIN : ARRIVAL_MIN;
export const sideMax = (windowWidth: number) => Math.max(ARRIVAL_MIN, Math.floor(windowWidth * 0.5));
/** `roomy`: AI came to work in the view in front, and it takes half the window. A width the person gave the column stays theirs. */
export const sideWidth = (windowWidth: number, dragged: number | null, workbench: boolean, needsArea = false, roomy = false) => {
  const preferred = dragged ?? (roomy ? sideMax(windowWidth) : !workbench && windowWidth < 1120 ? ARRIVAL_MIN : READING_WIDTH);
  return Math.min(sideMax(windowWidth), Math.max(sideMin(workbench, needsArea), preferred));
};

/**
 * The views the page offers on its right side, as the server drew them: a tool in the bottom bar and a block in the column, one
 * pair per view. A plugin added or taken out in place brings the next page; its pairs join or leave here, and no block that is
 * already on the page is replaced, so nothing open loses its document.
 */
export function createSideViews(tools: HTMLElement, panel: HTMLElement) {
  const toolsIn = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[data-side-tool]")];
  const blockIn = (root: ParentNode, key: string) =>
    [...root.querySelectorAll<HTMLElement>("[data-side-block]")].find((node) => node.dataset.sideBlock === key);
  const all = () => toolsIn(tools);
  const tool = (key: string) => all().find((node) => node.dataset.sideTool === key);
  return {
    all,
    tool,
    block: (key: string) => blockIn(panel, key),
    adopt(next: Document) {
      const offered = toolsIn(next);
      for (const live of all()) {
        if (!live.dataset.sidePlugin || offered.some((node) => node.dataset.sideTool === live.dataset.sideTool))
          continue;
        blockIn(panel, live.dataset.sideTool!)?.remove();
        live.remove();
      }
      offered.forEach((node, index) => {
        const key = node.dataset.sideTool!;
        if (tool(key)) return;
        const after = offered
          .slice(index + 1)
          .map((other) => tool(other.dataset.sideTool!))
          .find(Boolean);
        tools.insertBefore(document.importNode(node, true), after ?? tools.querySelector("[data-side-more]"));
        const block = blockIn(next, key);
        if (block) {
          blockIn(panel, key)?.remove();
          panel.append(document.importNode(block, true));
        }
      });
    },
  };
}

/**
 * Plugin notifications that wait on the person open the market on them when the dock bell asks.
 * Carries no request machinery of its own (`tests/settings-requests-through-helper.test.ts`).
 */
export const bindPluginNotifications = (host: { projectId: string }) => {
  const { projectId } = host;
  if (!projectId) return;
  document.addEventListener("molis-work:plugin-events-open", () => {
    // The market opens through its one entry in the plugins' panel, as ⌘K does; the list then scrolls to the notifications.
    // Already in the market, that entry would take the person back out of it, so only the list is brought into view.
    if (document.body.dataset.desktopSurface !== "market")
      document.querySelector<HTMLElement>('[data-global-menu] [data-plugin-id="market"]')?.click();
    document.dispatchEvent(new CustomEvent("molis-work:plugin-events-reveal"));
  });
};

/** The menus that close once something in them is chosen. */
export const bindNavigation = () => {
  const dismiss = (event: MouseEvent) => {
    const path =
      typeof event.composedPath === "function"
        ? event.composedPath().filter((node) => (node as HTMLElement).nodeType === 1)
        : [];
    const along = (selector: string) =>
      path.some((node) => (node as HTMLElement).matches(selector)) ||
      Boolean(
        (event.target as HTMLElement)?.nodeType === 1 && (event.target as HTMLElement).closest<HTMLElement>(selector),
      );
    for (const menu of document.querySelectorAll<HTMLDetailsElement>("[data-closes-on-choice][open]")) {
      const inside = path.includes(menu) || menu.contains(event.target as HTMLElement);
      if (inside && along("a, button") && !along("summary")) menu.open = false;
    }
  };
  document.addEventListener("click", dismiss);
};

export function reportedRecord(surface: Element): string | undefined {
  try {
    const context = JSON.parse(surface.getAttribute("data-assistant-context") || "{}");
    return !context.named_by && typeof context.object?.id === "string" ? context.object.id : undefined;
  } catch {
    return undefined;
  }
}

/** The isolated page reports its selected object; Host surfaces still expose their selected directory row. */
export function openedPluginRecord(surface: HTMLElement, selector: string, key: string): string | undefined {
  if (surface.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]")) return reportedRecord(surface);
  try {
    return Array.from(surface.querySelectorAll<HTMLElement>(selector)).find((node) =>
      node.matches('.is-selected, [aria-selected="true"], [aria-current="page"], [aria-current="true"]'),
    )?.dataset[key];
  } catch {
    return undefined;
  }
}

/** The ring shows only while the page loads: a page paints no ground of its own, so nothing may stay behind it. */
export function setSurfaceState(root: HTMLElement, state: "loading" | "ready" | "idle" | "failed"): void {
  const loading = state === "loading";
  root.dataset.uiClientState = state;
  root.inert = loading;
  if (loading) root.setAttribute("aria-busy", "true");
  else root.removeAttribute("aria-busy");

  const existing = root.querySelector<HTMLElement>(":scope > [data-ui-client-ring]");
  if (loading === Boolean(existing)) return;
  existing?.remove();
  if (!loading) return;
  const ring = root.ownerDocument.createElement("span");
  ring.dataset.mwState = "running";
  ring.dataset.uiClientRing = "";
  ring.setAttribute("aria-hidden", "true");
  ring.style.cssText =
    "position:absolute;inset:0;margin:auto;width:24px;height:24px;--ring-size:24px;pointer-events:none";
  ring.className = "mw-spinner";
  // Composite just the moving 24px ring. Chromium otherwise allocates a backing store for the whole sheet.
  ring.style.willChange = "transform";
  root.prepend(ring);
}

/**
 * A surface that is still loading after its wait says so, and nothing about the load ends (decision 70: no tiny limit
 * marks a healthy but slow view failed). The note is the only reachable node: the loading guard moves from the inert root
 * (and an inert loading ancestor, such as a side view's root) onto everything else, including nodes inserted while the note
 * shows, such as the plugin frame. Only a loading guard moves: an inert node that is not loading (`aria-busy`) belongs to someone
 * else (an account switch, a draft flush, another frame's modal) and is never touched, so the note stays unreachable under it.
 * The returned function puts back only what it moved and removes the note; the caller then settles as usual.
 */
export function slowSurface(root: HTMLElement, text: (key: string) => string, reload?: () => void): () => void {
  if (!root.isConnected || root.querySelector<HTMLElement>(":scope > [data-ui-client-slow-notice]")) return () => {};
  const released: HTMLElement[] = [],
    guarded = new Set<Element>();
  const doc = root.ownerDocument;
  const notice = doc.createElement("div");
  const chain: HTMLElement[] = [];
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    chain.push(node);
    if (node.inert && node.getAttribute("aria-busy") === "true") released.push(node);
  }
  const path = new Set<Node>(chain);
  const covered = chain.slice(0, Math.max(1, chain.indexOf(released.at(-1) ?? root) + 1));
  const guard = (node: Node) => {
    if (
      node.nodeType !== 1 ||
      node === notice ||
      path.has(node) ||
      guarded.has(node as Element) ||
      (node as HTMLElement).inert
    )
      return;
    (node as HTMLElement).inert = true;
    guarded.add(node as Element);
  };
  for (const node of covered) for (const child of Array.from(node.children)) guard(child);
  for (const node of released) node.inert = false;
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(guard);
  });
  for (const node of covered) observer.observe(node, { childList: true });
  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    notice.remove();
    for (const node of released) if (node.isConnected && node.getAttribute("aria-busy") === "true") node.inert = true;
    for (const node of guarded) (node as HTMLElement).inert = false;
  };
  notice.dataset.uiClientSlowNotice = "true";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  notice.style.cssText =
    "position:absolute;right:12px;top:12px;z-index:30;display:flex;align-items:center;gap:8px;max-width:calc(100% - 24px);" +
    "padding:6px 6px 6px 12px;background:var(--popover,var(--paper));color:var(--ink);border:1px solid var(--control-border);" +
    "border-radius:var(--r-card,12px);box-shadow:var(--lift-2)";
  const words = doc.createElement("span");
  words.className = "mw-note";
  words.textContent = text("workbench.slow-surface.still-loading");
  notice.append(words);
  const button = (label: string, act: () => void) => {
    const control = doc.createElement("button");
    control.type = "button";
    control.className = "mw-btn mw-btn--ghost";
    control.textContent = label;
    control.addEventListener(
      "click",
      () => {
        dismiss();
        act();
      },
      { once: true },
    );
    notice.append(control);
    return control;
  };
  if (reload) button(text("workbench.slow-surface.reload"), reload).dataset.uiClientSlowReload = "true";
  button(text("common.control.close"), () => {}).dataset.uiClientSlowClose = "true";
  root.prepend(notice);
  return dismiss;
}

const RELOAD_OFFER = ":scope > div:has(> [data-ui-client-retry])";
/** The surface is drawn again: an offer to do so, made before, is over. */
export const clearReload = (root: HTMLElement): void => root.querySelector(RELOAD_OFFER)?.remove();

/** 「重新加载」 in the corner of a surface that could not be drawn, or, with `why` beside it, of one the person draws again when they are ready. */
export function offerReload(root: HTMLElement, reload: () => unknown, why?: string): void {
  const notice = root.ownerDocument.createElement("div"), retry = root.ownerDocument.createElement("button");
  notice.style.cssText = "position:absolute;right:12px;top:12px;z-index:30";
  retry.type = "button";
  retry.className = "mw-btn mw-btn--ghost";
  retry.textContent = globalThis.t.text("workbench.deferred-plugin-client.reload");
  retry.dataset.uiClientRetry = "true";
  retry.onclick = () => {
    notice.remove();
    void reload();
  };
  if (why) {
    const words = root.ownerDocument.createElement("span");
    words.className = "mw-note";
    words.textContent = why;
    notice.setAttribute("role", "alert");
    notice.style.cssText +=
      ";display:flex;align-items:center;gap:8px;max-width:calc(100% - 24px);padding:6px 6px 6px 12px;background:var(--popover,var(--paper));" +
      "color:var(--ink);border:1px solid var(--control-border);border-radius:var(--r-card,12px);box-shadow:var(--lift-2)";
    notice.append(words);
  }
  notice.append(retry);
  clearReload(root);
  root.prepend(notice);
}

function visibleElement(node: HTMLElement | null): node is HTMLElement {
  return !!node && !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
}

function inspectSideContext(entries: HTMLElement[], doc: ParentNode, paneId: string, tabId?: string) {
  for (const entry of entries) {
    const surface = [...doc.querySelectorAll<HTMLElement>("[data-work-surface]")].find(
      (node) => node.dataset.workSurface === entry.dataset.sideContextSurface && visibleElement(node),
    );
    if (!surface) continue;
    const holder = surface.matches("[data-assistant-context]")
      ? surface
      : surface.querySelector<HTMLElement>("[data-assistant-context]");
    let value;
    try {
      value = JSON.parse(holder?.getAttribute("data-assistant-context") || "null");
    } catch {
      continue;
    }
    if (
      value?.plugin_id !== entry.dataset.sideContextOwner ||
      typeof value.object?.id !== "string" ||
      typeof value.object.kind !== "string"
    )
      continue;
    return {
      surface,
      context: {
        plugin_id: value.plugin_id,
        pane_id: paneId,
        tab_id: surface.dataset.paneTab || tabId,
        view_id: entry.dataset.sideContextSurface,
        object_ref: {
          kind: value.object.kind,
          id: value.object.id,
          title: value.object.title,
          version: value.object.version,
        },
        revision: value.object.version ?? null,
        unsaved: value.unsaved === true,
      },
    };
  }
  return null;
}

interface SideContextState {
  entries: HTMLElement[];
  epoch: number;
  signature: string;
  context: NonNullable<ReturnType<typeof inspectSideContext>>["context"] | null;
  owner: HTMLElement | null;
  queued: boolean;
  target: { tab: string; value: { page_id?: string } } | null;
  sendPending: boolean;
  pending: Map<string, { entry: HTMLElement; source: Window }>;
  frameOf(entry: HTMLElement): HTMLIFrameElement | null;
  currentOwner(): boolean;
  schedule(): void;
  publish(): void;
}

function bindSideContextEvents(state: SideContextState) {
  const tool = (entry: HTMLElement) => state.frameOf(entry)?.contentWindow;
  const watchTarget =
    document.querySelector<HTMLElement>("[data-tab-panes]") ||
    document.querySelector<HTMLElement>("[data-tab-workspace]") ||
    document.querySelector<HTMLElement>("[data-work-surface]");
  if (watchTarget) {
    new MutationObserver(() => state.schedule()).observe(watchTarget, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-assistant-context", "hidden", "class", "data-expanded"],
    });
  }
  document.addEventListener("molis-work:place-changed", () => state.schedule());
  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as CustomEvent;
    if (detail?.target) state.target = { tab: detail.tab, value: detail.target };
    state.publish();
  });
  document.addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLIFrameElement) state.schedule();
    },
    true,
  );
  document.addEventListener("molis:side-context-result", (event) => {
    const data = (event as CustomEvent).detail,
      request = state.pending.get(data?.request_id);
    if (
      !request ||
      event.target !== state.owner ||
      !state.currentOwner() ||
      data.type !== "molis:side-context-result" ||
      data.object_id !== state.context!.object_ref.id
    )
      return;
    state.pending.delete(data.request_id);
    if (tool(request.entry) === request.source) request.source.postMessage(data, location.origin);
  });
  addEventListener("message", (event) => {
    if (event.origin !== location.origin || !event.source) return;
    const entry = state.entries.find((candidate) => tool(candidate) === event.source);
    if (!entry) return;
    if (event.data?.type === "molis:side-ready") state.publish();
    if (event.data?.type !== "molis:side-context-command" || entry.hidden || !state.context) return;
    if (event.data.context_epoch !== state.epoch) {
      (event.source as Window).postMessage(
        {
          type: "molis:side-context-result",
          request_id: event.data.command?.request_id,
          object_id: state.context.object_ref.id,
          stale: true,
        },
        location.origin,
      );
      return;
    }
    const message = {
      type: "molis:side-context-command",
      context_epoch: state.epoch,
      context: state.context,
      command: event.data.command,
    };
    const id = message.command?.request_id;
    if (!state.currentOwner() || typeof id !== "string" || !id || state.pending.has(id)) return;
    state.pending.set(id, { entry, source: event.source as Window });
    // Whether the person is in the tool is its own document's to say: once the keyboard was handed over here, `activeElement` goes on
    // naming the pane it went to, also after the person pressed in the tool again.
    if (event.data.focus === true && state.frameOf(entry)?.contentDocument?.hasFocus()) {
      const page = state.owner!.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]");
      if (document.activeElement !== page) page?.focus();
      page?.contentWindow?.focus();
    }
    state.owner!.dispatchEvent(new CustomEvent("molis:side-context-command", { bubbles: true, detail: message }));
  });
}

/** Presentation binding only. The owner still authorizes every object read and write (S-30). */
export const bindSideContext = ({ panel, tools }: { panel: HTMLElement; tools: HTMLElement }) => {
  const found = () => [...tools.querySelectorAll<HTMLElement>("[data-side-context-owner]")];
  const frameOf = (entry: HTMLElement) =>
    panel.querySelector<HTMLIFrameElement>(
      '[data-side-body="' + CSS.escape(entry.dataset.sideTool!) + '"] iframe[data-side-frame]',
    );
  const send = () => {
    state.sendPending = false;
    for (const entry of state.entries) {
      const frame = frameOf(entry);
      frame?.contentWindow?.postMessage(
        {
          type: "molis:side-context",
          context_epoch: state.epoch,
          context: state.context?.plugin_id === entry.dataset.sideContextOwner ? state.context : null,
        },
        location.origin,
      );
      const activeTarget = state.target;
      if (activeTarget && activeTarget.tab === entry.dataset.sideTool)
        frame?.contentWindow?.postMessage({ type: "molis:side-shown", target: activeTarget.value }, location.origin);
    }
  };
  const update = () => {
    state.queued = false;
    const pane = document.querySelector<HTMLElement>("[data-tab-pane].is-focused"),
      paneId = pane?.dataset.tabPane || "";
    let inspected = null;
    if (pane && visibleElement(pane)) {
      const strip =
        pane.querySelector<HTMLElement>("[data-tab-strip]:not([hidden])") ||
        document.querySelector<HTMLElement>("[data-titlebar-tabs]");
      inspected = inspectSideContext(
        state.entries,
        pane,
        paneId,
        strip?.querySelector<HTMLElement>('[data-tab-id][aria-current="page"]')?.dataset.tabId || "",
      );
    }
    const next = inspected?.context ?? null,
      surface = inspected?.surface ?? null,
      key = JSON.stringify(next);
    if (state.owner === surface && key === state.signature) {
      if (state.sendPending) send();
      return;
    }
    if (
      state.owner !== surface ||
      state.context?.tab_id !== next?.tab_id ||
      state.context?.pane_id !== next?.pane_id ||
      state.context?.object_ref.id !== next?.object_ref.id
    ) {
      state.pending.clear();
    }
    state.signature = key;
    state.context = next;
    state.owner = surface;
    state.epoch++;
    if (next?.object_ref.id !== state.target?.value?.page_id) state.target = null;
    for (const entry of state.entries)
      entry.toggleAttribute("hidden", entry.dataset.sideContextOwner !== state.context?.plugin_id);
    send();
  };
  const state: SideContextState = {
    entries: found(),
    epoch: 0,
    signature: "",
    context: null,
    owner: null,
    queued: false,
    target: null,
    sendPending: false,
    pending: new Map(),
    frameOf,
    currentOwner: () =>
      visibleElement(state.owner) &&
      state.owner.closest<HTMLElement>("[data-tab-pane].is-focused")?.dataset.tabPane === state.context!.pane_id &&
      (!state.owner.dataset.paneTab || state.owner.dataset.paneTab === state.context!.tab_id),
    schedule: () => {
      if (!state.queued) {
        state.queued = true;
        (document.hidden ? setTimeout : requestAnimationFrame)(update);
      }
    },
    publish: () => {
      state.sendPending = true;
      state.schedule();
    },
  };
  bindSideContextEvents(state);
  state.schedule();
  return {
    sync: update,
    refresh() {
      state.entries = found();
      state.signature = "";
      state.schedule();
    },
  };
};

export const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export const bitmapOf = (value: unknown): ImageBitmap | undefined => {
  const picture = (value as { thumbnail?: unknown } | null)?.thumbnail;
  return typeof ImageBitmap === "function" && picture instanceof ImageBitmap ? picture : undefined;
};

export const release = (value: unknown): void => {
  bitmapOf(value)?.close();
};

export function viewOf(frame: HTMLIFrameElement) {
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
