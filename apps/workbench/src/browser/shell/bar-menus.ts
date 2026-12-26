import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, renderMenuItem, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UNAVAILABLE_STAGE } from "../../unavailable-plugin-stage.js";
import type { ImmersiveHost, PluginPanelHost } from "./ports.js";

/**
 * The panels the bottom bar's circles open (decision 101), drawn closed by the server (immersive-shell.ts `renderWorkbenchBar`): one
 * at a time, each rising from its own circle, or the one it names (`data-bar-from`: 「记一句」 is opened from inside the 项目 panel).
 */
export interface BarMenus {
  on(id: string, hooks: { opened?(): void; closed?(): void }): void;
  open(id: string): void;
  close(focus?: boolean): void;
  isOpen(id: string): boolean;
}

export function createBarMenus(bar: HTMLElement): BarMenus {
  const hooks = new Map<string, { opened?(): void; closed?(): void }>();
  const panel = (id: string) => bar.querySelector<HTMLElement>(`[data-bar-panel="${id}"]`);
  const circle = (id: string) =>
    bar.querySelector<HTMLElement>(`[data-bar-menu="${panel(id)?.dataset.barFrom ?? id}"]`);
  let shown = "";
  const place = () => {
    const node = panel(shown),
      from = circle(shown)?.getBoundingClientRect();
    if (!node || !from) return;
    const frame = bar.getBoundingClientRect();
    node.style.left =
      Math.round(Math.max(10, Math.min(from.left, innerWidth - node.offsetWidth - 10)) - frame.left) + "px";
    node.style.bottom = Math.round(frame.bottom - from.top + 9) + "px";
    node.style.maxHeight = Math.round(from.top - 9 - 12) + "px";
  };
  const close = (focus?: boolean) => {
    if (!shown) return;
    const was = shown,
      menu = panel(was)!;
    const giveBack = focus ?? menu.contains(document.activeElement);
    shown = "";
    menu.hidden = true;
    circle(was)?.setAttribute("aria-expanded", "false");
    hooks.get(was)?.closed?.();
    const from = giveBack ? circle(was) : null;
    from?.focus({ preventScroll: true });
    if (focus === undefined && from && document.activeElement === from && !from.hasAttribute("data-focus-holding")) {
      from.setAttribute("data-focus-holding", "");
      from.addEventListener("blur", () => from.removeAttribute("data-focus-holding"), { once: true });
    }
  };
  const open = (id: string) => {
    const node = panel(id);
    if (!node || shown === id) return;
    close(false);
    shown = id;
    node.hidden = false;
    circle(id)?.setAttribute("aria-expanded", "true");
    hooks.get(id)?.opened?.();
    place();
    const first =
      node.querySelector<HTMLElement>("textarea") ??
      node.querySelector<HTMLElement>("input, [aria-current], a[href], button");
    first?.focus({ preventScroll: true });
  };
  bar.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-bar-menu]")?.dataset.barMenu;
    if (!id) return;
    if (shown === id) close();
    else open(id);
  });
  document.addEventListener("click", (event) => {
    if (!shown) return;
    const path = event.composedPath();
    if (
      path.some(
        (node) =>
          node instanceof Element && (node.matches("[data-bar-menu]") || node.getAttribute("data-bar-keeps") === shown),
      )
    )
      return;
    const goes = path.some(
      (node) =>
        node instanceof Element &&
        node.matches("a[href], [data-work-surface-open], [data-directory-open], [data-global-search-open]"),
    );
    if (goes) close();
    else if (!path.includes(panel(shown)!)) close(false);
  });
  document.addEventListener("keydown", (event) => {
    if (!shown || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const node = panel(shown)!;
    if (document.activeElement instanceof HTMLTextAreaElement) return;
    if (
      !node.contains(document.activeElement) ||
      node.querySelector("[data-plugin-strip]")?.contains(document.activeElement)
    )
      return;
    const rows = [...node.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input")].filter((row) =>
      row.checkVisibility(),
    );
    const next = rows[rows.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault();
    next?.focus();
  });
  document.addEventListener("molis-work:place-changed", () => close());
  addEventListener("molis:surface-interaction", () => close(false));
  addEventListener("blur", () => close(false));
  addEventListener("resize", place);
  return {
    on: (id, hook) => void hooks.set(id, { ...hooks.get(id), ...hook }),
    open,
    close,
    isOpen: (id) => shown === id,
  };
}

/** Six stand in the bar, as drawn; what plugins add after them is in the menu beside them, with its name. */
const SHOWN = 6;
/** The tools at the right end of the bar, as many as there is room for (docs/design/whole-product). */
export function createBarTools() {
  const tools = document.querySelector<HTMLElement>("[data-side-tools]"),
    more = tools?.querySelector<HTMLElement>("[data-side-more]");
  if (!tools || !more) return;
  const phone = matchMedia("(max-width: 760px)");
  const menu = document.createElement("div");
  menu.className = "mw-menu side-tools-menu";
  menu.setAttribute("popover", "manual");
  menu.setAttribute("role", "menu");
  menu.ariaLabel = more.ariaLabel;
  document.body.append(menu);
  const closeMenu = (refocus?: boolean) => {
    if (!menu.matches(":popover-open")) return;
    menu.hidePopover();
    more.setAttribute("aria-expanded", "false");
    if (refocus) more.focus({ preventScroll: true });
  };
  ["pointerdown", "focusin"].forEach((type) =>
    document.addEventListener(type, (event) => {
      if (menu.matches(":popover-open") && !menu.contains(event.target as Node) && !more.contains(event.target as Node))
        closeMenu(false);
    }),
  );
  const offered = () => [...tools.querySelectorAll<HTMLElement>("[data-side-tool]:not([hidden])")];
  const fit = () => {
    const all = offered();
    for (const tool of all) tool.removeAttribute("data-tucked");
    const { paddingLeft, paddingRight } = getComputedStyle(tools),
      room = tools.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) + 1,
      each = (all[0]?.offsetWidth ?? 34) + 1;
    const n = phone.matches ? 0 : all.length <= SHOWN && all.length * each <= room ? all.length : Math.min(SHOWN, Math.max(0, Math.floor(room / each) - 1));
    all.forEach((tool, index) => tool.toggleAttribute("data-tucked", index >= n));
    const tucked = all.slice(n);
    more.toggleAttribute("hidden", !tucked.length);
    more.setAttribute("aria-pressed", String(tucked.some((tool) => tool.getAttribute("aria-pressed") === "true")));
    more.innerHTML = icon(phone.matches ? "panel" : "more");
  };
  more.addEventListener("click", () => {
    if (menu.matches(":popover-open")) {
      closeMenu(true);
      return;
    }
    menu.replaceChildren();
    for (const tool of offered().filter((one) => one.hasAttribute("data-tucked"))) {
      const glyph = tool.querySelector("use")?.getAttribute("href")?.replace("#icon-", "") as
        | PluginIconName
        | undefined;
      const open = tool.getAttribute("aria-pressed") === "true";
      menu.insertAdjacentHTML("beforeend", renderMenuItem({ label: tool.ariaLabel || "", iconName: glyph }));
      const item = menu.lastElementChild!;
      item.role = "menuitemcheckbox";
      item.ariaChecked = String(open);
      // The dot on the key that opened this menu is about one of these.
      if (tool.dataset.dot) (item as HTMLElement).dataset.dot = tool.dataset.dot;
      item.ariaDescription = tool.ariaDescription;
      item.addEventListener("click", () => {
        closeMenu(false);
        tool.click();
      });
    }
    menu.showPopover();
    more.setAttribute("aria-expanded", "true");
    const at = more.getBoundingClientRect();
    menu.style.left = Math.max(10, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
    menu.style.top = Math.max(10, at.top - menu.offsetHeight - 9) + "px";
    menu.querySelector<HTMLElement>("button")?.focus();
  });
  menu.addEventListener("toggle", (event) => more.setAttribute("aria-expanded", String(event.newState === "open")));
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  });
  fit();
  let fitting = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(fitting);
    fitting = requestAnimationFrame(fit);
  }).observe(tools);
  new MutationObserver((records) => {
    if (records.some(({ target }) => target === tools || (target as HTMLElement).dataset.sideTool)) fit();
  }).observe(tools, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "aria-pressed"] });
}

