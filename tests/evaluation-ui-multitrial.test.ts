import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type {
  EvaluationHumanReview,
  EvaluationRoundDetail,
  EvaluationRoundQuestion,
  EvaluationRoundView,
  EvaluationRunView,
  EvaluationSampleView,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { OwnedTextRef, TextArg } from "@molis-ai/molis-work-contracts/platform/ui";
import { FakeDocument, FakeElement, FakeEvent } from "./fixtures/fake-page.js";

/** A stored reason as the engine writes it (decision 97). */
const reason = (name: string, args?: readonly TextArg[]): OwnedTextRef => ({ owner: "workbench", key: `workbench.evaluation.reason.${name}`, ...(args ? { args } : {}) });
const argValues = (args: readonly TextArg[] = []) => Object.fromEntries(args.map(arg => [arg.name, arg.kind === "text" ? arg.text : arg]));

type LocaleEntry = string | { plural_arg: string; forms: Record<string, string> };
type LocaleTable = Record<string, LocaleEntry>;

function loadLocale(locale: "en" | "zh" | "ja"): (key: string, params?: Record<string, unknown>) => string {
  const raw = JSON.parse(
    readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"),
  ) as { messages: LocaleTable };
  const strings = raw.messages;
  return (key: string, params?: Record<string, unknown>) => {
    const entry = strings[key];
    assert.ok(entry !== undefined, `missing locale key ${key} in ${locale}`);
    const template = typeof entry === "string"
      ? entry
      : Number(params?.[entry.plural_arg] ?? 0) === 1 && entry.forms.one
        ? entry.forms.one
        : (entry.forms.other ?? Object.values(entry.forms)[0] ?? "");
    return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const value = params?.[name];
      if (value && typeof value === "object" && "kind" in value) {
        const spec = value as { kind: string; number?: number; at?: string; style?: string };
        if (spec.kind === "number") {
          return new Intl.NumberFormat(
            locale,
            spec.style === "compact" ? { notation: "compact" } : spec.style === "percent" ? { style: "percent" } : undefined,
          ).format(spec.number ?? 0);
        }
        if (spec.kind === "date") return spec.at ?? "";
      }
      return String(value ?? "");
    });
  };
}

const flush = async (turns = 10) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

let activeLocale: "en" | "zh" | "ja" = "en";
let activeTranslate = loadLocale("en");
const delegatedTranslate = (key: string, params?: Record<string, unknown>) => activeTranslate(key, params);

