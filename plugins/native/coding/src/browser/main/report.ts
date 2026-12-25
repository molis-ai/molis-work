import { CODING_PLUGIN_ID } from "../../contract.js";
import { showFailure, el, sessionTitle } from "../dom.js";
import { t as uiText, citedLineRange, listArg, sourceList, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import { setContentHtml } from "@molis-ai/molis-work-plugin-sdk/browser";
import { reportHtml } from "../rich-text.js";
import { enrichCode } from "./results-index.js";
import { renderGoalFace, returnFromChange } from "./goals.js";
import type { Page } from "./page.js";
import { api, drawComposer, following, onShow, sessionPath, phaseRing, toInput } from "./helpers.js";
import type { ReportOutput, ReportRead, RunView, CommandReceipt, CommandRef } from "./shapes.js";
import type { RichTextOptions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { isRoundDirectory, materialLabels } from "../../words.js";
import { materialUses } from "../../page/recovery-parts.js";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stepRow } from "../run-parts.js";

/** Closes the report reader and puts the conversation back where the reader left it. */
export function closeReport(page: Page, restoreFocus = false) {
  const { q, turns } = page, { s } = page, wasOpen = Boolean(s.reportRun);
  s.reportTicket++;
  s.reportRun = "";
  s.reportSaving = false;
  q("[data-coding-report-reader]").hidden = true;
  turns.hidden = false;
  if (wasOpen && s.dialogueOffset === null) { s.follow.resume(); s.follow.pin(); }
  else if (wasOpen) s.follow.restore(s.dialogueOffset!);
  // Opened from the results panel where that had to make way, the report gives the keyboard to the panel's own button.
  if (restoreFocus && s.reportTrigger?.isConnected) (s.reportTrigger.checkVisibility() ? s.reportTrigger : q("[data-coding-results-open]")).focus({ preventScroll: true });
}

/**
 * Puts away the change reader and the results panel where the page has no room for them beside the conversation (the styles say when).
 * Nothing written in them is lost: remarks are stored as they are typed, the panel's fields only go out of view.
 */
function makeRoom(page: Page) {
  const { q, root } = page, { changeReview } = page.refs, covered = () => getComputedStyle(q("[data-coding-dialogue]")).display === "none";
  if (changeReview.active() && covered()) { changeReview.close(); returnFromChange(page); }
  if (root.dataset.codingResults === "true" && covered()) root.dataset.codingResults = "false";
}

/**
 * Puts away what hides the conversation a press leads into: the session directory where only one of the two fits, the panels, then a
 * report, which always stands over it. In this order: the conversation's place can only be put back once it is laid out. Where its own tab
 * is not the one in front (closed, or a saved report's), that tab is brought back too.
 */
export function uncoverConversation(page: Page) {
  const { host, root, s } = page, closed = !onShow(page), fromArtifact = s.reportItem;
  root.dataset.codingDetail = "true";
  makeRoom(page);
  if (s.reportRun) closeReport(page);
  s.reportItem = "";
  if (closed) { s.sessionOnShow = true; drawComposer(page); renderGoalFace(page); }
  if (closed || fromArtifact) host.openItem(CODING_PLUGIN_ID, s.current, sessionTitle(s.state.sessions.find(item => item.session_id === s.current)));
}

/** Whether the saved report is the session's output, and the way to make it so. */
export async function loadReportOutput(page: Page, id: string, runId: string, ticket: number) {
  const { lifetime, q } = page, { s } = page;
  if (ticket !== s.reportTicket || id !== s.current) return;
  const button = q<HTMLButtonElement>("[data-coding-report-output]"), message = q("[data-coding-report-output-status]");
  button.disabled = true;
  s.reportOutput = null;
  try {
    const value = await api<ReportOutput>(page, sessionPath(id, runId) + "/report/output");
    if (ticket !== s.reportTicket || id !== s.current) return;
    s.reportOutput = value;
    button.textContent = value.selected ? uiText.text("coding.report.is-output") : uiText.text("coding.report.set-output");
    button.disabled = value.selected;
    message.hidden = false;
    message.textContent = value.selected ? uiText.text("coding.report.output-on") : uiText.text("coding.report.output-off");
  } catch (error) {
    if (!lifetime.alive) return;
    if (ticket === s.reportTicket && id === s.current) {
      message.hidden = false;
      showFailure(message, error, uiText.text("coding.report.output-failed"));
      button.textContent = uiText.text("coding.report.output-retry");
      button.disabled = false;
    }
  }
}

/** The report reader's buttons before its text is read. */
function openReader(page: Page, save: boolean) {
  const { q, turns } = page, { s } = page;
  if (!s.reportRun) s.dialogueOffset = following(page) ? null : turns.scrollTop;
  turns.hidden = true;
  q("[data-coding-report-reader]").hidden = false;
  q("[data-coding-latest]").hidden = true;
  q<HTMLButtonElement>("[data-coding-report-save]").disabled = true;
  q("[data-coding-report-save]").hidden = false;
  q("[data-coding-report-progress]").hidden = true;
  s.reportOutput = null;
  q("[data-coding-report-output]").hidden = true;
  q("[data-coding-report-output-status]").hidden = true;
  q("[data-coding-report-status]").textContent = save ? uiText.text("coding.report.saving") : uiText.text("coding.report.loading");
  if (!save) q("[data-coding-report-body]").replaceChildren();
}

/** The report's text and what can be done with it, once read. */
function drawReport(page: Page, result: ReportRead, save: boolean, id: string, runId: string, ticket: number) {
  const { q } = page;
  setContentHtml(q("[data-coding-report-body]"), reportHtml(result.report));
  enrichCode(page, q("[data-coding-report-body]"));
  q("[data-coding-report-status]").textContent = result.reference ? uiText.text("coding.report.saved", { version: result.version!, at: result.saved_at ?? "" }) : uiText.text("coding.report.unsaved");
  q<HTMLButtonElement>("[data-coding-report-save]").disabled = Boolean(result.reference);
  q("[data-coding-report-save]").hidden = Boolean(result.reference);
  q("[data-coding-report-progress]").hidden = !(result.reference && result.report.goal && !result.report.goal_source_error);
  q("[data-coding-report-output]").hidden = !result.reference;
  if (result.reference) void loadReportOutput(page, id, runId, ticket);
  if (!save) {
    q("[data-coding-report-reader]").scrollTop = 0;
    q("[data-coding-report-close]").focus({ preventScroll: true });
  }
}

/** Reads a round's report into the reader (or saves it, with `save`). */
export async function showReport(page: Page, runId: string, save = false) {
  const { lifetime, q } = page, { changeReview } = page.refs, { s } = page;
  if (changeReview.active()) changeReview.close();
  // The report is read where the conversation is, and the place there can only be kept while it is laid out.
  makeRoom(page);
  const id = s.current, generationAtStart = s.generation, ticket = ++s.reportTicket;
  openReader(page, save);
  s.reportRun = runId;
  s.reportSaving = save;
  try {
    const result = await api<ReportRead>(page, sessionPath(id, runId) + "/report" + (s.reportItem && !save ? "?version_uuid=" + encodeURIComponent(s.reportItem) : ""), save ? "POST" : "GET");
    if (s.current !== id || s.generation !== generationAtStart || ticket !== s.reportTicket) return;
    drawReport(page, result, save, id, runId, ticket);
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.current === id && ticket === s.reportTicket) {
      showFailure(q("[data-coding-report-status]"), error);
      q<HTMLButtonElement>("[data-coding-report-save]").disabled = !save;
    }
  } finally {
    if (ticket === s.reportTicket) s.reportSaving = false;
  }
}

