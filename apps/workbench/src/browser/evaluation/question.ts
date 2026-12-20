import type {
  EvaluationBoardTask, EvaluationExpectationResult, EvaluationHumanReview, EvaluationRoundDetail, EvaluationRoundQuestion, EvaluationRunListOutput,
  EvaluationRunView, EvaluationSampleResult, EvaluationSampleView, EvaluationStep, EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SET_NAMES, callEvaluation, esc, mark, number, readText, showFailure, stepVerdict, titleOf, when } from "./common.js";
import type { FormStart } from "./form.js";
import { openSide } from "./side.js";

/** How a question's answer ended when it did not simply finish. */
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

/** A step in the reader's words: what was called, and what came of it where it matters. */
function stepLine(step: EvaluationStep): string {
  const what = step.title ?? step.action;
  const note = step.outcome !== "succeeded" ? readText("workbench.settings-evaluation.step-failed")
    : step.recorded && step.change ? readText("workbench.settings-evaluation.step-not-really")
    : step.recorded ? readText("workbench.settings-evaluation.step-recorded") : "";
  return `<div class="ev-step">${mark(stepVerdict(step))}<div><div>${esc(what)}</div>${note ? `<div class="ev-low ev-small">${esc(note)}</div>` : ""}</div></div>`;
}

/** Details explaining why a non-passing or unjudged expectation received its verdict. */
function expectationNotes(result: EvaluationExpectationResult): string {
  const reasons = result.unknown_reasons ?? [];
  const failure = result.judge_failure?.trim() ?? "";
  const rationale = result.rationale?.trim() ?? "";
  if (result.effective_verdict === "passed" && !failure && !reasons.length) return "";
  const parts: string[] = [];
  if (reasons.includes("judge_unavailable")) {
    parts.push(`<div class="ev-low ev-small" data-ev-unknown-reason="judge_unavailable">${esc(readText("workbench.evaluation.error.model-unavailable"))}</div>`);
  }
  if (rationale) {
    parts.push(`<div class="ev-low ev-small" data-ev-rationale>${esc(rationale)}</div>`);
  }
  const otherReasons = reasons.filter(reason => reason !== "judge_unavailable");
  if (otherReasons.length && !rationale) {
    parts.push(`<div class="ev-low ev-small" data-ev-unknown-reason="${esc(otherReasons.join(","))}">${esc(globalThis.format.list.text(otherReasons))}</div>`);
  }
  if (failure) {
    parts.push(`<div class="ev-low ev-xs" data-ev-judge-failure>${esc(failure)}</div>`);
  }
  return parts.join("");
}

/** What each expectation was judged on: a model's points one by one (with quotes), or a check of the records. */
function judged(run: EvaluationRunView, sample: EvaluationSampleView | undefined): string {
  return run.expectation_results.flatMap((result: EvaluationExpectationResult) => {
    const expectation = sample?.expectations.find(item => item.expectation_id === result.expectation_id);
    if (result.judge && result.judge.points.length) {
      const pointRows = result.judge.points.map(point => {
        const asked = expectation?.source === "evaluator"
          ? expectation.rule.points?.find(item => item.point_id === point.point_id)
          : undefined;
        const words = asked
          ? asked.forbidden ? readText("workbench.settings-evaluation.point-not", { point: asked.requirement }) : asked.requirement
          : point.point_id;
        const quote = point.quote?.trim();
        return `<div class="ev-step">${mark(POINT[point.verdict] ?? "unknown")}<div><div>${esc(words)}</div>${quote
          ? `<div class="ev-low ev-small" data-ev-quote>${esc(readText("common.punctuation.quoted", { value: quote }))}</div>` : ""}</div></div>`;
      });
      const hasFailedPoint = result.judge.points.some(point => point.verdict === "not_met");
      const showSummaryNotes = result.effective_verdict === "unknown"
        || Boolean(result.judge_failure?.trim())
        || (result.unknown_reasons?.length ?? 0) > 0
        || (result.effective_verdict === "failed" && !hasFailedPoint);
      const notes = showSummaryNotes ? expectationNotes(result) : "";
      return notes ? [...pointRows, `<div class="ev-step">${mark(result.effective_verdict)}<div>${notes}</div></div>`] : pointRows;
    }
    const notes = expectationNotes(result);
    return [`<div class="ev-step">${mark(result.effective_verdict)}<div><div>${esc(expectation?.description ?? result.expectation_id)}</div>${notes}</div></div>`];
  }).join("");
}

