import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  EvaluationBoardTask,
  EvaluationExpectationResult,
  EvaluationHumanReview,
  EvaluationRoundDetail,
  EvaluationRoundQuestion,
  EvaluationRunListOutput,
  EvaluationRunView,
  EvaluationSampleResult,
  EvaluationSampleView,
  EvaluationSetId,
  EvaluationStep,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import { escapeHtml, icon, renderButton, renderMenuItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../browser-utils.js";

/** Writing a question from nothing, from a reply of the Assistant (`project:work:run`), or a new version of one the person has. */
export type FormStart = { readonly mode: "write" } | { readonly mode: "from"; readonly draft: string } | { readonly mode: "edit"; readonly sample: EvaluationSampleView };

export const esc = escapeHtml;

/** One of the evaluation's actions, as the page's own (`/api/evaluation/*`, evaluation/http.ts in the Host). */
export function callEvaluation<T>(path: string, body: object = {}, signal?: AbortSignal): Promise<T> {
  const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };
  return page.molisWorkRequest("/api/evaluation/" + path, {
    body,
    fallback: globalThis.t.text("workbench.settings-evaluation.load-failed"),
    ...(signal ? { signal } : {}),
  }) as Promise<T>;
}

export function callObservation<T>(path: string, body: object = {}): Promise<T> {
  const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };
  return page.molisWorkRequest("/api/observation/" + path, {
    body,
    fallback: globalThis.t.text("workbench.settings-evaluation.load-failed"),
  }) as Promise<T>;
}

/** What went wrong, in the dictionary's words, on the page's toast. */
export const showFailure = (error: unknown) => toastFailure(error, globalThis.t.text("workbench.settings-evaluation.load-failed"));

/** The shipped sets by name, each word written out in full (decision 97). */
export const SET_NAMES: Readonly<Record<EvaluationSetId, { readonly name: string; readonly about: string }>> = {
  board: { name: "workbench.settings-evaluation.set-board", about: "workbench.settings-evaluation.set-board-about" },
  report: { name: "workbench.settings-evaluation.set-report", about: "workbench.settings-evaluation.set-report-about" },
  tool: { name: "workbench.settings-evaluation.set-tool", about: "workbench.settings-evaluation.set-tool-about" },
  proof: { name: "workbench.settings-evaluation.set-proof", about: "workbench.settings-evaluation.set-proof-about" },
  documents: { name: "workbench.settings-evaluation.set-documents", about: "workbench.settings-evaluation.set-documents-about" },
  time: { name: "workbench.settings-evaluation.set-time", about: "workbench.settings-evaluation.set-time-about" },
  sources: { name: "workbench.settings-evaluation.set-sources", about: "workbench.settings-evaluation.set-sources-about" },
  surfaces: { name: "workbench.settings-evaluation.set-surfaces", about: "workbench.settings-evaluation.set-surfaces-about" },
  memory: { name: "workbench.settings-evaluation.set-memory", about: "workbench.settings-evaluation.set-memory-about" },
  matters: { name: "workbench.settings-evaluation.set-matters", about: "workbench.settings-evaluation.set-matters-about" },
  patterns: { name: "workbench.settings-evaluation.set-patterns", about: "workbench.settings-evaluation.set-patterns-about" },
  mainline: { name: "workbench.settings-evaluation.set-mainline", about: "workbench.settings-evaluation.set-mainline-about" },
  scenes: { name: "workbench.settings-evaluation.set-scenes", about: "workbench.settings-evaluation.set-scenes-about" },
  corrections: { name: "workbench.settings-evaluation.set-corrections", about: "workbench.settings-evaluation.set-corrections-about" },
  longmemeval: { name: "workbench.settings-evaluation.set-longmemeval", about: "workbench.settings-evaluation.set-longmemeval-about" },
  studio: { name: "workbench.settings-evaluation.set-studio", about: "workbench.settings-evaluation.set-studio-about" },
};

/** A question's title: a shipped one's in the reader's language, the person's own as they wrote it. */
export const titleOf = (question: Pick<EvaluationRoundQuestion, "title" | "title_text">): string =>
  question.title_text ? globalThis.say.text(question.title_text) : question.title;

