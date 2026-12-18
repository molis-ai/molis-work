import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import { api, sessionPath, status } from "./request.js";
import { renderRuns } from "./runs.js";
import { holdPlace } from "./helpers.js";
import { SESSION_PAGE } from "../../session-window-sizes.js";
import { liveRound } from "../live-round.js";
import type { RunView, SessionData } from "./shapes.js";

/** The round being followed: the stream's latest view of it, how it is drawn, and what ends the following. */
export interface LiveRound {
  readonly run_id: string;
  view?: AgentRunView;
  readonly draw: ReturnType<typeof liveRound>;
  stop: () => void;
}

/** Stops following; the conversation stays as it was last drawn. */
export function stopLive(page: Page) {
  const { s } = page;
  s.live?.stop();
  s.live = null;
}

/** The rounds just read, the followed one as the stream last had it: a read that set out earlier never takes the conversation back. */
export function withLive(page: Page, runs: RunView[]): RunView[] {
  const { live } = page.s, view = live?.view;
  return view ? runs.map(run => run.ref.run_id === live!.run_id ? live!.draw(view, run) : run) : runs;
}

/** Draws the followed round as it is now. */
function drawLive(page: Page, live: LiveRound, view: AgentRunView) {
  const { s } = page, { usageMeter } = page.refs, at = s.windowRuns.findIndex(held => held.ref.run_id === live.run_id);
  if (s.live !== live || at < 0) return;
  const run = live.draw(view, s.windowRuns[at]!);
  s.windowRuns[at] = run;
  s.allRuns = s.allRuns.map(held => held.ref.run_id === live.run_id ? run : held);
  renderRuns(page, [run], s.allRuns);
  if (s.lastData) usageMeter.render(s.lastData, s.lastRun);
}

/**
 * Follows the session's running round over the Host's stream (`host.runs`), which checks the page's access before every frame, and draws it
 * at most once a frame. The round is read again when it ends; a stream that is cut reads it too, and that read follows it again while it
 * still runs, sooner at first and then less often. So does a read that fails: the round goes on whether the page hears of it or not.
 */
export function followLive(page: Page, { session_id: id, runtime_id, runtime_session_id: session_id }: SessionData["session"], run: RunView) {
  const { host, lifetime, s } = page;
  if (!lifetime.visible || !runtime_id || s.live?.run_id === run.ref.run_id) return;
  stopLive(page);
  const live: LiveRound = { run_id: run.ref.run_id, draw: liveRound(), stop: () => undefined }, signal = s.viewSignal;
  let frame = 0;
  s.live = live;
  const unfollow = host.runs.follow({ runtime_id, session_id }, { session_id, run_id: live.run_id }, view => {
    live.view = view;
    s.liveCuts = 0;
    frame ||= lifetime.frame(() => { frame = 0; drawLive(page, live, live.view!); });
  }, ended => {
    if (s.live !== live) return;
    stopLive(page);
    const later = () => void lifetime.delay(Math.min(30_000, 1_000 * 2 ** s.liveCuts++), signal).then(again, () => { /* The page moved on: what it shows next reads for itself. */ });
    const again = async () => { if (s.current === id && !s.live && await readCurrent(page) === "failed" && s.current === id && !s.live) later(); };
    if (ended) void again(); else later();
  });
  live.stop = () => { unfollow(); lifetime.cancelFrame(frame); };
}

/** The bar above the first loaded round: it names how many earlier rounds there are and loads them. */
export function renderEarlier(page: Page) {
  const { lifetime, s, turns } = page, hidden = s.allRuns.findIndex(run => !run.light);
  let bar = turns.querySelector<HTMLButtonElement>(":scope > [data-coding-earlier]");
  if (hidden <= 0) {
    if (bar) {
      const gone = bar;
      s.earlierWatch.unobserve(gone);
      holdPlace(page, () => gone.remove());
    }
    return;
  }
  if (!bar) {
    bar = document.createElement("button");
    bar.type = "button";
    bar.className = "coding-earlier";
    bar.dataset.codingEarlier = "";
    lifetime.listen(bar, "click", () => void loadEarlier(page));
    s.earlierWatch.observe(bar);
  }
  if (turns.firstElementChild !== bar) turns.prepend(bar);
  bar.disabled = s.pageLoading;
  bar.textContent = s.pageLoading ? uiText.text("coding.turns.loading-earlier") : uiText.text("coding.turns.show-earlier", { count: hidden });
}

/** Earlier rounds come back a page at a time as the reader scrolls up; what they were reading stays where it was. */
export async function loadEarlier(page: Page) {
  const { lifetime, s } = page, { subagents } = page.refs, start = s.allRuns.findIndex(run => !run.light);
  if (s.pageLoading || !s.current || start <= 0) return;
  const id = s.current, ticket = s.generation;
  s.pageLoading = true;
  renderEarlier(page);
  try {
    const older = await api<{ runs: readonly RunView[]; taskboard_plans?: typeof s.planEntries; subagents?: typeof s.subagentGroups }>(page, sessionPath(id) + "/runs?before=" + start + "&limit=" + SESSION_PAGE);
    if (s.current !== id || ticket !== s.generation) return;
    older.runs.forEach(run => s.olderViews.set(run.ref.run_id, run));
    s.olderPlanEntries.push(...(older.taskboard_plans || []));
    s.olderSubagents.push(...(older.subagents || []));
    s.allRuns = s.allRuns.map(run => run.light && s.olderViews.get(run.ref.run_id) || run);
    s.planEntries = [...s.olderPlanEntries, ...s.planEntries.filter(entry => !s.olderPlanEntries.includes(entry))];
    s.subagentGroups = [...s.olderSubagents, ...s.subagentGroups.filter(group => !s.olderSubagents.includes(group))];
    // The results panel lists every loaded round's subtasks, so an earlier round's "评价并整合成果" finds its row.
    subagents.update(id, s.subagentGroups);
    // Drawn two rounds a frame, nearest first, so scrolling never waits on a whole page; renderRuns keeps the part being read put.
    const pending = older.runs.map(run => s.olderViews.get(run.ref.run_id)!).reverse();
    while (pending.length) {
      if (s.current !== id || ticket !== s.generation) return;
      renderRuns(page, pending.splice(0, 2).reverse(), s.allRuns);
      if (pending.length) await lifetime.nextFrame();
    }
  } catch (error) {
    if (s.current === id) status(page, { error });
  } finally {
    if (ticket === s.generation) {
      s.pageLoading = false;
      if (s.current === id) renderEarlier(page);
    }
  }
}
