import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { buildCodeIntelligenceHtml } from "../../page/code-intelligence-parts.js";
import { skillLine } from "../run-parts.js";
import { el } from "../dom.js";
import { changesBlock, changesRow } from "./boundary.js";
import { readChangeTally } from "./change-tally.js";
import { renderChanged } from "./changed-files.js";
import { showReviews } from "./helpers.js";
import { offerApproval } from "./report.js";
import { runPrep } from "./prep-fold.js";
import { renderQuestions } from "./questions.js";
import { groupEntries, type Group } from "./run-entries.js";
import { turnNode } from "./run-turn.js";
import type { Page } from "./page.js";
import type { RunView } from "./shapes.js";
import { planProposalCard } from "../plans.js";
import { planKey } from "../shapes.js";
import { subtaskDescription } from "../subtask-words.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Where a round's plan stands among the rounds that came after it. */
interface GraphStand {
  readonly entry: Page["s"]["planEntries"][number] | undefined;
  /** A later round works on the same plan: it names it, this one does not. */
  readonly laterOnSameGraph: boolean;
  /** The latest plan round keeps its plan open to change when only ended conversation rounds came after it. */
  readonly latest: boolean;
}

function graphStand(page: Page, run: RunView, all: readonly RunView[]): GraphStand {
  const { s } = page, entryOf = (item: RunView) => s.planEntries.find(entry => entry.run_id === item.ref.run_id);
  const entry = entryOf(run), plan = planKey(entry?.board), later = all.slice(all.indexOf(run) + 1);
  return {
    entry,
    laterOnSameGraph: Boolean(plan) && later.some(item => planKey(entryOf(item)?.board) === plan),
    latest: Boolean(entry?.board) && later.every(item => isTerminalOrReconcilingAgentPhase(item.phase) && !entryOf(item)),
  };
}

/** The node of each entry of a round, in the order they are shown. */
function entryNodes(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], groups: readonly Group[]): HTMLElement[] {
  const { s } = page, { timeline, turnChanges } = page.refs, ordered: HTMLElement[] = [];
  const lastActivity = groups.filter(group => group.kind === "activity").at(-1);
  const skillsHtml = skillLine(run.ref.run_id, run.skill_picks);
  let skills = block.querySelector<HTMLElement>(":scope > [data-coding-skills]");
  if (!skillsHtml) { skills?.remove(); skills = null; }
  for (const entry of groups) {
    if (entry.kind === "turn") {
      // The Skills the round used sit right above its first reply (SKL-11); the shell's panel opens from the line's buttons.
      if (entry.value.kind === "assistant" && skillsHtml && !ordered.some(node => node === skills)) {
        skills ??= el("div", "", "coding-round-skills");
        skills.dataset.codingSkills = "";
        if (skills.dataset.html !== skillsHtml) { skills.dataset.html = skillsHtml; skills.innerHTML = skillsHtml; }
        ordered.push(skills);
      }
      ordered.push(turnNode(page, block, entry.value, run, all));
    } else if (entry.kind === "activity") {
      const key = entry.values[0]!.call_id;
      let detail = [...block.querySelectorAll<HTMLElement>("[data-coding-activity]")].find(node => node.dataset.codingActivity === key);
      if (!detail) {
        detail = el("details", "", "coding-activity");
        detail.dataset.codingActivity = key;
      }
      timeline.renderGroup(detail, entry.values, run, entry === lastActivity && run === all.at(-1));
      ordered.push(detail);
    } else if (entry.kind === "changes") {
      ordered.push(changesRow(turnChanges.place(changesBlock(block), entry.value, run, isTerminalOrReconcilingAgentPhase(run.phase) && run === all.at(-1) && !s.recovery && !s.checkpointBusy)));
    } else {
      const key = JSON.stringify([run.ref.run_id, entry.value.pending_id, entry.value.pending_revision]);
      const form = [...block.querySelectorAll<HTMLElement>("[data-coding-question]")].find(node => node.dataset.questionKey === key);
      if (form) ordered.push(form);
    }
  }
  return ordered;
}

/** What the round was prepared with sits right under the task, folded to one line once the answer starts (prep-fold.ts). */
function placePrep(page: Page, block: HTMLElement, run: RunView, ordered: HTMLElement[], last: boolean) {
  const fold = runPrep(page, block, run, last);
  if (!fold) return;
  const userIdx = ordered.findIndex(node => node.dataset.kind === "user");
  ordered.splice(userIdx >= 0 ? userIdx + 1 : 0, 0, fold);
}