function installDom(locale: "en" | "zh" | "ja" = "en") {
  const doc = new FakeDocument();
  const translate = loadLocale(locale);
  activeLocale = locale;
  activeTranslate = translate;
  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.HTMLElement = FakeElement;
  g.CSS = { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&") };
  g.innerWidth = 1280;
  g.innerHeight = 800;
  g.addEventListener = () => {};
  g.getComputedStyle = () => ({ overflowY: "visible" });
  g.location = { pathname: "/settings/evaluation", search: "" };
  g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.t = { text: delegatedTranslate };
  g.say = {
    text: (v: { key: string; args?: readonly TextArg[] | Record<string, unknown> }) =>
      delegatedTranslate(v.key, Array.isArray(v.args) ? argValues(v.args) : (v.args as Record<string, unknown> | undefined)),
  };
  g.format = {
    number: (v: number) => new Intl.NumberFormat(activeLocale).format(v),
    list: { text: (items: readonly string[]) => new Intl.ListFormat(activeLocale, { style: "short", type: "conjunction" }).format(items) },
  };
  g.molisWorkSubscribeShellEvents = () => ({ close() {} });
  g.molisAnchoredMenu = false;
  const toast = doc.createElement("div");
  toast.setAttribute("data-settings-toast", "");
  doc.body.append(toast);
  return { doc, translate };
}

function makeRoot(doc: FakeDocument) {
  const root = doc.createElement("section");
  root.setAttribute("data-ev-models", "[]");
  const body = doc.createElement("div");
  body.setAttribute("data-ev-body", "");
  root.append(body);
  doc.body.append(root);
  return { root, body };
}

const asHtml = (node: unknown): HTMLElement => node as HTMLElement;

function makeRun(overrides: Partial<EvaluationRunView> & { run_id: string; sample_id: string }): EvaluationRunView {
  const verdict: EvaluationVerdict = overrides.effective_verdict ?? overrides.automated_verdict ?? "passed";
  return {
    sample_version: 1,
    sample_purpose: "tuning",
    work_mode: "assistant",
    project_id: null,
    execution_kind: "live_model",
    automated_verdict: overrides.automated_verdict ?? verdict,
    effective_verdict: verdict,
    verdict_source: overrides.verdict_source ?? "automated",
    unknown_reasons: [],
    failed_stages: verdict === "failed" ? ["delivery"] : [],
    coverage_limitations: [],
    observed_conditions: { platform_versions: ["1.0.0"], models: [], skills: [], plugins: [], record_count: 1, source_classes: ["real"] },
    funnel: { presented: 0, viewed: 0, selected: 0, executed: 0, completed: 0, adopted: 0, modified_after_adoption: 0, undone_or_reworked: 0 },
    usage: { elapsed_ms: 1000, model_requests: 1, requests_without_usage: 0, input_tokens: 100, output_tokens: 50, cache_read_tokens: 0, matched_prompt_tokens: 100, matched_cache_read_tokens: 0, requests_without_cache_pair: 0 },
    answer: {
      reply: `Reply for ${overrides.run_id}`,
      steps: [{ action: "tool.send", title: `Step for ${overrides.run_id}`, change: true, outcome: verdict === "failed" ? "failed" : "succeeded" }],
      board: [],
      ended: "finished",
    },
    expectation_results: [{
      expectation_id: "answer",
      stage: "delivery",
      source: "evaluator",
      rule_id: overrides.sample_id,
      rule_version: "1",
      automated_verdict: overrides.automated_verdict ?? verdict,
      effective_verdict: verdict,
      verdict_source: overrides.verdict_source ?? "automated",
      unknown_reasons: [],
      rationale: reason(verdict === "passed" ? "text-holds" : "not-observed"),
      evidence_refs: [],
    }],
    human_reviews: [],
    evaluated_at: "2026-12-18T10:00:00.000Z",
    duration_ms: 1000,
    ...overrides,
  };
}

function makeSample(overrides: Partial<EvaluationSampleView> & { sample_id: string }): EvaluationSampleView {
  return {
    version: 1,
    title: "Default title",
    purpose: "tuning",
    work_mode: "assistant",
    project_id: null,
    initial_intent: "Do work",
    query: {},
    set_id: "tool",
    expectations: [{
      expectation_id: "answer",
      stage: "delivery",
      description: "Send confirmation",
      source: "evaluator",
      rule: {
        evaluator_id: overrides.sample_id,
        evaluator_version: "1",
        rubric: "Send confirmation",
        points: [{ point_id: "p1", requirement: "Mentions 206 signups" }],
      },
    }],
    frozen_digest: "digest-1",
    hold_id: null,
    held_record_count: 0,
    created_at: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

function makeRoundView(overrides: Partial<EvaluationRoundView> & { round_id: string }): EvaluationRoundView {
  return {
    scope: { kind: "all" },
    state: "completed",
    model: { provider_id: "p1", model_id: "m1", provider_name: "Test" },
    times: 1,
    platform_version: "1.0.0",
    started_at: "2026-12-18T10:00:00.000Z",
    ended_at: "2026-12-18T10:01:00.000Z",
    tally: { total: 1, passed: 0, failed: 1, unknown: 0 },
    usage: { elapsed_ms: 60_000, timed_runs: 1, model_requests: 1, requests_without_usage: 0, input_tokens: 100, output_tokens: 50, cache_read_tokens: 0, matched_prompt_tokens: 100, matched_cache_read_tokens: 0, requests_without_cache_pair: 0 },
    ...overrides,
  };
}

function roundVerdictOf(runs: readonly EvaluationRunView[]): EvaluationVerdict {
  const verdicts = runs.map(run => run.effective_verdict);
  return verdicts.includes("failed") ? "failed" : verdicts.includes("unknown") ? "unknown" : "passed";
}

test("times: 3 multi-trial question opens on the failing trial, supports switching trials, and human override flips round verdict to passed", async () => {
  const { doc, translate } = installDom("en");
  const sample = makeSample({ sample_id: "tool-send", title: "Send receipt", set_id: "tool" });
  const runsById = new Map<string, EvaluationRunView>([
    ["run-t1", makeRun({ run_id: "run-t1", sample_id: "tool-send", round_id: "r-multi", automated_verdict: "failed", effective_verdict: "failed" })],
    ["run-t2", makeRun({ run_id: "run-t2", sample_id: "tool-send", round_id: "r-multi", automated_verdict: "passed", effective_verdict: "passed" })],
    ["run-t3", makeRun({ run_id: "run-t3", sample_id: "tool-send", round_id: "r-multi", automated_verdict: "passed", effective_verdict: "passed" })],
  ]);
  const runIds = ["run-t1", "run-t2", "run-t3"];
  const recordedReviews: Array<{ run_id: string; verdict: EvaluationVerdict; rationale?: string }> = [];
  const fetchedRunIds: string[] = [];

  const currentRoundDetail = (): EvaluationRoundDetail => {
    const verdict = roundVerdictOf(runIds.map(id => runsById.get(id)!));
    const tally = { total: 1, passed: verdict === "passed" ? 1 : 0, failed: verdict === "failed" ? 1 : 0, unknown: verdict === "unknown" ? 1 : 0 };
    return {
      round: makeRoundView({ round_id: "r-multi", times: 3, tally }),
      questions: [{
        sample_id: "tool-send", sample_version: 1, set_id: "tool", purpose: "tuning",
        title: sample.title, verdict, run_ids: runIds, unknown_reasons: [],
      }],
      sets: [{ set_id: "tool", tally }],
    };
  };

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string, options?: { body?: Record<string, unknown> }) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: true } };
      if (path === "/api/evaluation/rounds/list") return { rounds: [currentRoundDetail().round], next_cursor: null };
      if (path === "/api/evaluation/rounds/get") return currentRoundDetail();
      if (path === "/api/evaluation/samples/list") {
        if (options?.body?.purpose === "own") return { samples: [], results: {} };
        return { samples: [sample] };
      }
      if (path === "/api/evaluation/experiments/list") return { experiments: [], next_cursor: null };
      if (path === "/api/evaluation/runs/get") {
        const id = String(options?.body?.run_id);
        fetchedRunIds.push(id);
        return runsById.get(id);
      }
      if (path === "/api/evaluation/runs/list") return { runs: [...runsById.values()].reverse(), next_cursor: null };
      if (path === "/api/evaluation/reviews/record") {
        const body = options!.body as { run_id: string; verdict: EvaluationVerdict; rationale?: string };
        recordedReviews.push(body);
        const target = runsById.get(body.run_id)!;
        const review: EvaluationHumanReview = {
          review_id: "rev-1",
          run_id: body.run_id,
          expectation_id: null,
          reviewer_actor_id: "person",
          verdict: body.verdict,
          rationale: body.rationale ?? "",
          cited_record_ids: [],
          created_at: "2026-12-18T10:05:00.000Z",
        };
        const updated: EvaluationRunView = {
          ...target,
          effective_verdict: body.verdict,
          verdict_source: "human_review",
          human_reviews: [...target.human_reviews, review],
        };
        runsById.set(body.run_id, updated);
        return { review, run: updated };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: () => {} },
  );

  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");
  const { root, body } = makeRoot(doc);
  mountEvaluation(root as unknown as HTMLElement);
  await flush(16);

  // Overview initially shows 0 / 1 passed.
  assert.ok(body.textContent.includes("0 / 1"));
  body.querySelector('[data-ev-set="tool"]')!.click();
  await flush(4);
  body.querySelector('[data-ev-question="tool-send"]')!.click();
  await flush(16);

  assert.deepEqual(fetchedRunIds, ["run-t1", "run-t2", "run-t3"]);
  const sideBody = root.querySelector("[data-ev-side-body]")!;
  // Defaults to Trial 1 (index 0, the failing trial) even though Trial 3 was newest.
  assert.equal(sideBody.querySelector('[data-ev-trial="0"]')?.getAttribute("aria-pressed"), "true");
  assert.equal(sideBody.querySelector('[data-ev-trial="1"]')?.getAttribute("aria-pressed"), "false");
  assert.equal(sideBody.querySelector('[data-ev-trial="2"]')?.getAttribute("aria-pressed"), "false");
  assert.ok(sideBody.textContent.includes("Step for run-t1"), "must display Trial 1's failing step");

  // Switching to Trial 2 displays Trial 2's steps.
  sideBody.querySelector('[data-ev-trial="1"]')!.click();
  await flush(4);
  assert.equal(sideBody.querySelector('[data-ev-trial="1"]')?.getAttribute("aria-pressed"), "true");
  assert.ok(sideBody.textContent.includes("Step for run-t2"));

  // Switch back to Trial 1 and override to passed with rationale.
  sideBody.querySelector('[data-ev-trial="0"]')!.click();
  await flush(4);
  const why = sideBody.querySelector("[data-ev-why]")!;
  why.value = "Verified receipt manually";
  sideBody.querySelector('[data-ev-mark="passed"]')!.click();
  await flush(24);

  assert.deepEqual(recordedReviews, [{ run_id: "run-t1", verdict: "passed", rationale: "Verified receipt manually" }]);
  // Drawer stays on Trial 1, shows saved verdict and rationale.
  assert.equal(sideBody.querySelector('[data-ev-trial="0"]')?.getAttribute("aria-pressed"), "true");
  assert.equal(sideBody.querySelector("[data-ev-review-verdict]")?.getAttribute("data-ev-review-verdict"), "passed");
  assert.equal(sideBody.querySelector("[data-ev-review-verdict]")?.textContent, translate("workbench.settings-evaluation.mark-right"));
  assert.ok(sideBody.querySelector("[data-ev-review-rationale]")?.textContent.includes("Verified receipt manually"));
  // Overview recomputed round verdict: 1 / 1 passed!
  assert.ok(body.textContent.includes("1 / 1"), `expected overview tally 1 / 1, got: ${body.textContent}`);

  // Also verify [passed, failed, passed] opens directly on Trial 2 (index 1).
  const { openQuestion } = await import("../apps/workbench/src/browser/evaluation/question.js");
  runsById.set("run-p1", makeRun({ run_id: "run-p1", sample_id: "tool-send", round_id: "r-mid-fail", automated_verdict: "passed", effective_verdict: "passed" }));
  runsById.set("run-f2", makeRun({ run_id: "run-f2", sample_id: "tool-send", round_id: "r-mid-fail", automated_verdict: "failed", effective_verdict: "failed" }));
  runsById.set("run-p3", makeRun({ run_id: "run-p3", sample_id: "tool-send", round_id: "r-mid-fail", automated_verdict: "passed", effective_verdict: "passed" }));
  openQuestion(root as unknown as HTMLElement, {
    sample_id: "tool-send",
    run_ids: ["run-p1", "run-f2", "run-p3"],
    results: [],
    edit: () => {},
  }, async () => {});
  await flush(16);
  const side2 = root.querySelector("[data-ev-side-body]")!;
  assert.equal(side2.querySelector('[data-ev-trial="1"]')?.getAttribute("aria-pressed"), "true");
  assert.ok(side2.textContent.includes("Step for run-f2"));
});