/** The mark before a question or a step: right, wrong, or nothing can be said. A verdict not settled yet has none. */
export function mark(verdict: EvaluationVerdict | null): string {
  const readText = globalThis.t.text;
  if (verdict === "passed") return `<span class="ev-mark ev-mark--ok" role="img" aria-label="${esc(readText("workbench.settings-evaluation.mark-right"))}">${icon("check")}</span>`;
  if (verdict === "failed") return `<span class="ev-mark ev-mark--no" role="img" aria-label="${esc(readText("workbench.settings-evaluation.mark-failed"))}">${icon("x")}</span>`;
  if (verdict === "unknown") return `<span class="ev-mark ev-mark--na" role="img" aria-label="${esc(readText("workbench.settings-evaluation.mark-cannot-tell"))}">?</span>`;
  return `<span class="ev-mark" aria-hidden="true">·</span>`;
}

/** A step's own outcome as a verdict: done, not done, or not known. */
export const stepVerdict = (step: Pick<EvaluationStep, "outcome">): EvaluationVerdict =>
  step.outcome === "succeeded" ? "passed" : step.outcome === "unknown" ? "unknown" : "failed";

/** More right, more wrong or the same, as a count of questions. */
export function delta(after: number, before: number): string {
  const readText = globalThis.t.text;
  if (after === before) return `<span class="ev-low">${esc(readText("workbench.settings-evaluation.delta-same"))}</span>`;
  const words = readText(
    after > before ? "workbench.settings-evaluation.delta-more-right" : "workbench.settings-evaluation.delta-more-wrong",
    { count: { kind: "number", number: Math.abs(after - before), style: "decimal" } },
  );
  return `<span class="ev-delta ev-delta--${after > before ? "up" : "down"}">${esc(words)}</span>`;
}

export const number = (value: number) => ({ kind: "number" as const, number: Number(value) || 0, style: "decimal" as const });

export const when = (iso: string | null | undefined, style: "month-day" | "datetime" = "datetime"): string => {
  if (!iso) return "";
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: at.toISOString(), style } }) : iso;
};

/** How many seconds, written the way the reader counts them. */
export const seconds = (ms: number | null): string =>
  ms === null ? "–" : globalThis.t.text("workbench.settings-evaluation.seconds", { count: number(Math.round(ms / 1000)) });

/** How many tokens, in the reader's large numbers. */
export const tokens = (count: number): string =>
  globalThis.t.text("common.generated.formatted", { value: { kind: "number", number: count, style: "compact" } });

export const percent = (part: number, whole: number): string =>
  whole ? globalThis.t.text("common.generated.formatted", { value: { kind: "number", number: part / whole, style: "percent" } }) : "–";

/* ───────── Shared side panel & anchored menu ───────── */

const sideControllers = /* @__PURE__ */ new WeakMap<Element, AbortController>();

/**
 * The page's own right-hand panel, one at a time: a question, or the form to write one. It sits over the page's right edge as the workbench's
 * side blocks do, and Escape or its close button puts it away and gives the focus back to what opened it.
 */
export function openSide(root: HTMLElement, title: string, action = ""): { readonly body: HTMLElement; readonly signal: AbortSignal; close(): void } {
  const existing = root.querySelector("[data-ev-side]");
  if (existing) { sideControllers.get(existing)?.abort(); existing.remove(); }
  const back = document.activeElement as HTMLElement | null;
  const controller = new AbortController();
  const side = document.createElement("aside");
  side.className = "ev-side";
  side.dataset.evSide = "";
  side.setAttribute("aria-label", title);
  sideControllers.set(side, controller);
  side.innerHTML = `<header class="ev-side__head"><h2>${esc(title)}</h2>${action}<button type="button" class="ev-icon" data-ev-side-close aria-label="${esc(globalThis.t.text("workbench.settings-evaluation.close"))}">${icon("x")}</button></header>
    <div class="ev-side__body" data-ev-side-body></div>`;
  const close = () => { controller.abort(); side.remove(); back?.isConnected && back.focus(); };
  side.addEventListener("click", event => { if ((event.target as Element).closest("[data-ev-side-close]")) close(); });
  side.addEventListener("keydown", event => { if (event.key === "Escape" && !(event.target as Element).closest("[data-ev-menu]")) { event.stopPropagation(); close(); } });
  root.append(side);
  side.querySelector<HTMLElement>("[data-ev-side-close]")?.focus();
  return { body: side.querySelector<HTMLElement>("[data-ev-side-body]")!, signal: controller.signal, close };
}