/** A pending approval is offered the keyboard once, unless the person is writing or a dialog is open. */
export function offerApproval(page: Page, inline: HTMLElement) {
  const { lifetime } = page, { s } = page;
  const card = inline.querySelector<HTMLElement>("[data-agent-review-phase=pending]"), id = card?.dataset.agentReviewItem, approve = card?.querySelector<HTMLButtonElement>("[data-agent-review-approve]");
  if (!lifetime.visible || !inline.isConnected || !id || !approve || approve.disabled || s.offeredApprovals.has(id)) return;
  s.offeredApprovals.add(id);
  if (document.activeElement?.matches("input,textarea,select,[contenteditable=\"\"],[contenteditable=true]") || document.querySelector("dialog[open]")) return;
  approve.focus({ preventScroll: true });
}

// Merged from browser/main/citations.ts
/** A material the round gave a citation address, named so that two of one title can be told apart. */
interface CitedSource { readonly material_id: string; readonly anchor: string; readonly lines: number; readonly name: string }

/** The materials a round's answer may cite, in the order the Host addressed them (each one's frozen `cite`), named as the round names them. */
export function citedSources(run: RunView): readonly CitedSource[] {
  const materials = run.frozen.text_materials, names = materialLabels(materials);
  return materials.flatMap((item, at) => item.cite ? [{ material_id: item.material_id, anchor: item.cite.anchor, lines: item.cite.lines, name: names[at] ?? item.title ?? "" }] : []);
}

