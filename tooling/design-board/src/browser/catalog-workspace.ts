/// <reference lib="dom" />
import { linkSource, sourcePreviews, bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import { reflow } from "@molis-ai/molis-work-plugin-sdk/browser";
import { catalogBrowserSay as say } from "./catalog-say.js";

function wireWeekly(root: HTMLElement) {
  const all = (selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const side = root.querySelector("aside")!, back = side.querySelector("button")!;
  const panel = root.querySelector<HTMLElement>("[data-weekly-main]")!;
  const previews = sourcePreviews(root, { loading: root.dataset.loading!, open: root.dataset.open!,
    close: root.dataset.close!, failed: () => root.dataset.failed! });
  for (const link of all("[data-weekly-list]")) {
    const markers = all("button[data-quote]").filter(item => item.dataset.weeklyId === link.dataset.weeklyList);
    linkSource(link, markers.map(marker => ({ marker, text: [marker.previousElementSibling as HTMLElement] })));
  }
  const articles = all("[data-weekly-original]");
  const positions = new ResizeObserver(() => {
    panel.inert = !side.hidden && side.offsetLeft === panel.offsetLeft;
  });
  positions.observe(root);
  for (const item of all("[data-weekly-id]")) {
    const source = articles[Number(item.dataset.weeklyId)];
    const title = (source?.querySelector("h3") ?? root.querySelector("[data-unread]"))!.textContent!;
    const line = source?.querySelectorAll("p")[Number(item.dataset.quote ?? 0)];
    previews.bind(item, { title, read: () => !source || !line ? { problem: root.querySelector("[data-problem]")!.textContent! }
      : { excerpt: line.textContent!, open(returnTo) {
        for (const article of articles) article.hidden = article !== source;
        for (const p of all("article p")) p.toggleAttribute("data-mw-highlight", p === line);
        side.hidden = false;
        panel.inert = side.offsetLeft === panel.offsetLeft;
        back.focus({ preventScroll: true });
        line.scrollIntoView({ block: "nearest", behavior: "instant" });
        for (const task of all("[data-running]")) task.hidden = true;
        for (const result of all("[data-completed]")) result.hidden = false;
        back.onclick = () => { side.hidden = true; panel.inert = false; returnTo(); };
      } } });
  }
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !side.hidden) { event.preventDefault(); back.click(); }
  });
}

// What can be pressed in the 「工作台骨架」 chapter: the directory, the split, the blocks on the right, and the task board's
// lines, which open a record in a tab of their own conversation. Every panel is already on the page; this only shows and hides.
const all = <T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string) => [...scope.querySelectorAll<T>(selector)];
const one = <T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string) => scope.querySelector<T>(selector);

function openRecord(talk: HTMLElement, id: string): void {
  const tabs = one(talk, "[data-ws-tabs]");
  if (!tabs) return;
  tabs.dataset.wsTabs = id;
  for (const tab of all(tabs, "[data-record-tab]")) {
    const here = tab.dataset.recordTab === id, wrap = tab.parentElement!;
    if (here) wrap.hidden = false;
    wrap.toggleAttribute("data-current", here);
    tab.setAttribute("aria-selected", String(here));
  }
  for (const panel of all(talk, "[data-ws-panel]")) panel.hidden = panel.dataset.wsPanel !== id;
  for (const row of all(talk, ".mw-task-line[data-ws-open]")) if (row.dataset.wsOpen === id && id) row.setAttribute("aria-current", "true"); else row.removeAttribute("aria-current");
}

function closeRecord(talk: HTMLElement, id: string): void {
  const tab = one(talk, `[data-record-tab="${CSS.escape(id)}"]`)?.parentElement;
  if (!tab) return;
  const left = all(tab.parentElement!, ".mw-record-tab").filter(other => other !== tab && !other.hidden);
  tab.hidden = true;
  if (tab.hasAttribute("data-current")) { const next = one(left.at(-1)!, "[data-record-tab]")!; openRecord(talk, next.dataset.recordTab!); next.focus(); }
}