export interface MenuOption { readonly label: string; readonly note?: string; readonly chosen: boolean; readonly choose: () => void }

let activeAnchor: HTMLElement | null = null;
let closeActive: (() => void) | null = null;

/**
 * A short list anchored under the button that opened it, managed by the design system's anchored menu (top layer, placement,
 * scroll/resize tracking, Escape, outside press, arrow keys and focus return). Choosing closes it and redraws; `closed` runs
 * however it closes, after any redraw.
 */
export function openMenu(anchor: HTMLElement, options: readonly MenuOption[], redraw: () => void, closed?: () => void, event?: Event): void {
  event?.preventDefault();
  if (activeAnchor === anchor && closeActive) { closeActive(); return; }
  closeActive?.();
  document.querySelectorAll("[data-ev-menu]").forEach((node) => node.remove());
  if (!options.length) return;
  installAnchoredMenu();
  const menu = document.createElement("div");
  menu.className = "mw-menu mw-anchored-menu";
  menu.id = "ev-menu-" + crypto.randomUUID();
  menu.dataset.evMenu = "";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  menu.innerHTML = options.map((option, at) => renderMenuItem({
    label: option.label,
    ...(option.note ? { description: option.note } : {}),
    id: `${menu.id}-${at}`,
    checked: option.chosen,
    attrs: { "data-at": String(at) },
  })).join("");
  anchor.dataset.anchoredMenu = "";
  anchor.setAttribute("popovertarget", menu.id);
  anchor.setAttribute("aria-expanded", "false");

  let done = false;
  const finish = (chosen: boolean) => {
    if (done) return;
    done = true;
    if (closeActive === dismiss) { closeActive = null; activeAnchor = null; }
    if (menu.isConnected && typeof menu.hidePopover === "function" && menu.matches?.(":popover-open")) menu.hidePopover();
    menu.remove();
    anchor.setAttribute("aria-expanded", "false");
    anchor.removeAttribute("popovertarget");
    delete anchor.dataset.anchoredMenu;
    if (chosen) redraw();
    closed?.();
  };
  const dismiss = () => finish(false);
  activeAnchor = anchor;
  closeActive = dismiss;
  menu.addEventListener("click", (clickEvent) => {
    const item = (clickEvent.target as Element).closest<HTMLElement>("[data-at]");
    const option = item ? options[Number(item.dataset.at)] : undefined;
    if (!option) return;
    option.choose();
    finish(true);
  });
  menu.addEventListener("toggle", (toggleEvent) => {
    if ((toggleEvent as ToggleEvent).newState === "closed") finish(false);
  });
  document.body.append(menu);
  if (typeof menu.showPopover === "function") menu.showPopover();
  else anchor.setAttribute("aria-expanded", "true");
}

/* ───────── Question detail side panel ───────── */

const ENDED = {
  asked: "workbench.settings-evaluation.ended-asked",
  timed_out: "workbench.settings-evaluation.ended-timed-out",
  failed: "workbench.settings-evaluation.ended-failed",
} as const;

const VERDICT_LABEL: Readonly<Record<EvaluationVerdict, string>> = {
  passed: "workbench.settings-evaluation.mark-right",
  failed: "workbench.settings-evaluation.mark-failed",
  unknown: "workbench.settings-evaluation.mark-cannot-tell",
};

const BOARD_STATE: Readonly<Record<string, string>> = {
  queued: "workbench.assistant-board.queued",
  running: "workbench.assistant-board.running",
  waiting: "workbench.assistant-board.waiting",
  held: "workbench.assistant-board.held",
  checking: "workbench.assistant-board.checking",
  failed: "workbench.assistant-board.failed",
  skipped: "workbench.assistant-board.skipped",
  done: "workbench.assistant-board.done",
};

export interface QuestionStart {
  readonly sample_id: string;
  readonly latest?: EvaluationRoundDetail;
  readonly recent?: EvaluationRoundDetail;
  readonly current?: EvaluationRoundDetail;
  readonly question?: EvaluationRoundQuestion;
  readonly round_id?: string;
  readonly run_ids?: readonly string[];
  readonly before_run_id?: string;
  readonly against_round_id?: string;
  readonly own?: EvaluationSampleView;
  readonly results: readonly EvaluationSampleResult[];
  readonly edit: (start: FormStart) => void;
}

