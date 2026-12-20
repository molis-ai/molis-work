import type {
  EvaluationExpectationResult, EvaluationHumanReview, EvaluationRoundDetail, EvaluationRunListOutput, EvaluationRunView, EvaluationSampleResult, EvaluationSampleView,
  EvaluationStep, EvaluationVerdict,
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

export interface QuestionStart {
  readonly sample_id: string;
  readonly latest?: EvaluationRoundDetail;
  readonly own?: EvaluationSampleView;
  readonly results: readonly EvaluationSampleResult[];
  readonly edit: (start: FormStart) => void;
}

const POINT: Readonly<Record<string, EvaluationVerdict>> = { met: "passed", not_met: "failed", cannot_tell: "unknown" };

/** A step in the reader's words: what was called, and what came of it where it matters. */
function stepLine(step: EvaluationStep): string {
  const what = step.title ?? step.action;
  const note = step.outcome !== "succeeded" ? readText("workbench.settings-evaluation.step-failed")
    : step.recorded && step.change ? readText("workbench.settings-evaluation.step-not-really")
    : step.recorded ? readText("workbench.settings-evaluation.step-recorded") : "";
  return `<div class="ev-step">${mark(stepVerdict(step))}<div><div>${esc(what)}</div>${note ? `<div class="ev-low ev-small">${esc(note)}</div>` : ""}</div></div>`;
}

/** What each expectation was judged on: a model's points one by one, or a check of the records. */
function judged(run: EvaluationRunView, sample: EvaluationSampleView | undefined): string {
  return run.expectation_results.flatMap((result: EvaluationExpectationResult) => {
    const expectation = sample?.expectations.find(item => item.expectation_id === result.expectation_id);
    if (result.judge && expectation?.source === "evaluator") {
      return result.judge.points.map(point => {
        const asked = expectation.rule.points?.find(item => item.point_id === point.point_id);
        const words = asked ? asked.forbidden ? readText("workbench.settings-evaluation.point-not", { point: asked.requirement }) : asked.requirement : point.point_id;
        return `<div class="ev-step">${mark(POINT[point.verdict] ?? "unknown")}<span>${esc(words)}</span></div>`;
      });
    }
    return [`<div class="ev-step">${mark(result.effective_verdict)}<span>${esc(expectation?.description ?? result.expectation_id)}</span></div>`];
  }).join("");
}

/** One question in the side panel: what the Assistant did this time and the time before, what it was judged on, and the person's own mark. */
export function openQuestion(root: HTMLElement, start: QuestionStart, changed: () => Promise<void>): void {
  const question = start.latest?.questions.find(item => item.sample_id === start.sample_id);
  const own = start.own;
  const title = own ? own.title : question ? titleOf(question) : start.sample_id;
  const side = openSide(root, readText("workbench.settings-evaluation.this-question"),
    own ? renderButton({ variant: "ghost", label: readText("workbench.settings-evaluation.edit-question"), attrs: { "data-ev-edit": "" } }) : "");
  let runs: readonly EvaluationRunView[] = [], sample: EvaluationSampleView | undefined = own, showing: "now" | "was" = "now", full = false, rejudging = false;
  /** Every version of the question: a run is shown with the points of the version it was done at. */
  let versions: readonly EvaluationSampleView[] = [];
  const asOf = (run: EvaluationRunView) => versions.find(version => version.version === run.sample_version) ?? sample;

  const draw = () => {
    const run = runs[showing === "now" ? 0 : 1];
    const where = own
      ? readText("workbench.settings-evaluation.own-where", { version: number(own.version), origin: own.origin?.kind === "work" ? readText("workbench.settings-evaluation.origin-work", { when: when(own.origin.at, "month-day") }) : readText("workbench.settings-evaluation.origin-written") })
      : question?.set_id ? readText(SET_NAMES[question.set_id].name) + (question.purpose !== "tuning" ? " · " + readText("workbench.settings-evaluation.unseen") : "") : "";
    const review: EvaluationHumanReview | undefined = run?.human_reviews.at(-1);
    side.body.innerHTML = `<p class="ev-q-title">${esc(title)}</p><p class="ev-low ev-small">${esc(where)}</p>
      ${runs.length > 1 ? `<div class="ev-seg" role="group">${(["now", "was"] as const).map(which => `<button type="button" aria-pressed="${showing === which}" data-ev-showing="${which}">${esc(readText(which === "now" ? "workbench.settings-evaluation.this-version" : "workbench.settings-evaluation.last-version"))}</button>`).join("")}</div>` : ""}
      ${!run ? `<p class="ev-low">${esc(readText("workbench.settings-evaluation.not-done-yet"))}</p>` : `
      ${own && run.sample_version !== own.version ? `<p class="ev-small ev-ended">${esc(readText("workbench.settings-evaluation.older-version", { version: number(run.sample_version) }))}</p>` : ""}
      <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.what-it-did"))}</h3>
      ${run.answer && run.answer.ended !== "finished" ? `<p class="ev-small ev-ended">${esc(readText(ENDED[run.answer.ended]))}</p>` : ""}
      ${run.answer ? run.answer.steps.map(stepLine).join("") || `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.no-steps"))}</p>` : `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.from-records", { count: number(run.observed_conditions.record_count) }))}</p>`}
      ${run.answer ? `<button type="button" class="ev-link ev-small" data-ev-full aria-expanded="${full}">${esc(readText("workbench.settings-evaluation.full-record"))}</button>${full ? `<div class="ev-full">
        <h4>${esc(readText("workbench.settings-evaluation.reply"))}</h4><pre>${esc(run.answer.reply || readText("workbench.settings-evaluation.no-reply"))}</pre>
        ${run.answer.steps.map(step => `<h4>${esc(step.title ?? step.action)}</h4>${step.input ? `<pre>${esc(step.input)}</pre>` : ""}${step.result ? `<pre>${esc(step.result)}</pre>` : ""}`).join("")}</div>` : ""}` : ""}
      ${showing === "was" ? "" : `<h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.judged-on"))}</h3>${judged(run, asOf(run))}
      <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.your-view"))}</h3>${review && !rejudging ? `<div class="ev-box ev-small">${esc(readText(review.verdict === run.automated_verdict
        ? "workbench.settings-evaluation.review-kept" : "workbench.settings-evaluation.review-changed"))} <button type="button" class="ev-link" data-ev-rejudge>${esc(readText("workbench.settings-evaluation.judge-again"))}</button></div>` : `
      <textarea class="mw-textarea ev-why" data-ev-why rows="2" aria-label="${esc(readText("workbench.settings-evaluation.why"))}" placeholder="${esc(readText("workbench.settings-evaluation.why-placeholder"))}"></textarea>
      <div class="ev-row ev-wrap">${choices(run.automated_verdict).map(([verdict, label], at) => renderButton({ variant: at ? "ghost" : "secondary", label, attrs: { "data-ev-mark": verdict } })).join("")}</div>`}`}`}`;
  };
  /** The marks the person can give, each with its words: keep the machine's, or say otherwise. */
  const choices = (verdict: EvaluationVerdict): readonly (readonly [EvaluationVerdict, string])[] => verdict === "passed"
    ? [["passed", readText("workbench.settings-evaluation.mark-stands")], ["failed", readText("workbench.settings-evaluation.actually-failed")]]
    : verdict === "failed" ? [["failed", readText("workbench.settings-evaluation.mark-stands")], ["passed", readText("workbench.settings-evaluation.actually-right")]]
    : [["passed", readText("workbench.settings-evaluation.count-right")], ["failed", readText("workbench.settings-evaluation.count-failed")], ["unknown", readText("workbench.settings-evaluation.leave-it")]];

  const load = async () => {
    try {
      const listed = await callEvaluation<EvaluationRunListOutput>("runs/list", { sample_id: start.sample_id, page_size: 10 }, side.signal);
      if (side.signal.aborted) return;
      const newest = listed.runs[0];
      runs = newest ? [newest, ...listed.runs.slice(1).filter(run => run.sample_version === newest.sample_version && run.round_id !== newest.round_id).slice(0, 1)] : [];
      versions = newest ? (await callEvaluation<{ samples: EvaluationSampleView[] }>("samples/list", { sample_id: start.sample_id, all_versions: true }, side.signal)).samples : [];
      if (side.signal.aborted) return;
      sample ??= [...versions].sort((a, b) => b.version - a.version)[0];
      rejudging = false;
      draw();
    } catch (error) {
      if (side.signal.aborted) return;
      // What failed is on the toast; the panel says it could not read rather than go on reading.
      side.body.innerHTML = `<p class="ev-low">${esc(readText("workbench.settings-evaluation.load-failed"))}</p>`;
      showFailure(error);
    }
  };
  side.body.parentElement!.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-ev-showing],[data-ev-full],[data-ev-mark],[data-ev-rejudge],[data-ev-edit]");
    if (!target) return;
    const run = runs[showing === "now" ? 0 : 1];
    if (target.dataset.evShowing) { showing = target.dataset.evShowing as "now" | "was"; draw(); }
    else if (target.dataset.evFull !== undefined) { full = !full; draw(); }
    else if (target.dataset.evEdit !== undefined && own) { side.close(); start.edit({ mode: "edit", sample: own }); }
    else if (target.dataset.evRejudge !== undefined) { rejudging = true; draw(); side.body.querySelector<HTMLElement>("[data-ev-why]")?.focus(); }
    else if (run && target.dataset.evMark) {
      const verdict = target.dataset.evMark as EvaluationVerdict;
      const rationale = side.body.querySelector<HTMLTextAreaElement>("[data-ev-why]")?.value.trim() ?? "";
      void callEvaluation("reviews/record", { run_id: run.run_id, verdict, ...(rationale ? { rationale } : {}) }).then(load).then(changed, showFailure);
    }
  });
  side.body.innerHTML = `<p class="ev-low mw-loading" role="status">${esc(readText("workbench.settings-evaluation.loading"))}</p>`;
  void load();
}