function fitSide(bench: HTMLElement): void {
  const side = one(bench, ".mw-side-column")!;
  side.hidden = !all(side, "[data-side-block]").some(block => !block.hidden);
}
/** Blocks stand in the order they were opened; the one opened last goes under the others. */
function toggleBlock(bench: HTMLElement, id: string, show?: boolean): void {
  const side = one(bench, ".mw-side-column")!, block = one(side, `[data-side-block="${CSS.escape(id)}"]`);
  if (!block) return;
  block.hidden = !(show ?? block.hidden);
  if (!block.hidden) { fold(block, false); side.append(block); }
  one(bench, `[data-ws-tool="${CSS.escape(id)}"]`)?.setAttribute("aria-pressed", String(!block.hidden));
  fitSide(bench);
}
function fold(block: HTMLElement, folded: boolean): void {
  block.toggleAttribute("data-folded", folded);
  one(block, "[data-side-fold]")?.setAttribute("aria-expanded", String(!folded));
}
function showPage(bench: HTMLElement, id: string): void {
  const split = one(bench, "[data-ws-split]")?.getAttribute("aria-pressed") === "true";
  for (const way of all(bench, "[data-ws-page]")) {
    const here = way.dataset.wsPage === id;
    if (way.getAttribute("role") === "tab") way.setAttribute("aria-selected", String(here));
    else if (here) way.setAttribute("aria-current", "page"); else way.removeAttribute("aria-current");
  }
  for (const sheet of all(bench, "[data-ws-sheet]")) sheet.hidden = !split && sheet.dataset.wsSheet !== id;
  toggleBlock(bench, "tasks", split || id === "talk");
}

export function wireCatalogWorkspace(): void {
  for (const demo of all(document, "[data-weekly]")) wireWeekly(demo);
  for (const tabs of all(document, "[data-ws-tabs]")) for (const tab of all(tabs, "[data-record-tab]")) tab.parentElement!.hidden = Boolean(tab.dataset.recordTab) && tab.dataset.recordTab !== tabs.dataset.wsTabs;
  document.addEventListener("click", (event) => {
    const origin = event.target as Element, hit = (selector: string) => origin.closest<HTMLElement>(selector);
    const talk = hit("[data-ws-talk]"), bench = hit("[data-ws-bench]"), long = hit("[data-ws-unfold]");
    if (long) { const boards = all(long.closest(".mw-ws-pane")!, "[data-ws-long]"); for (const board of boards) board.hidden = !board.hidden; return; }
    const block = hit("[data-side-block]");
    if (block && hit("[data-side-fold]")) return fold(block, !block.hasAttribute("data-folded"));
    if (block && hit("[data-side-close]")) return bench ? toggleBlock(bench, block.dataset.sideBlock!, false) : fold(block, true);
    const close = hit("[data-ws-close]"), open = hit("[data-ws-open]");
    if (talk && close) return closeRecord(talk, close.dataset.wsClose!);
    if (talk && open) { if (bench && open.classList.contains("mw-task-line")) showPage(bench, "talk"); return openRecord(talk, open.dataset.wsOpen!); }
    if (!bench) return;
    const ask = hit("[data-ws-ask]"), tool = hit("[data-ws-tool]"), page = hit("[data-ws-page]"), directory = hit("[data-ws-directory]"), split = hit("[data-ws-split]");
    if (ask) { showPage(bench, "doc"); one(bench, "[data-ws-decision]")?.scrollIntoView({ block: "nearest" }); }
    if (tool) toggleBlock(bench, tool.dataset.wsTool!);
    if (page) showPage(bench, page.dataset.wsPage!);
    if (directory) { const list = one(bench, ".mw-ws-dir")!; list.hidden = !list.hidden; directory.setAttribute("aria-expanded", String(!list.hidden)); }
    if (split) { const on = split.getAttribute("aria-pressed") !== "true"; split.setAttribute("aria-pressed", String(on)); showPage(bench, one(bench, "[data-ws-page][aria-selected=true]")!.dataset.wsPage!); }
  });
}

// The board's keep-edits specimens (`../catalog-keep-edits.ts`) made to feel real: putting back and swapping back in the
// same slot with the focus staying on the button, the fold that appears only when the text is really cut, the dot that goes once
// you reach its step, the alert's hop and the moments played again. Presentation only; nothing here is a product control.

type KeptLabels = { yours: string; latest: string; put: string; back: string; putName: string; backName: string };