const POINT: Readonly<Record<string, EvaluationVerdict>> = { met: "passed", not_met: "failed", cannot_tell: "unknown" };

/** First failing trial, else first unknown trial, else the first trial (mirrors `EvaluationRounds.verdictOf`). */
function preferredTrialIndex(runs: readonly EvaluationRunView[]): number {
  const failed = runs.findIndex(item => item.effective_verdict === "failed");
  if (failed >= 0) return failed;
  const unknown = runs.findIndex(item => item.effective_verdict === "unknown");
  return unknown >= 0 ? unknown : 0;
}

function stepLine(step: EvaluationStep): string {
  const readText = globalThis.t.text;
  const what = step.title ?? step.action;
  const note = step.outcome !== "succeeded" ? readText("workbench.settings-evaluation.step-failed")
    : step.recorded && step.change ? readText("workbench.settings-evaluation.step-not-really")
    : step.recorded ? readText("workbench.settings-evaluation.step-recorded") : "";
  return `<div class="ev-step">${mark(stepVerdict(step))}<div><div>${esc(what)}</div>${note ? `<div class="ev-low ev-small">${esc(note)}</div>` : ""}</div></div>`;
}

function expectationNotes(result: EvaluationExpectationResult): string {
  const reasons = result.unknown_reasons ?? [], failure = result.judge_failure?.trim() ?? "";
  if (result.effective_verdict === "passed" && !failure && !reasons.length) return "";
  const parts: string[] = [];
  if (reasons.includes("judge_unavailable")) {
    parts.push(`<div class="ev-low ev-small" data-ev-unknown-reason="judge_unavailable">${esc(globalThis.t.text("workbench.evaluation.error.model-unavailable"))}</div>`);
  }
  parts.push(`<div class="ev-low ev-small" data-ev-rationale>${esc(globalThis.say.text(result.rationale))}</div>`);
  if (failure) parts.push(`<div class="ev-low ev-xs" data-ev-judge-failure>${esc(failure)}</div>`);
  return parts.join("");
}

/** A shipped question's expectations go by the dictionary's words, the person's own by theirs. */
function judged(run: EvaluationRunView, sample: EvaluationSampleView | undefined, question: EvaluationRoundQuestion | undefined): string {
  const readText = globalThis.t.text;
  return run.expectation_results.flatMap((result: EvaluationExpectationResult) => {
    const expectation = sample?.expectations.find(item => item.expectation_id === result.expectation_id);
    const known = question?.sample_version === run.sample_version ? question.expectation_texts?.[result.expectation_id] : undefined;
    if (result.judge && result.judge.points.length) {
      const pointRows = result.judge.points.map(point => {
        const asked = expectation?.source === "evaluator" ? expectation.rule.points?.find(item => item.point_id === point.point_id) : undefined;
        const words = asked ? (asked.forbidden ? readText("workbench.settings-evaluation.point-not", { point: asked.requirement }) : asked.requirement) : point.point_id;
        const quote = point.quote?.trim();
        return `<div class="ev-step">${mark(POINT[point.verdict] ?? "unknown")}<div><div>${esc(words)}</div>${quote
          ? `<div class="ev-low ev-small" data-ev-quote>${esc(readText("common.punctuation.quoted", { value: quote }))}</div>` : ""}</div></div>`;
      });
      const hasFailedPoint = result.judge.points.some(point => point.verdict === "not_met");
      const showSummaryNotes = result.effective_verdict === "unknown" || Boolean(result.judge_failure?.trim())
        || (result.unknown_reasons?.length ?? 0) > 0 || (result.effective_verdict === "failed" && !hasFailedPoint);
      const notes = showSummaryNotes ? expectationNotes(result) : "";
      // Points about what was kept stand apart from those about the answer.
      if (expectation?.source === "evaluator" && expectation.rule.about === "kept") pointRows.unshift(`<div class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.talked-before-kept"))}</div>`);
      return notes ? [...pointRows, `<div class="ev-step">${mark(result.effective_verdict)}<div>${notes}</div></div>`] : pointRows;
    }
    return [`<div class="ev-step">${mark(result.effective_verdict)}<div><div>${esc(known ? globalThis.say.text(known) : expectation?.description ?? result.expectation_id)}</div>${expectationNotes(result)}</div></div>`];
  }).join("");
}

