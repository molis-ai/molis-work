import { icon, renderStateRing, type StateRingState, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page } from "./page.js";

/** What Coding reads of Git's `git.pulls.here`: which pull request the folder's branch belongs to, as Git last read it. */
interface PullHere {
  /** Where Git opens it: its surface, and the item there. */
  readonly surface: string; readonly item_id: string; readonly number: number; readonly title: string; readonly open_threads: number;
  readonly checks: { readonly failed: number; readonly running: number; readonly total: number } | null;
  /** The folder has commits GitHub's answer was not about. */
  readonly moved: boolean;
}
interface Shown { readonly element: HTMLButtonElement; key: string; at: number; pull: PullHere | null }
const strips = new WeakMap<Page, Shown>();
/** Reading it takes a look at the folder's branch, not at GitHub; within one round it is not looked at more often. */
const FRESH_MS = 15_000;

function words({ checks, open_threads, moved }: PullHere): readonly [StateRingState, readonly string[]] {
  if (moved) return ["running", [uiText("coding.pull.moved")]];
  const talk = open_threads ? [uiText("coding.pull.threads", { count: open_threads })] : [];
  if (checks?.failed) return ["failed", [uiText("coding.pull.failed", { count: checks.failed }), ...talk]];
  if (checks?.running) return ["running", [uiText("coding.pull.running"), ...talk]];
  return [talk.length ? "answer" : "done", [...(checks?.total ? [uiText("coding.pull.passed")] : []), ...talk]];
}

/** Beside the line that names the folder and its branch, while that branch is a pull request's; pressed, Git opens on it beside this page. */
export function pullStripHtml(pull: PullHere): string {
  const [ring, said] = words(pull), dot = "<i></i>";
  return `<strong>#${pull.number}</strong>${renderStateRing({ state: ring, size: 14 })}${said.map(one => `<span>${one}</span>`).join(dot)}${icon("chevron-right")}`;
}

function draw({ element, pull }: Shown): void {
  element.hidden = pull === null;
  if (!pull) return;
  element.innerHTML = pullStripHtml(pull);
  element.title = uiText.text("coding.pull.open", { number: pull.number, title: pull.title });
}

/** Reads it again when the conversation, its folder, the branch or its round is another one. A worktree of its own is on a branch of its own. */
export function followPull(page: Page): void {
  const strip = strips.get(page), { s, host } = page;
  if (!strip) return;
  const folder = s.current && !s.worktree ? s.workspaceId : "", key = JSON.stringify([s.current, folder, page.q("[data-coding-workspace-label]").textContent, s.lastRun?.ref.run_id ?? null, s.lastRun?.phase ?? null]);
  if (strip.key === key && Date.now() - strip.at < FRESH_MS) return;
  const moved = strip.key === "" || JSON.parse(strip.key)[1] !== folder;
  strip.key = key; strip.at = Date.now();
  if (moved || !folder) { strip.pull = null; draw(strip); }
  if (!folder || !host.openBeside) return;
  // Without Git, or with a folder it cannot read, there is nothing to say here.
  void host.invokeAction<{ pull: PullHere | null }>({ capability_id: "git.pulls.here" }, { workspace_id: folder }).then(read => read.pull, () => null).then(pull => {
    if (strip.key !== key || !page.lifetime.alive) return;
    strip.pull = pull;
    draw(strip);
  });
}

export function mountPullStrip(page: Page): void {
  const element = document.createElement("button");
  element.type = "button"; element.className = "coding-pull"; element.hidden = true; element.dataset.codingPull = "";
  const where = page.q("[data-coding-workspace-label]"), folder = new MutationObserver(() => followPull(page));
  where.after(element);
  strips.set(page, { element, key: "", at: 0, pull: null });
  page.lifetime.listen(element, "click", () => { const pull = strips.get(page)?.pull; if (pull) page.host.openBeside?.(pull.surface, pull.item_id, `#${pull.number}`); });
  // The line it stands beside says which folder and branch: once that says something else, so may this.
  folder.observe(where, { childList: true, subtree: true, characterData: true });
  page.lifetime.signal.addEventListener("abort", () => folder.disconnect(), { once: true });
  page.lifetime.whenVisible(() => { const strip = strips.get(page); if (strip) strip.at = 0; followPull(page); });
}