/** Starts a class's animation again, from the beginning. */
function replay(element: Element, name: string): void {
  element.classList.remove(name);
  void (element as HTMLElement).offsetWidth;
  element.classList.add(name);
}

function wash(box: Element): void {
  box.setAttribute("data-craft-new", "field");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) box.removeAttribute("data-craft-new");
}

function swapKept(kept: HTMLElement, button: HTMLElement): void {
  const labels = JSON.parse(kept.dataset.keepLabels ?? "{}") as KeptLabels;
  const pair = kept.closest("[data-keep-pair]");
  const field = pair?.querySelector<HTMLTextAreaElement>("[data-keep-field]");
  const text = kept.querySelector<HTMLElement>(".mw-kept__text");
  if (!field || !text) return;
  const swapped = kept.classList.toggle("is-swapped");
  [field.value, text.textContent] = [text.textContent ?? "", field.value];
  kept.querySelector(".mw-kept__who")!.textContent = swapped ? labels.latest : labels.yours;
  button.querySelector("[data-slot=button-label]")!.textContent = swapped ? labels.back : labels.put;
  button.setAttribute("aria-label", swapped ? labels.backName : labels.putName);
  fitFolds();
  const box = pair?.querySelector("[data-keep-box]");
  if (box) wash(box);
}

/** The way to the rest appears only when the text is really cut, which depends on the width as much as on its length. */
function fitFolds(): void {
  document.querySelectorAll<HTMLElement>(".mw-catalog .mw-kept__more").forEach((more) => {
    const text = more.parentElement?.querySelector<HTMLElement>(".mw-kept__text");
    if (text) more.hidden = !text.classList.contains("is-open") && text.scrollHeight <= text.clientHeight + 1;
  });
}

function foldKept(more: HTMLElement): void {
  const open = more.parentElement?.querySelector(".mw-kept__text")?.classList.toggle("is-open") ?? false;
  more.setAttribute("aria-expanded", String(open));
  more.querySelector("[data-slot=button-label]")!.textContent = (open ? more.dataset.keepClose : more.dataset.keepOpen) ?? "";
  fitFolds();
  // Folding a text that fits takes the way to the rest away, and the focus was on it: it moves to the row's other button.
  if (more.hidden) more.closest(".mw-kept")?.querySelector<HTMLElement>("[data-keep-swap]")?.focus();
}

function moveStep(button: HTMLElement): void {
  button.closest("[data-keep-steps]")?.querySelectorAll("button").forEach((step) => {
    if (step === button) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  });
}

function nudge(press: HTMLElement): void {
  const alert = press.closest(".mw-catalog__specimen")?.querySelector<HTMLElement>("[data-keep-nudge] .mw-alert");
  if (!alert) return;
  replay(alert, "is-nudged");
  alert.querySelector<HTMLElement>(".mw-btn--primary")?.focus();
}

/** Called once by the board script, after the board is on the page. */
export function wireCatalogKeepEdits(): void {
  const board = document.querySelector<HTMLElement>(".mw-catalog");
  if (!board) return;
  board.addEventListener("click", (event) => {
    const origin = event.target as Element;
    const swap = origin.closest<HTMLElement>("[data-keep-swap]");
    if (swap) { const kept = swap.closest<HTMLElement>(".mw-kept"); if (kept) swapKept(kept, swap); return; }
    const more = origin.closest<HTMLElement>("[data-keep-more]");
    if (more) { foldKept(more); return; }
    const step = origin.closest<HTMLElement>("[data-keep-steps] button");
    if (step) { moveStep(step); return; }
    const press = origin.closest<HTMLElement>("[data-keep-press]");
    if (press) { nudge(press); return; }
    const specimen = origin.closest(".mw-catalog__specimen");
    if (origin.closest("[data-keep-replay-rise]")) {
      const alert = specimen?.querySelector("[data-keep-rise] .mw-alert");
      if (alert) { replay(alert, "mw-alert--rise"); }
    } else if (origin.closest("[data-keep-replay-group]")) {
      specimen?.querySelectorAll("[data-keep-group] .mw-kept").forEach((kept) => replay(kept, "mw-kept--rise"));
    } else if (origin.closest("[data-keep-replay-wash]")) {
      const box = specimen?.querySelector("[data-keep-wash]");
      if (box) { box.removeAttribute("data-craft-new"); void (box as HTMLElement).offsetWidth; wash(box); }
    }
  });
  // The wash has played; the attribute comes off so the next one starts clean.
  board.addEventListener("animationend", (event) => {
    if (event.pseudoElement === "::after" && (event.target as Element).getAttribute("data-craft-new") === "field") (event.target as Element).removeAttribute("data-craft-new");
  });
  fitFolds();
  addEventListener("resize", fitFolds);
}

