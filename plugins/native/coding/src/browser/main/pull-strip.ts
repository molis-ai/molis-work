import { format, icon, renderStateRing, type StateRingState, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page } from "./page.js";

/** What Coding reads of Git's `git.pulls.here`: which pull request the folder's branch belongs to, as Git last read it. */
interface PullHere {
  /** Where Git opens it: its surface, and the item there. */
  readonly surface: string; readonly item_id: string; readonly number: number; readonly title: string; readonly open_threads: number;
  /** What stands between it and its merge, as Git's own page has it. */
  readonly state: string;
  readonly checks: { readonly failed: number } | null;
  /** The account may not read the checks. */
  readonly checks_unreadable: boolean;
  /** More was pushed on top of the commit GitHub's answer was about. */
  readonly moved: boolean;
  readonly read_at: string;
}
interface Shown { readonly element: HTMLButtonElement; key: string; at: number; pull: PullHere | null }
const strips = new WeakMap<Page, Shown>();
/** Reading it takes a look at the folder's branch, not at GitHub; within one round it is not looked at more often. */
const FRESH_MS = 15_000;
/** Git is off, or not there: what it said last is not said any more. */
const GONE = new Set(["actions.unavailable", "actions.missing", "actions.forbidden", "actions.plugin_disabled", "actions.plugin_unavailable", "actions.plugin_permission", "actions.provider_stopped", "git.workspace_unavailable"]);

const STATES: Readonly<Record<string, readonly [StateRingState, () => string]>> = {
  changes: ["answer", () => uiText("coding.pull.changes")],
  conflict: ["answer", () => uiText("coding.pull.conflict")],
  behind: ["answer", () => uiText("coding.pull.behind")],
  review: ["answer", () => uiText("coding.pull.review")],
  running: ["running", () => uiText("coding.pull.running")],
  ready: ["done", () => uiText("coding.pull.ready")],
  draft: ["waiting", () => uiText("coding.pull.draft")],
};
/** The state comes first; the threads are named with whatever it is, and checks nobody could read are never passed over. */
function words({ state, checks, checks_unreadable, open_threads, moved }: PullHere): readonly [StateRingState, readonly string[]] {
  if (moved) return ["waiting", [uiText("coding.pull.moved")]];
  const talk = open_threads ? [uiText("coding.pull.threads", { count: open_threads })] : [], unread = checks_unreadable ? [uiText("coding.pull.unreadable")] : [];
  if (state === "failed") return ["failed", [uiText("coding.pull.failed", { count: checks?.failed ?? 0 }), ...talk]];
  if (state === "threads") return ["answer", [...talk, ...unread]];
  const [ring, said] = STATES[state] ?? ["waiting", () => uiText("coding.pull.waiting")];
  return [ring === "done" && checks_unreadable ? "waiting" : ring, [said(), ...talk, ...unread]];
}

/** Beside the line that names the folder and its branch, while that branch is a pull request's; pressed, Git opens on it beside this page. */
export function pullStripHtml(pull: PullHere): string {
  const [ring, said] = words(pull), dot = "<i></i>";
  return `<strong>#${pull.number}</strong>${renderStateRing({ state: ring, size: 14 })}${said.map(one => `<span>${one}</span>`).join(dot)}${icon("chevron-right")}`;
}

function draw({ element, pull }: Shown): void {
  element.hidden = pull === null;
  if (!pull) return;
  // Read again and again: what says the same is left as it is, its ring turning and a press on it under way.
  const html = pullStripHtml(pull);
  if (element.dataset.drawn !== html) { element.dataset.drawn = html; element.innerHTML = html; }
  element.title = uiText.text("coding.pull.open", { number: pull.number, title: pull.title, time: format.date(pull.read_at, "month-day-time") });
}

/** Reads it again when the conversation, its folder, the branch or its round is another one. A worktree of its own is on a branch of its own. */
export async function followPull(page: Page): Promise<void> {
  const strip = strips.get(page), { s, host } = page;
  if (!strip) return;
  const folder = s.current && !s.worktree ? s.workspaceId : "", key = JSON.stringify([s.current, folder, page.q("[data-coding-workspace-label]").textContent, s.lastRun?.ref.run_id ?? null, s.lastRun?.phase ?? null]);
  if (strip.key === key && Date.now() - strip.at < FRESH_MS) return;
  const moved = strip.key === "" || JSON.parse(strip.key)[1] !== folder;
  strip.key = key; strip.at = Date.now();
  if (moved || !folder) { strip.pull = null; draw(strip); }
  if (!folder || !host.openBeside) return;
  // Without Git there is nothing to say here. Where it only could not answer this once, what it said last stands until it does.
  return host.invokeAction<{ pull: PullHere | null }>({ capability_id: "git.pulls.here" }, { workspace_id: folder }, { readOnly: true }).then(read => read.pull, (error: { code?: unknown }) => GONE.has(String(error?.code)) ? null : strip.pull).then(pull => {
    if (strip.key !== key || !page.lifetime.alive) return;
    strip.pull = pull;
    draw(strip);
  });
}

export function mountPullStrip(page: Page): void {
  const element = document.createElement("button");
  element.type = "button"; element.className = "coding-pull"; element.hidden = true; element.dataset.codingPull = "";
  const where = page.q("[data-coding-workspace-label]"), folder = new MutationObserver(() => void followPull(page));
  where.after(element);
  strips.set(page, { element, key: "", at: 0, pull: null });
  page.lifetime.listen(element, "click", () => { const pull = strips.get(page)?.pull; if (pull) page.host.openBeside?.(pull.surface, pull.item_id, `#${pull.number}`); });
  // The line it stands beside says which folder and branch: once that says something else, so may this.
  page.lifetime.observe(folder, where, { childList: true, subtree: true, characterData: true });
  // Git's page beside this one reads and does things of its own: what it knows by now is asked for as long as this page is looked at.
  page.lifetime.poll(() => { const strip = strips.get(page); if (strip) strip.at = 0; return followPull(page); }, FRESH_MS);
}