function markUnavailableTiles(tiles: HTMLElement[]) {
  const t = globalThis.t;
  for (const tile of tiles) {
    const item = tile.querySelector<HTMLElement>("[data-work-surface-open]");
    const stage = item && `[data-work-surface="${CSS.escape(item.dataset.workSurfaceOpen!)}"]`;
    if (!stage || item.querySelector(".nav-warn-dot") || !document.querySelector(stage + UNAVAILABLE_STAGE)) continue;
    const held = document.querySelector(stage + " [data-owner-unavailable]");
    const dot = document.createElement("span");
    dot.className = "nav-warn-dot";
    dot.setAttribute("role", "img");
    dot.ariaLabel = t.text(
      held ? "workbench.navigation-presentation.unavailable-for-now" : "workbench.navigation-presentation.didn-t-start",
    );
    item.append(dot);
  }
}

function pluginRemovalMessage(tile: HTMLElement) {
  const t = globalThis.t;
  const listed = (value?: string) => (value ? globalThis.listArg(value.split("|").filter(Boolean)) : null);
  const list = listed(tile.dataset.dependents),
    affected = listed(tile.dataset.affected);
  if (list && affected)
    return t.text("workbench.navigation-presentation.press-again-remove-also-removes-affects", { list, affected });
  if (list) return t.text("workbench.navigation-presentation.press-again-remove-also-removes-list", { list });
  if (affected) return t.text("workbench.navigation-presentation.press-again-remove-affects-list", { affected });
  return t.text("workbench.navigation-presentation.press-again-remove");
}

