import { historyShortcut } from "../history-shortcuts.js";
import { paintDirectorySwitch } from "../shell/immersive-navigation.js";
import type { SideShown } from "../side-tools/events.js";
import type { FilesTarget } from "../side-tools/files/types.js";
import type { createLayout } from "./layout.js";
import type { readingPlaces } from "./reading.js";
import { el } from "./stage.js";
import type { ReadText } from "./types.js";
import type { conversationDirectory } from "./workspace-directory.js";

interface Options {
  island: HTMLElement;
  panel: HTMLElement;
  signal: AbortSignal;
  layout: ReturnType<typeof createLayout>;
  reading: ReturnType<typeof readingPlaces>;
  directory: ReturnType<typeof conversationDirectory>;
  say: ReadText;
  glyph(name: string): HTMLElement;
  refresh(): void;
  placeReferences(before: HTMLElement | null): void;
}

/** Borrow the shell around the live transcript. Neither the editor nor the page underneath changes owner. */
export function createPresentation({ island, panel, signal, layout, reading, directory, say, glyph, refresh, placeReferences }: Options) {
  const expand = island.querySelector<HTMLElement>("[data-assistant-expand]")!, retract = island.querySelector<HTMLElement>("[data-assistant-retract]")!;
  const workspace = island.closest<HTMLElement>("[data-workspace]") ?? document.body;
  const header = workspace.querySelector<HTMLElement>(".immersive-titlebar, .arrival-titlebar");
  const pane = workspace.querySelector<HTMLElement>("[data-directory-pane]");
  const control = (icon: string, label: string) => {
    const button = el("button", "mw-btn mw-btn--ghost mw-btn--sm");
    button.type = "button"; button.dataset.assistantChrome = "";
    button.title = label; button.setAttribute("aria-label", label); button.append(glyph(icon));
    return button;
  };
  const fallback = control("sidebar", say("workbench.assistant-workspace.sidebar"));
  fallback.setAttribute("aria-controls", directory.nav.id);
  const left = workspace.querySelector<HTMLElement>("[data-directory-toggle]") ?? fallback;
  // The project chooser has no tab strip. Lend it the same history controls only while maximized.
  const chooserHistory = left === fallback ? (["back", "forward"] as const).map(direction => {
    const prev = direction === "back";
    const button = control(prev ? "back" : "arrow", say(prev ? "workbench.immersive-shell.previous" : "workbench.immersive-shell.next"));
    button.dataset.workspaceHistory = direction;
    button.onclick = () => directory.step(prev ? -1 : 1);
    return button;
  }) : [];
  const right = control("panel", say("workbench.assistant-dock.information"));
  right.dataset.assistantInfoToggle = ""; right.setAttribute("aria-controls", "assistant-side");
  const tab = control("sparkles", say("workbench.assistant-dock.restore"));
  tab.className = "assistant-workspace-tab";
  tab.append(el("span", "", say("workbench.assistant-dock.assistant")), glyph("x"));
  const shade = el("button", "assistant-directory-dismiss");
  shade.type = "button"; shade.tabIndex = -1; shade.setAttribute("aria-label", say("workbench.shell-page-renderer.collapse-directory"));
  const dismiss = workspace.querySelector<HTMLElement>("[data-directory-dismiss]") ?? shade;
  const fold = (selector: string, label: string, icon: string) => {
    const node = panel.querySelector<HTMLElement>(selector)!;
    const key = el("button", "assistant-block-head");
    key.type = "button";
    key.append(el("span", "assistant-block-chevron"), glyph(icon), el("span", "assistant-block-title", label));
    key.setAttribute("aria-expanded", "true");
    key.onclick = () => key.setAttribute("aria-expanded", String(key.getAttribute("aria-expanded") !== "true"));
    return (active: boolean) => { if (active) node.prepend(key); else key.remove(); };
  };
  const tasks = fold(".assistant-board", say("workbench.assistant-workspace.board"), "list");
  const context = fold("[data-info-context]", say("workbench.assistant-dock.context-title"), "panel");
  const small = matchMedia("(max-width: 719px)");
  let on = false, docked = true, drawer = false;
  const place = () => {
    const position = small.matches ? (drawer ? "over" : "closed") : (docked ? "open" : "closed");
    if (on) workspace.dataset.assistantDirectory = position;
    else delete workspace.dataset.assistantDirectory;
    workspace.dispatchEvent(new Event("molis:assistant-directory", { bubbles: true }));
    if (left === fallback) paintDirectorySwitch(workspace, left, position,
      drawer ? say("workbench.shell-page-renderer.collapse-directory") : say("workbench.assistant-workspace.sidebar"));
  };
  const toggle = (open: boolean) => {
    reading.reopen();
    if (small.matches) {
      drawer = open;
      if (open && layout.sideOpen()) layout.setSide(false);
    } else docked = open;
    place(); reading.show();
  };
  const closeDrawer = () => { if (drawer) toggle(false); };
  const side = panel.querySelector<HTMLElement>("[data-assistant-side]")!;
  const stops = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select, [tabindex], [contenteditable=true]")]
      .filter(node => node.tabIndex >= 0 && !node.matches(":disabled") && !node.closest("[hidden], [inert]") && node.getClientRects().length);
  const front = () => drawer ? directory.nav : !layout.spacious() && layout.sideOpen() ? side : undefined;
  const showDirectory = () => { toggle(true); directory.focus(); refresh(); };
  const set = (next: boolean) => {
    if (on === next) return;
    reading.reopen();
    on = next; drawer = false;
    panel.toggleAttribute("data-max", on);
    document.body.toggleAttribute("data-assistant-max", on);
    expand.hidden = on; retract.hidden = !on;
    tasks(on); context(on);
    if (on) {
      (pane ?? workspace).append(directory.nav);
      if (left === fallback) header?.prepend(fallback, ...chooserHistory);
      if (dismiss === shade) workspace.append(shade);
      header?.insertBefore(tab, header.querySelector(".desktop-titlebar-drag, .arrival-spacer"));
      header?.append(right);
    } else {
      directory.reset(); directory.nav.remove();
      tab.remove(); right.remove(); fallback.remove(); shade.remove();
      chooserHistory.forEach(button => button.remove());
    }
    place();
    if (signal.aborted) return;
    layout.paintLayout();
    placeReferences(on ? panel.querySelector("[data-info-context]") : null);
    reading.show();
    if (on) { directory.paint(); refresh(); }
  };
  const restore = () => {
    set(false);
    (layout.spacious() ? expand : island.querySelector<HTMLElement>("[data-assistant-more]"))?.focus({ preventScroll: true });
  };
  const maximize = () => { set(true); retract.focus({ preventScroll: true }); };
  expand.addEventListener("click", maximize, { signal });
  island.querySelector("[data-assistant-expand-menu]")?.addEventListener("click", maximize, { signal });
  retract.addEventListener("click", restore, { signal });
  tab.onclick = restore;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  document.addEventListener("keydown", event => {
    if (!on || event.defaultPrevented || event.isComposing || event.repeat) return;
    const close = !event.altKey && !event.shiftKey && event.key.toLowerCase() === "w"
      && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
    const delta = historyShortcut(event, mac);
    if (!close && !delta) return;
    if (document.querySelector("dialog[open]")) { if (close) event.preventDefault(); return; }
    event.preventDefault();
    if (close) restore(); else directory.step(delta);
  }, { signal });
  document.addEventListener("molis:assistant-history", event => {
    if (on) directory.step((event as CustomEvent<number>).detail);
  }, { signal });
  left.addEventListener("click", () => {
    if (!on) return;
    toggle(workspace.dataset.assistantDirectory === "closed");
    if (drawer) directory.focus();
  }, { signal });
  dismiss.addEventListener("click", () => {
    if (!drawer) return;
    closeDrawer();
    left.focus({ preventScroll: true });
  }, { signal });
  small.addEventListener("change", () => { if (on) { drawer = false; place(); } }, { signal });
  right.onclick = () => {
    closeDrawer();
    const back = workspace.querySelector<HTMLButtonElement>("[data-side-files-preview][data-returnable] [data-side-files-action=back]");
    if (back) { back.click(); return; }
    reading.reopen(); layout.setSide(!layout.sideOpen()); reading.show();
    if (front() === side) stops(side)[0]?.focus();
  };
  document.addEventListener("molis:side-shown", event => {
    if (!on) return;
    const { tab, open, target } = (event as SideShown<FilesTarget>).detail;
    if (!open || tab === "files" && (target?.preview?.origin || target?.origin)) return;
    if (target || !document.body.hasAttribute("data-side-reading")) set(false);
  }, { signal });
  document.addEventListener("keydown", event => {
    if (!on || event.defaultPrevented || event.isComposing || (event.key !== "Escape" && event.key !== "Tab") ||
      document.querySelector("dialog[open], :popover-open, .mw-help-card, [data-work-task-float]:not(:empty)")) return;
    const sheet = front();
    if (event.key === "Tab") {
      if (!sheet || document.body.hasAttribute("data-side-reading")) return;
      const list = stops(sheet), at = list.indexOf(document.activeElement as HTMLElement);
      if (at < 0 || (event.shiftKey ? at === 0 : at === list.length - 1)) {
        event.preventDefault();
        (event.shiftKey ? list.at(-1) : list[0])?.focus();
      }
      return;
    }
    if (drawer) { closeDrawer(); left.focus(); }
    else if (sheet === side && !document.body.hasAttribute("data-side-reading")) { layout.setSide(false); right.focus(); }
    else if (island.contains(event.target as Node)) return; // Composer handles menus, details and the conversation, inside out.
    else if (directory.nav.contains(event.target as Node) || header?.contains(event.target as Node)) {
      restore();
    } else return;
    event.preventDefault();
  }, { signal });
  signal.addEventListener("abort", () => set(false), { once: true });
  return { set, showDirectory, closeDrawer, restore, get on() { return on; } };
}
