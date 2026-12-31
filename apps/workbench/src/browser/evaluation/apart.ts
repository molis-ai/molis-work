import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import {
  EVALUATION_SETS_APART, type EvaluationExpectationResult, type EvaluationModelChoice, type EvaluationRoundDetail, type EvaluationRoundQuestion, type EvaluationRoundView, type EvaluationRunView, type EvaluationSetId, type EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installApi, offerPackage } from "../install-target.js";
import { SET_NAMES, callEvaluation, esc, mark, number, titleOf, when } from "./question.js";

/**
 * A set that is run and counted by itself (`EVALUATION_SETS_APART`): its questions stand in one list with each one's result and the reason, so
 * nothing opens beside the page or under a row. What only the person can check is installed and decided in that question's own row.
 */

/** How far back the latest result of each question is looked for; the latest round of the whole set is read however far back it is. */
const PAST_ROUNDS = 10;

export interface ApartResult { readonly question: EvaluationRoundQuestion; readonly run?: EvaluationRunView }
export interface ApartSet {
  readonly set_id: EvaluationSetId;
  /** The latest result of each question, whichever round it came from: one may have been done again by itself. */
  readonly results: readonly ApartResult[];
  /** The latest round of the whole set that came to its end. */
  readonly last?: EvaluationRoundView;
  /** The round under way, or the latest one if it stopped before its end. */
  readonly current?: EvaluationRoundDetail;
  /** Made plugins that are in the person's own space now. */
  readonly installed: ReadonlySet<string>;
}

export const isApart = ({ scope }: Pick<EvaluationRoundView, "scope">): boolean => scope.kind === "set" && EVALUATION_SETS_APART.has(scope.set_id);
const unfinished = ({ state, tally }: EvaluationRoundView) => state === "running" || state === "stopped" && tally.passed + tally.failed + tally.unknown < tally.total;
const whole = ({ scope, state }: EvaluationRoundView) => state === "completed" && scope.kind === "set" && !scope.sample_ids;

/** `rounds`: newest first. */
export async function readApart(set_id: EvaluationSetId, rounds: readonly EvaluationRoundView[]): Promise<ApartSet> {
  const own = rounds.filter(({ scope }) => scope.kind === "set" && scope.set_id === set_id), upTo = own.findIndex(whole);
  const read = own.filter((_, at) => at < PAST_ROUNDS && (upTo < 0 || at <= upTo) || at === upTo);
  const details = await Promise.all(read.map(({ round_id }) => callEvaluation<EvaluationRoundDetail>("rounds/get", { round_id })));
  const latest = new Map<string, EvaluationRoundQuestion>();
  for (const { questions } of [...details].reverse()) for (const question of questions) if (question.verdict !== null || !latest.has(question.sample_id)) latest.set(question.sample_id, question);
  const results = await Promise.all([...latest.values()].map(async (question): Promise<ApartResult> => {
    const run_id = question.run_ids.at(-1);
    // One damaged run says nothing of the others: its row stays without a reason.
    const run = run_id === undefined ? undefined : await callEvaluation<EvaluationRunView>("runs/get", { run_id }).catch(() => undefined);
    return { question, ...(run ? { run } : {}) };
  }));
  const current = details[0] && unfinished(details[0].round) ? details[0] : undefined;
  return { set_id, results, ...(upTo < 0 ? {} : { last: own[upTo]! }), ...(current ? { current } : {}), installed: await installedOf(results) };
}

/** Only asked when a plugin waits to be tried. */
async function installedOf(results: readonly ApartResult[]): Promise<ReadonlySet<string>> {
  if (!results.some(({ run }) => run && stateOf(run) === "try")) return new Set();
  const { plugins } = await installApi(PERSONAL_SPACE_PROJECT_ID)<{ plugins: ProjectPluginInstalledView[] }>("/overview").catch(() => ({ plugins: [] }));
  return new Set(plugins.map(({ plugin_id }) => plugin_id));
}