/** The 插件 circle's panel (decision 101; docs/design/whole-product `plug`). */
export const mountPluginPanel = (menus: BarMenus, host: PluginPanelHost) => {
  const panel = document.querySelector<HTMLElement>("[data-plugin-panel]"),
    find = panel?.querySelector<HTMLInputElement>("[data-plugin-find]");
  if (!panel || !find) return;
  const t = globalThis.t;
  const tiles = () => [...panel.querySelectorAll<HTMLElement>("[data-plugin-tile]")];
  const entry = (tile: HTMLElement) => tile.querySelector<HTMLElement>(".plugin-rail-item")!;
  const shown = () => tiles().filter((tile) => !tile.hidden);
  const filter = () => {
    const needle = find.value.trim().toLocaleLowerCase();
    panel.toggleAttribute("data-finding", Boolean(needle));
    for (const tile of tiles()) {
      tile.hidden = needle
        ? !(entry(tile).textContent || "").toLocaleLowerCase().includes(needle)
        : tile.classList.contains("is-available");
    }
    panel.querySelector<HTMLElement>("[data-plugin-panel-head]")!.hidden = Boolean(needle);
    panel.querySelector<HTMLElement>("[data-plugin-panel-none]")!.hidden = !needle || shown().length > 0;
    const left = tiles().filter((tile) => tile.classList.contains("is-available")).length;
    panel.querySelector<HTMLElement>("[data-plugin-panel-left]")!.textContent = left
      ? t.text("workbench.plugin-panel.left-n", { n: left })
      : "";
  };
  const take = (tile: HTMLElement | undefined, beside = false) => {
    if (!tile) return;
    const open = tile.querySelector<HTMLElement>("[data-work-surface-open]");
    if (!open) return tile.querySelector<HTMLButtonElement>("[data-plugin-toggle]")?.click();
    if (!beside) return open.click();
    menus.close();
    host.openBeside(open.dataset.workSurfaceOpen!);
  };
  let asking: {
    tile: HTMLElement;
    button: HTMLElement;
    label: string;
    title: string | null;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  const stopAsking = () => {
    if (!asking) return;
    const { tile, button, label, title } = asking;
    clearTimeout(asking.timer);
    tile.classList.remove("is-confirming");
    button.setAttribute("aria-label", label);
    if (title == null) button.removeAttribute("title");
    else button.setAttribute("title", title);
    asking = null;
  };
  const toggle = (button: HTMLButtonElement) => {
    const tile = button.closest<HTMLElement>("[data-plugin-tile]")!,
      id = button.dataset.pluginToggle!,
      sure = asking?.tile === tile;
    stopAsking();
    if (button.disabled) return;
    if (button.dataset.state === "available" || sure) return void host.membership?.change(id, sure ? "remove" : "add");
    const message = pluginRemovalMessage(tile);
    tile.querySelector<HTMLElement>(".plugin-rail-confirm")!.textContent = message;
    const title = button.getAttribute("title"),
      label = button.getAttribute("aria-label") || "";
    button.title = message;
    button.ariaLabel = t.text("workbench.navigation-presentation.confirm-removal-named", {
      name: tile.querySelector<HTMLElement>(".plugin-rail-ops")?.getAttribute("aria-label") || id,
    });
    tile.classList.add("is-confirming");
    asking = { tile, button, label, title, timer: setTimeout(stopAsking, 3200) };
  };
  panel.addEventListener("click", (event) => {
    const target = event.target as Element,
      toggled = target.closest<HTMLButtonElement>("[data-plugin-toggle]"),
      beside = target.closest<HTMLElement>("[data-rail-beside]");
    if (toggled) return toggle(toggled);
    stopAsking();
    if (beside) {
      menus.close();
      host.openBeside(beside.dataset.railBeside!);
    }
  });
  panel.addEventListener(
    "click",
    (event) => {
      const open = event.altKey
        ? (event.target as Element).closest<HTMLElement>("[data-plugin-tile] [data-work-surface-open]")
        : null;
      if (!open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      take(open.closest<HTMLElement>("[data-plugin-tile]")!, true);
    },
    true,
  );
  find.addEventListener("input", filter);
  panel.addEventListener("keydown", (event) => {
    if (composing(event)) return;
    if (event.key === "Escape" && asking) {
      event.preventDefault();
      stopAsking();
      return;
    }
    const tile = (event.target as Element).closest<HTMLElement>("[data-plugin-tile]");
    if (event.key === "Enter" && (event.target === find || (tile && event.altKey))) {
      event.preventDefault();
      take(tile ?? shown()[0], event.altKey);
      return;
    }
    const step = (
      { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 0, ArrowUp: 0, Home: 0, End: 0 } as Record<string, number>
    )[event.key];
    if (step === undefined || (event.target === find && event.key !== "ArrowDown") || (!tile && event.target !== find))
      return;
    const row = shown(),
      at = tile ? row.indexOf(tile) : -1;
    const across = panel.hasAttribute("data-finding")
      ? 1
      : row.filter((node) => node.offsetTop === row[0]?.offsetTop).length;
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? row.length - 1
          : at < 0
            ? 0
            : at + (step || (event.key === "ArrowDown" ? across : -across));
    if (!row.length) return;
    event.preventDefault();
    if (to < 0) find.focus();
    else if (row[to]) entry(row[to]).focus();
    else if (event.key === "ArrowDown") panel.querySelector<HTMLElement>("[data-global-menu] button")?.focus();
  });
  menus.on("plugins", {
    opened: () => {
      find.value = "";
      filter();
      markUnavailableTiles(tiles());
      host.startEntries()?.open();
    },
    closed: () => {
      stopAsking();
      host.startEntries()?.close();
    },
  });
  document.addEventListener("molis-work:plugins-changed", filter);
};

interface WindowFocusGlobal {
  molisWorkNativeDesktop?: boolean;
  molisWorkNativeFocusBridged?: boolean;
  molisWorkNativeWindowFocused?: boolean;
  molisWorkWindowFocusChanged?: (focused: boolean) => void;
  __TAURI__?: {
    event?: {
      listen?: (
        event: string,
        handler: (event: { payload?: boolean | { focused?: unknown } }) => void,
      ) => Promise<() => void> | (() => void);
    };
    window?: { getCurrentWindow?: () => { isFocused?: () => Promise<boolean> } };
  };
}

const FRAME_FOCUS_POLL_MS = 150;

function focusPayload(payload: unknown): boolean | null {
  if (typeof payload === "boolean") return payload;
  if (payload && typeof payload === "object" && typeof (payload as { focused?: unknown }).focused === "boolean")
    return (payload as { focused: boolean }).focused;
  return null;
}

function activeIframe(): HTMLIFrameElement | null {
  const el = (document as { activeElement?: unknown }).activeElement as
    | (HTMLIFrameElement & { tagName?: string; getAttribute?: (name: string) => string | null })
    | null
    | undefined;
  return el && el.tagName === "IFRAME" ? el : null;
}

function createFrameFocusWatcher(
  getState: () => { disposed: boolean; nativeFocused: boolean | null; inFrame: boolean },
  setInFrame: (value: boolean) => void,
  paint: () => void,
  scheduleBlurCheck: () => void,
) {
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let frameWindow: Window | null = null;
  const onFrameBlur = () => {
    if (getState().nativeFocused === null) scheduleBlurCheck();
  };
  const onFrameFocus = () => {
    if (getState().nativeFocused !== null) return;
    setInFrame(true);
    paint();
    sync();
  };
  const detachFrameWindow = () => {
    if (!frameWindow) return;
    try {
      frameWindow.removeEventListener("blur", onFrameBlur);
      frameWindow.removeEventListener("focus", onFrameFocus);
    } catch {
      /* Ignore detached or cross-origin frame cleanup errors. */
    }
    frameWindow = null;
  };
  const stop = () => {
    if (pollTimer !== null && typeof clearInterval === "function") clearInterval(pollTimer);
    pollTimer = null;
    detachFrameWindow();
  };
  const attachSameOriginFrame = (iframe: HTMLIFrameElement | null) => {
    if (!iframe) {
      detachFrameWindow();
      return;
    }
    const sandbox = typeof iframe.getAttribute === "function" ? iframe.getAttribute("sandbox") : null;
    if (sandbox !== null && !sandbox.split(/\s+/u).includes("allow-same-origin")) {
      detachFrameWindow();
      return;
    }
    try {
      const cw = iframe.contentWindow;
      if (!cw || cw === frameWindow) return;
      detachFrameWindow();
      cw.addEventListener("blur", onFrameBlur);
      cw.addEventListener("focus", onFrameFocus);
      frameWindow = cw;
    } catch {
      detachFrameWindow();
    }
  };
  const sync = () => {
    const state = getState();
    if (state.disposed || state.nativeFocused !== null || document.visibilityState !== "visible") {
      stop();
      return;
    }
    const iframe = activeIframe();
    if (!state.inFrame && !iframe) {
      stop();
      return;
    }
    attachSameOriginFrame(iframe);
    if (pollTimer === null && typeof setInterval === "function") {
      pollTimer = setInterval(() => {
        if (getState().disposed) {
          stop();
          return;
        }
        paint();
        const currentIframe = activeIframe();
        if (currentIframe) attachSameOriginFrame(currentIframe);
        else if (document.hasFocus()) {
          setInFrame(false);
          stop();
        }
      }, FRAME_FOCUS_POLL_MS);
    }
  };
  return { sync, stop };
}

/** Whether this window is the one in front (decision 63): `html[data-window-active]`. */
export function trackWindowActive(): () => void {
  const host = globalThis as typeof globalThis & WindowFocusGlobal;
  const root = document.documentElement;
  let nativeFocused: boolean | null =
    typeof host.molisWorkNativeWindowFocused === "boolean" ? host.molisWorkNativeWindowFocused : null;
  let inFrame = false,
    disposed = false;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  let unlistenNative: (() => void) | null = null;
  const paint = () => {
    const focused = nativeFocused !== null ? nativeFocused : document.hasFocus();
    const active = String(document.visibilityState === "visible" && focused);
    if (root.dataset.windowActive !== active) root.dataset.windowActive = active;
  };
  const scheduleBlurCheck = () => {
    if (blurTimer !== null && typeof clearTimeout === "function") clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      blurTimer = null;
      if (disposed) return;
      if (nativeFocused === null) inFrame = document.hasFocus() || Boolean(activeIframe());
      paint();
      watcher.sync();
    }, 0);
  };
  const watcher = createFrameFocusWatcher(
    () => ({ disposed, nativeFocused, inFrame }),
    (v) => {
      inFrame = v;
    },
    paint,
    scheduleBlurCheck,
  );
  const applyNativeFocus = (focused: boolean) => {
    if (disposed) return;
    nativeFocused = focused;
    inFrame = false;
    watcher.stop();
    paint();
  };
  const onBlur = () => {
    if (nativeFocused === null) scheduleBlurCheck();
  };
  const onFocus = () => {
    if (nativeFocused !== null) {
      paint();
      return;
    }
    inFrame = Boolean(activeIframe());
    paint();
    watcher.sync();
  };
  const onVisibility = () => {
    paint();
    watcher.sync();
  };
  const onFocusIn = () => {
    if (nativeFocused !== null) return;
    if (!activeIframe()) {
      inFrame = false;
      watcher.sync();
    }
    paint();
  };
  addEventListener("blur", onBlur);
  addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("focusin", onFocusIn);
  const prevHook = host.molisWorkWindowFocusChanged;
  host.molisWorkWindowFocusChanged = applyNativeFocus;
  if (host.molisWorkNativeDesktop === true && !host.molisWorkNativeFocusBridged && host.__TAURI__?.event?.listen) {
    Promise.resolve(
      host.__TAURI__.event.listen("molis:window-focus", (event) => {
        const focused = focusPayload(event?.payload);
        if (focused !== null) applyNativeFocus(focused);
      }),
    ).then(
      (unlisten) => {
        if (typeof unlisten !== "function") return;
        if (disposed) unlisten();
        else unlistenNative = unlisten;
      },
      () => {},
    );
    Promise.resolve(host.__TAURI__.window?.getCurrentWindow?.()?.isFocused?.()).then(
      (focused) => {
        if (typeof focused === "boolean" && nativeFocused === null) applyNativeFocus(focused);
      },
      () => {},
    );
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    watcher.stop();
    if (blurTimer !== null && typeof clearTimeout === "function") clearTimeout(blurTimer);
    blurTimer = null;
    if (typeof removeEventListener === "function") {
      removeEventListener("blur", onBlur);
      removeEventListener("focus", onFocus);
      removeEventListener("pagehide", dispose);
    }
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("focusin", onFocusIn);
    }
    if (host.molisWorkWindowFocusChanged === applyNativeFocus) host.molisWorkWindowFocusChanged = prevHook;
    unlistenNative?.();
    unlistenNative = null;
  };
  addEventListener("pagehide", dispose);
  inFrame = Boolean(activeIframe());
  paint();
  watcher.sync();
  return dispose;
}