/** Tasks created on the conversation's board when the Assistant stopped (e.g. TB-06). */
function boardSummary(board: readonly EvaluationBoardTask[]): string {
  if (!board.length) return "";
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

/** One question in the side panel: what the Assistant did this time and the time before, what it was judged on, and the person's own mark. */
export function openQuestion(root: HTMLElement, start: QuestionStart, changed: () => Promise<void>): void {
  const roundDetails = [start.latest, start.recent, start.current].filter((detail): detail is EvaluationRoundDetail => detail !== undefined);
  const matchedDetail = start.round_id
    ? roundDetails.find(detail => detail.round.round_id === start.round_id)
    : roundDetails.find(detail => detail.questions.some(item => item.sample_id === start.sample_id));
  const question = start.question
    ?? matchedDetail?.questions.find(item => item.sample_id === start.sample_id)
    ?? roundDetails.flatMap(detail => detail.questions).find(item => item.sample_id === start.sample_id);
  const own = start.own;
  const initialRunIds = start.run_ids ?? (start.round_id || !own ? question?.run_ids : undefined);
  const effectiveAgainstRoundId = start.against_round_id ?? matchedDetail?.against?.round.round_id;
  const effectiveBeforeRunId = start.before_run_id ?? matchedDetail?.against?.changed.find(change => change.sample_id === start.sample_id)?.before_run_id;

  const side = openSide(root, readText("workbench.settings-evaluation.this-question"),
    own ? renderButton({ variant: "ghost", label: readText("workbench.settings-evaluation.edit-question"), attrs: { "data-ev-edit": "" } }) : "");
  let currentRuns: readonly EvaluationRunView[] = [];
  let beforeRun: EvaluationRunView | undefined;
  let trialIndex = 0;
  let sample: EvaluationSampleView | undefined = own;
  let showing: "now" | "was" = "now";
  let full = false;
  let rejudging = false;
  let savingReview = false;
  let whyDraft = "";
  /** Every version of the question: a run is shown with the points of the version it was done at. */
  let versions: readonly EvaluationSampleView[] = [];
  const asOf = (run: EvaluationRunView) => versions.find(version => version.version === run.sample_version) ?? sample;
  const activeRun = () => showing === "was" ? beforeRun : currentRuns[trialIndex];

  const draw = () => {
    const run = activeRun();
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
      : setId
        ? readText(SET_NAMES[setId].name) + (purpose && purpose !== "tuning" ? " · " + readText("workbench.settings-evaluation.unseen") : "")
        : "";
    const review: EvaluationHumanReview | undefined = run?.human_reviews?.at(-1);
    const showVersionSeg = Boolean(beforeRun && currentRuns.length);
    const showTrialSeg = showing === "now" && currentRuns.length > 1;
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
      <div class="ev-row ev-wrap">${choices(run.automated_verdict).map(([verdict, label], at) => renderButton({ variant: at ? "ghost" : "secondary", label, attrs: { "data-ev-mark": verdict }, disabled: savingReview })).join("")}</div>`;

    side.body.innerHTML = `<p class="ev-q-title">${esc(title)}</p><p class="ev-low ev-small">${esc(where)}</p>
      ${controls}
      ${!run ? `<p class="ev-low">${esc(readText("workbench.settings-evaluation.not-done-yet"))}</p>` : `
      ${own && run.sample_version !== own.version ? `<p class="ev-small ev-ended">${esc(readText("workbench.settings-evaluation.older-version", { version: number(run.sample_version) }))}</p>` : ""}
      <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.what-it-did"))}</h3>
      ${run.answer && run.answer.ended !== "finished" ? `<p class="ev-small ev-ended">${esc(readText(ENDED[run.answer.ended]))}</p>` : ""}
      ${run.answer ? run.answer.steps.map(stepLine).join("") || `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.no-steps"))}</p>` : `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.from-records", { count: number(run.observed_conditions.record_count) }))}</p>`}
      ${run.answer ? `<button type="button" class="ev-link ev-small" data-ev-full aria-expanded="${full}">${esc(readText("workbench.settings-evaluation.full-record"))}</button>${full ? `<div class="ev-full">
        <h4>${esc(readText("workbench.settings-evaluation.reply"))}</h4><pre>${esc(run.answer.reply || readText("workbench.settings-evaluation.no-reply"))}</pre>
        ${boardSummary(run.answer.board ?? [])}
        ${run.answer.steps.map(step => `<h4>${esc(step.title ?? step.action)}</h4>${step.input ? `<pre>${esc(step.input)}</pre>` : ""}${step.result ? `<pre>${esc(step.result)}</pre>` : ""}`).join("")}</div>` : ""}` : ""}
      ${showing === "was" ? "" : `<h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.judged-on"))}</h3>${judged(run, asOf(run))}
      <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.your-view"))}</h3>${reviewBox}`}`}`;
  };
  /** The marks the person can give, each with its words: keep the machine's, or say otherwise. */
  const choices = (verdict: EvaluationVerdict): readonly (readonly [EvaluationVerdict, string])[] => verdict === "passed"
    ? [["passed", readText("workbench.settings-evaluation.mark-stands")], ["failed", readText("workbench.settings-evaluation.actually-failed")]]
    : verdict === "failed" ? [["failed", readText("workbench.settings-evaluation.mark-stands")], ["passed", readText("workbench.settings-evaluation.actually-right")]]
    : [["passed", readText("workbench.settings-evaluation.count-right")], ["failed", readText("workbench.settings-evaluation.count-failed")], ["unknown", readText("workbench.settings-evaluation.leave-it")]];

  const load = async (preserveTrial = false) => {
    try {
      let listed: EvaluationRunListOutput | undefined;
      if (initialRunIds !== undefined) {
        const ids = [...new Set(initialRunIds)];
        currentRuns = ids.length
          ? await Promise.all(ids.map(run_id => callEvaluation<EvaluationRunView>("runs/get", { run_id }, side.signal)))
          : [];
      } else {
        listed = await callEvaluation<EvaluationRunListOutput>("runs/list", { sample_id: start.sample_id, page_size: 20 }, side.signal);
        if (side.signal.aborted) return;
        const newest = listed.runs[0];
        currentRuns = newest
          ? newest.round_id
            ? listed.runs.filter(run => run.round_id === newest.round_id && run.sample_version === newest.sample_version).reverse()
            : [newest]
          : [];
      }
      if (side.signal.aborted) return;

      const anchor = currentRuns[0];
      if (!anchor) {
        beforeRun = undefined;
      } else if (effectiveBeforeRunId) {
        beforeRun = await callEvaluation<EvaluationRunView>("runs/get", { run_id: effectiveBeforeRunId }, side.signal);
      } else if (effectiveAgainstRoundId) {
        const againstDetail = await callEvaluation<EvaluationRoundDetail>("rounds/get", { round_id: effectiveAgainstRoundId }, side.signal);
        if (side.signal.aborted) return;
        const wasQuestion = againstDetail.questions.find(item => item.sample_id === start.sample_id && item.sample_version === anchor.sample_version);
        if (wasQuestion?.run_ids.length) {
          const wasRuns = await Promise.all([...new Set(wasQuestion.run_ids)].map(run_id => callEvaluation<EvaluationRunView>("runs/get", { run_id }, side.signal)));
          beforeRun = wasRuns[preferredTrialIndex(wasRuns)];
        } else {
          beforeRun = undefined;
        }
      } else {
        listed ??= await callEvaluation<EvaluationRunListOutput>("runs/list", { sample_id: start.sample_id, page_size: 20 }, side.signal);
        if (side.signal.aborted) return;
        const currentIds = new Set(currentRuns.map(run => run.run_id));
        const currentRoundId = anchor.round_id ?? start.round_id;
        beforeRun = listed.runs.find(run =>
          run.sample_version === anchor.sample_version
          && !currentIds.has(run.run_id)
          && (currentRoundId === undefined || run.round_id !== currentRoundId));
      }
      if (side.signal.aborted) return;

      trialIndex = preserveTrial
        ? Math.min(trialIndex, Math.max(0, currentRuns.length - 1))
        : preferredTrialIndex(currentRuns);
      if (!beforeRun && showing === "was") showing = "now";

      versions = currentRuns.length || (!own && !question)
        ? (await callEvaluation<{ samples: EvaluationSampleView[] }>("samples/list", { sample_id: start.sample_id, all_versions: true }, side.signal)).samples
        : [];
      if (side.signal.aborted) return;
      sample ??= [...versions].sort((a, b) => b.version - a.version)[0];
      rejudging = false;
      savingReview = false;
      whyDraft = "";
      draw();
    } catch (error) {
      savingReview = false;
      if (side.signal.aborted) return;
      // What failed is on the toast; the panel says it could not read rather than go on reading.
      side.body.innerHTML = `<p class="ev-low">${esc(readText("workbench.settings-evaluation.load-failed"))}</p>`;
      showFailure(error);
    }
  };
  side.body.parentElement!.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-ev-showing],[data-ev-trial],[data-ev-full],[data-ev-mark],[data-ev-rejudge],[data-ev-edit]");
    if (!target) return;
    const run = activeRun();
    const keepWhy = () => {
      const box = side.body.querySelector<HTMLTextAreaElement>("[data-ev-why]");
      if (box) whyDraft = box.value;
    };
    if (target.dataset.evShowing) { keepWhy(); showing = target.dataset.evShowing as "now" | "was"; draw(); }
    else if (target.dataset.evTrial !== undefined) {
      const next = Number(target.dataset.evTrial);
      if (Number.isInteger(next) && next >= 0 && next < currentRuns.length) {
        trialIndex = next;
        rejudging = false;
        whyDraft = "";
        draw();
      }
    } else if (target.dataset.evFull !== undefined) { keepWhy(); full = !full; draw(); }
    else if (target.dataset.evEdit !== undefined && own) { side.close(); start.edit({ mode: "edit", sample: own }); }
    else if (target.dataset.evRejudge !== undefined) { rejudging = true; whyDraft = run?.human_reviews?.at(-1)?.rationale ?? ""; draw(); side.body.querySelector<HTMLElement>("[data-ev-why]")?.focus(); }
    else if (run && target.dataset.evMark && !savingReview) {
      const verdict = target.dataset.evMark as EvaluationVerdict;
      const rationale = side.body.querySelector<HTMLTextAreaElement>("[data-ev-why]")?.value.trim() ?? "";
      whyDraft = rationale;
      savingReview = true;
      draw();
      void callEvaluation("reviews/record", { run_id: run.run_id, verdict, ...(rationale ? { rationale } : {}) }, side.signal)
        .then(async () => {
          if (side.signal.aborted) return;
          await load(true);
          if (side.signal.aborted) return;
          await changed();
        }, error => {
          savingReview = false;
          if (side.signal.aborted) return;
          draw();
          showFailure(error);
        });
    }
  });
  side.body.innerHTML = `<p class="ev-low mw-loading" role="status">${esc(readText("workbench.settings-evaluation.loading"))}</p>`;
  void load();
}