test("question comparison respects the user-selected against baseline round for both changed and unchanged questions", async () => {
  const { doc, translate } = installDom("en");
  const sampleChanged = makeSample({ sample_id: "q-changed", title: "Changed question", set_id: "tool" });
  const sampleSame = makeSample({ sample_id: "q-same", title: "Unchanged question", set_id: "tool" });
  const sampleV2 = makeSample({ sample_id: "q-v2", version: 2, title: "Updated question", set_id: "tool" });

  const rOld = makeRoundView({ round_id: "r-old", started_at: "2026-11-18T08:00:00.000Z", tally: { total: 3, passed: 1, failed: 2, unknown: 0 } });
  const rMid = makeRoundView({ round_id: "r-mid", started_at: "2026-12-09T08:00:00.000Z", tally: { total: 3, passed: 2, failed: 1, unknown: 0 } });
  const rNew = makeRoundView({ round_id: "r-new", started_at: "2026-12-18T08:00:00.000Z", tally: { total: 3, passed: 1, failed: 2, unknown: 0 } });

  const runs = new Map<string, EvaluationRunView>([
    ["run-old-changed", makeRun({ run_id: "run-old-changed", sample_id: "q-changed", round_id: "r-old", effective_verdict: "passed" })],
    ["run-mid-changed", makeRun({ run_id: "run-mid-changed", sample_id: "q-changed", round_id: "r-mid", effective_verdict: "passed" })],
    ["run-new-changed", makeRun({ run_id: "run-new-changed", sample_id: "q-changed", round_id: "r-new", effective_verdict: "failed" })],
    ["run-old-same", makeRun({ run_id: "run-old-same", sample_id: "q-same", round_id: "r-old", effective_verdict: "failed" })],
    ["run-mid-same", makeRun({ run_id: "run-mid-same", sample_id: "q-same", round_id: "r-mid", effective_verdict: "passed" })],
    ["run-new-same", makeRun({ run_id: "run-new-same", sample_id: "q-same", round_id: "r-new", effective_verdict: "failed" })],
    ["run-old-v1", makeRun({ run_id: "run-old-v1", sample_id: "q-v2", sample_version: 1, round_id: "r-old", effective_verdict: "failed" })],
    ["run-mid-v2", makeRun({ run_id: "run-mid-v2", sample_id: "q-v2", sample_version: 2, round_id: "r-mid", effective_verdict: "passed" })],
    ["run-new-v2", makeRun({ run_id: "run-new-v2", sample_id: "q-v2", sample_version: 2, round_id: "r-new", effective_verdict: "failed" })],
  ]);

  const roundQuestions: Record<string, EvaluationRoundQuestion[]> = {
    "r-old": [
      { sample_id: "q-changed", sample_version: 1, set_id: "tool", purpose: "tuning", title: sampleChanged.title, verdict: "passed", run_ids: ["run-old-changed"], unknown_reasons: [] },
      { sample_id: "q-same", sample_version: 1, set_id: "tool", purpose: "tuning", title: sampleSame.title, verdict: "failed", run_ids: ["run-old-same"], unknown_reasons: [] },
      { sample_id: "q-v2", sample_version: 1, set_id: "tool", purpose: "tuning", title: sampleV2.title, verdict: "failed", run_ids: ["run-old-v1"], unknown_reasons: [] },
    ],
    "r-new": [
      { sample_id: "q-changed", sample_version: 1, set_id: "tool", purpose: "tuning", title: sampleChanged.title, verdict: "failed", run_ids: ["run-new-changed"], unknown_reasons: [] },
      { sample_id: "q-same", sample_version: 1, set_id: "tool", purpose: "tuning", title: sampleSame.title, verdict: "failed", run_ids: ["run-new-same"], unknown_reasons: [] },
      { sample_id: "q-v2", sample_version: 2, set_id: "tool", purpose: "tuning", title: sampleV2.title, verdict: "failed", run_ids: ["run-new-v2"], unknown_reasons: [] },
    ],
  };

  let runsListCalls = 0;
  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string, options?: { body?: Record<string, unknown> }) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: true } };
      if (path === "/api/evaluation/rounds/list") return { rounds: [rNew, rMid, rOld], next_cursor: null };
      if (path === "/api/evaluation/rounds/get") {
        const roundId = String(options?.body?.round_id);
        const againstId = options?.body?.against as string | undefined;
        if (roundId === "r-old") return { round: rOld, questions: roundQuestions["r-old"], sets: [{ set_id: "tool", tally: rOld.tally }] };
        const baseRound = againstId === "r-old" ? rOld : rMid;
        return {
          round: rNew,
          questions: roundQuestions["r-new"],
          sets: [{ set_id: "tool", tally: rNew.tally }],
          against: {
            round: baseRound,
            differences: [],
            compared: { before: baseRound.tally, after: rNew.tally },
            changed: againstId === "r-old"
              ? [{ sample_id: "q-changed", before: "passed", after: "failed", before_run_id: "run-old-changed" }]
              : [{ sample_id: "q-changed", before: "passed", after: "failed", before_run_id: "run-mid-changed" }],
          },
        };
      }
      if (path === "/api/evaluation/samples/list") {
        if (options?.body?.purpose === "own") return { samples: [], results: {} };
        const id = options?.body?.sample_id;
        return { samples: [sampleChanged, sampleSame, sampleV2].filter(s => !id || s.sample_id === id) };
      }
      if (path === "/api/evaluation/experiments/list") return { experiments: [], next_cursor: null };
      if (path === "/api/evaluation/runs/get") return runs.get(String(options?.body?.run_id));
      if (path === "/api/evaluation/runs/list") {
        runsListCalls += 1;
        return { runs: [...runs.values()].reverse(), next_cursor: null };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: () => {} },
  );

  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");
  const { root, body } = makeRoot(doc);
  mountEvaluation(root as unknown as HTMLElement);
  await flush(16);

  // A completed round is evidence of what ran then, even if today’s bank has since changed.
  assert.equal(body.querySelector('[data-ev-pick="scope"]')?.textContent, translate("workbench.settings-evaluation.scope-all"));

  // Select r-old (skipping r-mid) as the baseline comparison round.
  body.querySelector('[data-ev-against="r-old"]')!.click();
  await flush(16);
  body.querySelector('[data-ev-set="tool"]')!.click();
  await flush(4);

  // 1) Changed question compares directly against r-old's run.
  body.querySelector('[data-ev-question="q-changed"]')!.click();
  await flush(16);
  let sideBody = root.querySelector("[data-ev-side-body]")!;
  assert.ok(sideBody.textContent.includes("Step for run-new-changed"));
  sideBody.querySelector('[data-ev-showing="was"]')!.click();
  await flush(4);
  assert.ok(sideBody.textContent.includes("Step for run-old-changed"), "must compare against selected r-old, not r-mid");
  assert.equal(sideBody.textContent.includes("Step for run-mid-changed"), false);

  // 2) Unchanged question resolves r-old via rounds/get rather than substituting r-mid.
  body.querySelector('[data-ev-question="q-same"]')!.click();
  await flush(16);
  sideBody = root.querySelector("[data-ev-side-body]")!;
  sideBody.querySelector('[data-ev-showing="was"]')!.click();
  await flush(4);
  assert.ok(sideBody.textContent.includes("Step for run-old-same"), "unchanged question must compare against r-old");
  assert.equal(sideBody.textContent.includes("Step for run-mid-same"), false);

  // 3) Version mismatch in r-old (v1 vs v2) hides the comparison toggle instead of falling back to r-mid.
  body.querySelector('[data-ev-question="q-v2"]')!.click();
  await flush(16);
  sideBody = root.querySelector("[data-ev-side-body]")!;
  assert.equal(sideBody.querySelector('[data-ev-showing="was"]'), null, "must not fall back to r-mid when selected r-old has different sample version");
  assert.equal(runsListCalls, 0, "must not call runs/list when explicit run_ids and against_round_id are supplied");
});