// The board's list-and-detail specimen (`primitives/catalog-skill-packs.ts`) made to feel real: choosing an entry shows its
// detail, which rises in only when the choice changed (never on the first view or a reload); where the room is narrow the list
// gives way to the detail, the focus moves to the detail's title, and 全部技能 goes back to the entry it came from.
// Presentation only; nothing here is a product control.

/** Called once by the board script, after the board is on the page. */
export function wireCatalogSplit(): void {
  document.querySelectorAll<HTMLElement>(".mw-catalog [data-list-detail]").forEach((root) => {
    const picks = () => [...root.querySelectorAll<HTMLButtonElement>("[data-list-pick]")];
    const details = () => [...root.querySelectorAll<HTMLElement>("[data-list-panel]")];
    const list = root.querySelector<HTMLElement>(".mw-list-detail__list");
    root.addEventListener("click", (event) => {
      const origin = event.target as Element;
      if (origin.closest("[data-list-back]")) {
        root.removeAttribute("data-detail");
        picks().find((button) => button.getAttribute("aria-current") === "true")?.focus();
        return;
      }
      const chosen = origin.closest<HTMLButtonElement>("[data-list-pick]");
      if (!chosen) return;
      const key = chosen.dataset.listPick;
      const changed = chosen.getAttribute("aria-current") !== "true";
      picks().forEach((button) => {
        if (button === chosen) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
      });
      details().forEach((detail) => {
        const shown = detail.dataset.listPanel === key;
        detail.hidden = !shown;
        detail.classList.remove("is-entering");
        if (shown && changed) { void detail.offsetWidth; detail.classList.add("is-entering"); }
      });
      root.setAttribute("data-detail", "");
      // One side at a time: the list has gone, so the focus follows to where the person is now reading.
      if (list && getComputedStyle(list).display === "none") details().find((detail) => !detail.hidden)?.querySelector<HTMLElement>("h3")?.focus();
    });
    root.addEventListener("animationend", (event) => {
      if ((event.target as Element).matches("[data-list-panel]")) (event.target as Element).classList.remove("is-entering");
    });
  });
}

// The board's AI kit specimen (`primitives/catalog-capability-packs.ts`) made to feel real, on top of the list-and-detail wiring
// (`catalog-skill-packs.ts`, which chooses a pack): an entry inside a pack opens in the pack's place under the third-level trail,
// rising in as another entry does; the focus moves to its title; 回到「包」 shows the pack again with the focus on the row that
// opened the entry. Presentation only; nothing here is a product control.

export function wireCatalogCapabilityPacks(): void {
  installAnchoredMenu();
  document.querySelectorAll<HTMLElement>(".mw-catalog [data-list-detail][data-sticky-detail]").forEach((root) => {
    let opener: HTMLElement | null = null;
    const panels = () => [...root.querySelectorAll<HTMLElement>("[data-list-panel]")];
    const show = (key: string | undefined) => panels().forEach((panel) => {
      const shown = panel.dataset.listPanel === key;
      panel.hidden = !shown;
      panel.classList.remove("is-entering");
      if (shown) { void panel.offsetWidth; panel.classList.add("is-entering"); }
    });
    root.addEventListener("click", (event) => {
      const origin = event.target as Element;
      const open = origin.closest<HTMLElement>("[data-list-open]");
      if (open) {
        opener = open;
        show(open.dataset.listOpen);
        panels().find((panel) => !panel.hidden)?.querySelector<HTMLElement>("h3")?.focus();
        return;
      }
      if (!origin.closest("[data-list-up]")) return;
      show(root.querySelector<HTMLElement>("[data-list-pick][aria-current='true']")?.dataset.listPick);
      if (opener?.isConnected) opener.focus();
      else panels().find((panel) => !panel.hidden)?.querySelector<HTMLElement>("h3")?.focus();
      opener = null;
    });
  });
}