/**
 * A box drawn from HTML under the person's request, after the last of `after` already placed; kept across redraws, so a fold the
 * person opened or closed stays as they left it. No HTML removes it.
 */
function placeBox(block: HTMLElement, ordered: HTMLElement[], attr: string, className: string, html: string, after: readonly string[]) {
  let box = block.querySelector<HTMLElement>(`:scope > [${attr}]`);
  if (!html) { box?.remove(); return; }
  if (!box || box.tagName !== "DIV") {
    box?.remove();
    box = el("div", "", className);
    box.setAttribute(attr, "");
  }
  if (box.dataset.html !== html) {
    box.dataset.html = html;
    box.innerHTML = html;
  }
  ordered.splice(Math.max(ordered.findIndex(node => node.dataset.kind === "user"), ...after.map(name => ordered.findIndex(node => node.hasAttribute(name)))) + 1, 0, box);
}

const PREP = "data-coding-prep", CODE = "data-coding-code-intel-box";

/** One quiet line of the round that leads to a record of it; kept while it says the same. */
function placeLine(block: HTMLElement, ordered: HTMLElement[], attr: string, at: number, parts: readonly (string | HTMLElement)[], said: string) {
  let line = block.querySelector<HTMLElement>(`:scope > [${attr}]`);
  if (!parts.length) { line?.remove(); return; }
  if (!line) { line = el("p", "", "coding-round-line"); line.setAttribute(attr, ""); }
  if (line.dataset.said !== said) { line.dataset.said = said; line.replaceChildren(...parts); }
  ordered.splice(at, 0, line);
}

/** A control in such a line. */
function lineLink(label: string, data: Record<string, string>) {
  const link = el("button", label, "mw-btn mw-btn--link");
  link.type = "button";
  Object.assign(link.dataset, data);
  return link;
}

/**
 * The plan a round carries out is named under its task, and the subtasks it handed out after the step that sent them. How far either
 * has got is on the task board alone; a plan's own version that cannot be read says so here, and the draft never stands in for it.
 */
function placeCards(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], ordered: HTMLElement[], stand: GraphStand) {
  const { s } = page, last = run === all.at(-1), entry = stand.laterOnSameGraph ? undefined : stand.entry;
  placePrep(page, block, run, ordered, last);
  // Which languages the round could understand sits under its prep: one fold, open only when something is not ready (A4).
  placeBox(block, ordered, CODE, "", buildCodeIntelligenceHtml(run.frozen?.code_intelligence), [PREP]);
  const title = entry?.plan?.content.title ?? "", problem = entry?.error || entry?.board_error || "";
  const under = Math.max(...["user", PREP, CODE].map(name => ordered.findIndex(node => name === "user" ? node.dataset.kind === name : node.hasAttribute(name)))) + 1;
  placeLine(block, ordered, "data-coding-round-plan", under, !entry ? [] : problem ? [problem] : [uiText.text("coding.records.plan"), lineLink(title, { codingPlanRecord: run.ref.run_id, title })], problem || title);
  const group = s.subagentGroups.find(found => found.run_id === run.ref.run_id), children = group?.children ?? [];
  const sent = ordered.map(node => node.classList.contains("coding-activity") && Boolean(node.querySelector('[data-kind="dispatch-subagent"]'))).lastIndexOf(true);
  const names = children.map(child => subtaskDescription(child.task).trim().split("\n")[0]!);
  placeLine(block, ordered, "data-coding-handed", sent >= 0 ? sent + 1 : ordered.length, group?.error ? [group.error]
    : children.length ? [uiText.text("coding.records.handed"), ...children.map((child, index) => lineLink(names[index]!, { codingChildConversation: child.subagent_id }))] : [], group?.error || JSON.stringify([children.map(child => child.subagent_id), names]));
}

/** The supplement on its way shows after the round it goes to, until the round's own record has it; after that, the tray of what is still open. */
function placeTray(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[], ordered: HTMLElement[]) {
  const { host, s, turns } = page, { inputReceipts } = page.refs, last = run === all.at(-1);
  const sending = last ? inputReceipts.bubble(s.current, run) : null;
  const waiting = last ? host.receipts.tray(turns, s.queuedInputs, { run_id: run.ref.run_id }, inputReceipts.act(s.current, run.ref.run_id)) : null;
  for (const node of [sending, waiting]) if (node) ordered.push(node);
  for (const node of block.querySelectorAll(":scope > .is-sending,:scope > .mw-tray")) if (node !== sending && node !== waiting) node.remove();
}