type RowState = EvaluationVerdict | "try" | "running" | "waiting" | "none";
/** Trying a plugin settles what only a trial can. While anything else about the question is open, a person who found it to work would have passed that too. */
const openOf = ({ expectation_results }: EvaluationRunView) => expectation_results.filter(({ effective_verdict }) => effective_verdict === "unknown");
const forTrial = ({ unknown_reasons }: EvaluationExpectationResult) => unknown_reasons.includes("needs_trial");
const stateOf = (run: EvaluationRunView): EvaluationVerdict | "try" =>
  run.effective_verdict === "unknown" && run.answer?.made?.installed && openOf(run).length > 0 && openOf(run).every(forTrial) ? "try" : run.effective_verdict;

const label = (state: RowState, readText = globalThis.t.text): string => ({
  passed: () => readText("workbench.settings-evaluation.mark-right"), failed: () => readText("workbench.settings-evaluation.mark-failed"), unknown: () => readText("workbench.settings-evaluation.mark-cannot-tell"),
  try: () => readText("workbench.settings-evaluation.apart-state-try"), running: () => readText("workbench.settings-evaluation.apart-state-running"), waiting: () => readText("workbench.settings-evaluation.apart-state-waiting"),
  none: () => readText("workbench.settings-evaluation.not-done-yet"),
})[state]();
const sign = (state: RowState): string => state === "running" ? `<span class="ev-mark"><span class="ev-spin" aria-hidden="true"></span></span>` : state === "try" ? `<span class="ev-mark"><i class="ev-turn"></i></span>`
  : state === "waiting" || state === "none" ? `<span class="ev-mark"></span>` : mark(state);

const listOf = (items: readonly string[]) => items.length ? `<ul class="ev-points">${items.map(item => `<li>${esc(item)}</li>`).join("")}</ul>` : "";
const buttons = (...html: readonly string[]) => `<div class="ev-row ev-wrap ev-item__do">${html.join("")}</div>`;

/** Why a question did not pass, in one or two sentences: what was not met, and the right result where there is one. */
function reasonOf({ question, run }: ApartResult & { readonly run: EvaluationRunView }): string {
  const readText = globalThis.t.text;
  const texts = question.sample_version === run.sample_version ? question.expectation_texts ?? {} : {};
  const missed = run.expectation_results.filter(result => result.effective_verdict === "failed"), missing = (id: string) => missed.some(result => result.expectation_id === id);
  const words = (result: EvaluationExpectationResult | undefined) => result ? globalThis.say.text(result.rationale) : "";
  if (run.effective_verdict !== "failed") return esc(words(openOf(run).find(result => !forTrial(result)) ?? openOf(run)[0]));
  const made = run.answer?.made, unmet = made?.ended === "unfinished" ? made.requirements.filter(({ result }) => result !== "passed") : [];
  if (made && (!made.installed || made.ended === "unfinished")) return `${esc(words(missed[0]))}${listOf(unmet.map(({ statement }) => statement))}`;
  if (made && !run.answer!.steps.some(step => step.made)) return esc(readText("workbench.evaluation.reason.plugin-not-used"));
  const right = texts.answer ?? texts.made;
  if (!right) return esc(words(missed[0]));
  const said = { right: globalThis.say.text(right) };
  // What is left of the fixed checks is what the plugin did, such as how many to-dos it added.
  return esc(missed.some(result => result.source === "deterministic") ? readText("workbench.settings-evaluation.apart-action-wrong", said) : missing("made") && missing("answer") ? readText("workbench.settings-evaluation.apart-both-wrong", said)
    : missing("made") ? readText("workbench.settings-evaluation.apart-plugin-wrong", said) : readText("workbench.settings-evaluation.apart-answer-wrong", said));
}