const USE_WORDS = { cited: "coding.material.status.cited", opened: "coding.material.status.opened", unopened: "coding.material.status.unopened", clipped: "coding.material.status.truncated", given: "coding.material.status.inline" } as const;

/** What came with the round's words, by name: the pieces the person attached, not the plan, the goal or what the platform adds itself. `use`: once the round
 * is over, what its record says became of each, with what the rounds after it (`later`) may have read. */
export function givenOf(run: Pick<RunView, "frozen" | "phase" | "turns" | "activity">, later: readonly RunView[] = []): readonly { readonly name: string; readonly material_id: string; readonly readable: boolean; readonly use?: keyof typeof USE_WORDS; readonly said?: string }[] {
  const materials = run.frozen.text_materials, names = materialLabels(materials), useOf = materialUses(run, later);
  const used = (item: Parameters<typeof useOf>[0]) => { const use = useOf(item); return use ? { use, said: uiText.text(USE_WORDS[use]) } : {}; };
  return materials.flatMap((item, at) => item.overflow_materials ? item.overflow_materials.map(one => ({ name: one.title, material_id: "", readable: false, ...used(one) }))
    : isRoundDirectory(item) || !item.cite && !item.material_ref ? [] : [{ name: names[at] ?? uiText.text("coding.turn.material"), material_id: item.material_id, readable: Boolean(item.cite), ...used(item) }]);
}

/** How a round's answer is drawn so its links to cited lines become markers (SDK `renderRichText`). */
export function citationOptions(page: Page, run: RunView): RichTextOptions {
  const sources = citedSources(run);
  return sources.length ? { citations: { sources, label: cited => page.readText("coding.citation.line", { name: sources[cited.index]!.name, n: cited.line }) } } : {};
}

/**
 * The answer's markers and the list at its end (CUI-11). Each preview reads the source again through the round, with today's access, and
 * shows the cited lines; 「打开原件」 shows the whole text in the side panel at that line. The panel's 返回 or closing it brings the
 * sentence back where it was in the conversation and focus back to its marker. Moving to another conversation, or a later read refused,
 * takes the original back out of the panel.
 */