/** What the page keeps beside the directory before the list stands over it instead (docs/design/whole-product: the list floats, the page blurs). */
const PAGE_MIN = 560;
/** Pages side by side beside the open right column: under this each is too narrow to read, and the directory gives way (decision 110 ⑥). */
const COLUMN_MIN = 400;

/** The same control opens and closes the list, including on the chooser, which has no project shell. */
export function paintDirectorySwitch(workspace: HTMLElement, toggle: HTMLElement, position: "open" | "over" | "closed", label: string): void {
  const over = position === "over";
  for (const region of workspace.querySelectorAll<HTMLElement>(":scope > :is(.workbench-bar, [data-side-panel], .side-panel-divider)")) region.inert = over;
  toggle.querySelector("use")?.setAttribute("href", over ? "#icon-x" : "#icon-sidebar");
  toggle.setAttribute("aria-expanded", String(position !== "closed"));
  toggle.title = toggle.ariaLabel = label;
}

function bindImmersiveListeners(
  workspace: HTMLElement,
  toggle: HTMLElement,
  scrim: HTMLElement,
  actions: {
    place(): void;
    showDirectory(): void;
    hideDirectory(): void;
    onCloseOpen(): void;
    saveUiState(): void;
  },
) {
  workspace.addEventListener("molis:assistant-directory", actions.place);
  toggle.addEventListener("click", () => {
    if (workspace.dataset.assistantDirectory) return;
    if (workspace.dataset.directory === "closed") actions.showDirectory();
    else {
      if (workspace.dataset.directory === "open") actions.onCloseOpen();
      actions.hideDirectory();
    }
    actions.saveUiState();
  });
  scrim.addEventListener("click", () => {
    if (workspace.dataset.assistantDirectory) return;
    actions.hideDirectory();
    toggle.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open], .mw-help-card"))
      return;
    if (workspace.dataset.assistantDirectory || workspace.dataset.directory !== "over") return;
    event.preventDefault();
    actions.hideDirectory();
    toggle.focus({ preventScroll: true });
  });
  addEventListener("resize", actions.place);
  // The right column widened or narrowed by hand: the room the directory has changes with it.
  const column = document.getElementById("side-panel");
  if (column) new ResizeObserver(() => actions.place()).observe(column);
  // A split made, turned or closed: how many pages stand side by side changes with it.
  const panes = workspace.querySelector("[data-tab-panes]");
  if (panes) new MutationObserver(() => actions.place()).observe(panes, { subtree: true, attributeFilter: ["data-at-top", "data-at-foot", "data-at-start", "data-at-end", "data-focused-only"] });
  // A block that opens has what is under the floating list; the list steps back for it.
  document.addEventListener("molis:side-shown", (event) => {
    if ((event as CustomEvent<{ open: boolean }>).detail.open) actions.hideDirectory();
    else actions.place();
  });
}

