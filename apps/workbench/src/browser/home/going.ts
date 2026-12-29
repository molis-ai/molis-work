import { BACKGROUND_TASK_DONE_STATES } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { taskStopped } from "@molis-ai/molis-work-contracts/services/work-line";
import { escapeHtml as e, format, renderFirstPageSection, renderStateRing, say } from "@molis-ai/molis-work-plugin-sdk/ui";

// 「进行中的对话」 on the home: what was handed over and has not ended, from the one read of the page's own task table (`attention-store.ts`).
// The bar and the page of matters draw from the same rows, so the three never say different things, and drawing it asks nobody anything.

/** What stands on the page, what waits for the person first and then the latest. */
export const goingTasks = (tasks: readonly BackgroundTaskRow[] | undefined): BackgroundTaskRow[] =>
  (tasks ?? []).filter(task => !BACKGROUND_TASK_DONE_STATES.has(task.state)).sort((a, b) => Number(taskStopped(b)) - Number(taskStopped(a)) || b.updated_at.localeCompare(a.updated_at));

const word = (key: string, count?: number): string => say.text({ owner: "workbench", key, ...(count === undefined ? {} : { args: [{ name: "count", kind: "number" as const, number: count }] }) });

function rowHtml(task: BackgroundTaskRow): string {
  const waits = taskStopped(task), at = new Date(task.updated_at), today = at.toDateString() === new Date().toDateString();
  // What it waits on, in its owner's words; the question itself where it asks one.
  const said = waits && task.decisions[0]?.ask || task.step?.text || (waits ? word("workbench.home.word.waiting") : "");
  const name = `<span class="home-going__name">${e(task.title)}</span>`;
  return `<div class="home-going${waits ? " is-waiting" : ""}" data-home-going="${e(task.id)}">${renderStateRing({ state: task.state, size: 16 })}<div class="home-going__said">${
    task.open ? `<button type="button" class="mw-first-page__link" data-home-control="going:${encodeURIComponent(task.id)}">${name}</button>` : name}${said ? `<small>${e(said)}</small>` : ""}</div><time datetime="${e(task.updated_at)}">${
    e(format.date(task.updated_at, today ? "time" : "month-day"))}</time></div>`;
}

export function goingHtml(tasks: readonly BackgroundTaskRow[], title: string, count: number, opened: boolean): string {
  if (!tasks.length) return "";
  const rows = opened ? tasks : tasks.slice(0, count), more = tasks.length - rows.length;
  const fold = more > 0 ? { key: "more:platform:going", label: word("workbench.home.since-more", more) } : tasks.length > count ? { key: "less:platform:going", label: word("workbench.home.show-less") } : null;
  return renderFirstPageSection({ title, attrs: { "data-home-group": "going" }, body: `<div class="home-rows">${rows.map(rowHtml).join("")}</div>${
    fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${fold.key}" aria-expanded="${opened}">${e(fold.label)}</button></p>` : ""}` });
}