export function createCitations(page: Page) {
  const { lifetime, readText, s, turns } = page;
  const previews = sourcePreviews(turns, { loading: readText("coding.citation.loading"), open: readText("coding.citation.open"),
    close: readText("coding.citation.close"), failed: error => molisWorkRequest.text(error, readText("coding.citation.failed")) });
  /** The original shown in the side panel, while this page reads it there. */
  let reading: { controller: AbortController; session: string; material: string } | undefined;
  const endReading = () => { reading?.controller.abort(); reading = undefined; };
  lifetime.signal.addEventListener("abort", () => { endReading(); previews.dispose(); }, { once: true });

  /** Hands the side panel the whole original at the cited line; the panel's way back restores the sentence and its marker. */
  function openOriginal(trigger: HTMLElement, session: string, source: CitedSource, preview: object) {
    endReading();
    const controller = new AbortController(), top = trigger.getBoundingClientRect().top;
    reading = { controller, session, material: source.material_id };
    const back = () => requestAnimationFrame(() => {
      if (controller.signal.aborted || s.current !== session || !trigger.isConnected) return;
      // Read back, the conversation no longer follows the newest line: what arrived meanwhile stays below.
      s.follow.release();
      turns.scrollTop += trigger.getBoundingClientRect().top - top;
      trigger.focus({ preventScroll: true });
    });
    controller.signal.addEventListener("abort", () => { if (reading?.controller === controller) reading = undefined; }, { once: true });
    document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "files", focus: false,
      target: { preview: { ...preview, origin: { signal: controller.signal, back } } } }, cancelable: true }));
  }

  function bind(trigger: HTMLElement, run: RunView, source: CitedSource, line?: number) {
    // The card and the side panel are titled with the source's name; under it only the line, so the name is said once.
    const session = s.current, where = line ? readText("coding.citation.at", { n: line }) : undefined;
    previews.bind(trigger, { title: source.name, available: () => s.current === session && trigger.isConnected, async read(signal) {
      const read = await api<{ title: string; text?: string; truncated?: boolean; problem?: string }>(page,
        sessionPath(session, run.ref.run_id) + "/sources?material=" + encodeURIComponent(source.material_id), "GET", undefined, signal);
      if (read.problem !== undefined || read.text === undefined) {
        // What can no longer be read is no longer shown beside the conversation either.
        if (reading?.material === source.material_id) endReading();
        return { ...(where ? { location: where } : {}), problem: read.problem ?? readText("coding.citation.failed") };
      }
      const text = read.text, mark = line ? citedLineRange(text, line) : undefined;
      if (line && (!mark || mark.start === mark.end)) return { ...(where ? { location: where } : {}), problem: readText("coding.citation.changed") };
      return { ...(where ? { location: where } : {}), excerpt: mark ? text.slice(mark.start, mark.end) : text, open: back => {
        openOriginal(trigger, session, source, { title: source.name, ...(where ? { meta: where } : {}), media_type: "text/plain", text,
          truncated: read.truncated === true, ...(mark ? { mark } : {}) });
        back();
      } };
    } });
  }

  /** Binds the markers of one answer just drawn; a marker the round did not address stays plain text. */
  function markers(node: HTMLElement, run: RunView) {
    const sources = citedSources(run);
    for (const marker of node.querySelectorAll<HTMLElement>(".mw-citation:not([data-mw-source])")) {
      const source = sources[Number(marker.dataset.sourceIndex)];
      if (source) bind(marker, run, source, Number(marker.dataset.sourceLine));
    }
  }

  /** The markers each list was made from: a list is made again only when its answer was drawn again. */
  const madeFrom = new WeakMap<HTMLElement, readonly HTMLElement[]>();
  /** The list after a finished round's answer, from all its parts: what it cites, leading to each claim; what was only attached, apart. */
  function list(block: HTMLElement, answers: readonly HTMLElement[], run: RunView): HTMLElement | null {
    const found = block.querySelector<HTMLElement>(":scope > .coding-sources");
    const cited = answers.flatMap(answer => [...answer.querySelectorAll<HTMLElement>(".mw-citation[data-mw-source]")]);
    if (!cited.length) { found?.remove(); return null; }
    const before = found && madeFrom.get(found);
    if (before && before.length === cited.length && before.every((marker, at) => marker === cited[at])) return found;
    const box = found ?? el("details", "", "coding-sources");
    madeFrom.set(box, cited);
    sourceList(box, cited, citedSources(run).map(source => ({ name: source.name, preview: item => (bind(item, run, source), true) })),
      { cited: readText("coding.citation.cited"), attached: readText("coding.citation.attached"), jump: (name, count) => readText("coding.citation.jump", { name, count }) });
    return box;
  }
  /** A piece the person attached, on its own name: the same preview and the same way back as where the answer cites it. */
  function given(trigger: HTMLElement, run: RunView, material: string) {
    const source = citedSources(run).find(one => one.material_id === material);
    if (source) bind(trigger, run, source);
  }
  /** Leaving the conversation: its preview closes and its original goes out of the side panel. */
  function leave() { previews.dismiss(); endReading(); }
  return { markers, list, given, leave, refresh: () => previews.refresh() };
}
export type Citations = ReturnType<typeof createCitations>;

// Merged from browser/main/command-rows.ts
/** One command of a round, as its row in the results panel holds it. */
interface Row { readonly ref: CommandRef; readonly number: number; readonly target: string }

/** A summarized round names its command targets itself; a loaded one is read from its activity. */
function commandRows(runs: readonly RunView[]): Row[] {
  return runs.flatMap((run, index) => (run.command_outputs || []).map(({ target, ...ref }) => ({ ref, number: index + 1, target: target ?? run.activity?.find(item => item.call_id === ref.call_id)?.target ?? "" })));
}

