/// <reference lib="dom" />
// The board's live specimens for a list and its open item: the stage at its three widths, the bar for several selected rows,
// and rows that change places. Presentation only: nothing here is the product's own wiring.
import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogBrowserSay as say } from "./catalog-say.js";

type Reflow = (list: Element, change: () => void) => void;
const reflow = (list: Element, change: () => void) => {
  const run = (globalThis as typeof globalThis & { molisReflow?: Reflow }).molisReflow;
  if (run) run(list, change); else change();
};

function wireStages(): void {
  for (const demo of document.querySelectorAll<HTMLElement>("[data-stage-demo]")) {
    const frame = demo.querySelector<HTMLElement>("[data-stage-demo-frame]"), stage = demo.querySelector<HTMLElement>("[data-stage-list-detail]");
    const px = demo.querySelector<HTMLElement>("[data-stage-demo-px]"), bar = demo.querySelector<HTMLElement>("[data-stage-demo-bar] h1");
    if (!frame || !stage) continue;
    if (px) new ResizeObserver(() => { px.textContent = Math.round(frame.getBoundingClientRect().width) + "px"; }).observe(frame);
    const toggleList = () => {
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
        if (stage.hasAttribute("data-list-collapsed") && frame.getBoundingClientRect().width >= 680) stage.removeAttribute("data-list-collapsed");
        else { stage.dataset.stageView = "list"; stage.removeAttribute("data-list-open"); }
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
    const refresh = bindListboxSelection(list, {
      selected, keyOf,
      onChange(picked) {
        for (const row of rows) row.classList.toggle("is-selected", selected.has(keyOf(row)));
        if (count && picked.length) count.textContent = say("workbench.catalog-board.st.select-count", { n: picked.length });
        bar.hidden = !picked.length;
      },
    });
    const clear = () => {
      const first = rows.find(row => selected.has(keyOf(row)));
      selected.clear();
      refresh();
      first?.focus();
    };
    bar.querySelector("[data-selection-clear]")?.addEventListener("click", clear);
    bar.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); clear(); }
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