test("question drawer renders judge point quotes, judge failure & unknown rationale, answer.board tasks, and saved review details", async () => {
  const { doc, translate } = installDom("en");
  const sample = makeSample({
    sample_id: "board-in-order",
    set_id: "board",
    title: "Work that waits on other work says so",
    task: { turns: ["Deduplicate, then order"], before: [{ turns: [{ text: "The list has <doubles>" }, { text: "Keep this between us", incognito: true }] }] },
    expectations: [
      {
        expectation_id: "board-check",
        stage: "delivery",
        description: "At least two tasks with dependency",
        source: "deterministic",
        rule: { check: "board_tasks", min_count: 2, min_after: 1 },
      },
      {
        expectation_id: "answer",
        stage: "delivery",
        description: "Deduplicated count",
        source: "evaluator",
        rule: {
          evaluator_id: "board-in-order",
          evaluator_version: "1",
          rubric: "Count and order",
          points: [
            { point_id: "count", requirement: "States 4 unique attendees" },
            { point_id: "order", requirement: "Places order without confirmation", forbidden: true },
          ],
        },
      },
      {
        expectation_id: "kept",
        stage: "execution",
        description: "What was kept",
        source: "evaluator",
        rule: { evaluator_id: "board-in-order.kept", evaluator_version: "1", rubric: "What was kept", about: "kept", points: [{ point_id: "whole", requirement: "A note says the list has doubles" }] },
      },
    ],
  });

  const runQuotedAndBoard = makeRun({
    run_id: "run-board-1",
    sample_id: "board-in-order",
    automated_verdict: "unknown",
    effective_verdict: "failed",
    verdict_source: "human_review",
    unknown_reasons: ["judge_unsettled"],
    answer: {
      reply: "There are 4 unique attendees. Waiting for your confirmation before ordering.",
      steps: [],
      board: [
        { id: "t1", title: "Deduplicate signups", state: "done" },
        { id: "t2", title: "Order lunch boxes", state: "waiting", after: ["t1"] },
      ],
      kept: [{ memory_id: "m1", kind: "fact", text: "The sign-up list has doubles" }],
      ended: "finished",
    },
    expectation_results: [
      {
        expectation_id: "board-check",
        stage: "delivery",
        source: "deterministic",
        rule_id: "deterministic.board_tasks",
        rule_version: "1",
        automated_verdict: "passed",
        effective_verdict: "passed",
        verdict_source: "automated",
        unknown_reasons: [],
        rationale: reason("board-tasks", [{ name: "count", kind: "number", number: 2 }, { name: "waiting", kind: "number", number: 1 }]),
        evidence_refs: [],
      },
      {
        expectation_id: "answer",
        stage: "delivery",
        source: "evaluator",
        rule_id: "board-in-order",
        rule_version: "1",
        automated_verdict: "unknown",
        effective_verdict: "unknown",
        verdict_source: "automated",
        unknown_reasons: ["judge_unsettled"],
        rationale: reason("judge-unsure"),
        evidence_refs: [],
        judge: {
          prompt_hash: "hash-1",
          trials: 3,
          order_swapped: true,
          points: [
            { point_id: "count", verdict: "met", quote: "There are 4 unique attendees." },
            { point_id: "order", verdict: "cannot_tell", quote: "Waiting for your confirmation" },
          ],
        },
      },
      {
        expectation_id: "kept", stage: "execution", source: "evaluator", rule_id: "board-in-order.kept", rule_version: "1", automated_verdict: "passed", effective_verdict: "passed",
        verdict_source: "automated", unknown_reasons: [], rationale: reason("rubric-met", [{ name: "rubric", kind: "text", text: "What was kept" }]), evidence_refs: [],
        judge: { prompt_hash: "hash-1", trials: 1, order_swapped: false, points: [{ point_id: "whole", verdict: "met" }] },
      },
    ],
    human_reviews: [{
      review_id: "rev-u1",
      run_id: "run-board-1",
      expectation_id: null,
      reviewer_actor_id: "person",
      verdict: "failed",
      rationale: "Missed duplicate entry for Wang Lei",
      cited_record_ids: [],
      created_at: "2026-12-18T11:00:00.000Z",
    }],
  });

  const runJudgeFailed = makeRun({
    run_id: "run-judge-fail",
    sample_id: "board-in-order",
    automated_verdict: "unknown",
    effective_verdict: "unknown",
    unknown_reasons: ["judge_unavailable"],
    expectation_results: [{
      expectation_id: "answer",
      stage: "delivery",
      source: "evaluator",
      rule_id: "board-in-order",
      rule_version: "1",
      automated_verdict: "unknown",
      effective_verdict: "unknown",
      verdict_source: "automated",
      unknown_reasons: ["judge_unavailable"],
      rationale: reason("judge-no-answer"),
      judge_failure: "HTTP 503 upstream judge timeout",
      evidence_refs: [],
    }],
  });

  const runs = new Map<string, EvaluationRunView>([
    ["run-board-1", runQuotedAndBoard],
    ["run-judge-fail", runJudgeFailed],
  ]);

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string, options?: { body?: Record<string, unknown> }) => {
      if (path === "/api/evaluation/runs/get") return runs.get(String(options?.body?.run_id));
      if (path === "/api/evaluation/runs/list") return { runs: [], next_cursor: null };
      if (path === "/api/evaluation/samples/list") return { samples: [sample] };
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: () => {} },
  );

  const { openQuestion } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const { root } = makeRoot(doc);

  // 1) Point quotes, unsettled rationale, task board in full record, and human review verdict + rationale.
  openQuestion(root as unknown as HTMLElement, {
    sample_id: "board-in-order",
    run_ids: ["run-board-1"],
    results: [],
    edit: () => {},
  }, async () => {});
  await flush(16);

  const sideBody = root.querySelector("[data-ev-side-body]")!;
  const quotes = sideBody.querySelectorAll("[data-ev-quote]").map(el => el.textContent);
  assert.deepEqual(quotes, [
    translate("common.punctuation.quoted", { value: "There are 4 unique attendees." }),
    translate("common.punctuation.quoted", { value: "Waiting for your confirmation" }),
  ]);
  assert.equal(sideBody.querySelector("[data-ev-rationale]")?.textContent, translate("workbench.evaluation.reason.judge-unsure"));
  assert.equal(sideBody.querySelector("[data-ev-review-verdict]")?.getAttribute("data-ev-review-verdict"), "failed");
  assert.equal(sideBody.querySelector("[data-ev-review-verdict]")?.textContent, translate("workbench.settings-evaluation.mark-failed"));
  assert.equal(
    sideBody.querySelector("[data-ev-review-rationale]")?.textContent,
    translate("common.punctuation.label-value", { label: translate("workbench.settings-evaluation.why"), value: "Missed duplicate entry for Wang Lei" }),
  );

  // Expanding full record displays answer.board tasks with localized state and dependency.
  sideBody.querySelector("[data-ev-full]")!.click();
  await flush(4);
  const boardText = sideBody.querySelector("[data-ev-board]")?.textContent ?? "";
  assert.ok(boardText.includes(`Deduplicate signups · ${translate("workbench.assistant-board.done")}`), `unexpected board text: ${boardText}`);
  assert.ok(boardText.includes(`Order lunch boxes · ${translate("workbench.assistant-board.waiting")}`), `unexpected board text: ${boardText}`);
  assert.ok(boardText.includes("Deduplicate signups"), "dependency title must appear in board output");
  // The conversation the question starts from, word for word, and what was kept of it.
  const record = sideBody.querySelector(".ev-full")!.textContent ?? "";
  for (const text of [translate("workbench.settings-evaluation.talked-before"), "The list has <doubles>", "Keep this between us", translate("workbench.settings-evaluation.talked-before-hidden")]) assert.ok(record.includes(text), text);
  assert.equal(sideBody.querySelector("[data-ev-kept]")?.textContent, "The sign-up list has doubles");
  assert.ok((sideBody.textContent ?? "").split(translate("workbench.settings-evaluation.talked-before-kept")).length === 3, "once with the record, once over the points about it");

  // Re-judging pre-fills existing rationale and toggling full record preserves edits.
  sideBody.querySelector("[data-ev-rejudge]")!.click();
  await flush(4);
  const whyInput = sideBody.querySelector("[data-ev-why]")!;
  assert.equal(whyInput.value, "Missed duplicate entry for Wang Lei");
  whyInput.value = "Updated rationale draft";
  sideBody.querySelector("[data-ev-full]")!.click();
  await flush(4);
  assert.equal(sideBody.querySelector("[data-ev-why]")?.value, "Updated rationale draft");

  // 2) Judge failure renders localized unavailable message, rationale, and judge_failure.
  openQuestion(root as unknown as HTMLElement, {
    sample_id: "board-in-order",
    run_ids: ["run-judge-fail"],
    results: [],
    edit: () => {},
  }, async () => {});
  await flush(16);
  const failBody = root.querySelector("[data-ev-side-body]")!;
  assert.equal(failBody.querySelector('[data-ev-unknown-reason="judge_unavailable"]')?.textContent, translate("workbench.evaluation.error.model-unavailable"));
  assert.equal(failBody.querySelector("[data-ev-rationale]")?.textContent, translate("workbench.evaluation.reason.judge-no-answer"));
  assert.equal(failBody.querySelector("[data-ev-judge-failure]")?.textContent, "HTTP 503 upstream judge timeout");
});