/** How the command ended, in words; empty when it simply exited. */
function endedWith(_page: Page, receipt: CommandReceipt): string {
  if (receipt.stop_reason === "timed-out" || receipt.timed_out) return uiText.text("coding.commands.timed-out");
  if (receipt.stop_reason === "cancelled" || receipt.cancelled) return uiText.text("coding.state.cancelled");
  return receipt.exit_code === null ? uiText.text("coding.commands.exit-unknown") : "";
}

/** The receipt of a command: what was run, how it ended, and what it printed. */
function drawReceipt(_page: Page, body: HTMLElement, receipt: CommandReceipt) {
  body.replaceChildren(el("p", uiText.text("coding.commands.recorded", { command: receipt.command }), "coding-command-recorded"));
  for (const [label, value] of [[uiText.text("coding.commands.stdout"), receipt.stdout], [uiText.text("coding.commands.stderr"), receipt.stderr]] as const) {
    body.append(el("p", label), el("pre", value || uiText.text("coding.commands.no-output")));
  }
  if (receipt.truncated) body.append(el("p", uiText.text("coding.commands.truncated")));
}

/** One command's row: its receipt is read from the Host when the row is opened. */
function commandRow(page: Page, region: HTMLElement, row: Row, key: string) {
  const { lifetime } = page, { s } = page, { ref, number, target } = row;
  const detail = el("details", "", "coding-command"), summary = el("summary"), line = el("code", target ? "$ " + target : uiText.text("coding.commands.title")), state = el("span", "", "coding-command-state");
  detail.dataset.command = key;
  line.title = target;
  summary.append(line, state, el("span", uiText.text("coding.turn.number", { number }), "coding-command-round"));
  const body = el("div");
  detail.append(summary, body);
  region.insertBefore(detail, region.querySelector(":scope > h3")?.nextSibling || null);
  let loaded = false, busy = false;
  const load = async () => {
    if (loaded || busy) return;
    busy = true;
    body.textContent = uiText.text("coding.commands.loading");
    const id = s.current, ticket = s.generation;
    try {
      const receipt = await api<CommandReceipt>(page, sessionPath(id, ref.run_id) + "/commands/" + encodeURIComponent(ref.call_id));
      if (id !== s.current || ticket !== s.generation) return;
      loaded = true;
      state.textContent = endedWith(page, receipt) || "exit " + receipt.exit_code;
      state.dataset.tone = receipt.exit_code === 0 && !receipt.timed_out && !receipt.cancelled ? "done" : "failed";
      if (!target) {
        line.textContent = "$ " + receipt.command;
        line.title = receipt.command;
      }
      drawReceipt(page, body, receipt);
    } catch (error) {
      if (!lifetime.alive || id !== s.current || ticket !== s.generation) return;
      showFailure(body, error, undefined, { retry: load });
    } finally {
      busy = false;
    }
  };
  lifetime.listen(detail, "toggle", () => {
    if (detail.open) void load();
  });
}

/** The commands the rounds ran, one row each; a row already drawn is kept. */
export function renderCommandRows(page: Page, runs: readonly RunView[]) {
  const region = page.q("[data-coding-commands]"), rows = commandRows(runs);
  region.hidden = !rows.length;
  const shown = new Map<string, HTMLElement>();
  for (const child of Array.from(region.children) as HTMLElement[]) {
    if (child.dataset.command) shown.set(child.dataset.command, child);
  }
  for (const row of rows) {
    const key = JSON.stringify(row.ref);
    const existing = shown.get(key);
    if (existing) {
      const round = existing.querySelector(".coding-command-round");
      if (round) round.textContent = uiText.text("coding.turn.number", { number: row.number });
      continue;
    }
    shown.set(key, region);
    commandRow(page, region, row, key);
  }
}

// Merged from browser/main/run-summary.ts
const SVG = "http://www.w3.org/2000/svg";