/** The conversations a question starts from, as the person said them, and what was kept of them. */
function earlierTalk(sample: EvaluationSampleView | undefined, run: EvaluationRunView): string {
  const readText = globalThis.t.text, before = sample?.version === run.sample_version ? sample.task?.before : undefined, kept = run.answer?.kept;
  const said = (before ?? []).map(({ turns }) => `<pre>${turns.map(({ text, incognito }) =>
    esc(incognito ? readText("common.punctuation.label-value", { label: readText("workbench.settings-evaluation.talked-before-hidden"), value: text }) : text)).join("\n")}</pre>`).join("");
  return (said ? `<h4>${esc(readText("workbench.settings-evaluation.talked-before"))}</h4>${said}` : "")
    + (kept ? `<h4>${esc(readText("workbench.settings-evaluation.talked-before-kept"))}</h4><pre data-ev-kept>${esc(kept.map(({ text }) => text).join("\n") || readText("workbench.settings-evaluation.talked-before-none"))}</pre>` : "");
}

function boardSummary(board: readonly EvaluationBoardTask[]): string {
  if (!board.length) return "";
  const readText = globalThis.t.text;
  const titles = new Map(board.map(task => [task.id, task.title]));
  const lines = board.map(task => {
    const stateKey = BOARD_STATE[task.state];
    const state = stateKey ? readText(stateKey) : task.state;
    const after = task.after?.length
      ? " " + readText("common.punctuation.in-parens", { value: "← " + globalThis.format.list.text(task.after.map(dep => titles.get(dep) ?? dep)) })
      : "";
    return `${task.title} · ${state}${after}`;
  });
  return `<h4>${esc(readText("workbench.assistant-board.tasks"))}</h4><pre data-ev-board>${esc(lines.join("\n"))}</pre>`;
}

const reviewChoices = (verdict: EvaluationVerdict): readonly (readonly [EvaluationVerdict, string])[] => {
  const readText = globalThis.t.text;
  if (verdict === "passed") return [["passed", readText("workbench.settings-evaluation.mark-stands")], ["failed", readText("workbench.settings-evaluation.actually-failed")]];
  if (verdict === "failed") return [["failed", readText("workbench.settings-evaluation.mark-stands")], ["passed", readText("workbench.settings-evaluation.actually-right")]];
  return [["passed", readText("workbench.settings-evaluation.count-right")], ["failed", readText("workbench.settings-evaluation.count-failed")], ["unknown", readText("workbench.settings-evaluation.leave-it")]];
};

interface QuestionViewState {
  readonly start: QuestionStart;
  readonly question?: EvaluationRoundQuestion;
  readonly currentRuns: readonly EvaluationRunView[];
  readonly beforeRun?: EvaluationRunView;
  readonly trialIndex: number;
  readonly sample?: EvaluationSampleView;
  readonly versions: readonly EvaluationSampleView[];
  readonly showing: "now" | "was";
  readonly full: boolean;
  readonly rejudging: boolean;
  readonly savingReview: boolean;
  readonly whyDraft: string;
}