// The board's live specimens for a list and its open item: the stage at its three widths, the bar for several selected rows,
// and rows that change places. Presentation only: nothing here is the product's own wiring.

function wireStages(): void {
  for (const demo of document.querySelectorAll<HTMLElement>("[data-stage-demo]")) {
    const frame = demo.querySelector<HTMLElement>("[data-stage-demo-frame]"), stage = demo.querySelector<HTMLElement>("[data-stage-list-detail]");
    const px = demo.querySelector<HTMLElement>("[data-stage-demo-px]"), bar = demo.querySelector<HTMLElement>("[data-stage-demo-bar] h1");
    if (!frame || !stage) continue;
    if (px) new ResizeObserver(() => { px.textContent = Math.round(frame.getBoundingClientRect().width) + "px"; }).observe(frame);
    const single = () => stage.getBoundingClientRect().width < 680;
    const toggleList = () => {
      if (single()) return;
      if (stage.dataset.detailMode === "focus") stage.toggleAttribute("data-list-open");
      else stage.toggleAttribute("data-list-collapsed");
    };
    demo.addEventListener("click", (event) => {
      const target = event.target as Element;
      const width = target.closest<HTMLElement>("[data-stage-demo-width]");
      if (width) { frame.style.inlineSize = `min(100%, ${width.dataset.stageDemoWidth}px)`; return; }
      const row = target.closest<HTMLElement>("[data-stage-demo-open]");
      if (row) {
        for (const other of stage.querySelectorAll(".mw-dir-row")) other.classList.toggle("is-selected", other === row);
        if (bar) bar.textContent = row.dataset.stageDemoOpen ?? "";
        stage.dataset.stageView = "detail";
        return;
      }
      if (target.closest("[data-stage-back]")) {
        // On a split stage whose list was folded, the way back unfolds it; everywhere else it returns to the list.
        if (stage.hasAttribute("data-list-collapsed") && !single()) stage.removeAttribute("data-list-collapsed");
        else { stage.dataset.stageView = "list"; stage.removeAttribute("data-list-open"); }
        stage.querySelector<HTMLElement>(".mw-dir-row.is-selected")?.focus({ preventScroll: true });
        return;
      }
      if (target.closest("[data-stage-list-toggle]")) toggleList();
    });
    demo.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "\\") { event.preventDefault(); toggleList(); }
    });
  }
}

function wireSelection(): void {
  for (const demo of document.querySelectorAll<HTMLElement>("[data-select-demo]")) {
    const list = demo.querySelector<HTMLElement>('[role="listbox"]'), bar = demo.querySelector<HTMLElement>("[data-selection-bar]");
    if (!list || !bar) continue;
    const count = bar.querySelector<HTMLElement>("[data-selection-count]");
    const rows = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    const keyOf = (row: HTMLElement) => row.dataset.selectKey!;
    const selected = new Set(rows.filter(row => row.getAttribute("aria-selected") === "true").map(keyOf));
    bindListboxSelection(list, {
      selected, keyOf, bar, clearSelector: "[data-selection-clear]",
      onChange(picked) {
        for (const row of rows) row.classList.toggle("is-selected", selected.has(keyOf(row)));
        if (count && picked.length) count.textContent = say("workbench.catalog-board.st.select-count", { n: picked.length });
        bar.hidden = !picked.length;
      },
    });
  }
}

function wireReflow(): void {
  for (const demo of document.querySelectorAll<HTMLElement>("[data-reflow-demo]")) {
    const list = demo.querySelector<HTMLElement>("[data-reflow-list]"), fresh = demo.querySelector<HTMLTemplateElement>("[data-reflow-new]");
    if (!list || !fresh) continue;
    const first = list.innerHTML;
    demo.addEventListener("click", (event) => {
      const target = event.target as Element, row = target.closest<HTMLElement>("[data-reflow-row]");
      if (target.closest("[data-reflow-remove]") && row) reflow(list, () => row.remove());
      else if (target.closest("[data-reflow-top]") && row) reflow(list, () => list.prepend(row));
      else if (target.closest("[data-reflow-add]")) reflow(list, () => list.prepend(fresh.content.cloneNode(true)));
      else if (target.closest("[data-reflow-reset]")) reflow(list, () => { list.innerHTML = first; });
    });
  }
}

