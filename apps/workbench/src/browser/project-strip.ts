import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";

/** Only the names are replaced when the catalog changes. Keep the live editor and the line mounted underneath. */
export function mountProjectStrip(panel: HTMLElement, matters: HTMLElement) {
  const list = panel.querySelector<HTMLElement>(".project-panel-list");
  const actions = panel.querySelector<HTMLElement>("[data-project-actions]");
  if (!list || !actions) return;
  const choose = () => list.querySelector<HTMLButtonElement>("[data-project-choose]")!;
  const picker = () => list.querySelector<HTMLElement>("[data-project-picker]")!;
  const search = () => list.querySelector<HTMLInputElement>("[data-project-find]")!;
  const more = matters.querySelector<HTMLButtonElement>("[data-project-more]")!;
  const filter = () => {
    const needle = search().value.trim().toLocaleLowerCase();
    let any = false;
    for (const row of list.querySelectorAll<HTMLElement>("[data-project-choice]")) {
      row.hidden = !row.querySelector("span")!.textContent.toLocaleLowerCase().includes(needle);
      if (!row.hidden) any = true;
    }
    list.querySelector<HTMLElement>("[data-project-empty]")!.hidden = any;
  };
  const showList = (open: boolean, focus = true) => {
    choose().setAttribute("aria-expanded", String(open));
    picker().hidden = !open;
    matters.hidden = open;
    if (search().value) { search().value = ""; filter(); }
    if (open) list.querySelector<HTMLElement>(".project-picker-items")!.scrollTop = 0;
    if (focus) (open ? search() : choose()).focus({ preventScroll: true });
  };
  const showActions = (open: boolean, focus = true) => {
    actions.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
    if (open) actions.scrollTop = 0;
    if (focus) (open ? actions.querySelector<HTMLElement>("button") : more)?.focus({ preventScroll: true });
  };
  const neighbor = (by: number) => list.querySelector<HTMLAnchorElement>('[data-project-step="' + by + '"]')
    ?? list.querySelector<HTMLAnchorElement>("[data-project-step]");
  list.addEventListener("input", event => { if (event.target === search()) filter(); });
  panel.addEventListener("keydown", event => {
    if (event.defaultPrevented || composing(event)) return;
    if (!actions.hidden) {
      if (event.key === "Escape") { event.preventDefault(); showActions(false); }
      else if (["Tab", "ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        const buttons = [...actions.querySelectorAll<HTMLElement>("button,a")].filter(b => b.checkVisibility());
        const delta = event.shiftKey || event.key === "ArrowUp" ? -1 : 1;
        buttons[(buttons.indexOf(document.activeElement as HTMLElement) + delta + buttons.length) % buttons.length]?.focus();
      }
    } else if (!picker().hidden && event.key === "Escape") {
      event.preventDefault(); showList(false);
    } else if (event.target === search() && (event.key === "Enter" || event.key === "ArrowDown")) {
      event.preventDefault();
      const row = list.querySelector<HTMLElement>("[data-project-choice]:not([hidden])");
      if (event.key === "Enter") row?.click(); else row?.focus();
    } else if (event.target instanceof Element && event.target.closest(".project-strip") && !event.altKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      if (!event.repeat) neighbor(event.key === "ArrowLeft" ? -1 : 1)?.click();
    }
  });
  let swipe: { x: number; y: number; id: number; bar: HTMLElement } | undefined;
  let dragged = false;
  list.addEventListener("pointerdown", event => {
    dragged = false;
    const bar = (event.target as Element).closest<HTMLElement>(".project-strip");
    if (bar && event.isPrimary && event.button === 0 && neighbor(1)) swipe = { x: event.clientX, y: event.clientY, id: event.pointerId, bar };
  });
  list.addEventListener("pointermove", event => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    if (!dragged && Math.abs(event.clientY - swipe.y) > Math.max(7, Math.abs(dx))) { swipe = undefined; return; }
    if (Math.abs(dx) > 8) {
      dragged = true;
      swipe.bar.setPointerCapture(event.pointerId);
      swipe.bar.style.translate = Math.max(-24, Math.min(24, dx / 4)) + "px";
    }
  });
  const release = () => { if (swipe) swipe.bar.style.translate = ""; swipe = undefined; };
  list.addEventListener("pointercancel", release);
  list.addEventListener("pointerup", event => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    release();
    if (dragged && Math.abs(dx) > 42) neighbor(dx < 0 ? 1 : -1)?.click();
  });
  panel.addEventListener("click", event => {
    const target = event.target as Element;
    if (dragged && event.detail && target.closest(".project-strip")) {
      dragged = false; event.preventDefault(); event.stopPropagation(); return;
    }
    if (more.contains(target)) showActions(actions.hidden);
    else if (!actions.hidden) {
      if (actions.contains(target)) return;
      event.preventDefault(); event.stopPropagation(); showActions(false);
    } else if (choose().contains(target)) showList(picker().hidden);
    else if (target.closest("button[data-project-choice]")) showList(false);
  }, true);
  return { reset() { release(); showActions(false, false); showList(false, false); } };
}