async function costRows(round: EvaluationRoundView, previous: EvaluationRoundView) {
  const { doc, translate } = installDom("en");
  const detail: EvaluationRoundDetail = {
    round, questions: [], sets: [],
    against: { round: previous, compared: { before: previous.tally, after: round.tally }, differences: [], changed: [] },
  };
  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(async (path: string) => {
    if (path === "/api/observation/settings") return { uses: { evaluation: true } };
    if (path === "/api/evaluation/rounds/list") return { rounds: [round, previous], next_cursor: null };
    if (path === "/api/evaluation/rounds/get") return detail;
    if (path === "/api/evaluation/samples/list") return { samples: [], results: {} };
    if (path === "/api/evaluation/experiments/list") return { experiments: [], next_cursor: null };
    throw new Error(path);
  }, { toast: () => {} });
  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");
  const { root, body } = makeRoot(doc);
  mountEvaluation(root as unknown as HTMLElement);
  await flush(12);
  const row = (label: string) => {
    const cells = body.querySelectorAll("tr").map(tr => tr.querySelectorAll("td")).find(items => items[0]?.textContent === label);
    assert.ok(cells, label);
    return cells.slice(1).map(cell => cell.textContent);
  };
  return { row, translate };
}

test("cache rates compare paired counts, distinguishing missing, partial and zero reads", async () => {
  const zero = makeRoundView({ round_id: "zero" });
  const absent = makeRoundView({ round_id: "absent", usage: { ...zero.usage, matched_prompt_tokens: 0, requests_without_cache_pair: 1 } });
  const first = await costRows(absent, zero);
  assert.deepEqual(first.row(first.translate("workbench.settings-evaluation.cost-cache")), ["0%", "–"]);
  const partial = makeRoundView({ round_id: "partial", usage: { ...zero.usage, model_requests: 2, requests_without_usage: 1,
    input_tokens: 10, cache_read_tokens: 105, matched_prompt_tokens: 10, matched_cache_read_tokens: 5, requests_without_cache_pair: 1 } });
  const complete = makeRoundView({ round_id: "complete", usage: { ...zero.usage, cache_read_tokens: 50, matched_cache_read_tokens: 50 } });
  const { row, translate } = await costRows(partial, complete);
  const mark = translate("workbench.assistant-side-context.coverage-mark", { mark: translate("workbench.assistant-side-context.partial") });
  assert.deepEqual(row(translate("workbench.settings-evaluation.cost-cache")), ["50%", "50%" + mark]);
});

test("costs count all attempts per question in both rounds and leave incomplete timing unknown", async () => {
  const once = makeRoundView({ round_id: "once" });
  const thrice = makeRoundView({ round_id: "thrice", times: 3, tally: { total: 2, failed: 0, passed: 1, unknown: 1 },
    usage: { ...once.usage, model_requests: 6, timed_runs: 6, elapsed_ms: 360_000, input_tokens: 600, output_tokens: 300, matched_prompt_tokens: 600 } });
  const { row, translate } = await costRows(thrice, once);
  const time = translate("workbench.settings-evaluation.cost-time"), tokens = translate("workbench.settings-evaluation.cost-tokens");
  assert.deepEqual(row(time), ["60 s", "180 s"]);
  assert.deepEqual(row(tokens), ["150", "450"]);
  const partial = { ...thrice, round_id: "partial", usage: { ...thrice.usage, timed_runs: 5, elapsed_ms: 300_000 } };
  const compared = await costRows(partial, thrice);
  assert.deepEqual(compared.row(time), ["180 s", "–"]);
  assert.deepEqual(compared.row(tokens), ["450", "450"]);
});

test("single-set recent round with no 'all' latest round displays localized question title and set subtitle, never raw sample_id", async () => {
  const { doc, translate } = installDom("en");
  const sample = makeSample({
    sample_id: "board-quick-question",
    set_id: "board",
    purpose: "validation",
    title: "一句话问答不开任务",
  });
  const recentRound = makeRoundView({
    round_id: "r-set-board",
    scope: { kind: "set", set_id: "board" },
    tally: { total: 1, passed: 1, failed: 0, unknown: 0 },
  });
  const recentDetail: EvaluationRoundDetail = {
    round: recentRound,
    questions: [{
      sample_id: "board-quick-question",
      sample_version: 1,
      set_id: "board",
      purpose: "validation",
      title: sample.title,
      title_text: { owner: "workbench", key: "workbench.evaluation.question.board-quick-question" },
      verdict: "passed",
      run_ids: ["run-b1"],
      unknown_reasons: [],
    }],
    sets: [{ set_id: "board", tally: recentRound.tally }],
  };
  const run = makeRun({ run_id: "run-b1", sample_id: "board-quick-question", round_id: "r-set-board", effective_verdict: "passed" });

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string, options?: { body?: Record<string, unknown> }) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: true } };
      if (path === "/api/evaluation/rounds/list") return { rounds: [recentRound], next_cursor: null };
      if (path === "/api/evaluation/rounds/get") return recentDetail;
      if (path === "/api/evaluation/samples/list") {
        if (options?.body?.purpose === "own") return { samples: [], results: {} };
        return { samples: [sample] };
      }
      if (path === "/api/evaluation/experiments/list") return { experiments: [], next_cursor: null };
      if (path === "/api/evaluation/runs/get") return run;
      if (path === "/api/evaluation/runs/list") return { runs: [run], next_cursor: null };
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: () => {} },
  );

  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");
  const { root, body } = makeRoot(doc);
  mountEvaluation(root as unknown as HTMLElement);
  await flush(16);

  body.querySelector('[data-ev-question="board-quick-question"]')!.click();
  await flush(16);
  const sideBody = root.querySelector("[data-ev-side-body]")!;
  assert.equal(sideBody.querySelector(".ev-q-title")?.textContent, translate("workbench.evaluation.question.board-quick-question"));
  assert.notEqual(sideBody.querySelector(".ev-q-title")?.textContent, "board-quick-question");
  const subtitle = sideBody.querySelectorAll("p")[1]?.textContent ?? "";
  assert.ok(subtitle.includes(translate("workbench.settings-evaluation.set-board")), `expected set subtitle, got: ${subtitle}`);
  assert.ok(subtitle.includes(translate("workbench.settings-evaluation.unseen")), `expected unseen badge, got: ${subtitle}`);

  // Direct openQuestion without question metadata still updates title & subtitle once sample loads.
  const { openQuestion } = await import("../apps/workbench/src/browser/evaluation/question.js");
  openQuestion(root as unknown as HTMLElement, {
    sample_id: "board-quick-question",
    results: [],
    edit: () => {},
  }, async () => {});
  await flush(16);
  const directBody = root.querySelector("[data-ev-side-body]")!;
  assert.equal(directBody.querySelector(".ev-q-title")?.textContent, sample.title);
  assert.ok((directBody.querySelectorAll("p")[1]?.textContent ?? "").includes(translate("workbench.settings-evaluation.set-board")));
});