export function wireCatalogStage(): void {
  wireStages();
  wireSelection();
  wireReflow();
}

// The 组装 chapter's reading: for every stage the board marks, how many framed boxes, shadows, buttons, characters, text
// colours and type sizes are in sight, set beside the budget a screen keeps. A reading, not a gate.
type Limits = Record<string, number>;

const opaque = (colour: string): boolean => {
  if (colour.includes("transparent")) return false;
  const parts = /rgba?\(([^)]+)\)/u.exec(colour)?.[1]?.split(/[ ,/]+/u).filter(Boolean);
  return !parts || parts.length < 4 || Number(parts[3]) > 0.02;
};

function measure(stage: HTMLElement): Limits {
  const colours = new Set<string>(), sizes = new Set<string>();
  let boxes = 0, shadows = 0, buttons = 0, chars = 0;
  for (const el of stage.querySelectorAll<HTMLElement>("*")) {
    if (el.closest("svg") || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) continue;
    const style = getComputedStyle(el);
    const edges = (["Top", "Right", "Bottom", "Left"] as const).filter(side =>
      parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== "none" && opaque(style[`border${side}Color`])).length;
    if (edges >= 3) boxes++;
    if (style.boxShadow !== "none") shadows++;
    if (el.matches("button, [role=button], a.mw-btn")) buttons++;
    const own = [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent?.trim() ?? "").join("");
    if (own) { chars += own.length; colours.add(style.color); sizes.add(style.fontSize); }
  }
  return { boxes, shadows, buttons, chars, colors: colours.size, sizes: sizes.size };
}

export function wireCatalogBudget(): void {
  const readouts = document.querySelectorAll<HTMLElement>("[data-budget-readout]");
  if (!readouts.length) return;
  for (const readout of readouts) {
    const stage = readout.parentElement?.querySelector<HTMLElement>("[data-budget-stage]");
    if (!stage) continue;
    const limits = JSON.parse(readout.dataset.budgetLimits!) as Limits;
    const labels = JSON.parse(readout.dataset.budgetLabels!) as Record<string, string>;
    const read = () => {
      const counts = measure(stage);
      readout.replaceChildren(...Object.entries(limits).map(([key, limit]) => {
        const item = document.createElement("span"), count = document.createElement("b");
        item.textContent = labels[key]!;
        item.dataset.budgetKey = key;
        count.textContent = String(counts[key]);
        item.toggleAttribute("data-over", counts[key]! > limit);
        item.append(count);
        return item;
      }));
    };
    new ResizeObserver(read).observe(stage);
    const watch = new MutationObserver(read);
    watch.observe(document.documentElement, {
      attributes: true, attributeFilter: ["data-resolved-theme", "data-ui-skin", "data-skin", "data-theme"],
    });
    watch.observe(document.body, { attributes: true, attributeFilter: ["data-ui-skin"] });
  }
}

// The 展示逻辑 chapter's two live specimens: a load that shows nothing for a quarter of a second, and a long list that keeps its
// first five in sight. Presentation only.
type ShowMore = (list: HTMLElement, options: { key: string; label: string; limit?: number; keep?: string }) => void;
const SILENT_MS = 250;