function renderQuestionBody(v: QuestionViewState): string {
  const readText = globalThis.t.text;
  const { start, question, currentRuns, beforeRun, trialIndex, sample, versions, showing, full, rejudging, savingReview, whyDraft } = v;
  const own = start.own;
  const run = showing === "was" ? beforeRun : currentRuns[trialIndex];
  const asOf = (r: EvaluationRunView) => versions.find(version => version.version === r.sample_version) ?? sample;
  const title = own ? own.title : question ? titleOf(question) : sample ? sample.title : start.sample_id;
  const setId = question?.set_id ?? sample?.set_id ?? null;
  const purpose = question?.purpose ?? sample?.purpose;
  const where = own
    ? readText("workbench.settings-evaluation.own-where", {
        version: number(own.version),
        origin: own.origin?.kind === "work"
          ? readText("workbench.settings-evaluation.origin-work", { when: when(own.origin.at, "month-day") })
          : readText("workbench.settings-evaluation.origin-written"),
      })
    : setId ? readText(SET_NAMES[setId].name) + (purpose && purpose !== "tuning" ? " · " + readText("workbench.settings-evaluation.unseen") : "") : "";
  const review: EvaluationHumanReview | undefined = run?.human_reviews?.at(-1);
  const showVersionSeg = Boolean(beforeRun && currentRuns.length), showTrialSeg = showing === "now" && currentRuns.length > 1;
  const controls = showVersionSeg || showTrialSeg
    ? `<div class="ev-row ev-wrap">${showVersionSeg ? `<div class="ev-seg" role="group">${(["now", "was"] as const).map(which =>
        `<button type="button" aria-pressed="${showing === which}" data-ev-showing="${which}">${esc(readText(which === "now" ? "workbench.settings-evaluation.this-version" : "workbench.settings-evaluation.last-version"))}</button>`).join("")}</div>` : ""}${showTrialSeg
        ? `<div class="ev-seg" role="group" data-ev-trials>${currentRuns.map((item, at) =>
            `<button type="button" class="ev-row" aria-pressed="${at === trialIndex}" data-ev-trial="${at}">${mark(item.effective_verdict)}<span>${esc(readText("common.generated.formatted", { value: number(at + 1) }))}</span></button>`).join("")}</div>` : ""}</div>`
    : "";
  const reviewBox = !run ? "" : review && !rejudging
    ? `<div class="ev-box ev-small" data-ev-review><div class="ev-row ev-wrap">${mark(review.verdict)}<span>${esc(readText(review.verdict === run.automated_verdict
        ? "workbench.settings-evaluation.review-kept" : "workbench.settings-evaluation.review-changed"))}</span><strong data-ev-review-verdict="${esc(review.verdict)}">${esc(readText(VERDICT_LABEL[review.verdict]))}</strong><span class="ev-gap"></span><button type="button" class="ev-link" data-ev-rejudge>${esc(readText("workbench.settings-evaluation.judge-again"))}</button></div>${review.rationale.trim()
        ? `<div class="ev-low" data-ev-review-rationale>${esc(readText("common.punctuation.label-value", { label: readText("workbench.settings-evaluation.why"), value: review.rationale.trim() }))}</div>` : ""}</div>`
    : `<textarea class="mw-textarea ev-why" data-ev-why rows="2" aria-label="${esc(readText("workbench.settings-evaluation.why"))}" placeholder="${esc(readText("workbench.settings-evaluation.why-placeholder"))}">${esc(whyDraft)}</textarea>
    <div class="ev-row ev-wrap">${reviewChoices(run.automated_verdict).map(([verdict, label], at) => renderButton({ variant: at ? "ghost" : "secondary", label, attrs: { "data-ev-mark": verdict }, disabled: savingReview })).join("")}</div>`;
  return `<p class="ev-q-title">${esc(title)}</p><p class="ev-low ev-small">${esc(where)}</p>
    ${controls}
    ${!run ? `<p class="ev-low">${esc(readText("workbench.settings-evaluation.not-done-yet"))}</p>` : `
    ${own && run.sample_version !== own.version ? `<p class="ev-small ev-ended">${esc(readText("workbench.settings-evaluation.older-version", { version: number(run.sample_version) }))}</p>` : ""}
    <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.what-it-did"))}</h3>
    ${run.answer && run.answer.ended !== "finished" ? `<p class="ev-small ev-ended">${esc(readText(run.answer.stopped?.model_failure === "context_overflow" ? "workbench.settings-evaluation.ended-too-long" : ENDED[run.answer.ended]))}</p>` : ""}
    ${run.answer ? run.answer.steps.map(stepLine).join("") || `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.no-steps"))}</p>` : `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.from-records", { count: number(run.observed_conditions.record_count) }))}</p>`}
    ${run.answer ? `<button type="button" class="ev-link ev-small" data-ev-full aria-expanded="${full}">${esc(readText("workbench.settings-evaluation.full-record"))}</button>${full ? `<div class="ev-full">
      ${earlierTalk(asOf(run), run)}
      <h4>${esc(readText("workbench.settings-evaluation.reply"))}</h4><pre>${esc(run.answer.reply || readText("workbench.settings-evaluation.no-reply"))}</pre>
      ${boardSummary(run.answer.board ?? [])}
      ${run.answer.steps.map(step => `<h4>${esc(step.title ?? step.action)}</h4>${step.input ? `<pre>${esc(step.input)}</pre>` : ""}${step.result ? `<pre>${esc(step.result)}</pre>` : ""}`).join("")}</div>` : ""}` : ""}
    ${showing === "was" ? "" : `<h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.judged-on"))}</h3>${judged(run, asOf(run), question)}
    <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.your-view"))}</h3>${reviewBox}`}`}`;
}