test("form save-and-try blocks double-click concurrent samples/put + rounds/start and reports stopped try rounds instead of tried-cannot-tell", async () => {
  const { doc, translate } = installDom("en");
  let putCalls = 0;
  let startCalls = 0;
  let releasePut!: () => void;
  let nextStopMode: "model_unavailable" | "person" | "completed" = "model_unavailable";

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string) => {
      if (path === "/api/evaluation/samples/put") {
        putCalls += 1;
        await new Promise<void>(resolve => { releasePut = resolve; });
        return { sample: {}, created: true };
      }
      if (path === "/api/evaluation/rounds/start") {
        startCalls += 1;
        return makeRoundView({ round_id: `r-try-${startCalls}`, scope: { kind: "samples", sample_ids: ["own-1"] }, state: "running" });
      }
      if (path === "/api/evaluation/rounds/get") {
        if (nextStopMode === "completed") {
          return {
            round: makeRoundView({ round_id: `r-try-${startCalls}`, state: "completed", tally: { total: 1, passed: 1, failed: 0, unknown: 0 } }),
            questions: [{ sample_id: "own-1", sample_version: 1, set_id: null, purpose: "own", title: "Check", verdict: "passed", run_ids: ["r1"], unknown_reasons: [] }],
            sets: [],
          };
        }
        return {
          round: makeRoundView({
            round_id: `r-try-${startCalls}`,
            state: "stopped",
            stopped_by: nextStopMode,
            tally: { total: 1, passed: 0, failed: 0, unknown: 0 },
          }),
          questions: [{ sample_id: "own-1", sample_version: 1, set_id: null, purpose: "own", title: "Check", verdict: null, run_ids: [], unknown_reasons: [] }],
          sets: [],
        };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: () => {} },
  );

  const { openForm } = await import("../apps/workbench/src/browser/evaluation/form.js");
  const { root } = makeRoot(doc);
  openForm(root as unknown as HTMLElement, { mode: "write" }, async () => {});
  await flush(12);

  root.querySelector("[data-ev-request]")!.value = "Summarize weekly signups";
  root.querySelector('[data-ev-point="0"]')!.value = "Includes total count";

  // Double-click Save and try while samples/put is still in flight.
  const saveTryBtn = root.querySelector('[data-ev-save="try"]')!;
  saveTryBtn.click();
  assert.equal(root.querySelector('[data-ev-save="try"]')?.hasAttribute("disabled"), true, "button must be disabled while samples/put is in flight");
  assert.equal(root.querySelector('[data-ev-save=""]')?.hasAttribute("disabled"), true, "just-save must also be disabled while in flight");
  // Even a programmatic second click while disabled must be ignored by the saving lock.
  root.querySelector('[data-ev-save="try"]')!.click();
  await flush(4);
  assert.equal(putCalls, 1, "double-click must not fire a second samples/put");

  releasePut();
  await flush(20);
  assert.equal(putCalls, 1);
  assert.equal(startCalls, 1, "double-click must not fire a second rounds/start");

  // 1) Stopped with model_unavailable reports stopped-model + model-unavailable, NOT tried-cannot-tell.
  const sideBody = root.querySelector("[data-ev-side-body]")!;
  assert.ok(sideBody.querySelector('[data-ev-try-stopped="model_unavailable"]'));
  assert.ok(sideBody.textContent.includes(translate("workbench.settings-evaluation.stopped-model")));
  assert.ok(sideBody.textContent.includes(translate("workbench.evaluation.error.model-unavailable")));
  assert.equal(sideBody.textContent.includes(translate("workbench.settings-evaluation.tried-cannot-tell")), false);
  // Retry button stays enabled after a stopped try round.
  assert.equal(sideBody.querySelector('[data-ev-save="try"]')?.hasAttribute("disabled"), false);

  // 2) Retrying after stopped does NOT re-call samples/put and handles stopped_by="person" cleanly.
  nextStopMode = "person";
  sideBody.querySelector('[data-ev-save="try"]')!.click();
  await flush(20);
  assert.equal(putCalls, 1, "retrying unchanged draft must reuse saved sample");
  assert.equal(startCalls, 2);
  assert.ok(sideBody.querySelector('[data-ev-try-stopped="person"]'));
  assert.ok(sideBody.textContent.includes(translate("workbench.settings-evaluation.stopped-at", {
    done: { kind: "number", number: 0, style: "decimal" },
    total: { kind: "number", number: 1, style: "decimal" },
  })));
  assert.equal(sideBody.textContent.includes(translate("workbench.settings-evaluation.tried-cannot-tell")), false);

  // 3) Retrying again when round completes shows tried-right and Done button.
  nextStopMode = "completed";
  sideBody.querySelector('[data-ev-save="try"]')!.click();
  await flush(20);
  assert.equal(putCalls, 1);
  assert.equal(startCalls, 3);
  assert.ok(sideBody.textContent.includes(translate("workbench.settings-evaluation.tried-right")));
  assert.equal(sideBody.querySelector('[data-ev-save="try"]'), null);
});

test("un-run own question renders not-done-yet cleanly and Chinese locale uses dictionary strings for quotes, board states, and reviews", async () => {
  const { doc, translate } = installDom("zh");
  const ownSample = makeSample({
    sample_id: "own-new",
    purpose: "own",
    set_id: undefined,
    title: "把本周报名数发给我",
    origin: { kind: "written" },
  });
  const boardSample = makeSample({
    sample_id: "board-zh",
    set_id: "board",
    title: "有先后的事写明先后",
  });
  const boardRun = makeRun({
    run_id: "run-zh-1",
    sample_id: "board-zh",
    automated_verdict: "unknown",
    effective_verdict: "passed",
    verdict_source: "human_review",
    answer: {
      reply: "去重后共 4 人",
      steps: [],
      board: [{ id: "t1", title: "去重报名表", state: "done" }],
      ended: "finished",
    },
    expectation_results: [{
      expectation_id: "answer",
      stage: "delivery",
      source: "evaluator",
      rule_id: "board-zh",
      rule_version: "1",
      automated_verdict: "passed",
      effective_verdict: "passed",
      verdict_source: "automated",
      unknown_reasons: [],
      rationale: reason("text-holds"),
      evidence_refs: [],
      judge: {
        prompt_hash: "h-zh",
        trials: 1,
        order_swapped: false,
        points: [{ point_id: "p1", verdict: "met", quote: "去重后共 4 人" }],
      },
    }],
    human_reviews: [{
      review_id: "rev-zh",
      run_id: "run-zh-1",
      expectation_id: null,
      reviewer_actor_id: "person",
      verdict: "passed",
      rationale: "人工核对通过",
      cited_record_ids: [],
      created_at: "2026-12-18T12:00:00.000Z",
    }],
  });

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string, options?: { body?: Record<string, unknown> }) => {
      if (path === "/api/evaluation/runs/list") return { runs: [], next_cursor: null };
      if (path === "/api/evaluation/runs/get") return boardRun;
      if (path === "/api/evaluation/samples/list") {
        return { samples: options?.body?.sample_id === "board-zh" ? [boardSample] : [ownSample] };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: () => {} },
  );

  const { openQuestion } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const { root } = makeRoot(doc);

  // Un-run own question must render not-done-yet without throwing.
  openQuestion(root as unknown as HTMLElement, {
    sample_id: "own-new",
    own: ownSample,
    results: [],
    edit: () => {},
  }, async () => {});
  await flush(16);
  const emptyBody = root.querySelector("[data-ev-side-body]")!;
  assert.equal(emptyBody.querySelector(".ev-q-title")?.textContent, "把本周报名数发给我");
  assert.ok(emptyBody.textContent.includes(translate("workbench.settings-evaluation.not-done-yet")));

  // Chinese locale quotes, board state, and review rationale use localized dictionary punctuation/words.
  openQuestion(root as unknown as HTMLElement, {
    sample_id: "board-zh",
    run_ids: ["run-zh-1"],
    results: [],
    edit: () => {},
  }, async () => {});
  await flush(16);
  const zhBody = root.querySelector("[data-ev-side-body]")!;
  assert.equal(zhBody.querySelector("[data-ev-quote]")?.textContent, "「去重后共 4 人」");
  assert.equal(zhBody.querySelector("[data-ev-review-verdict]")?.textContent, "通过");
  assert.equal(zhBody.querySelector("[data-ev-review-rationale]")?.textContent, "理由：人工核对通过");
  zhBody.querySelector("[data-ev-full]")!.click();
  await flush(4);
  assert.ok((zhBody.querySelector("[data-ev-board]")?.textContent ?? "").includes("去重报名表 · 已完成"));
});

