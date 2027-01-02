import { CODING_PLUGIN_ID } from "../../contract.js";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, roundChecks, type AgentSavedHistoryRun, type WorkRound, type WriteRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import { bindDiffFolds } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindReadingChanges, bindTakeBack, paintReading, setOriginalReply } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { renderStateRing, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RoundOutcomes } from "../../rounds.js";
import { createRoundReading, roundMenuHtml, spell, type ReadContext, type ReadRun, type StepAnswer } from "../../page/round-reading.js";
import { codingTimelineWords } from "../../page/timeline-words.js";
import { shownChildStep } from "../../shown-round.js";
import { fileChangeHtml, type ChangeData } from "../change-view.js";
import { el } from "../dom.js";
import { subtaskDescription } from "../subagents.js";
import { api, lookedPlaces, sessionPath, status } from "./helpers.js";
import type { Page } from "./page.js";
import { notePrep, prepOf, type RoundPrep } from "./prep-fold.js";
import { helpersIn, waitsForCommit } from "../../round-checks.js";
import { lookAt, unseenWork } from "../../round-look.js";
import { AGENT_LOOK_ANGLES, type AgentLookAngle } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { paintDiffs } from "./results-index.js";
import { replyInHand } from "./run-entries.js";
import type { ActivityView, RunView } from "./shapes.js";
import { changeTally } from "./workspace.js";

/** The setting of the checks this round went by: those of its own folder, which need not be the project's first. */
const checksHref = (page: Page, run_id: string): string => {
  const at = page.s.allRuns.find(run => run.ref.run_id === run_id)?.frozen?.directories, folder = at?.execution.kind === "folder" ? at.execution.workspace_id : at?.default;
  return `/settings/${CODING_PLUGIN_ID}?project=${encodeURIComponent(page.host.projectId())}${folder ? `&checks_folder=${encodeURIComponent(folder)}` : ""}`;
};

/** Where a round stands in its session (`drawRun`): whether it is the newest, and what may be gone on from. */
export interface RoundStand extends Pick<ReadContext, "goesOn" | "planOpen" | "commits" | "asked" | "answered"> { readonly last: boolean }

/** The parts of a round this draws, each kept from its first word to its last: before the answer, under it, and at the reading end while it goes on. */
interface RoundParts { readonly process: HTMLElement; readonly after: HTMLElement; readonly now: HTMLElement }

/** The model is quiet for this long before the round says so. */
const QUIET_AFTER_SECONDS = 20;
const PART = { process: "[data-coding-process]", after: "[data-coding-after]", now: "[data-coding-now]" } as const;

/** What the round's sub-tasks did in its own folder, as far as the page has read it. */
const helpersOf = ({ s }: Page, { ref, frozen }: { readonly ref: { readonly run_id: string }; readonly frozen?: WriteRun["frozen"] }) => helpersIn(frozen?.directory?.canonical_path, s.subagentGroups.find(found => found.run_id === ref.run_id)?.children ?? []);

/** The rounds before it in the conversation with what their sub-tasks did, back to the last the page has only a summary of. */
function earlierOf(page: Page, { ref }: { readonly ref: { readonly run_id: string } }): WorkRound[] {
  const { allRuns } = page.s, before = allRuns.slice(0, Math.max(0, allRuns.findIndex(one => one.ref.run_id === ref.run_id)));
  return before.slice(before.map(one => Boolean(one.light)).lastIndexOf(true) + 1).map(one => ({ run: one, children: helpersOf(page, one) }));
}

/** What a round's checks came to, by everything of it the page has: what is offered under it and what a press then goes by are one judgement. */
export const checksOf = (page: Page, run: WriteRun & { readonly ref: { readonly run_id: string } }) => roundChecks(run, helpersOf(page, run), earlierOf(page, run));

/** What another AI found in the piece of work a round ended, with the rounds before it at hand. */
export const lookOf = (page: Page, run: Pick<RunView, "second_look"> & { readonly ref: { readonly run_id: string }; readonly frozen?: object }) => lookAt<Partial<Pick<RunView, "second_look" | "frozen">>>(run as Partial<RunView>, page.s.allRuns.slice(0, Math.max(0, page.s.allRuns.findIndex(one => one.ref.run_id === run.ref.run_id))));