/** Puts in only the entries that are missing or misplaced: polling keeps open tools and a focused question form intact. */
function settle(block: HTMLElement, ordered: readonly HTMLElement[]) {
  let cursor = block.firstElementChild;
  for (const node of ordered) {
    if (node !== cursor) block.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  }
}

/** The pending decision sits where the work stopped; the Host renders it and owns the decision. */
function placeReview(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[]) {
  const { s } = page;
  let inline = block.querySelector<HTMLElement>(":scope > [data-coding-inline-review]");
  if (run !== all.at(-1) || run.phase !== "awaiting-review") {
    inline?.remove();
    return;
  }
  // Asked again when the round waits on something else, or the session was read again; not for every redraw of the round.
  const asked = JSON.stringify([run.ref.run_id, run.activity.filter(item => item.state === "started").map(item => item.call_id)]);
  const known = Boolean(inline) && s.reviewsOf === asked;
  s.reviewsOf = asked;
  if (!inline) {
    inline = el("div", "", "coding-inline-review");
    inline.dataset.codingInlineReview = "";
  }
  const footer = block.querySelector(":scope > .coding-run-footer");
  if (inline.nextElementSibling !== footer || inline.parentElement !== block) block.insertBefore(inline, footer);
  if (known) return;
  const signal = s.viewSignal, target = inline;
  void Promise.resolve(showReviews(page, target, [run.ref], s.runtimeSessionId)).then(() => {
    if (!signal?.aborted) offerApproval(page, target);
  });
}

/** While the model is still writing its latest reply, a caret marks the end of that text — and only that text. */
function markWriting(run: RunView, all: readonly RunView[], groups: readonly Group[], ordered: readonly HTMLElement[]) {
  const tail = groups.at(-1), writing = run === all.at(-1) && ["starting", "running"].includes(run.phase) && tail?.kind === "turn" && tail.value.kind === "assistant";
  ordered.forEach((node, at) => {
    if (node.classList.contains("coding-turn")) node.classList.toggle("is-writing", writing && at === ordered.length - 1);
  });
}

/** Draws one round in its block: the entries in their order, then what hangs off them. */
export function drawRun(page: Page, block: HTMLElement, run: RunView, all: readonly RunView[]) {
  const { s } = page, { renderCards, timeline } = page.refs;
  block.toggleAttribute("data-live", !isTerminalOrReconcilingAgentPhase(run.phase));
  renderQuestions(page, block, run);
  const groups = groupEntries(run), ordered = entryNodes(page, block, run, all, groups), stand = graphStand(page, run, all);
  placeCards(page, block, run, all, ordered, stand);
  const cards = renderCards(block, run);
  if (cards) ordered.push(cards);
  markWriting(run, all, groups, ordered);
  const proposal = planProposalCard(run, block.querySelector(":scope > .coding-plan-proposal"));
  if (proposal) ordered.push(proposal);
  for (const detail of block.querySelectorAll(":scope > [data-coding-activity]")) if (!ordered.includes(detail as HTMLElement)) detail.remove();
  placeTray(page, block, run, all, ordered);
  settle(block, ordered);
  placeReview(page, block, run, all);
  const settled = !s.recovery && !s.checkpointBusy, last = run === all.at(-1);
  // Only the revision recorded when the round started names what it tested; the current HEAD may have moved.
  const drawFooter = (targetBlock: HTMLElement, targetRun: RunView, runs: readonly RunView[], isSettled: boolean) => {
    const rev = targetRun.code_revision ?? null, isLast = targetRun === runs.at(-1);
    timeline.renderFooter(targetBlock, rev ? { ...targetRun, code_revision: rev } : targetRun, runs.indexOf(targetRun), isLast && (targetRun.phase === "reconcile-required" || isSettled), !isLast && stand.latest && isSettled);
  };
  drawFooter(block, run, all, settled);
  // The newest round's line also says how many lines it added and removed; the count is read once and the line drawn again.
  if (last) readChangeTally(page, run, () => {
    const runs = page.s.allRuns, live = runs.at(-1);
    if (!live || live.ref.run_id !== run.ref.run_id) return;
    const liveBlock = block.isConnected ? block : page.turns.querySelector<HTMLElement>(`:scope > [data-run="${CSS.escape(live.ref.run_id)}"]`);
    if (liveBlock) drawFooter(liveBlock, live, runs, !page.s.recovery && !page.s.checkpointBusy);
    renderChanged(page);
  });
}
