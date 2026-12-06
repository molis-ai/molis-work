import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  ActionError, assertRunsWindow, bindActionHandler, defineRunDecisionAction, defineRunsOverviewAction, withinRunsWindow,
  type ActionExecutionContext, type ActionHandlerBinding, type RunDecided, type RunDecision, type RunsOverview, type RunsWindow, type ScheduledRun,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOverviewRows } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FeedApplication } from "./application.js";

/**
 * Feed's part in the menu-bar panel (resident-runtime-design §2.1): the sources' next scheduled pulls, and the pulls that came up more
 * than the grace late and were not made (`FeedSourceScheduler.tick` writes those down). 「现在做」 puts the source's next pull back at
 * the time it missed and keeps the decision on that row, as Schedule does: the next tick pulls that slot once on the usual path, even
 * when it comes much later (the computer slept right after the click), and does not ask again; 「跳过」 only marks it. A pull nobody
 * decided on for seven days from its time is skipped on its own (scheduled-runs.ts): its row is left undecided, so it is told apart
 * from the person's 跳过, and it is counted in `expired` instead of listed.
 */
export const missedPullRunId = (sourceId: string, plannedAt: string) => `pull:${sourceId}:${plannedAt}`;
const FEED_SURFACE = "feed";

export const feedRunsActions = {
  overview: defineRunsOverviewAction("feed.runs.overview", 1, "Feed 来源的拉取概况", ["feed:read"], "project"),
  decide: defineRunDecisionAction("feed.runs.decide", 1, "处理错过的拉取", ["feed:read", "feed:write"], "project"),
};

export function feedRunsOverview(feed: FeedApplication, projectId: string, window: RunsWindow): RunsOverview {
  assertRunsWindow(window);
  const upcoming: ScheduledRun[] = feed.sources.list(projectId)
    .flatMap(source => source.enabled && source.status !== "paused" && source.status !== "disconnected" && source.schedule.mode === "interval"
      && source.schedule.enabled && source.schedule.next_pull_at && withinRunsWindow(source.schedule.next_pull_at, window)
      ? [{ run_id: missedPullRunId(source.source_id, source.schedule.next_pull_at), title: source.name || source.source_id,
        due_at: source.schedule.next_pull_at, project_id: projectId, open: { surface: FEED_SURFACE, id: source.source_id }, needs: ["network" as const] }] : [])
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
  // User 12-06 §5.3 ("错过的定时任务不补"): missed pulls are skipped immediately on schedule advance, never queued for catch-up.
  const missed: RunsOverview["missed"] = [];
  const expired = 0;
  // The host page shows this label; the plugin's own words follow the action caller's language, with the old Chinese as a fallback for
  // direct calls that install no text context.
  let title = "Feed 来源";
  try { const word = uiText.text("feed.runs.source-title"); if (word !== "feed.runs.source-title") title = word; } catch { /* direct call has no text context */ }
  return { source: { surface: FEED_SURFACE, title }, upcoming, missed, expired };
}

/**
 * User 12-06 §5.3 ("错过的定时任务不补"): missed pulls are never queued for catch-up, so any decision request reports `gone`.
 */
export function decideMissedPull(_feed: FeedApplication, _projectId: string, _input: RunDecision, _now: Date): RunDecided {
  return { state: "gone" };
}

export function createFeedRunsHandlers(projectId: string, ports: { feed(): FeedApplication; now?(): Date }): ActionHandlerBinding[] {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "这件事不属于这个项目");
  };
  return [
    bindActionHandler(feedRunsActions.overview, (input, caller) => { here(caller); return feedRunsOverview(ports.feed(), projectId, input); }),
    bindActionHandler(feedRunsActions.decide, (input, caller) => { here(caller); return decideMissedPull(ports.feed(), projectId, input, ports.now?.() ?? new Date()); }),
  ];
}

const OPEN_PART = /^[A-Za-z0-9._:-]+$/;

/**
 * Rebuild the overview in the transaction that changed a scheduled or missed pull: each scheduled source's next pull, and each missed
 * pull nobody decided on, nearest to now first.
 * What is expired and what the person was told stays the Home's (`runExpiredUntold`).
 */
export function writeFeedRunRows(rows: PluginOverviewRows, feed: FeedApplication, projectId: string, now: number): void {
  rows.removePrefix("scheduled_run", "pull:");
  const at = new Date(now).toISOString(), title = (name: string, fallback: string) => name.trim() || fallback;
  const open = (sourceId: string) => OPEN_PART.test(sourceId) ? { open: { surface: FEED_SURFACE, id: sourceId } } : {};
  const upcoming = feed.sources.stored(projectId).flatMap(source => {
    const due = source.schedule.mode === "interval" && source.schedule.enabled && source.schedule.next_pull_at;
    return source.enabled && source.status !== "paused" && source.status !== "disconnected" && due && Date.parse(due) > now
      ? [{ row_id: missedPullRunId(source.source_id, due), title: title(source.name, source.source_id), due_at: due, updated_at: at, ...open(source.source_id) }] : [];
  });
  const distance = (due: string) => Math.abs(Date.parse(due) - now);
  const nearest = [...upcoming].sort((a, b) => distance(a.due_at) - distance(b.due_at) || a.row_id.localeCompare(b.row_id));
  for (const entry of nearest) {
    rows.upsert("scheduled_run", { ...entry, needs: ["network"] });
  }
}