async function fetchQuestionData(
  sampleId: string,
  initialRunIds: readonly string[] | undefined,
  roundId: string | undefined,
  effectiveBeforeRunId: string | undefined,
  effectiveAgainstRoundId: string | undefined,
  needsVersionsIfEmpty: boolean,
  signal: AbortSignal,
): Promise<{ currentRuns: EvaluationRunView[]; beforeRun?: EvaluationRunView; versions: EvaluationSampleView[] } | null> {
  let listed: EvaluationRunListOutput | undefined;
  let currentRuns: EvaluationRunView[];
  if (initialRunIds !== undefined) {
    const ids = [...new Set(initialRunIds)];
    currentRuns = ids.length ? await Promise.all(ids.map(run_id => callEvaluation<EvaluationRunView>("runs/get", { run_id }, signal))) : [];
  } else {
    listed = await callEvaluation<EvaluationRunListOutput>("runs/list", { sample_id: sampleId, page_size: 20 }, signal);
    if (signal.aborted) return null;
    const newest = listed.runs[0];
    currentRuns = newest
      ? (newest.round_id ? listed.runs.filter(run => run.round_id === newest.round_id && run.sample_version === newest.sample_version).reverse() : [newest])
      : [];
  }
  if (signal.aborted) return null;
  let beforeRun: EvaluationRunView | undefined;
  const anchor = currentRuns[0];
  if (anchor) {
    if (effectiveBeforeRunId) {
      beforeRun = await callEvaluation<EvaluationRunView>("runs/get", { run_id: effectiveBeforeRunId }, signal);
    } else if (effectiveAgainstRoundId) {
      const againstDetail = await callEvaluation<EvaluationRoundDetail>("rounds/get", { round_id: effectiveAgainstRoundId }, signal);
      if (signal.aborted) return null;
      const wasQuestion = againstDetail.questions.find(item => item.sample_id === sampleId && item.sample_version === anchor.sample_version);
      if (wasQuestion?.run_ids.length) {
        const wasRuns = await Promise.all([...new Set(wasQuestion.run_ids)].map(run_id => callEvaluation<EvaluationRunView>("runs/get", { run_id }, signal)));
        beforeRun = wasRuns[preferredTrialIndex(wasRuns)];
      }
    } else {
      listed ??= await callEvaluation<EvaluationRunListOutput>("runs/list", { sample_id: sampleId, page_size: 20 }, signal);
      if (signal.aborted) return null;
      const currentIds = new Set(currentRuns.map(run => run.run_id));
      const currentRoundId = anchor.round_id ?? roundId;
      beforeRun = listed.runs.find(run =>
        run.sample_version === anchor.sample_version && !currentIds.has(run.run_id) && (currentRoundId === undefined || run.round_id !== currentRoundId));
    }
  }
  if (signal.aborted) return null;
  const versions = currentRuns.length || needsVersionsIfEmpty
    ? (await callEvaluation<{ samples: EvaluationSampleView[] }>("samples/list", { sample_id: sampleId, all_versions: true }, signal)).samples
    : [];
  return signal.aborted ? null : { currentRuns, beforeRun, versions };
}