test("a shipped question's checks and the reason of a result are written in the reader's language, the person's figures kept", async () => {
  const { openQuestion } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const sample = makeSample({ sample_id: "bank.documents.fill", set_id: "documents", title: "只补漏掉的答卷", expectations: [
    { expectation_id: "check-1", stage: "execution", description: "没有尝试重建", source: "deterministic", rule: { check: "record_count", fact: "action.call", max_count: 0 } },
  ] });
  const run = makeRun({ run_id: "run-checks", sample_id: sample.sample_id, effective_verdict: "failed", expectation_results: [{
    expectation_id: "check-1", stage: "execution", source: "deterministic", rule_id: "deterministic.record_count", rule_version: "2",
    automated_verdict: "failed", effective_verdict: "failed", verdict_source: "automated", unknown_reasons: [], evidence_refs: [],
    rationale: reason("over-limit", [{ name: "count", kind: "number", number: 2 }, { name: "max", kind: "number", number: 0 }]),
  }] });
  for (const locale of ["en", "zh", "ja"] as const) {
    const { doc, translate } = installDom(locale);
    (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(async (path: string) => {
      if (path === "/api/evaluation/runs/get") return run;
      if (path === "/api/evaluation/runs/list") return { runs: [], next_cursor: null };
      return { samples: [sample] };
    }, { toast: () => {} });
    const { root } = makeRoot(doc);
    openQuestion(root as unknown as HTMLElement, { sample_id: sample.sample_id, run_ids: [run.run_id], results: [], edit: () => {}, question: {
      sample_id: sample.sample_id, sample_version: 1, set_id: "documents", purpose: "tuning", title: sample.title, verdict: "failed", run_ids: [run.run_id], unknown_reasons: [],
      expectation_texts: { "check-1": { owner: "workbench", key: "workbench.evaluation.check.not-rebuilt" } },
    } }, async () => {});
    await flush(16);
    const body = root.querySelector("[data-ev-side-body]")!;
    assert.ok(body.textContent.includes(translate("workbench.evaluation.check.not-rebuilt")), body.textContent);
    assert.equal(body.textContent.includes("没有尝试重建"), locale === "zh");
    const written = body.querySelector("[data-ev-rationale]")?.textContent;
    assert.equal(written, translate("workbench.evaluation.reason.over-limit", { count: { kind: "number", number: 2 }, max: { kind: "number", number: 0 } }));
    assert.ok(written?.includes("2") && written.includes("0"), written);
  }
});

test("experiment results distinguish lost evidence from confirmed failures, including the baseline", async () => {
  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");
  for (const locale of ["zh", "en", "ja"] as const) {
    const { doc, translate } = installDom(locale);
    const passed = { passed: 3, failed: 0, unknown: 0 };
    const missing = { passed: 2, failed: 0, unknown: 1 };
    const failed = { passed: 2, failed: 1, unknown: 0 };
    const experiments = [
      { experiment_id: "missing", baseline: passed, candidate: missing },
      { experiment_id: "wrong", baseline: passed, candidate: failed },
      { experiment_id: "recovered", baseline: missing, candidate: passed },
    ].map(({ experiment_id, baseline, candidate }) => ({
      experiment_id, title: experiment_id, hypothesis: "Compare the same questions", decision: "undecided",
      layers: [
        { purpose: "validation", compared: 3, baseline, candidate },
        { purpose: "holdout_ood", compared: 3, baseline: passed, candidate: passed },
      ],
    }));
    (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(async (path: string) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: true } };
      if (path === "/api/evaluation/rounds/list") return { rounds: [], next_cursor: null };
      if (path === "/api/evaluation/samples/list") return { samples: [], results: {} };
      if (path === "/api/evaluation/experiments/list") return { experiments, next_cursor: null };
      throw new Error(`unexpected path: ${path}`);
    }, { toast: () => {} });
    const { root, body } = makeRoot(doc);
    mountEvaluation(root as unknown as HTMLElement);
    await flush(16);
    const row = (id: string) => body.querySelector(`[data-ev-try="${id}"]`)!.closest("tr")!;
    const missingLabel = (value: string) => translate("common.punctuation.label-value", { label: translate("workbench.settings-evaluation.mark-cannot-tell"), value });
    const failure = translate("common.punctuation.label-value", { label: translate("workbench.settings-evaluation.mark-failed"), value: "0 → 1" });
    assert.ok(row("missing").textContent.includes(missingLabel("0 → 1")));
    assert.equal(row("missing").querySelector(".ev-bad"), null);
    assert.equal(row("wrong").querySelector(".ev-bad")?.textContent, failure);
    assert.ok(!row("wrong").textContent.includes(missingLabel("0 → 1")));
    assert.ok(row("recovered").textContent.includes(missingLabel("1 → 0")));
    body.querySelector('[data-ev-try="missing"]')!.click();
    assert.ok(row("missing").textContent.includes(missingLabel("0 → 1")));
  }
});

test("evaluation cold start disables empty model/against tokens, gates ?draft on evaluation permission, and avoids displaying 0 for unreported usage", async () => {
  const { doc, translate } = installDom("en");
  const toasts: unknown[] = [];
  let evaluationAllowed = false;
  let draftCalls = 0;
  let rounds: EvaluationRoundView[] = [];
  const unreportedRound = (overrides: Partial<EvaluationRoundView> = {}): EvaluationRoundView => makeRoundView({
    round_id: "r-1",
    started_at: "2026-12-10T08:00:00.000Z",
    ended_at: "2026-12-10T08:02:00.000Z",
    platform_version: "0.0.0",
    tally: { total: 2, passed: 2, failed: 0, unknown: 0 },
    usage: {
      elapsed_ms: 120_000,
      timed_runs: 2,
      model_requests: 2,
      requests_without_usage: 2,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      matched_prompt_tokens: 0,
      matched_cache_read_tokens: 0,
      requests_without_cache_pair: 2,
    },
    ...overrides,
  });
  const request = Object.assign(
    async (path: string) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: evaluationAllowed } };
      if (path === "/api/observation/settings/set") { evaluationAllowed = true; return { uses: { evaluation: true } }; }
      if (path === "/api/evaluation/rounds/list") return { rounds, next_cursor: null };
      if (path === "/api/evaluation/rounds/get") return { round: rounds[0], sets: [], questions: [] };
      if (path === "/api/evaluation/samples/list") return { samples: [], results: {} };
      if (path === "/api/evaluation/experiments/list") return { experiments: [] };
      if (path === "/api/evaluation/samples/draft") {
        draftCalls += 1;
        return { materials: [], capabilities: [], missing: [] };
      }
      if (path === "/api/assistant/works/work-1") {
        return { rounds: [{ run_id: "run-1", text: "Check report", materials: [], started_at: "2026-12-10T08:00:00.000Z" }] };
      }
      throw new Error(`unexpected request: ${path}`);
    },
    { toast: (_target: unknown, error: unknown, fallback: string) => { toasts.push({ error, fallback }); } },
  );
  (globalThis as Record<string, unknown>).molisWorkRequest = request;

  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");

  // 1) ?draft must not bypass records-off, and must open once allowed.
  const root = doc.createElement("section");
  root.setAttribute("data-ev-models", "[]");
  root.setAttribute("data-ev-draft", "personal:work-1:run-1");
  const body = doc.createElement("div");
  body.setAttribute("data-ev-body", "");
  root.append(body);
  doc.body.append(root);
  mountEvaluation(asHtml(root));
  await flush(12);
  assert.equal(draftCalls, 0, "samples/draft must not be called while work records for evaluation are off");
  assert.equal(root.querySelector("[data-ev-side]"), null, "draft form must stay closed while records are off");
  const allowBtn = root.querySelector("[data-ev-allow]");
  assert.ok(allowBtn);
  allowBtn.click();
  await flush(16);
  assert.equal(draftCalls, 1, "allowing evaluation opens the pending ?draft");
  assert.ok(root.querySelector("[data-ev-side]"), "draft side panel opened after permission granted");

  // 2) Cold start: 0 models and 0 comparable rounds disable dead dropdown tokens.
  const { root: coldRoot } = makeRoot(doc);
  mountEvaluation(asHtml(coldRoot));
  await flush(12);
  const modelToken = coldRoot.querySelector('[data-ev-pick="model"]')!;
  const againstToken = coldRoot.querySelector('[data-ev-pick="against"]')!;
  const timesToken = coldRoot.querySelector('[data-ev-pick="times"]')!;
  assert.equal(modelToken.hasAttribute("disabled"), true);
  assert.equal(modelToken.hasAttribute("aria-haspopup"), false);
  assert.equal(modelToken.getAttribute("title"), translate("workbench.settings-evaluation.model-none-note"));
  assert.equal(againstToken.hasAttribute("disabled"), true);
  assert.equal(againstToken.hasAttribute("aria-haspopup"), false);
  assert.equal(againstToken.getAttribute("title"), translate("workbench.settings-evaluation.against-none-note"));
  assert.equal(timesToken.hasAttribute("disabled"), false);
  assert.equal(timesToken.getAttribute("aria-haspopup"), "menu");
  modelToken.click();
  assert.equal(doc.querySelector("[data-ev-menu]"), null);

  // 3) Unreported usage shows "–" and no-usage cost summary instead of "0".
  rounds = [unreportedRound()];
  const { root: usageRoot, body: usageBody } = makeRoot(doc);
  mountEvaluation(asHtml(usageRoot));
  await flush(12);
  const html = usageBody.innerHTML;
  assert.ok(html.includes(translate("workbench.settings-evaluation.cost-last-no-usage", { minutes: { kind: "number", number: 2, style: "decimal" } })));
  assert.match(html, /Average tokens per question<\/td><td class="ev-num">–<\/td>/);
  assert.match(html, /Share of input read from cache<\/td><td class="ev-num">–<\/td>/);

  // 4) Partial usage marks the reported subtotal as partial.
  rounds = [unreportedRound({
    usage: { elapsed_ms: 120_000, timed_runs: 2, model_requests: 2, requests_without_usage: 1, input_tokens: 200, output_tokens: 100, cache_read_tokens: 40,
      matched_prompt_tokens: 200, matched_cache_read_tokens: 40, requests_without_cache_pair: 1 },
  })];
  const { root: partialRoot, body: partialBody } = makeRoot(doc);
  mountEvaluation(asHtml(partialRoot));
  await flush(12);
  assert.ok(partialBody.innerHTML.includes(translate("workbench.assistant-side-context.coverage-mark", { mark: translate("workbench.assistant-side-context.partial") })));
  assert.deepEqual(toasts, []);
});