/** Whether a look the person had asked for at an earlier round's work came to its end after the newest round had begun: the person went on meanwhile, and has read nothing newer. Said once, under the last round of that work. */
function lookCameSince(page: Page, run: RunView): Pick<ReadContext, "lookCame"> {
  const { s } = page, look = lookOf(page, run), newest = s.allRuns.at(-1), ended = look?.deeper?.ended_at ?? (look?.by_person ? look.ended_at : undefined);
  if (!newest?.started_at || ended === undefined || Date.parse(ended) < Date.parse(newest.started_at) || s.allRuns.filter(one => lookOf(page, one) === look).at(-1)?.ref.run_id !== run.ref.run_id) return {};
  return { lookCame: { goesOn: isTerminalAgentPhase(newest.phase) && !s.recovery && !s.checkpointBusy && !s.unsettledWrite } };
}
/** The angles there are to look from: what came before is known only where the folder has a history. */
const anglesFor = ({ code_revision }: { readonly code_revision?: unknown }) => AGENT_LOOK_ANGLES.filter(angle => angle !== "past" || Boolean(code_revision));
/** Picked to begin with: what goes wrong for somebody, rather than how it is written. */
export const PICKED_FIRST: readonly AgentLookAngle[] = ["logic", "rules", "quiet", "tests", "safe"];

