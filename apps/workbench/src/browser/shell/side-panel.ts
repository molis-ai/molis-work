import type { ClosedTab, SideHost, SideOptions } from "./tabs.js";
import { bindSideContext } from "./side-panel-context.js";
import { sideForward } from "./pane-messages.js";
import { mountDiscussion } from "../side-tools/discussion/entry.js";

export const createSidePane = ({
  ops,
  getState,
  save = () => {},
  remember,
  undoChip = () => null,
  menu,
  removed = () => false,
  gone = () => false,
  readText = globalThis.t.text,
  showObject,
  disposeObject,
  glyph = () => "",
  toMain,
  discussionObjects,
}: SideHost) => {
  const panel = document.querySelector<HTMLElement>("[data-side-panel]"),
    strip = document.querySelector<HTMLElement>("[data-side-tabs]"),
    stage = document.querySelector<HTMLElement>("[data-plugin-stage],.arrival-stage");
  if (!panel || !strip || !stage) return null;
  stage.setAttribute("data-plugin-stage", "");
  document.querySelector<HTMLElement>("[data-workspace]")!.append(panel);
  mountDiscussion(discussionObjects);
  const projectId = document.body.dataset.projectId;
  const forwarded = sideForward;
  const MAC = /Mac|iP/.test(navigator.platform);
  const side = () => getState().side;
  const buttons = () => [...strip.querySelectorAll<HTMLElement>("[data-side-tab]")];
  const views = () =>
    buttons()
      .filter(
        (button) =>
          !button.hasAttribute("data-side-pane") &&
          !button.hasAttribute("data-side-removed") &&
          !(button.dataset.sideTab === "help" && button.hidden),
      )
      .map((button) => ({
        key: button.dataset.sideTab!,
        plugin: (button.dataset.sidePlugin || "").split("/")[0],
        title: button.querySelector<HTMLElement>(".tab-item-name")?.textContent || button.dataset.sideTab!,
      }));
  const tabOf = (key: string) => side().tabs.find((tab) => tab.itemId === key);
  const offered = (id: string) => !!id && buttons().some((button) => button.dataset.sideTab === id && !button.hidden);
  const tabs = () => buttons().filter((button) => !button.hidden && tabOf(button.dataset.sideTab!));
  const current = () => {
    const key = ops.sideActive(getState())?.itemId;
    const shown = tabs();
    return shown.some((button) => button.dataset.sideTab === key) ? key : shown[0]?.dataset.sideTab || null;
  };
  const divider = document.createElement("div");
  divider.className = "side-panel-divider";
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", "vertical");
  divider.setAttribute("aria-label", globalThis.t.text("workbench.side-panel.resize-side-panel"));
  divider.setAttribute("aria-controls", panel.id);
  panel.after(divider);
  let open = false,
    closing: ReturnType<typeof setTimeout> | undefined = undefined,
    trigger: HTMLElement | null = null;
  // The workbench's top strip (specs/screen-polish §3 方案 C): the side's switch at the right end, and over the side sheet the name
  // of the view it shows, which opens the list of views (the strip itself, drawn as a list). The way in has neither and keeps its row of glyphs.
  const ear = strip.hasAttribute("data-side-menu") ? document.querySelector<HTMLElement>("[data-side-ear]") : null,
    switchButton = document.querySelector<HTMLElement>("[data-side-toggle]");
  const setMenu = (next: boolean, focus?: boolean) => {
    if (!ear) return;
    const on = Boolean(next) && open;
    strip.hidden = !on;
    ear.setAttribute("aria-expanded", String(on));
    if (on) {
      strip.style.left =
        Math.max(
          8,
          Math.min(ear.getBoundingClientRect().left - ear.parentElement!.getBoundingClientRect().left, innerWidth - strip.offsetWidth - 8),
        ) + "px";
      if (focus !== false)
        (
          strip.querySelector<HTMLElement>('[data-side-tab][aria-selected="true"]') ?? strip.querySelector<HTMLElement>("[data-side-tab]")
        )?.focus({ preventScroll: true });
    } else if (focus === true) ear.focus({ preventScroll: true });
  };
  // Where the focus goes when the side is named: the name on its sheet, or (the way in) the current glyph.
  const focusTab = () =>
    (ear && strip.hidden ? ear : strip.querySelector<HTMLElement>('[data-side-tab][aria-selected="true"]:not([data-side-closed])'))?.focus({
      preventScroll: true,
    });
  const drawEar = () => {
    switchButton?.setAttribute("aria-pressed", String(open));
    if (!ear) return;
    const button = buttons().find((node) => node.getAttribute("aria-selected") === "true")!;
    ear.hidden = !open || !button;
    if (ear.hidden) {
      if (!strip.hidden) setMenu(false);
      return;
    }
    const name = button.querySelector<HTMLElement>(".tab-item-name")?.textContent || "",
      id = button.dataset.sideTab,
      icon = button.querySelector("svg");
    if (ear.dataset.sideEar !== id) {
      ear.dataset.sideEar = id;
      ear.querySelector<HTMLElement>("[data-side-ear-glyph]")!.replaceChildren(...(icon ? [icon.cloneNode(true)] : []));
    }
    const words = ear.querySelector<HTMLElement>("[data-side-ear-name]")!;
    if (words.textContent !== name) words.textContent = name;
    const label = globalThis.t.text("workbench.side-panel.side-view-name", { name });
    if (ear.title !== label) {
      ear.title = label;
      ear.setAttribute("aria-label", label);
    }
  };
  const size = () => Math.min(Math.max(innerWidth * side().ratio, 360), innerWidth * 0.55);
  const paint = () => {
    const width = Math.round(size());
    document.body.style.setProperty("--side-panel-width", width + "px");
    divider.setAttribute("aria-valuenow", String(width));
    divider.setAttribute("aria-valuemin", "360");
    divider.setAttribute("aria-valuemax", String(Math.floor(innerWidth * 0.55)));
  };
  const imVisible = () => {
    if (open && current() === "discussion") {
      void globalThis.molisWorkDiscussion?.openInSide?.();
    }
  };
  const load = (body: HTMLElement) => {
    if (body.dataset.sideBody === "discussion" && projectId) {
      void globalThis.molisWorkDiscussion?.openInSide?.();
    }
    const src = body.dataset.sideSrc,
      inner = body.querySelector<HTMLIFrameElement>("[data-side-frame]");
    if (src && inner && !inner.getAttribute("src")) {
      inner.onload = () => {
        inner.dataset.loaded = "";
      };
      inner.onerror = () => {
        inner.removeAttribute("src");
        delete inner.dataset.loaded;
      };
      inner.src = src;
    }
  };
  // Tool documents stay in their own bodies. A moved tab owns a surface in this document,
  // keyed by its lasting tab id, even when another work item has the same object open.
  const objectBody = (id: string) => panel.querySelector<HTMLElement>('[data-side-pane-tab="' + CSS.escape(id) + '"]');
  const drawPanes = () => {
    if (!showObject) return;
    const moved = side().tabs.filter((tab) => tab.kind === "pane");
    for (const button of strip.querySelectorAll<HTMLElement>("[data-side-pane]")) {
      if (moved.some((tab) => tab.id === button.dataset.sidePane)) continue;
      const body = objectBody(button.dataset.sidePane!);
      disposeObject!(body?.querySelector<HTMLElement>(":scope > [data-work-surface]")!);
      body?.remove();
      button.parentElement!.remove();
    }
    for (const tab of moved.slice().reverse()) {
      let button = strip.querySelector<HTMLButtonElement>('[data-side-pane="' + CSS.escape(tab.id) + '"]'),
        body = objectBody(tab.id);
      if (!button) {
        const item = document.createElement("div");
        item.className = "tab-item";
        item.dataset.glyphOnly = "";
        button = document.createElement("button");
        button.type = "button";
        button.className = "tab-item-trigger";
        button.role = "tab";
        button.tabIndex = -1;
        button.dataset.sidePane = tab.id;
        button.dataset.sidePlugin = tab.plugin;
        button.innerHTML = glyph(tab.plugin) + '<span class="tab-item-name" aria-hidden="true"></span>';
        item.append(button);
        strip.prepend(item);
        body = document.createElement("div");
        body.className = "side-panel-body tab-pane-body";
        body.role = "tabpanel";
        body.hidden = true;
        body.dataset.sidePaneTab = tab.id;
        body.dataset.surfaceHost = "";
        body.id = "side-body-" + tab.id;
        button.setAttribute("aria-controls", body.id);
        (panel.querySelector<HTMLElement>("[data-side-body]")?.parentElement || panel).append(body);
      }
      button.dataset.sideTab = body!.dataset.sideBody = tab.itemId;
      if (tab.item) body!.dataset.sideItem = tab.item;
      else delete body!.dataset.sideItem;
      const item = button.parentElement,
        mark = gone(tab) ? "gone" : removed(tab.plugin) ? "removed" : "";
      if (mark) item!.dataset.tabState = mark;
      else delete item!.dataset.tabState;
      item!.title = button.ariaLabel =
        tab.title + (mark ? " · " + readText(mark === "gone" ? "workbench.side-panel.record-gone" : "workbench.side-panel.removed") : "");
      button.querySelector<HTMLElement>(".tab-item-name")!.textContent = body!.ariaLabel = tab.title;
    }
  };
  const expanded = () => {
    for (const button of buttons()) {
      const item = button.parentElement;
      if (open && button.getAttribute("aria-selected") === "true") item!.setAttribute("aria-current", "page");
      else item!.removeAttribute("aria-current");
    }
    drawEar();
  };
  // A strip narrower than its tabs (a phone) scrolls by itself; the current tab is kept in view.
  const reveal = () => {
    const item = strip.querySelector<HTMLElement>('[data-side-tab][aria-selected="true"]')?.parentElement;
    if (!item || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect(),
      at = item.getBoundingClientRect();
    if (at.left < box.left) strip.scrollLeft -= box.left - at.left;
    else if (at.right > box.right) strip.scrollLeft += at.right - box.right;
  };
  let selectionRevision = 0;
  const ready = (inner: HTMLIFrameElement, run: () => void) =>
    "loaded" in inner.dataset ? run() : inner.addEventListener("load", run, { once: true });
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  const undoLabel = (record: ClosedTab) => globalThis.t.text("workbench.side-panel.reopen-plugin", { plugin: record.title! });
  const drawUndo = () => {
    document.querySelector<HTMLElement>("[data-side-undo]")?.remove();
    const chip = undoChip("side");
    if (!chip) return;
    chip.dataset.sideUndo = "";
    chip.classList.add("side-undo-chip");
    strip.before(chip);
  };
  // A tab of a plugin taken out of the project stays where it was, marked removed; its view says how to bring the plugin back.
  let removedIds = 0;
  const marks = () => {
    const live = new Set(views().map((view) => view.key));
    for (const button of strip.querySelectorAll<HTMLElement>("[data-side-removed]"))
      if (live.has(button.dataset.sideTab!) || !tabOf(button.dataset.sideTab!)) {
        button.parentElement!.remove();
        document.getElementById(button.getAttribute("aria-controls")!)?.remove();
      }
    side().tabs.forEach((tab, index) => {
      if (buttons().some((button) => button.dataset.sideTab === tab.itemId)) return;
      const item = document.createElement("div"),
        body = document.createElement("div"),
        id = "removed-" + ++removedIds;
      item.className = "tab-item";
      item.dataset.glyphOnly = "";
      item.title = tab.title + " · " + globalThis.t.text("workbench.side-panel.removed");
      item.innerHTML =
        '<button type="button" class="tab-item-trigger" role="tab" aria-selected="false" tabindex="-1" data-side-removed><svg class="tab-item-icon" aria-hidden="true"><use href="#icon-package"></use></svg><span class="tab-item-name" aria-hidden="true"></span></button>';
      const button = item.firstChild;
      (button as HTMLElement).id = "side-tab-" + id;
      (button as HTMLElement).setAttribute("aria-controls", "side-body-" + id);
      (button as HTMLElement).setAttribute("aria-label", item.title);
      Object.assign((button as HTMLElement).dataset, { sideTab: tab.itemId, sidePlugin: tab.plugin + "/" });
      button!.lastChild!.textContent = tab.title;
      body.className = "side-panel-body";
      body.id = "side-body-" + id;
      body.hidden = true;
      body.setAttribute("role", "tabpanel");
      Object.assign(body.dataset, { sideBody: tab.itemId, sideRemovedBody: "" });
      body.innerHTML = '<div class="mw-empty tab-removed-stage" role="status"><h2></h2><p></p></div>';
      body.querySelector("h2")!.textContent = globalThis.t.text("workbench.side-panel.plugin-was-removed-project", { plugin: tab.title });
      body.querySelector("p")!.textContent = globalThis.t.text("workbench.side-panel.its-tabs-content-still-here-add-back-project");
      const next = side()
        .tabs.slice(index + 1)
        .map((other) => buttons().find((node) => node.dataset.sideTab === other.itemId))
        .find(Boolean);
      strip.insertBefore(item, next ? next.parentElement : null);
      panel.append(body);
    });
  };
  const draw = (target?: unknown) => {
    drawPanes();
    marks();
    const id = current();
    for (const button of buttons()) {
      const on = button.dataset.sideTab === id;
      button.toggleAttribute("data-side-closed", !tabOf(button.dataset.sideTab!));
      button.setAttribute("aria-selected", String(on));
      button.tabIndex = on ? 0 : -1;
    }
    for (const body of panel.querySelectorAll<HTMLElement>("[data-side-body]")) {
      body.hidden = body.dataset.sideBody !== id;
      if (body.dataset.sidePaneTab) {
        showObject!(body, tabOf(body.dataset.sideBody!)!, open && !body.hidden);
        continue;
      }
      if (body.hidden || !open) continue;
      load(body);
      const inner = !!target && body.querySelector<HTMLIFrameElement>("[data-side-frame]"),
        revision = selectionRevision;
      if (inner)
        ready(inner, () => {
          if (open && current() === id && selectionRevision === revision && inner.isConnected)
            inner.contentWindow?.postMessage({ type: "molis:side-target", target }, location.origin);
        });
    }
    expanded();
    imVisible();
    drawUndo();
    reveal();
  };
  const dropHelpTab = () => {
    const helpBtn = buttons().find((button) => button.dataset.sideTab === "help");
    if (helpBtn) helpBtn.hidden = true;
    const helpRec = tabOf("help");
    if (helpRec) ops.closeSideTab(getState(), helpRec.id);
  };
  const choose = (id: string) => {
    if (!offered(id)) return;
    const state = getState();
    if (tabOf(id)) ops.selectSide(state, id);
    else {
      ops.openSide(state, id, views());
      ops.setSideOpen(state, open);
    }
  };
  const select = (id: string | null | undefined, target?: unknown, restore = false) => {
    if (!restore) {
      selectionRevision++;
      choose(id!);
    }
    if (id && id !== "help") dropHelpTab();
    draw(target);
    document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab: current(), target: target ?? null, open } }));
  };
  // Chromium can hand focus back to a nested frame as it disappears, after the switch already received it.
  // Wait for that handoff to finish. A reopened panel or a focus the person moved elsewhere wins.
  window.addEventListener("blur", () => {
    if (open || !panel.contains(document.activeElement)) return;
    setTimeout(() => {
      if (!open && document.hasFocus() && panel.contains(document.activeElement)) switchButton?.focus({ preventScroll: true });
    });
  });
  const setOpen = (next: boolean, options: SideOptions = {}) => {
    clearTimeout(closing);
    const was = open;
    open = Boolean(next) && (tabs().length > 0 || offered(options.tab!));
    ops.setSideOpen(getState(), open);
    if (open) {
      if (!was) trigger = document.activeElement as HTMLElement | null;
      panel.hidden = false;
      panel.inert = false;
      paint();
      void panel.offsetWidth;
      document.body.dataset.sideOpen = "true";
      select(options.tab ?? current(), options.target, options.restore);
      if (options.focus === true) focusTab();
      const inner = options.focus === "content" && panel.querySelector<HTMLIFrameElement>('[data-side-body="' + current() + '"] iframe');
      if (inner)
        ready(inner, () => {
          if (open && !inner.closest<HTMLElement>("[hidden],[inert]")) {
            inner.focus();
            inner.contentWindow?.focus();
          }
        });
    } else if (was) {
      selectionRevision++;
      document.body.dataset.sideOpen = "false";
      panel.inert = true;
      dropHelpTab();
      draw();
      closing = setTimeout(
        () => {
          if (!open) panel.hidden = true;
        },
        matchMedia("(prefers-reduced-motion:reduce)").matches ? 0 : 420,
      );
      if (panel.contains(document.activeElement)) {
        const back =
          trigger?.isConnected && trigger.getClientRects().length
            ? trigger
            : (switchButton ?? strip.querySelector<HTMLElement>('[data-side-tab][aria-selected="true"]'));
        back?.focus({ preventScroll: true });
        if (panel.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      }
      // The side's name and its list go with it: a focus there goes to the switch that opens it again.
      else if (ear && [ear, strip].some((node) => node.contains(document.activeElement))) switchButton?.focus({ preventScroll: true });
      imVisible();
      document.dispatchEvent(new CustomEvent("molis:side-shown", { detail: { tab: current(), target: null, open: false } }));
    }
    expanded();
  };
  const request = (detail: SideOptions = {}) => {
    const tab = detail.tab === "plugin" && detail.view ? "plugin:" + detail.view : detail.tab;
    if (tab === "help") {
      const helpBtn = buttons().find((button) => button.dataset.sideTab === "help");
      if (detail.close === true) {
        dropHelpTab();
        setOpen(false);
        save();
        return true;
      }
      if (helpBtn) helpBtn.hidden = false;
    }
    if (tabOf(tab!)?.kind === "pane") drawPanes();
    if (tab !== undefined && !offered(tab!)) return false;
    setOpen(true, { tab, target: detail.target, focus: detail.focus === true });
    save();
    return true;
  };
  const toggle = () => {
    setOpen(!open, { focus: true });
    save();
  };
  const reopen = (record: ClosedTab) => {
    const before = side().open;
    if (!ops.reopenSideTab(getState(), record)) return false;
    if (side().open && !before && !open) setOpen(true, { tab: record.tab!.itemId });
    else if (record.active && open) select(record.tab!.itemId);
    else draw();
    if (strip.contains(document.activeElement))
      buttons()
        .find((button) => button.dataset.sideTab === record.tab!.itemId)
        ?.focus({ preventScroll: true });
    save();
    return true;
  };
  const close = (button: HTMLElement) => {
    const tab = tabOf(button?.dataset.sideTab!);
    if (!tab) return;
    const record = ops.closeSideTab(getState(), tab.id);
    if (!record) return;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(drawUndo, 6020);
    window.molisAnnounce?.(globalThis.t.text("workbench.side-panel.closed-plugin", { plugin: record.title! }) + " · " + undoLabel(record));
    remember?.(record, () => reopen(record));
    if (open && !side().open) setOpen(false);
    else if (record.active && open) select(current());
    else draw();
    save();
    focusTab();
  };
  const summon = (id: string, toggle: boolean) =>
    offered(id) && (open && current() === id && toggle ? setOpen(false) : setOpen(true, { tab: id, focus: "content" }), save(), 1);
  const keyed = (keys: string) => {
    const matches = [...strip.querySelectorAll<HTMLElement>("[data-side-keys]")].filter(
      (button) => button.dataset.sideKeys === keys && offered(button.dataset.sideTab!),
    );
    const tab = matches.length === 1 && matches[0];
    return tab && summon(tab.dataset.sideTab!, panel.contains(document.activeElement));
  };
  // ⌘\ / Ctrl+\ by the character typed (on a German or JIS layout that key types something else), heard last: a key an editor
  // took (Pages clears formatting with it) is the editor's, and a terminal keeps Ctrl+\ for itself.
  addEventListener("keydown", (e) => {
    if (e.repeat || e.isComposing || e.defaultPrevented || e.key !== "\\" || !(MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey)
      return;
    if ((e.target as HTMLElement)?.closest?.<HTMLElement>(".xterm")) return;
    e.preventDefault();
    toggle();
  });
  addEventListener(
    "keydown",
    (e) => {
      if (e.repeat || e.isComposing) return;
      if (
        keyed(
          (e.metaKey || e.ctrlKey ? "Mod+" : "") +
            (e.shiftKey ? "Shift+" : "") +
            (e.altKey ? "Alt+" : "") +
            String(e.code).replace(/^Key/, ""),
        )
      )
        e.preventDefault();
    },
    true,
  );
  if (!MAC)
    strip.querySelectorAll<HTMLElement>("[data-side-keys]").forEach((tab) => {
      const item = tab.parentElement;
      item!.title = item!.title.replace("⌘⇧", "Ctrl+Shift+");
    });
  document.addEventListener("molis:side-open", (event) => {
    if (request((event as CustomEvent).detail || {})) event.preventDefault();
  });
  strip.addEventListener("click", (event) => {
    const button =
      (event.target as HTMLElement)?.nodeType === 1 ? (event.target as HTMLElement).closest<HTMLElement>("[data-side-tab]") : null;
    if (!button) return;
    // A Home tool's glyph, pressed, opens it ready to use, as its titlebar button did before 07-1 S4b moved it here; arrow keys
    // and Enter on the strip keep the focus where it is.
    if (button.hasAttribute("data-side-keys") && event.detail > 0) setOpen(true, { tab: button.dataset.sideTab, focus: "content" });
    else if (open) select(button.dataset.sideTab);
    else setOpen(true, { tab: button.dataset.sideTab });
    // Chosen from the list, a view closes it; the name on the sheet says which one shows.
    if (ear && !strip.hidden) setMenu(false, !(button.hasAttribute("data-side-keys") && event.detail > 0));
    save();
  });
  ear?.addEventListener("click", () => setMenu(strip.hidden));
  ear?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" && strip.hidden) {
      event.preventDefault();
      setMenu(true);
    }
  });
  switchButton?.addEventListener("click", () => toggle());
  if (ear) {
    addEventListener(
      "pointerdown",
      (event) => {
        if (!strip.hidden && !strip.contains(event.target as HTMLElement) && !ear.contains(event.target as HTMLElement))
          setMenu(false, false);
      },
      true,
    );
    addEventListener("blur", () => setMenu(false, false));
  }
  strip.addEventListener("keydown", (event) => {
    // In the order the glyphs are drawn: a phone draws a Home tool with a chord first (the styles above). That is their flex order,
    // then the document's: on a phone the Home tool sticks to the row's start while the rest scroll under it, so where they stand
    // on screen is not their order.
    const list = tabs().sort(
        (a, b) =>
          +getComputedStyle(a.parentElement!).order - +getComputedStyle(b.parentElement!).order ||
          (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1),
      ),
      at = list.findIndex((button) => button === document.activeElement);
    if (at < 0) return;
    if (ear && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMenu(false, true);
      return;
    }
    if (ear && event.key === "Tab") {
      setMenu(false, false);
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      close(list[at]);
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      menuFor(list[at]);
      return;
    }
    const next =
      event.key === "ArrowRight" || (ear && event.key === "ArrowDown")
        ? list[(at + 1) % list.length]
        : event.key === "ArrowLeft" || (ear && event.key === "ArrowUp")
          ? list[(at - 1 + list.length) % list.length]
          : event.key === "Home"
            ? list[0]
            : event.key === "End"
              ? list.at(-1)
              : null;
    // In the list the keys only move the focus; Enter, Space or a click chooses (a view that loads a page is not opened on the way past).
    if (!next) return;
    event.preventDefault();
    next.focus();
    if (open && !ear) {
      select(next.dataset.sideTab);
      save();
    }
  });
  let growTimer: ReturnType<typeof setTimeout> | undefined;
  // A tab widens in place (VUX-07): where the strip runs short, by as little as a fraction of a pixel (which already turns its
  // safe end alignment to the start), it scrolls by what the glyph moved, so the glyph stays put, and
  // keeps it there while the strip is resized around it (the tabs before it share their widths again on the next frame).
  const grown = (button: HTMLElement) => button.parentElement!.classList.contains("is-grown");
  let anchor: { button: HTMLElement; at: number } | null = null;
  const iconLeft = (button: HTMLElement) => (button.querySelector<HTMLElement>(".tab-item-icon") ?? button).getBoundingClientRect().left;
  // A scroll range stops at a whole pixel, so the last fraction (a glyph that widens at the strip's far end) is drawn back by
  // the glyph itself; a transform, so nothing is laid out again.
  const nudge = (button: HTMLElement, by: number) => {
    const icon = button.querySelector<HTMLElement>(".tab-item-icon");
    if (icon) icon.style.translate = by ? -by + "px 0" : "";
  };
  const keep = () => {
    if (!anchor || !anchor.button.isConnected || !grown(anchor.button)) return;
    nudge(anchor.button, 0);
    const moved = iconLeft(anchor.button) - anchor.at;
    if (Math.abs(moved) > 0.01) strip.scrollLeft += moved;
    const rest = iconLeft(anchor.button) - anchor.at;
    if (Math.abs(rest) > 0.01 && Math.abs(rest) < 1) nudge(anchor.button, rest);
  };
  const grow = (button: HTMLElement | null) => {
    if (ear) return; // the list names every view
    anchor = button && !grown(button) ? { button, at: iconLeft(button) } : button ? anchor : null;
    strip.querySelectorAll<HTMLElement>("[data-side-tab]").forEach((node) => {
      node.parentElement!.classList.toggle("is-grown", node === button);
      if (node !== button) nudge(node, 0);
    });
    keep();
  };
  if ("ResizeObserver" in window) new ResizeObserver(keep).observe(strip);
  strip.addEventListener("pointerover", (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLElement>("[data-side-tab]");
    if (!button || grown(button)) return;
    clearTimeout(growTimer);
    growTimer = setTimeout(() => grow(button), strip.querySelector<HTMLElement>(".is-grown") ? 0 : 140);
  });
  strip.addEventListener("pointerout", (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLElement>("[data-side-tab]");
    if (!button || button.contains(event.relatedTarget as HTMLElement)) return;
    clearTimeout(growTimer);
    if (!(event.relatedTarget as HTMLElement)?.closest?.<HTMLElement>("[data-side-tab]") && !button.matches(":focus-visible"))
      button.parentElement!.classList.remove("is-grown");
  });
  strip.addEventListener("pointerdown", () => clearTimeout(growTimer));
  strip.addEventListener("focusin", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-side-tab]");
    if (button?.matches(":focus-visible")) grow(button);
  });
  strip.addEventListener("focusout", (event) => {
    if (!strip.contains(event.relatedTarget as HTMLElement)) grow(null);
  });
  const menuFor = (button: HTMLElement) =>
    menu?.(
      button,
      [
        // A tab moved here from the main area goes back the same way it came (07-S2).
        toMain &&
          button.hasAttribute("data-side-pane") && {
            key: "to-main",
            icon: "arrow",
            label: globalThis.t.text("workbench.side-panel.move-main-area"),
            run: () => toMain(tabOf(button.dataset.sideTab!)?.id!),
          },
        { key: "close", icon: "x", label: globalThis.t.text("workbench.side-panel.close-tab"), run: () => close(button) },
      ].filter((entry) => !!entry),
    );
  strip.addEventListener("contextmenu", (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLElement>("[data-side-tab]");
    if (!button || !menu) return;
    event.preventDefault();
    menuFor(button);
  });
  // A dialog opened from the panel (the import dialog) closes on its own Escape; the panel stays.
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && open && !(event.target as HTMLElement).closest?.("dialog")) {
      event.preventDefault();
      setOpen(false);
      save();
    }
  });
  // Native discussion mounts directly in the workbench document (BLIND-25).
  addEventListener("message", async (event) => {
    if (event.origin !== location.origin) return;
    if (event.data?.type === "molis:side-forward") {
      const made = forwarded.from(event) && forwarded.event(event.data.name, event.data.detail);
      made && window.dispatchEvent(made);
      return;
    }
    if (event.data?.type === "molis:side-open" && event.source && event.source !== window) {
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: event.data, cancelable: true }));
      return;
    }
    if (event.data?.type === "molis:side-close" && event.source && event.source !== window) {
      setOpen(false);
      save();
      return;
    }
    // Where the person is beside a side view, for its record ("written on …"): read here, in this page, and handed to the
    // view that asks, so no view reads the page around it (side-view-document.ts SIDE_PLACE_SCRIPT).
    if (
      event.data?.type === "molis:side-place?" &&
      [...panel.querySelectorAll<HTMLIFrameElement>("[data-side-frame]")].some((frame) => frame.contentWindow === event.source)
    ) {
      const at =
        document.querySelector<HTMLElement>("[data-plugin-picker-current] .is-focused") ||
        document.querySelector<HTMLElement>("[data-plugin-picker-current]");
      const name = document.body.dataset.arrival
        ? readText("workbench.home-plugin-page.home")
        : (at?.textContent || document.title.replace(/ · Molis Work$/, "")).trim();
      (event.source as Window).postMessage(
        {
          type: "molis:side-place",
          place: {
            url: (location.pathname + location.search).slice(0, 500),
            title:
              [name, document.querySelector<HTMLElement>(".navigator-project-selector strong")?.textContent.trim()]
                .filter(Boolean)
                .join(" · ")
                .slice(0, 200) || null,
          },
        },
        location.origin,
      );
      return;
    }
    if (event.data?.type === "molis:side-key" && event.source !== window) {
      const keys = event.data.keys;
      if (keys === "Mod+Backslash") toggle();
      else if (keys === "Mod+K" || keys === "Mod+F") {
        const source = forwarded.from(event),
          body = source?.closest<HTMLElement>("[data-side-body]");
        if (
          open &&
          source &&
          body?.dataset.sideBody === current() &&
          !source.closest<HTMLElement>("[hidden],[inert]") &&
          source.checkVisibility({ checkVisibilityCSS: true })
        ) {
          const mac = (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform
            ? (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData!.platform === "macOS"
            : /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");
          window.dispatchEvent(new KeyboardEvent("keydown", { key: keys.slice(-1), metaKey: mac, ctrlKey: !mac, bubbles: true }));
        }
      } else keyed(keys);
      return;
    }
    if (event.data?.type === "molis:side-status") {
      const body = [...panel.querySelectorAll<HTMLElement>("[data-side-body]")].find(
        (body) => body.querySelector<HTMLIFrameElement>("iframe[data-side-frame]")?.contentWindow === event.source,
      );
      if (body)
        for (const mark of document.querySelectorAll<HTMLElement>('[data-side-tab="' + body.dataset.sideBody + '"]')) {
          let ring = mark.querySelector<HTMLElement>(".side-busy-mark");
          if (event.data.status) {
            mark.dataset.sideBusy = event.data.status;
            if (!ring) {
              ring = document.createElement("i");
              ring.className = "side-busy-mark";
              mark.append(ring);
            }
            ring.dataset.mwState = event.data.status === "attention" ? "answer" : "running";
          } else {
            delete mark.dataset.sideBusy;
            ring?.remove();
          }
        }
      return;
    }
    if (event.data?.type === "molis:im-close") {
      setOpen(false);
      save();
    }
  });
  let drag: { id: number } | null = null;
  divider.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId };
    divider.setPointerCapture(event.pointerId);
    document.body.classList.add("is-side-resizing");
    event.preventDefault();
  });
  divider.addEventListener("pointermove", (event) => {
    if (!drag) return;
    ops.setSideRatio(getState(), (innerWidth - event.clientX - 8) / innerWidth);
    paint();
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove("is-side-resizing");
    save();
  };
  divider.addEventListener("pointerup", end);
  divider.addEventListener("lostpointercapture", end);
  divider.addEventListener("pointercancel", end);
  divider.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const [min, max] = ops.SIDE_RATIO;
    ops.setSideRatio(
      getState(),
      event.key === "Home" ? min : event.key === "End" ? max : side().ratio + (event.key === "ArrowLeft" ? 24 : -24) / innerWidth,
    );
    paint();
    save();
  });
  divider.addEventListener("dblclick", () => {
    ops.setSideRatio(getState(), 0.35);
    paint();
    save();
  });
  addEventListener("resize", () => {
    paint();
    reveal();
  });
  document.body.dataset.sideOpen = "false";
  // The views the page offers settle the side's tabs; a view it offers later (a plugin added) joins, and one the person closed stays
  // closed, across a reload too: the state remembers it (side.closed). A plugin taken out keeps its tabs, marked removed.
  const settle = () => {
    ops.syncSide(getState(), views(), null, (tab) => tab.kind === "side" && Boolean(tab.plugin) && removed(tab.plugin));
    drawPanes();
  };
  settle();
  bindSideContext({ panel, strip, select, current });
  document.addEventListener("molis-work:plugins-changed", () => {
    settle();
    draw();
    save();
  });
  // A view that comes or goes (its tab's hidden) is drawn again; the list itself opening or closing is not, so the undo chip a
  // press lands on is still the one that takes the click.
  new MutationObserver((records) => {
    if (records.some((record) => record.target !== strip)) draw();
  }).observe(strip, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  paint();
  select(current(), undefined, true);
  // The workspace read another state (a reload's, a reset): the side shows what that one says, without saving it again. A
  // narrow window (760 and under, where only the focused pane shows: the side is a sheet over half the work) loads with the
  // side collapsed, its tabs, current tab and width as kept; the saved open stays, so a wide window opens it again.
  const restore = (changedItem = false) => {
    if (changedItem) selectionRevision++;
    settle();
    paint();
    const show = side().open && ((open && !changedItem) || !matchMedia("(max-width:760px)").matches);
    if (show !== open) setOpen(show, { restore: true });
    else draw();
  };
  return {
    open: (key: string, target?: unknown) => request({ tab: key, target }),
    restore,
    toggle,
    isOpen: () => open,
    close: (id: string) => close(buttons().find((button) => button.dataset.sidePane === id)!),
  };
};