/** One question in the side panel: what the Assistant did this time and the time before, what it was judged on, and the person's own mark. */
export function openQuestion(root: HTMLElement, start: QuestionStart, changed: () => Promise<void>): void {
  const readText = globalThis.t.text;
  const roundDetails = [start.latest, start.recent, start.current].filter((detail): detail is EvaluationRoundDetail => detail !== undefined);
  const matchedDetail = start.round_id
    ? roundDetails.find(detail => detail.round.round_id === start.round_id)
    : roundDetails.find(detail => detail.questions.some(item => item.sample_id === start.sample_id));
  const question = start.question ?? matchedDetail?.questions.find(item => item.sample_id === start.sample_id)
    ?? roundDetails.flatMap(detail => detail.questions).find(item => item.sample_id === start.sample_id);
  const own = start.own;
  const initialRunIds = start.run_ids ?? (start.round_id || !own ? question?.run_ids : undefined);
  const effectiveAgainstRoundId = start.against_round_id ?? matchedDetail?.against?.round.round_id;
  const effectiveBeforeRunId = start.before_run_id ?? matchedDetail?.against?.changed.find(change => change.sample_id === start.sample_id)?.before_run_id;

  const side = openSide(root, readText("workbench.settings-evaluation.this-question"),
    own ? renderButton({ variant: "ghost", label: readText("workbench.settings-evaluation.edit-question"), attrs: { "data-ev-edit": "" } }) : "");
  let currentRuns: readonly EvaluationRunView[] = [], beforeRun: EvaluationRunView | undefined, trialIndex = 0;
  let sample: EvaluationSampleView | undefined = own, showing: "now" | "was" = "now", full = false, rejudging = false, savingReview = false, whyDraft = "";
  let versions: readonly EvaluationSampleView[] = [];
  const activeRun = () => showing === "was" ? beforeRun : currentRuns[trialIndex];
  const draw = () => {
    side.body.innerHTML = renderQuestionBody({ start, question, currentRuns, beforeRun, trialIndex, sample, versions, showing, full, rejudging, savingReview, whyDraft });
  };
  const load = async (preserveTrial = false) => {
    try {
      const loaded = await fetchQuestionData(start.sample_id, initialRunIds, start.round_id, effectiveBeforeRunId, effectiveAgainstRoundId, !own && !question, side.signal);
      if (!loaded) return;
      currentRuns = loaded.currentRuns;
      beforeRun = loaded.beforeRun;
      versions = loaded.versions;
      trialIndex = preserveTrial ? Math.min(trialIndex, Math.max(0, currentRuns.length - 1)) : preferredTrialIndex(currentRuns);
      if (!beforeRun && showing === "was") showing = "now";
      sample ??= [...versions].sort((a, b) => b.version - a.version)[0];
      rejudging = false; savingReview = false; whyDraft = "";
      draw();
    } catch (error) {
      savingReview = false;
      if (side.signal.aborted) return;
      side.body.innerHTML = `<p class="ev-low">${esc(readText("workbench.settings-evaluation.load-failed"))}</p>`;
      showFailure(error);
    }
  };
  side.body.parentElement!.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-ev-showing],[data-ev-trial],[data-ev-full],[data-ev-mark],[data-ev-rejudge],[data-ev-edit]");
    if (!target) return;
    const run = activeRun();
    const keepWhy = () => { const box = side.body.querySelector<HTMLTextAreaElement>("[data-ev-why]"); if (box) whyDraft = box.value; };
    if (target.dataset.evShowing) { keepWhy(); showing = target.dataset.evShowing as "now" | "was"; draw(); }
    else if (target.dataset.evTrial !== undefined) {
      const next = Number(target.dataset.evTrial);
      if (Number.isInteger(next) && next >= 0 && next < currentRuns.length) { trialIndex = next; rejudging = false; whyDraft = ""; draw(); }
    } else if (target.dataset.evFull !== undefined) { keepWhy(); full = !full; draw(); }
    else if (target.dataset.evEdit !== undefined && own) { side.close(); start.edit({ mode: "edit", sample: own }); }
    else if (target.dataset.evRejudge !== undefined) { rejudging = true; whyDraft = run?.human_reviews?.at(-1)?.rationale ?? ""; draw(); side.body.querySelector<HTMLElement>("[data-ev-why]")?.focus(); }
    else if (run && target.dataset.evMark && !savingReview) {
      const verdict = target.dataset.evMark as EvaluationVerdict;
      const rationale = side.body.querySelector<HTMLTextAreaElement>("[data-ev-why]")?.value.trim() ?? "";
      whyDraft = rationale; savingReview = true; draw();
      void callEvaluation("reviews/record", { run_id: run.run_id, verdict, ...(rationale ? { rationale } : {}) }, side.signal)
        .then(async () => { if (side.signal.aborted) return; await load(true); if (side.signal.aborted) return; await changed(); }, error => {
          savingReview = false;
          if (side.signal.aborted) return;
          draw(); showFailure(error);
        });
    }
  });
  side.body.innerHTML = `<p class="ev-low mw-loading" role="status">${esc(readText("workbench.settings-evaluation.loading"))}</p>`;
  void load();
}