/**
 * Where the directory stands (decision 101): closed until asked for, and remembered for each space. With room it stands in the margin
 * at the sheet's left; without, it floats over the page, which blurs and waits, and choosing something, a press beside it or Escape
 * puts it away. The settings' own list is the same pane, and is open by itself while settings show.
 */
export const createImmersiveNavigation = (host: ImmersiveHost) => {
  const { workspace, treePane, setMobileView, saveUiState } = host;
  if (!document.body.classList.contains("immersive-workbench")) return null;
  const stage = document.querySelector<HTMLElement>("[data-plugin-stage]")!;
  const scrim = document.querySelector<HTMLElement>("[data-directory-dismiss]")!;
  const list = treePane.querySelector<HTMLElement>("[data-directory-list]")!;
  const toggle = document.querySelector<HTMLElement>("[data-directory-toggle]")!;
  const key = "molis.directory:" + (document.body.dataset.projectId || "");
  let kept = false;
  /** The place is lent to the line of matters while it stands beside a page: open for it, and as the person keeps it once it is given back. */
  let lent = false;
  try {
    kept = localStorage.getItem(key) === "1";
  } catch {
    /* This viewer's convenience only. */
  }
  const inSettings = () => ["settings", "project-settings"].includes(treePane.dataset.desktopDirectory || "");
  let settingsDirectoryOpen = true;
  let wasInSettings = inSettings();
  const room = () => {
    const column =
      document.body.dataset.sideOpen === "true"
        ? parseFloat(document.body.style.getPropertyValue("--side-panel-width")) || 0
        : 0;
    const width = parseFloat(workspace.style.getPropertyValue("--tree-width")) || 228;
    const columns = column && stage.hasAttribute("data-split") && !stage.querySelector("[data-focused-only]")
      ? Math.max(...["top", "foot"].map((edge) => stage.querySelectorAll(`[data-tab-pane][data-at-${edge}]`).length)) : 1;
    return innerWidth - (innerWidth > 760 ? column : 0) - width >= (columns > 1 ? columns * COLUMN_MIN : PAGE_MIN);
  };
  // The Assistant borrows the pane. Its switch never changes the page's saved directory or mobile view.
  const standing = (): "open" | "over" | "closed" => {
    const temporary = workspace.dataset.assistantDirectory;
    if (temporary === "open" || temporary === "closed" || temporary === "over") return temporary;
    return room()
      ? inSettings()
        ? settingsDirectoryOpen
          ? "open"
          : "closed"
        : kept || lent
          ? "open"
          : "closed"
      : workspace.dataset.mobileView === "tree"
        ? "over"
        : "closed";
  };
  let shownInSync = false;
  const place = () => {
    const now = standing();
    if (workspace.dataset.directory === now) return;
    const was = workspace.dataset.directory;
    workspace.dataset.directory = now;
    const over = now === "over";
    if (over) {
      list.removeAttribute("data-redrawn");
      list.dataset.directoryOpening = "";
    }
    treePane.inert = now === "closed";
    stage.inert = over;
    paintDirectorySwitch(workspace, toggle, now, globalThis.t.text(
      now === "closed" ? "workbench.settings-navigation.expand-directory" : "workbench.settings-navigation.collapse-directory",
    ));
    if (was === "over" && stage.contains(document.activeElement) === false && treePane.contains(document.activeElement))
      toggle.focus({ preventScroll: true });
    try {
      if (now !== "closed" && !workspace.dataset.assistantDirectory) {
        shownInSync = true;
        host.directoryShown();
      }
    } finally {
      if (over) delete list.dataset.directoryOpening;
    }
  };
  const sync = () => {
    const settings = inSettings();
    if (settings && !wasInSettings) settingsDirectoryOpen = true;
    wasInSettings = settings;
    const shown = settings ? treePane.dataset.desktopDirectory : host.canonicalSurface(host.getSurface());
    for (const entry of document.querySelectorAll<HTMLElement>(
      "[data-plugin-strip] [data-plugin-id], [data-global-menu] [data-plugin-id], .mw-account-popover [data-plugin-id], [data-project-panel] [data-directory-open]",
    )) {
      if ((entry.dataset.workSurfaceOpen || entry.dataset.directoryOpen) === shown)
        entry.setAttribute("aria-current", "page");
      else entry.removeAttribute("aria-current");
    }
    const leavingSettings = list.hidden && !settings;
    shownInSync = false;
    if (leavingSettings) setMobileView("document");
    list.hidden = settings;
    place();
    if (leavingSettings && !shownInSync && workspace.dataset.directory !== "closed") host.directoryShown();
  };
  const hideDirectory = () => {
    if (workspace.dataset.assistantDirectory) return;
    if (workspace.dataset.directory === "over") setMobileView("document");
    place();
  };
  const keep = (open: boolean) => {
    kept = open;
    try {
      if (open) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
    } catch {
      /* This viewer's convenience only. */
    }
  };
  const showDirectory = () => {
    if (room()) {
      if (inSettings()) settingsDirectoryOpen = true;
      else keep(true);
    } else setMobileView("tree");
    place();
    requestAnimationFrame(() =>
      treePane.querySelector<HTMLElement>("[aria-current], button, a[href]")?.focus({ preventScroll: true }),
    );
  };
  bindImmersiveListeners(workspace, toggle, scrim, {
    place,
    showDirectory,
    hideDirectory,
    onCloseOpen: () => {
      if (inSettings()) settingsDirectoryOpen = false;
      else {
        lent = false;
        keep(false);
      }
    },
    saveUiState,
  });
  const lendDirectory = (on: boolean) => {
    lent = on;
    place();
  };
  return { sync, syncPresence: place, hideDirectory, showDirectory, lendDirectory };
};