/** What a page does with the reading of its rounds: draw them again without disturbing the person, and answer what is pressed in them. */
export function createRoundView(page: Page) {
  const { lifetime, turns } = page, reading = createRoundReading(codingTimelineWords(page.readText));
  /** What became of the steps asked about, by round and call; the Host's own record keeps nothing of a command's. */
  const answers = new Map<string, Map<string, StepAnswer>>();
  // Only the person opens or closes a line (VUX-13). Their choice outlives the block it was made in: another session and back, a saved copy read again.
  const opened = new Map<string, boolean>();
  lifetime.listen(turns, "toggle", event => {
    const line = event.target instanceof HTMLDetailsElement ? event.target.parentElement : null;
    if (line?.matches(".mw-process[data-reading-key]")) opened.set(line.dataset.readingKey!, (event.target as HTMLDetailsElement).open);
    if (line) lookedPlaces(page, line);
  }, true);
  // An answer still being written looks up more of them while its line is open.
  const looked = new MutationObserver(changes => { for (const { target } of changes) lookedPlaces(page, (target as HTMLElement).parentElement!); });
  looked.observe(turns, { subtree: true, attributes: true, attributeFilter: ["data-coding-memory-looked"] });
  lifetime.own(() => looked.disconnect());

  /** The line of a round that goes on may be far above what is being read: then the end of the answer says it too, out of a screen reader's way. */
  const sight = new IntersectionObserver(entries => { for (const { target, isIntersecting } of entries) { (target as HTMLElement).toggleAttribute("data-out-of-sight", !isIntersecting); standIn((target as HTMLElement).parentElement); } }, { root: turns });
  lifetime.own(() => sight.disconnect());
  function standIn(block: HTMLElement | null) {
    const line = block?.querySelector<HTMLElement>(`:scope > ${PART.now} > .coding-now-line`);
    if (line) line.hidden = !line.querySelector("[data-coding-now-words]")!.textContent || !block!.querySelector(`:scope > ${PART.process}[data-out-of-sight]`);
  }

  function partsOf(block: HTMLElement): RoundParts {
    const find = (selector: string, make: () => HTMLElement) => block.querySelector<HTMLElement>(`:scope > ${selector}`) ?? make();
    return {
      process: find(PART.process, () => { const node = el("div", "", "coding-reading"); node.dataset.codingProcess = ""; sight.observe(node); return node; }),
      after: find(PART.after, () => { const node = el("div", "", "coding-reading coding-reading--after"); node.dataset.codingAfter = ""; return node; }),
      now: find(PART.now, () => { const node = el("div", "", "coding-reading coding-now"); node.dataset.codingNow = ""; node.innerHTML = `<p class="coding-now-line" aria-hidden="true" hidden>${renderStateRing({ state: "running", size: 14 })}<span data-coding-now-words></span><span class="mw-process__amiss" data-coding-now-amiss></span></p><p class="coding-live-quiet" data-coding-quiet role="status" hidden></p>`; return node; }),
    };
  }

  function paint(slot: HTMLElement, markup: string) {
    paintReading(slot, markup);
    slot.hidden = !markup;
    for (const line of slot.querySelectorAll<HTMLDetailsElement>(".mw-process[data-reading-key] > details")) if (opened.get(line.parentElement!.dataset.readingKey!) && !line.open) line.open = true;
  }

  /** The round's steps as the page knows them: a subtask's by what it was asked and how it is getting on now, never by its internal id. */
  function stepsOf(run: Pick<RunView, "ref" | "activity">): { activity: ActivityView[]; children: Map<string, string> } {
    const known = page.s.subagentGroups.find(found => found.run_id === run.ref.run_id)?.children ?? [], children = new Map<string, string>();
    return { children, activity: run.activity.map(item => {
      if (item.name !== "subagent") return item;
      const child = known.find(one => item.call_id === "subagent-" + one.subagent_id);
      if (child) children.set(item.call_id, child.subagent_id);
      return { ...item, ...shownChildStep(item, child), target: subtaskDescription(child?.task).trim().split("\n")[0]! };
    }) };
  }

  /** Draws the round's own parts. */
  function draw(block: HTMLElement, run: RunView, nodes: readonly HTMLElement[], stand: RoundStand): RoundParts {
    const prep = prepOf(page, run, stand.last);
    notePrep(block, prep);
    return drawParts(block, run, nodes, stand, prep);
  }
  /** Draws a saved copy of another device's round, with nothing in it to press. */
  const drawSaved = (block: HTMLElement, run: AgentSavedHistoryRun, nodes: readonly HTMLElement[], last: boolean): RoundParts => drawParts(block, run, nodes, { last, goesOn: false, planOpen: false, commits: false }, undefined, true);

  function drawParts(block: HTMLElement, run: Omit<ReadRun, "turns"> & Pick<RunView, "activity" | "turns">, nodes: readonly HTMLElement[], stand: RoundStand, prep: RoundPrep | undefined, passive = false): RoundParts {
    const parts = partsOf(block), { activity, children } = stepsOf(run), over = isTerminalOrReconcilingAgentPhase(run.phase);
    const { last: newest, ...where } = stand, context: ReadContext = { ...where, newest, writing: !over && replyInHand(run) !== undefined, children, helpers: helpersOf(page, run), earlier: earlierOf(page, run), checks: checksOf(page, run), answers: answers.get(run.ref.run_id) ?? new Map(), lines: changeTally(page, run.ref.run_id), checksHref: checksHref(page, run.ref.run_id),
      look: passive ? run.second_look : lookOf(page, run), looksWanted: page.s.looksWanted, ...(!newest && !passive ? lookCameSince(page, run as RunView) : {}), ...(newest && page.s.picking?.run_id === run.ref.run_id ? { picking: { offered: anglesFor(run as { readonly code_revision?: unknown }), picked: page.s.picking.picked } } : {}), ...(prep && !prep.asks ? { prep } : {}), ...(passive ? { passive } : {}) };
    if (newest && !passive && over && (context.look || unseenWork({ run, children: context.helpers! }, context.earlier))) readLooksWanted(run.ref.run_id);
    const drawn = reading.draw({ ...run, activity }, context);
    for (const node of nodes) if (node.dataset.kind === "assistant") setOriginalReply(node, drawn.originalReply);
    paint(parts.process, drawn.process);
    paint(parts.after, drawn.after);
    const live = !over && !passive;
    for (const [part, words] of [["[data-coding-now-words]", drawn.now], ["[data-coding-now-amiss]", drawn.amiss]] as const) {
      const node = parts.now.querySelector<HTMLElement>(part)!;
      if (node.textContent !== words) node.textContent = words;
      node.hidden = !words;
    }
    parts.now.hidden = !live;
    if (live) {
      // Anything new from the round (a tool, a state change, more text) counts as hearing from it.
      const progress = [run.activity.length, ...run.activity.map(item => `${item.state}:${item.compaction?.outcome ?? ""}:${(item.output ?? "").length}`), ...run.turns.map(turn => turn.text.length)].join(",");
      if (parts.now.dataset.progress !== progress) { parts.now.dataset.progress = progress; parts.now.dataset.heard = String(Date.now()); }
      // Only a round waiting on the model can go quiet; a running command or test is allowed to take its time.
      parts.now.toggleAttribute("data-quietable", run.phase === "running" && !run.retry_wait && !run.activity.some(item => item.state === "started" && item.name !== "reasoning"));
    }
    standIn(block);
    tick(block);
    return parts;
  }

  /** Whether each piece of work is looked over is the person's setting, which they may have changed elsewhere since: read once for each round that is the newest, and the round is drawn with it. */
  let askedFor: string | undefined;
  function readLooksWanted(run_id: string) {
    if (askedFor === run_id) return;
    askedFor = run_id;
    const { s } = page, then = s.looksWanted;
    void api<{ on: boolean }>(page, "/look-setting").then(({ on }) => {
      // Pressed meanwhile: that is the newer word.
      if (s.looksWanted !== then || on === then) return;
      s.looksWanted = on;
      if (lifetime.alive && s.lastRun) page.refs.hooks.drawRounds(page, [s.lastRun]);
    }, () => { askedFor = undefined; });
  }

  /** Keeps the times honest without drawing the conversation again. */
  function tick(scope: ParentNode = turns) {
    for (const time of scope.querySelectorAll<HTMLElement>("[data-reading-since]")) time.textContent = spell(Date.now() - Date.parse(time.dataset.readingSince!));
    // Say so when the model has gone quiet, instead of a clock that keeps counting as if all were well.
    for (const note of scope.querySelectorAll<HTMLElement>("[data-coding-quiet]")) {
      const now = note.parentElement!, quiet = Math.floor((Date.now() - Number(now.dataset.heard ?? Date.now())) / 1000), words = !now.hidden && now.hasAttribute("data-quietable") && quiet >= QUIET_AFTER_SECONDS ? uiText.text("coding.live.quiet", { seconds: quiet }) : "";
      if (note.textContent !== words) note.textContent = words;
      note.hidden = !words;
    }
  }
  lifetime.poll(() => tick(), 1000);

  /** 「核对」: asks what became of one step by its receipt. Nothing is sent again, and closing a round that was cut off stays its own step. */
  async function check(button: HTMLElement) {
    const { s } = page, runId = button.closest<HTMLElement>("[data-run]")?.dataset.run, call = button.dataset.codingCheckStep!, id = s.current;
    if (!runId || answers.get(runId)?.get(call) === "checking") return;
    const mine = answers.get(runId) ?? new Map<string, StepAnswer>(), redraw = () => { if (lifetime.alive && s.current === id) page.refs.hooks.drawRounds(page, s.allRuns.filter(run => run.ref.run_id === runId)); };
    answers.set(runId, mine);
    mine.set(call, "checking"); redraw();
    try {
      const { steps } = await api<RoundOutcomes>(page, sessionPath(id, runId) + "/outcomes");
      // An id the round used for two calls names neither of them.
      const twice = (s.allRuns.find(run => run.ref.run_id === runId)?.activity.filter(item => item.call_id === call).length ?? 0) > 1, outcome = twice ? undefined : steps.find(step => step.call_id === call)?.outcome;
      mine.set(call, outcome === undefined || outcome === "unknown" ? "no-word" : outcome);
    } catch (error) { mine.delete(call); if (lifetime.alive && s.current === id) status(page, { error }); }
    redraw();
  }

  /** The other things to do with what a round changed. One menu serves every round: it is filled, and tied to the button, as it opens. */
  const menu = el("div", "", "mw-menu mw-anchored-menu coding-round-menu");
  menu.id = "coding-round-menu"; menu.popover = "auto"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", uiText.text("coding.reading.more"));
  page.root.append(menu);
  function fillMenu(button: HTMLElement) {
    const run = page.s.allRuns.find(one => one.ref.run_id === button.dataset.codingRoundMore);
    if (!run) return;
    menu.innerHTML = roundMenuHtml(run, run.file_review?.status === "accepted" && waitsForCommit(run, page.s.allRuns));
    for (const other of page.root.querySelectorAll(`[popovertarget="${menu.id}"]`)) if (other !== button) { other.removeAttribute("popovertarget"); other.removeAttribute("data-anchored-menu"); }
    button.setAttribute("data-anchored-menu", ""); button.setAttribute("popovertarget", menu.id);
  }

  // On the way down: the browser opens the menu a button names once the press has been heard by everyone.
  lifetime.listen(turns, "click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-coding-round-more],[data-coding-check-step]") : null;
    if (button?.dataset.codingRoundMore !== undefined) fillMenu(button);
    else if (button) void check(button);
  }, true);

  /** What a round changed is read once for all its files, while any of them is wanted. */
  let changeset: { readonly of: string; readonly body: Promise<ChangeData> } | undefined;
  const changes = bindReadingChanges(turns, {
    opening: () => page.s.follow.release(),
    async read(id, signal, button) {
      const run = id.slice(id.indexOf(":") + 1, id.lastIndexOf("@")), of = page.s.current + id.slice(0, id.lastIndexOf(":"));
      if (changeset?.of !== of) { const mine = changeset = { of, body: api<ChangeData>(page, sessionPath(page.s.current, run) + "/changeset") }; mine.body.catch(() => { if (changeset === mine) changeset = undefined; }); }
      const html = fileChangeHtml(await changeset.body, button.dataset.codingFile ?? "");
      // Coloured once it stands in the page.
      requestAnimationFrame(() => { const region = turns.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`); if (region && !signal.aborted) paintDiffs(page, region); });
      return html;
    },
    words: { loading: uiText.text("coding.reading.reading-changes"),
      failed: error => molisWorkRequest.text(error, uiText.text("coding.reading.changes-failed")), empty: uiText.text("coding.change.reader.no-text-review") },
  });
  bindDiffFolds(turns, { signal: lifetime.signal });
  const takeBack = bindTakeBack(turns, { host: page.host, failed: error => status(page, { error }), settled: () => { void page.s.ports.refresh(); },
    session: () => page.s.runtimeId && page.s.runtimeSessionId ? { runtime_id: page.s.runtimeId, session_id: page.s.runtimeSessionId } : null });
  lifetime.own(() => { changes.dispose(); takeBack.dispose(); menu.remove(); });

  return { draw, drawSaved, tick, explainFailure: reading.explainFailure };
}
export type RoundView = ReturnType<typeof createRoundView>;