/** The next steps the Host offers after the latest round; the focused one keeps the focus when the row is redrawn. */
export function renderNextSteps(page: Page, all: readonly RunView[]) {
  const { q } = page, row = q("[data-coding-steps]"), next = stepRow(all.at(-1)?.next_steps);
  if (row.dataset.html === next) return;
  const at = document.activeElement as HTMLElement | null, had = Boolean(at && row.contains(at)), stepId = at?.dataset.ixStepId;
  row.innerHTML = next;
  row.dataset.html = next;
  row.hidden = !next;
  if (had && stepId) toInput(page, row.querySelector<HTMLElement>('[data-ix-step-id="' + CSS.escape(stepId) + '"]:not(:disabled)'));
}

function outcomeIcon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg"), use = document.createElementNS(SVG, "use");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#icon-" + name);
  svg.append(use);
  return svg;
}

/** One finished round's row: the way back to it, its changes and its report, and what it was given. */
function outcomeRow(runId: string): HTMLElement {
  const row = el("div", "", "coding-outcome"), name = el("button", "", "coding-outcome-name"), change = el("button", "", "mw-btn mw-btn--ghost"), report = el("button", "", "mw-btn mw-btn--ghost");
  row.dataset.codingOutcome = runId;
  for (const button of [name, change, report]) button.type = "button";
  name.dataset.codingOutcomeRound = runId;
  change.dataset.codingChangeOpen = runId;
  report.dataset.codingReportOpen = runId;
  row.append(name, el("span", "", "coding-outcome-phase"), change, report);
  return row;
}

/** What the round was given, by name, on a line of its own under it. */
function outcomeGiven(row: HTMLElement, run: RunView) {
  const names = givenOf(run).map(one => one.name), known = row.querySelector<HTMLElement>(".coding-outcome-given");
  if (!names.length) { known?.remove(); return; }
  const line = known ?? row.appendChild(el("small", "", "coding-outcome-given")), words = uiText.text("coding.outcome.given", { names: listArg(names) });
  if (line.textContent !== words) line.textContent = line.title = words;
}

/** One row per finished round, newest first. */
export function renderOutcomes(page: Page, all: readonly RunView[]) {
  const { q, s } = page, list = q("[data-coding-outcome-list]");
  const ended = all.filter(run => isTerminalAgentPhase(run.phase));
  q("[data-coding-outcomes]").hidden = !ended.length;
  const rows = new Map(([...list.children] as HTMLElement[]).map(node => [node.dataset.codingOutcome, node]));
  for (const run of ended) {
    let row = rows.get(run.ref.run_id);
    if (!row) {
      row = outcomeRow(run.ref.run_id);
      list.prepend(row);
    }
    const part = (selector: string) => row.querySelector<HTMLElement>(selector)!, phase = part(".coding-outcome-phase"), name = part("[data-coding-outcome-round]");
    part("[data-coding-change-open]").replaceChildren(outcomeIcon("columns"), uiText.text("coding.short.change"));
    part("[data-coding-report-open]").replaceChildren(outcomeIcon("file"), uiText.text("coding.outcome.report"));
    name.textContent = uiText.text("coding.turn.number", { number: all.indexOf(run) + 1 });
    name.title = uiText.text("coding.outcome.back");
    outcomeGiven(row, run);
    phase.textContent = s.phases[run.phase] || run.phase;
    phase.dataset.mwState = phaseRing(run.phase);
    phase.dataset.tone = run.phase === "completed" ? "done" : run.phase === "failed" ? "failed" : "idle";
  }
}

/** The round stopped for the person: it waits for an answer or an approval, or they paused it. */
const STOPPED_FOR_PERSON = new Set(["awaiting-input", "awaiting-review", "pausing", "paused"]);

/** The header's pill is for a round that has stopped for the person, wherever they are reading; one that works says so on its own line. */
export function renderPill(page: Page) {
  const { q, s } = page, pill = q("[data-coding-phase]"), run = s.lastRun, shown = Boolean(run && STOPPED_FOR_PERSON.has(run.phase));
  pill.hidden = !shown;
  if (!shown || !run) return;
  pill.dataset.phase = run.phase;
  pill.dataset.mwState = phaseRing(run.phase);
  const words = s.phases[run.phase] || run.phase;
  // Written again, it would lose its ring until that is drawn anew, and a full head its second line with it.
  if (pill.textContent !== words) pill.textContent = words;
}