function tryOf(run: EvaluationRunView, installed: boolean, handed: boolean): string {
  const readText = globalThis.t.text;
  const items = run.answer!.made!.requirements.filter(({ result }) => result === "unverifiable").map(({ statement }) => statement), count = number(items.length);
  const install = renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.apart-install"), attrs: { "data-ev-install": run.run_id } });
  const decide = [renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.count-right"), attrs: { "data-ev-decide": "passed", "data-ev-run": run.run_id } }),
    renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.count-failed"), attrs: { "data-ev-decide": "failed", "data-ev-run": run.run_id } })];
  const lead = installed ? readText("workbench.settings-evaluation.apart-try-installed", { count }) : readText("workbench.settings-evaluation.apart-try-first", { count });
  return `${esc(lead)}${listOf(items)}${buttons(...installed ? decide : [install, ...handed ? decide : []])}`;
}

const sinceText = (since: string) => globalThis.t.text("workbench.settings-evaluation.apart-since", { minutes: number(Math.max(1, Math.round((Date.now() - Date.parse(since)) / 60_000))) });

function row(result: ApartResult, state: RowState, more: string): string {
  return `<div class="ev-item" data-ev-item="${esc(result.question.sample_id)}">${sign(state)}<div class="ev-item__main"><div>${esc(titleOf(result.question))}</div>${more ? `<div class="ev-item__why">${more}</div>` : ""}</div>
    <span class="ev-item__state${state === "failed" ? " ev-bad" : ""}">${esc(label(state))}</span></div>`;
}

const ORDER: Readonly<Record<RowState, number>> = { running: 0, try: 1, failed: 2, unknown: 3, none: 4, waiting: 5, passed: 6 };

/** `running`: how the page draws a round under way or stopped. `busy`: another round is under way, and only one runs at a time. `handed`: runs whose package was given to the install sheet from here. */
export function renderApart(set: ApartSet, options: { readonly running: (detail: EvaluationRoundDetail) => string; readonly busy: boolean; readonly handed: ReadonlySet<string> }): string {
  const readText = globalThis.t.text;
  const { results, current, last, set_id } = set, live = current?.round.state === "running";
  const start = (variant: "ghost" | "secondary", text: string) => renderButton({ variant, label: text, attrs: { "data-ev-apart-start": set_id }, disabled: options.busy });
  const head = (button = "") => `<h2 class="ev-h2">${esc(readText(SET_NAMES[set_id].name))}<span class="ev-gap"></span>${button}</h2>`;
  if (!results.length) {
    return `${head()}<p class="ev-lead">${esc(readText("workbench.settings-evaluation.apart-about"))}</p><p class="ev-lead">${esc(readText("workbench.settings-evaluation.apart-takes"))}</p>
      <div class="ev-row">${start("secondary", readText("workbench.settings-evaluation.start"))}</div>`;
  }
  // Stopped, the page is as it was: what was done counts, the rest keeps its earlier result, and the round can be gone on with or begun anew.
  const open = new Map(!live ? [] : current!.questions.map((question, at, all) => [question.sample_id, question.verdict !== null ? undefined : all.findIndex(({ verdict }) => verdict === null) === at ? "running" as const : "waiting" as const]));
  const rows = results.map(result => {
    const under = open.get(result.question.sample_id), { run } = result, state: RowState = under ?? (run ? stateOf(run) : result.question.verdict ?? "none");
    const again = !options.busy ? buttons(renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.apart-again"), attrs: { "data-ev-apart-start": set_id, "data-ev-only": result.question.sample_id } })) : "";
    const more = under === "running" ? `<span data-ev-since="${esc(current!.round.question_since ?? current!.round.started_at)}">${esc(sinceText(current!.round.question_since ?? current!.round.started_at))}</span>`
      : under || !run ? "" : state === "try" ? tryOf(run, set.installed.has(run.answer!.made!.plugin_id), options.handed.has(run.run_id))
        : run.verdict_source === "human_review" ? esc(readText("workbench.settings-evaluation.apart-by-you")) : state === "passed" ? "" : `${reasonOf({ ...result, run })}${state === "unknown" ? again : ""}`;
    return { state, html: row(result, state, more) };
  });
  const list = (live ? rows : [...rows].sort((a, b) => ORDER[a.state] - ORDER[b.state])).map(({ html }) => html).join("");
  if (live) {
    const before = last ? `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.apart-last", { when: when(last.started_at), right: number(last.tally.passed), total: number(last.tally.total) }))}</p>` : "";
    return `${head()}${options.running(current!)}<div class="ev-items">${list}</div>${before}`;
  }
  const count = (state: RowState) => rows.filter(item => item.state === state).length, some = (state: RowState, words: (value: ReturnType<typeof number>) => string) => count(state) ? [words(number(count(state)))] : [];
  const rest = [...some("try", value => readText("workbench.settings-evaluation.apart-count-try", { count: value })), ...some("failed", value => readText("workbench.settings-evaluation.apart-count-failed", { count: value })),
    ...some("unknown", value => readText("workbench.settings-evaluation.apart-count-unknown", { count: value })), ...some("none", value => readText("workbench.settings-evaluation.apart-count-none", { count: value }))];
  const made = results.flatMap(({ run }) => run?.answer?.made ? [{ ms: run.answer.made.took_ms + (run.answer.took_ms ?? 0), again: Math.max(0, run.answer.made.checks.length - 1) }] : []);
  const mean = (of: (one: (typeof made)[number]) => number) => made.reduce((sum, one) => sum + of(one), 0) / made.length;
  const average = made.length ? readText("workbench.settings-evaluation.apart-average", { minutes: number(Math.max(1, Math.round(mean(one => one.ms) / 60_000))), again: number(Math.round(mean(one => one.again) * 10) / 10) }) : "";
  const model = last?.model.provider_name ?? last?.model.model_id ?? "";
  const line = last ? readText("workbench.settings-evaluation.done-when", { when: when(last.started_at), line: average ? readText("workbench.settings-evaluation.apart-line", { model, average }) : model }) : average;
  return `${head(start("ghost", readText("workbench.settings-evaluation.again")))}${current ? options.running(current) : ""}<div class="ev-row ev-wrap ev-apart__score"><strong>${esc(readText("workbench.settings-evaluation.apart-score", { right: number(count("passed")), total: number(rows.length) }))}</strong>
    ${rest.map(some => `<span class="ev-low">${esc(some)}</span>`).join("")}</div>
    ${line ? `<p class="ev-low ev-small">${esc(line)}</p>` : ""}<div class="ev-items">${list}</div>`;
}

/** The time the question under way has taken, kept right while nothing else changes. */
export function tickApart(body: HTMLElement): void {
  for (const node of body.querySelectorAll<HTMLElement>("[data-ev-since]")) node.textContent = sinceText(node.dataset.evSince!);
}

export const startApart = (set_id: EvaluationSetId, only: string | undefined, model: EvaluationModelChoice | undefined): Promise<unknown> => callEvaluation("rounds/start", {
  scope: { kind: "set", set_id, ...(only ? { sample_ids: [only] } : {}) }, times: 1, ...(model ? { model: { provider_id: model.provider_id, model_id: model.model_id } } : {}) });

/** Gives the made plugin to the same install sheet a package file opens (设置 › 插件), as an ordinary plugin: a trial starts only from a draft (S-plugin-trial). */
export async function installMade(run_id: string): Promise<void> {
  const { bundle } = await callEvaluation<{ bundle: PluginPackageBundle }>("runs/package", { run_id });
  if (!offerPackage(JSON.stringify(bundle))) throw new Error(globalThis.t.text("workbench.settings-evaluation.apart-not-handed"));
  location.href = (document.body.dataset.routePrefix ?? "") + "/settings/plugins";
}
