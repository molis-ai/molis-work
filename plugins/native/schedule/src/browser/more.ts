import { scheduleRows } from "./workbench.js";
import { detailOf } from "./dom.js";
import type { SchedulePage } from "./page.js";

const uiText = globalThis.t;

/**
 * 「显示更多」 reads the next page of rows by the list cursor, and adds its rows and details under the ones
 * shown. A task's rows come before the alarms' fold, an alarm's go into it; a row already shown (it moved between pages) is kept once.
 */
async function showMore(page: SchedulePage, button: HTMLButtonElement, retry: () => void): Promise<boolean> {
  const { host, list, workbench } = page, turn = page.refreshing;
  button.disabled = true;
  page.changing += 1;
  // A refresh notice waits while the list is busy, and runs once this read is done (client.ts watches `aria-busy`).
  list.setAttribute("aria-busy", "true");
  try {
    const answer = await host.view.readData({ input: { cursor: button.dataset.scheduleMore ?? "" }, signal: page.scope.signal });
    // A read of the whole page began meanwhile: it draws what is current, and this page would follow an older list.
    if (turn !== page.refreshing || !page.scope.alive || !button.isConnected) { button.disabled = false; return false; }
    const { list: nextList, workspace: nextWorkspace } = scheduleRows(answer, host.pluginId);
    const workspace = workbench.querySelector("[data-schedule-stage-workspace]");
    if (!workspace) throw new Error(uiText.text("schedule.error.refresh"));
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
    return true;
  } catch (error) {
    if (page.scope.signal.aborted) return false;
    button.disabled = false;
    page.failure(error, uiText.text("schedule.error.refresh"), { retry: () => {
      if (turn === page.refreshing && button.isConnected && !button.disabled) retry();
    } });
    return false;
  } finally {
    page.changing = Math.max(0, page.changing - 1);
    list.removeAttribute("aria-busy");
  }
}

/** A directory selection can need the very page the person is already loading. */
export function wireMore(page: SchedulePage) {
  let reading: Promise<boolean> | undefined;
  const next = (button: HTMLButtonElement): Promise<boolean> => reading ??=
    showMore(page, button, () => void next(button)).finally(() => { reading = undefined; });
  page.list.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-schedule-more]");
    if (button && !button.disabled) void next(button);
  });
  return next;
}
