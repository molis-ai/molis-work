import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { detailOf } from "./dom.js";
import type { SchedulePage } from "./page.js";
import { readTaskReads } from "./reads.js";

const uiText = globalThis.t;

/**
 * 「显示更多」 reads the next page of rows by the cursor the server drew on the button, and adds its rows and details under the ones
 * shown. A task's rows come before the alarms' fold, an alarm's go into it; a row already shown (it moved between pages) is kept once.
 */
async function showMore(page: SchedulePage, button: HTMLButtonElement): Promise<void> {
  const { host, list, workbench } = page, turn = page.refreshing;
  button.disabled = true;
  page.changing += 1;
  // A refresh notice waits while the list is busy, and runs once this read is done (client.ts watches `aria-busy`).
  list.setAttribute("aria-busy", "true");
  try {
    const html = await host.view.readDocument({ input: { cursor: button.dataset.scheduleMore ?? "" }, signal: host.scope.signal });
    // A read of the whole page began meanwhile: it draws what is current, and this page would follow an older list.
    if (turn !== page.refreshing || !button.isConnected) { button.disabled = false; return; }
    const template = document.createElement("template");
    template.innerHTML = html.trim();
    const nextList = template.content.querySelector("[data-schedule-list]"), nextWorkspace = template.content.querySelector("[data-schedule-stage-workspace]");
    const workspace = workbench.querySelector("[data-schedule-stage-workspace]");
    if (!nextList || !nextWorkspace || !workspace) throw new Error(uiText.text("schedule.error.refresh"));
    const shown = new Set([...list.querySelectorAll<HTMLElement>("[data-schedule-item-wrap]")].map(item => item.dataset.scheduleItemWrap));
    const fresh = (item: HTMLElement) => !shown.has(item.dataset.scheduleItemWrap);
    const fold = list.querySelector<HTMLElement>("[data-schedule-alarms]"), nextFold = nextList.querySelector<HTMLElement>("[data-schedule-alarms]");
    for (const item of nextList.querySelectorAll<HTMLElement>(":scope > [data-schedule-item-wrap]")) if (fresh(item)) (fold ?? button).before(item);
    if (nextFold && fold) {
      fold.append(...[...nextFold.querySelectorAll<HTMLElement>(":scope > [data-schedule-item-wrap]")].filter(fresh));
      const count = fold.querySelector("summary small"), total = nextFold.querySelector("summary small");
      if (count && total) count.textContent = total.textContent;
    } else if (nextFold) button.before(nextFold);
    const empty = workspace.querySelector("[data-schedule-detail-empty]");
    for (const detail of nextWorkspace.querySelectorAll<HTMLElement>("[data-schedule-detail]")) {
      if (detailOf(workspace, detail.dataset.scheduleDetail ?? "")) continue;
      if (empty) workspace.insertBefore(detail, empty); else workspace.append(detail);
    }
    const nextMore = nextList.querySelector("[data-schedule-more]");
    if (nextMore) button.replaceWith(nextMore); else button.remove();
    page.extended = true;
    // The new rows say what their tasks read, as the first page's do.
    void readTaskReads(page);
  } catch (error) {
    if (host.scope.signal.aborted) return;
    button.disabled = false;
    host.showToast(messageOf(error) || uiText.text("schedule.error.refresh"), true);
  } finally {
    page.changing = Math.max(0, page.changing - 1);
    list.removeAttribute("aria-busy");
  }
}

export function wireMore(page: SchedulePage): void {
  page.list.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-schedule-more]");
    if (button && !button.disabled) void showMore(page, button);
  });
}