export function wireCatalogDisplay(): void {
  for (const stage of document.querySelectorAll<HTMLElement>("[data-display-load]")) {
    const list = stage.querySelector<HTMLElement>("[data-display-load-list]"), skeleton = stage.querySelector<HTMLTemplateElement>("[data-display-load-skeleton]");
    const clock = stage.querySelector<HTMLElement>("[data-display-load-clock]");
    if (!list || !skeleton) continue;
    const rows = list.innerHTML;
    let run = 0;
    stage.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-display-load-run]");
      if (!button) return;
      const took = Number(button.dataset.displayLoadRun), mine = ++run;
      list.setAttribute("aria-busy", "true");
      if (clock) clock.textContent = "";
      // Nothing changes until the wait is worth saying: under a quarter of a second the rows simply stay.
      const waiting = setTimeout(() => { if (mine === run) list.innerHTML = skeleton.innerHTML; }, SILENT_MS);
      setTimeout(() => {
        clearTimeout(waiting);
        if (mine !== run) return;
        list.innerHTML = rows;
        list.setAttribute("aria-busy", "false");
        if (clock) clock.textContent = took + " ms";
      }, took);
    });
  }
  // The shared page script defines `molisShowMore` after this one runs, so the lists are tucked once the page has loaded.
  const tuck = () => {
    const showMore = (globalThis as typeof globalThis & { molisShowMore?: ShowMore }).molisShowMore;
    for (const list of document.querySelectorAll<HTMLElement>("[data-display-more]")) {
      showMore?.(list, { key: "catalog-display-more", label: list.dataset.displayMoreLabel ?? "{n}", keep: "[data-failed]" });
    }
  };
  if (document.readyState === "complete") tuck();
  else addEventListener("load", tuck, { once: true });
}

// The board binds only its own controls. The one rendered peek moves to the chosen container.
export function wireCatalogPresentation(): void {
  const board = document.querySelector<HTMLElement>(".mw-presentation-board");
  if (!board) return;
  const trigger = board.querySelector<HTMLButtonElement>("[data-presentation-peek]");
  const popover = board.querySelector<HTMLElement>("#presentation-popover");
  const sheet = board.querySelector<HTMLDialogElement>("#presentation-sheet");
  const card = board.querySelector<HTMLElement>("[data-presentation-card]");
  const content = board.querySelector<HTMLTemplateElement>("[data-presentation-peek-template]")?.content.firstElementChild;
  if (!trigger || !popover || !sheet || !card || !(content instanceof HTMLElement)) return;
  const narrow = matchMedia("(max-width: 650px), (pointer: coarse)");
  const opened = () => popover.matches(":popover-open") || sheet.open;
  let anchor: HTMLElement | null = null;
  let returning = false;
  let hover: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (opened()) return;
    anchor?.classList.remove("mw-presentation-board__anchor");
    anchor = null;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
  };
  const close = (focus: boolean) => {
    clearTimeout(hover);
    const previous = anchor;
    returning = true;
    if (sheet.open) sheet.close();
    if (popover.matches(":popover-open")) popover.hidePopover();
    clear();
    if (focus) previous?.focus({ preventScroll: true });
    returning = false;
  };
  const open = (from: HTMLElement, focus: boolean) => {
    const layer = narrow.matches ? sheet : popover;
    if (!opened()) {
      const mount = layer.querySelector("[data-presentation-peek-body]");
      if (!mount) return;
      clear();
      anchor = from;
      anchor.classList.add("mw-presentation-board__anchor");
      mount.append(content);
      trigger.setAttribute("aria-expanded", "true");
      trigger.setAttribute("aria-controls", layer.id);
      if (narrow.matches) sheet.showModal();
      else popover.showPopover();
    }
    if (focus) content.querySelector<HTMLElement>("[data-presentation-action]")?.focus();
  };
  trigger.addEventListener("focus", () => { if (!returning && !narrow.matches) open(trigger, false); });
  trigger.addEventListener("pointerenter", event => {
    if (event.pointerType === "mouse" && !narrow.matches) hover = setTimeout(() => open(trigger, false), 250);
  });
  trigger.addEventListener("pointerleave", () => clearTimeout(hover));
  trigger.addEventListener("click", () => open(trigger, true));
  popover.addEventListener("toggle", clear);
  sheet.addEventListener("cancel", event => { event.preventDefault(); close(true); });
  narrow.addEventListener("change", () => close(false));
  board.addEventListener("click", event => {
    const control = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-presentation-action], [data-dialog-close]") : null;
    if (!control) return;
    const key = control.dataset.presentationAction;
    if (key === "review-message" || key === "review-retry") open(control, true);
    if (key === "close-peek" || control.hasAttribute("data-dialog-close")) {
      event.preventDefault();
      close(true);
    }
    if (key === "show-card") {
      close(false);
      card.focus();
    }
  });
  board.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || !opened()) return;
    if (event.target instanceof Element && event.target.closest("details[open]")) return;
    event.preventDefault();
    close(true);
  });
}