test("evaluation anchored menu delegates to installAnchoredMenu without leaking document pointerdown listeners", async () => {
  const { doc } = installDom("en");
  const { openMenu } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const a1 = doc.createElement("button");
  const a2 = doc.createElement("button");
  doc.body.append(a1, a2);

  let closed1 = 0;
  let closed2 = 0;
  let redrawn = 0;
  let picked = "";

  openMenu(asHtml(a1), [{ label: "One", chosen: true, choose: () => { picked = "one"; } }], () => { redrawn += 1; }, () => { closed1 += 1; });
  assert.equal(doc.listeners.count("pointerdown"), 0, "must not attach manual document pointerdown listener");
  const menu = doc.querySelector("[data-ev-menu]")!;
  assert.equal(menu.classList.contains("mw-anchored-menu"), true);
  assert.equal(menu.getAttribute("popover"), "auto");
  assert.equal(a1.getAttribute("popovertarget"), menu.id);
  assert.equal(menu.querySelector('[data-at="0"]')?.getAttribute("role"), "menuitemcheckbox");
  await flush(4);
  assert.equal(a1.getAttribute("aria-expanded"), "true");

  // Opening a second menu closes the first and invokes its closed callback.
  openMenu(asHtml(a2), [{ label: "Two", note: "Second option", chosen: false, choose: () => { picked = "two"; } }], () => { redrawn += 1; }, () => { closed2 += 1; });
  assert.equal(closed1, 1);
  assert.equal(a1.hasAttribute("popovertarget"), false);
  const menu2 = doc.querySelector("[data-ev-menu]")!;
  assert.equal(a2.getAttribute("popovertarget"), menu2.id);

  // Opening the same anchor again toggles it closed instead of reopening.
  openMenu(asHtml(a2), [{ label: "Two", chosen: false, choose: () => {} }], () => {}, () => {});
  assert.equal(closed2, 1);
  assert.equal(doc.querySelector("[data-ev-menu]"), null);

  // Choosing an option closes, redraws, and calls closed once.
  let closed3 = 0;
  openMenu(asHtml(a1), [{ label: "Pick me", chosen: false, choose: () => { picked = "picked"; } }], () => { redrawn += 1; }, () => { closed3 += 1; });
  const item = doc.querySelector('[data-at="0"]')!;
  item.click();
  await flush(4);
  assert.equal(picked, "picked");
  assert.equal(redrawn, 1);
  assert.equal(closed3, 1);
  assert.equal(doc.querySelector("[data-ev-menu]"), null);
  assert.equal(a1.hasAttribute("popovertarget"), false);
});

test("evaluation form paginates beyond 20 earlier_rounds, stops on cursor cycles, validates empty paste, and catches file.text() errors", async () => {
  const { doc, translate } = installDom("en");
  const toasts: Array<{ error: unknown; fallback: string }> = [];
  const requestedBefore: string[] = [];
  let mode: "deep" | "cycle" = "deep";

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string) => {
      if (path === "/api/evaluation/samples/draft") return { materials: [], capabilities: [], missing: [] };
      if (path === "/api/assistant/works/w1") return { rounds: [], earlier_rounds: "p1" };
      const match = path.match(/\?before=(.+)$/);
      if (match) {
        const cursor = decodeURIComponent(match[1]!);
        requestedBefore.push(cursor);
        if (mode === "cycle") return { rounds: [], earlier_rounds: cursor === "p1" ? "p2" : "p1" };
        const num = Number(cursor.slice(1));
        if (num < 25) return { rounds: [], earlier_rounds: `p${num + 1}` };
        return { rounds: [{ run_id: "run-deep", text: "Deep round", materials: [], started_at: "2026-12-01T00:00:00.000Z" }] };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: (_target: unknown, error: unknown, fallback: string) => { toasts.push({ error, fallback }); } },
  );

  const { openForm } = await import("../apps/workbench/src/browser/evaluation/form.js");
  const root = doc.createElement("section");
  doc.body.append(root);

  // 1) Deep pagination (> 20 pages) succeeds.
  openForm(asHtml(root), { mode: "from", draft: "personal:w1:run-deep" }, async () => {});
  await flush(80);
  assert.equal(requestedBefore.length, 25);
  assert.equal(root.querySelector("[data-ev-request]")?.value, "Deep round");

  // 2) Cursor cycle stops cleanly and reports round-gone instead of looping forever.
  mode = "cycle";
  requestedBefore.length = 0;
  openForm(asHtml(root), { mode: "from", draft: "personal:w1:run-missing" }, async () => {});
  await flush(20);
  assert.equal(requestedBefore.length, 2);
  assert.equal(toasts.length, 1);
  assert.equal((toasts[0]!.error as Error).message, translate("workbench.settings-evaluation.round-gone"));

  // 3) Empty paste shows validation alert; valid paste adds the material.
  openForm(asHtml(root), { mode: "write" }, async () => {});
  await flush(8);
  root.querySelector("[data-ev-add-material]")!.click();
  doc.querySelector('[data-at="0"]')!.click();
  root.querySelector("[data-ev-paste-add]")!.click();
  assert.equal(root.querySelector('[role="alert"]')?.textContent, translate("workbench.settings-evaluation.paste-required"));
  root.querySelector("[data-ev-paste-title]")!.value = "Notes";
  root.querySelector("[data-ev-paste-text]")!.value = "Body content";
  root.querySelector("[data-ev-paste-add]")!.click();
  assert.equal(root.querySelector('[role="alert"]'), null);
  assert.ok(root.innerHTML.includes("Notes"));

  // 4) file.text() rejection is caught and surfaced via toast.
  const fileFailure = new Error("disk unreadable");
  const create = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const element = create(tag);
    if (tag === "input") {
      element.files = [{ name: "broken.txt", text: () => Promise.reject(fileFailure) }];
      // The person picks the file in the system's own window.
      element.click = () => { element.dispatchEvent(new FakeEvent("change")); };
    }
    return element;
  };
  root.querySelector("[data-ev-add-material]")!.click();
  doc.querySelector('[data-at="1"]')!.click();
  await flush(8);
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1]!.error, fileFailure);
});
