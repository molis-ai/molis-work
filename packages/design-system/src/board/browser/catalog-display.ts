/// <reference lib="dom" />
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
