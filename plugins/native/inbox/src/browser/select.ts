import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isActive, keyOf, type InboxPage } from "./page.js";

const uiText = globalThis.t;
const ROW = "[data-inbox-row]";
const DONE = "[data-inbox-done]";

const targetOf = (event: Event) => event.target instanceof Element ? event.target : null;

export function installSelect(page: InboxPage): void {
  const { state, host } = page;
  const { signal } = host.scope;
  const list = page.q("[data-inbox-rows]");
  if (!list) return;

  const renderBatch = (rows: readonly HTMLElement[]) => {
    const bar = page.q("[data-inbox-batch]");
    if (!bar) return;
    bar.hidden = state.picked.size === 0;
    if (bar.hidden) return;
    const picked = rows.map(row => row.dataset.inboxStatus);
    const count = page.q("[data-inbox-batch-count]", bar);
    if (count) count.textContent = uiText.text("inbox.batch.count", { count: state.picked.size });
    // Handling applies to what still waits; opening again to what was handled or ignored.
    for (const button of page.all<HTMLButtonElement>("[data-inbox-batch-action]", bar)) {
      const action = button.dataset.inboxBatchAction;
      button.hidden = action === "open" ? !picked.some(status => !isActive(status)) : action === "clear" ? false : !picked.some(isActive);
    }
  };
  const bar = page.q("[data-inbox-batch]");
  page.paintPicks = bindListboxSelection(list, {
    signal, selected: state.picked, keyOf, action: DONE,
    bar,
    clearSelector: '[data-inbox-batch-action="clear"]',
    open: key => page.open(key, true),
    onChange: renderBatch,
  });
  list.addEventListener("click", event => {
    const row = targetOf(event)?.closest(DONE)?.closest<HTMLElement>(ROW);
    if (row) void page.toggleRow(keyOf(row));
  }, { signal });
  bar?.addEventListener("click", (event) => {
    const button = targetOf(event)?.closest<HTMLButtonElement>("[data-inbox-batch-action]");
    if (!button || button.dataset.inboxBatchAction === "clear") return;
    void page.batch(button.dataset.inboxBatchAction ?? "", button);
  }, { signal });

  installDragKeep(page, list);
}

/**
 * A row's drag slot shows while the row is pointed at or has the keyboard (the stylesheet). The frame draws the handle the person
 * drags over that slot, in the page around this one, so moving onto the handle leaves this document and the row would lose its
 * hover: the row that the pointer left from its slot keeps the slot shown until the pointer is back in this page.
 */
function installDragKeep(page: InboxPage, list: HTMLElement): void {
  const { signal } = page.host.scope;
  let kept: HTMLElement | null = null;
  const release = () => { kept?.classList.remove("is-handle"); kept = null; };
  list.addEventListener("pointerout", (raw) => {
    const event = raw as PointerEvent;
    // Leaving for another element of this document is an ordinary move; only leaving the document itself names no element.
    if (event.relatedTarget) return;
    release();
    for (const slot of page.all("[data-frame-drag-slot]", list)) {
      const box = slot.getBoundingClientRect();
      if (!box.width || event.clientX < box.left - 2 || event.clientX > box.right + 2 || event.clientY < box.top - 2 || event.clientY > box.bottom + 2) continue;
      kept = slot.closest<HTMLElement>(ROW);
      kept?.classList.add("is-handle");
      return;
    }
  }, { signal });
  page.root.addEventListener("pointerover", release, { signal });
}
