import { renderChanged } from "./changed-files.js";
import { controls } from "./controls.js";
import { renderCommandRows } from "./command-rows.js";
import { drawEnvironmentReadiness } from "./configuration.js";
import { following, holdPlace } from "./helpers.js";
import { drawRun } from "./run-block.js";
import { drawRecords } from "./records.js";
import { renderFacts } from "./run-facts.js";
import { renderNextSteps, renderOutcomes, renderPill } from "./run-summary.js";
import type { Page } from "./page.js";
import type { RunView } from "./shapes.js";

/** The words of a round asked for stand last in the conversation, in a block like the round's own, until the round has them. */
function placeOpening(page: Page, all: readonly RunView[]): boolean {
  const { refs, s, turns } = page, words = refs.inputReceipts.opening(s.current, all, Boolean(s.lastData?.session.queued));
  let block = turns.querySelector<HTMLElement>(":scope > [data-coding-opening]");
  if (!words) { block?.remove(); return false; }
  if (!block) { block = document.createElement("section"); block.dataset.codingOpening = ""; }
  if (block.firstElementChild !== words) block.replaceChildren(words);
  if (turns.lastElementChild !== block) turns.append(block);
  return true;
}

/** An empty session shows the welcome with its suggestions and current workspace readiness; the first words sent take it away. */
function welcome(page: Page, all: readonly RunView[], opening: boolean) {
  const { input, q, root, s, turns } = page;
  // One whose rounds could not be read is not an empty one.
  const showWelcome = !all.length && !opening && !s.lastData?.unreadable && !turns.querySelector("[data-coding-saved-history]");
  // Start at the welcome heading even when the input grows. Follow the tail once the first round arrives.
  if (showWelcome && !turns.hasAttribute("data-coding-welcoming")) {
    s.follow.release();
    turns.scrollTop = 0;
  } else if (!showWelcome && turns.hasAttribute("data-coding-welcoming") && (opening || all.length)) s.follow.resume();
  turns.toggleAttribute("data-coding-welcoming", showWelcome);
  if (!showWelcome) {
    root.querySelector("[data-coding-welcome]")?.remove();
    turns.querySelector(":scope > [data-coding-prep]")?.remove();
  } else {
    if (!root.querySelector("[data-coding-welcome]")) {
      turns.append(q<HTMLTemplateElement>("[data-coding-welcome-template]").content.cloneNode(true));
      const name = root.dataset.codingWorkspaceName;
      if (name) turns.querySelectorAll("[data-coding-welcome-workspace]").forEach(node => { node.textContent = name; });
    }
  }
  turns.querySelectorAll<HTMLButtonElement>("[data-coding-prompt]").forEach(button => { button.disabled = Boolean(input.value.trim()); });
}

/** The block of a round in the conversation, made at its place when it is new. */
function blockOf(page: Page, run: RunView, all: readonly RunView[]): HTMLElement {
  const { turns } = page, blocks = [...turns.children] as HTMLElement[];
  let block = blocks.find(node => node.dataset.run === run.ref.run_id);
  if (block) return block;
  block = document.createElement("section");
  block.dataset.run = run.ref.run_id;
  block.dataset.runIndex = String(all.indexOf(run));
  page.s.roundSizes.observe(block);
  const after = ([...turns.querySelectorAll(":scope > [data-run]")] as HTMLElement[]).find(node => Number(node.dataset.runIndex) > all.indexOf(run));
  turns.insertBefore(block, after || null);
  return block;
}

/**
 * runs: the rounds to (re)draw, a contiguous stretch. all: the whole session in order, where rounds that are not
 * loaded are summaries. Numbering and "latest" are always read against the whole session.
 */
export function renderRuns(page: Page, runs: readonly RunView[], all: readonly RunView[] = runs) {
  const { q, s } = page;
  holdPlace(page, () => {
    welcome(page, all, placeOpening(page, all));
    for (const run of runs) drawRun(page, blockOf(page, run, all), run, all);
    renderCommandRows(page, all);
    renderNextSteps(page, all);
    renderOutcomes(page, all);
    s.lastRun = all.at(-1) || null;
    renderChanged(page);
    drawEnvironmentReadiness(page, s.state.environment_readiness, new Set(runs.map(run => run.ref.run_id)));
    renderFacts(page, all);
    renderPill(page);
    if (s.records.length) drawRecords(page);
  });
  q("[data-coding-latest]").hidden = Boolean(s.reportRun) || following(page);
  controls(page);
}
