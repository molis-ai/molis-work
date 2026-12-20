import type {
  EvaluationExperimentListOutput, EvaluationExperimentView, EvaluationModelChoice, EvaluationRoundDetail, EvaluationRoundListOutput, EvaluationRoundQuestion,
  EvaluationRoundScope, EvaluationRoundView, EvaluationSampleListOutput, EvaluationSampleView, EvaluationSetId, EvaluationTally,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationSettingsView } from "@molis-ai/molis-work-contracts/services/observation";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SET_NAMES, callEvaluation, callObservation, delta, esc, mark, number, percent, readText, seconds, showFailure, titleOf, tokens, when } from "./common.js";
import { openForm, type FormStart } from "./form.js";
import { openImportPicker } from "./import-picker.js";
import { openQuestion } from "./question.js";
import { openMenu } from "./menu.js";

export interface EvaluationModelOption extends EvaluationModelChoice { readonly provider_name: string; readonly default?: boolean }

interface State {
  allowed: boolean | null;
  rounds: readonly EvaluationRoundView[];
  /** The newest finished round of all shipped questions, compared with the one before it or the one the person chose. */
  latest?: EvaluationRoundDetail;
  against: string | null;
  /** A round under way, or stopped and not finished. */
  current?: EvaluationRoundDetail;
  /** The newest round over part of the questions (the failed ones, a set, the person's own, a try), finished since the latest whole one. */
  recent?: EvaluationRoundDetail;
  /** What could not be read, by list: none of it is shown as missing. */
  unreadable: { rounds: number; own: number; tries: number };
  /** Whether the page has read anything yet: a failure before that is the page's, after it only the toast's. */
  loaded: boolean;
  own: readonly EvaluationSampleView[];
  ownResults: EvaluationSampleListOutput["results"];
  tries: readonly EvaluationExperimentView[];
  openSet: EvaluationSetId | null;
  openTry: string | null;
  /** `provider\u0000model` of the model chosen; null: the Assistant's own, as a round that names none gets. */
  model: string | null;
  /** The chosen scope as JSON: the list it is picked from changes as questions fail, pass or go. */
  scope: string;
  times: 1 | 3;
  busy: boolean;
}

const SETS: readonly EvaluationSetId[] = ["board", "report", "tool", "proof"];
const finishedAll = (round: EvaluationRoundView) => round.scope.kind === "all" && round.state === "completed";
const modelKey = (model: EvaluationModelChoice) => model.provider_id + "\u0000" + model.model_id;
/** Pages of rounds read at most: enough for the latest whole rounds to compare, however many tries came between them. */
const ROUND_PAGES = 10;

/** 设置 › 评测: what the page shows, read again whenever a round moves on. Returns what the page does when it is shown again. */
export function mountEvaluation(root: HTMLElement): () => void {
  const body = root.querySelector<HTMLElement>("[data-ev-body]")!;
  const models: readonly EvaluationModelOption[] = JSON.parse(root.dataset.evModels ?? "[]");
  const state: State = { allowed: null, rounds: [], against: null, own: [], ownResults: {}, tries: [], openSet: null, openTry: null, model: null,
    scope: JSON.stringify({ kind: "all" }), times: 1, busy: false, unreadable: { rounds: 0, own: 0, tries: 0 }, loaded: false };
  let reading = 0;
  let pendingDraft: string | null = root.dataset.evDraft || null;

  /** The rounds, newest first, a page at a time until the latest whole ones are in or there are no more. */
  const allRounds = async () => {
    const rounds: EvaluationRoundView[] = [];
    let cursor: string | null = null, unreadable = 0;
    for (let page = 0; page < ROUND_PAGES; page++) {
      const listed: EvaluationRoundListOutput = await callEvaluation<EvaluationRoundListOutput>("rounds/list", { page_size: 50, ...(cursor ? { cursor } : {}) });
      rounds.push(...listed.rounds);
      unreadable += listed.unreadable_rows ?? 0;
      cursor = listed.next_cursor;
      if (!cursor || rounds.filter(finishedAll).length >= 10) break;
    }
    return { rounds, unreadable };
  };

  const read = async () => {
    const ticket = ++reading;
    try {
      const [settings, rounds, own, tries] = await Promise.all([
        callObservation<ObservationSettingsView>("settings"),
        allRounds(),
        callEvaluation<EvaluationSampleListOutput>("samples/list", { purpose: "own", with_results: true }),
        callEvaluation<EvaluationExperimentListOutput>("experiments/list", { page_size: 20 }),
      ]);
      const list = rounds.rounds, latest = list.find(finishedAll);
      const current = list.find(round => round.state === "running" || round.state === "stopped" && round.tally.passed + round.tally.failed + round.tally.unknown < round.tally.total);
      const recent = list.find(round => round.state === "completed" && !finishedAll(round) && (!latest || round.started_at > latest.started_at));
      const against = (state.against && state.against !== latest?.round_id ? state.against : null)
        ?? list.find(round => finishedAll(round) && round.round_id !== latest?.round_id)?.round_id ?? null;
      const detail = (round: EvaluationRoundView | undefined, compared?: string | null) =>
        round ? callEvaluation<EvaluationRoundDetail>("rounds/get", { round_id: round.round_id, ...(compared ? { against: compared } : {}) }) : undefined;
      const [latestDetail, currentDetail, recentDetail] = await Promise.all([
        detail(latest, against), detail(current?.round_id !== latest?.round_id ? current : undefined), detail(recent && recent.round_id !== current?.round_id ? recent : undefined),
      ]);
      if (ticket !== reading) return;
      Object.assign(state, { allowed: settings.uses.evaluation === true, rounds: list, latest: latestDetail, current: currentDetail, recent: recentDetail, own: own.samples,
        ownResults: own.results ?? {}, tries: tries.experiments, loaded: true,
        unreadable: { rounds: rounds.unreadable, own: own.unreadable_rows ?? 0, tries: tries.unreadable_rows ?? 0 } });
      draw();
      if (pendingDraft && state.allowed === true) {
        const draft = pendingDraft;
        pendingDraft = null;
        openForm(root, { mode: "from", draft }, read);
      }
    } catch (error) {
      if (ticket !== reading) return;
      // Nothing read yet: the page says so where it would have been, with the way to try again; the toast says what failed.
      if (!state.loaded) paint(`<p class="ev-lead">${esc(readText("workbench.settings-evaluation.load-failed"))}</p>${renderButton({ variant: "secondary", label: readText("common.control.retry"), attrs: { "data-ev-retry": "" } })}`);
      showFailure(error);
    }
  };

  /** Draws the page, keeping the focus on the control it was on (each finished question draws it again). */
  const paint = (html: string) => {
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
    const mark = focused && [...focused.attributes].find(attribute => attribute.name.startsWith("data-ev-"));
    body.innerHTML = html;
    if (mark) body.querySelector<HTMLElement>(`[${mark.name}="${CSS.escape(mark.value)}"]`)?.focus({ preventScroll: true });
  };

  const tally = (counts: EvaluationTally) => `<span class="ev-big">${esc(String(counts.passed))} <small>/ ${esc(String(counts.total))}</small></span>`;

  /** The scopes 再做一遍 offers: all, the ones that failed last time, the person's own, and each set. */
  const scopes = (): readonly { readonly scope: EvaluationRoundScope; readonly label: string; readonly note?: string }[] => {
    const latest = state.latest, failed = latest?.questions.filter(question => question.verdict === "failed").length ?? 0;
    const total = (set?: EvaluationSetId) => latest ? latest.questions.filter(question => !set || question.set_id === set).length : 0;
    return [
      { scope: { kind: "all" }, label: latest ? readText("workbench.settings-evaluation.scope-all-count", { count: number(total()) }) : readText("workbench.settings-evaluation.scope-all") },
      ...(latest && failed ? [{ scope: { kind: "failed", round_id: latest.round.round_id } as const, label: readText("workbench.settings-evaluation.scope-failed", { count: number(failed) }), note: readText("workbench.settings-evaluation.scope-failed-note") }] : []),
      ...(state.own.length ? [{ scope: { kind: "own" } as const, label: readText("workbench.settings-evaluation.scope-own"), note: readText("workbench.settings-evaluation.scope-own-note") }] : []),
      ...SETS.map(set_id => ({ scope: { kind: "set", set_id } as const, label: total(set_id)
        ? readText("workbench.settings-evaluation.scope-set-count", { set: readText(SET_NAMES[set_id].name), count: number(total(set_id)) })
        : readText("workbench.settings-evaluation.scope-set", { set: readText(SET_NAMES[set_id].name) }) })),
    ];
  };
  const chosenScope = () => scopes().find(option => JSON.stringify(option.scope) === state.scope) ?? scopes()[0]!;
  const chosenModel = () => state.model === null ? undefined : models.find(option => modelKey(option) === state.model);
  const timesLabel = (times: 1 | 3) => readText(times === 1 ? "workbench.settings-evaluation.times-once" : "workbench.settings-evaluation.times-thrice");
  const againstRound = () => state.rounds.find(round => round.round_id === (state.latest?.against?.round.round_id ?? state.against));
  const comparableRounds = () => state.rounds.filter(round => finishedAll(round) && round.round_id !== state.latest?.round.round_id);
  const roundLine = (round: EvaluationRoundView) => readText("workbench.settings-evaluation.round-line", { version: round.platform_version, model: round.model.provider_name ?? round.model.model_id });
  const usageMissing = (usage: EvaluationRoundView["usage"]) => usage.requests_without_usage >= usage.model_requests;
  const partialMark = () => readText("workbench.assistant-side-context.coverage-mark", { mark: readText("workbench.assistant-side-context.partial") });

  /** 用…做…，每题…，和…比。 */
  const how = () => {
    const token = (name: string, label: string, emptyNote?: string) => emptyNote !== undefined
      ? `<button type="button" class="ev-token" data-ev-pick="${name}" disabled title="${esc(emptyNote)}">${esc(label)}</button>`
      : `<button type="button" class="ev-token" data-ev-pick="${name}" aria-haspopup="menu">${esc(label)}</button>`;
    const model = chosenModel() ?? models.find(option => option.default), scope = chosenScope(), base = againstRound();
    const tokens = {
      model: token("model", model ? model.provider_name + " · " + model.model_id : readText("workbench.settings-evaluation.model-default"),
        models.length ? undefined : readText("workbench.settings-evaluation.model-none-note")),
      scope: token("scope", scope.label), times: token("times", timesLabel(state.times)),
      against: token("against", base ? when(base.started_at, "month-day") : readText("workbench.settings-evaluation.against-none"),
        comparableRounds().length ? undefined : readText("workbench.settings-evaluation.against-none-note")),
    };
    // The sentence is the dictionary's, with a slot for each choice; each slot becomes the button that changes it.
    const marked = esc(readText("workbench.settings-evaluation.how", { model: "\u0001model\u0001", scope: "\u0001scope\u0001", times: "\u0001times\u0001", against: "\u0001against\u0001" }));
    return `<p class="ev-say">${marked.replace(/\u0001(model|scope|times|against)\u0001/gu, (_, name: keyof typeof tokens) => tokens[name])}</p>`;
  };
  const go = () => {
    const same = state.rounds.find(round => round.state === "completed" && JSON.stringify(round.scope) === JSON.stringify(chosenScope().scope) && round.times === state.times);
    const minutes = same?.usage.elapsed_ms != null ? number(Math.max(1, Math.round(same.usage.elapsed_ms / 60_000))) : null;
    const cost = same && minutes !== null
      ? usageMissing(same.usage)
        ? readText("workbench.settings-evaluation.cost-last-no-usage", { minutes })
        : readText("workbench.settings-evaluation.cost-last", {
            minutes,
            tokens: tokens(same.usage.input_tokens + same.usage.output_tokens) + (same.usage.requests_without_usage > 0 ? partialMark() : ""),
          })
      : readText("workbench.settings-evaluation.cost-first");
    return `<div class="ev-go">${renderButton({ label: readText("workbench.settings-evaluation.start"), attrs: { "data-ev-start": "" }, disabled: state.busy })}<span class="ev-low">${esc(cost)}</span></div>`;
  };

  const running = (detail: EvaluationRoundDetail) => {
    const { round } = detail, done = round.tally.passed + round.tally.failed + round.tally.unknown, live = round.state === "running";
    const words = readText(live ? "workbench.settings-evaluation.running-at" : "workbench.settings-evaluation.stopped-at", { done: number(done), total: number(round.tally.total) });
    return `<div class="ev-box ev-run" aria-live="polite"><div class="ev-row">${live ? `<span class="ev-spin" aria-hidden="true"></span>` : ""}<strong>${esc(words)}</strong>
      <span class="ev-low">${esc(readText("workbench.settings-evaluation.running-counts", { right: number(round.tally.passed), failed: number(round.tally.failed) }))}</span><span class="ev-gap"></span>
      ${live ? renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.stop"), attrs: { "data-ev-stop": round.round_id } })
        : round.stopped_by === "model_unavailable" ? `<span class="ev-low">${esc(readText("workbench.settings-evaluation.stopped-model"))}</span>${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.carry-on"), attrs: { "data-ev-resume": round.round_id } })}`
        : renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.carry-on"), attrs: { "data-ev-resume": round.round_id } })}</div>
      <div class="ev-bar"><i style="width:${round.tally.total ? Math.round(done / round.tally.total * 100) : 0}%"></i></div></div>`;
  };

  /** A round over part of the questions that finished since the latest whole one: what it found, question by question. */
  const recent = (detail: EvaluationRoundDetail) => `<div class="ev-box ev-run"><strong>${esc(readText("workbench.settings-evaluation.just-done", {
    right: number(detail.round.tally.passed), total: number(detail.round.tally.total), when: when(detail.round.started_at) }))}</strong>
    <div>${detail.questions.map(question => questionRow(question, readText("workbench.settings-evaluation.open-question"), detail.round.round_id)).join("")}</div></div>`;
  /** Rows a list could not read: said, never left out as if they were not there. */
  const unreadable = (count: number) => count ? `<p class="ev-low ev-xs">${esc(readText("workbench.settings-evaluation.unreadable", { count: number(count) }))}</p>` : "";

  const questionRow = (question: EvaluationRoundQuestion, note: string, roundId?: string) =>
    `<button type="button" class="ev-q" data-ev-question="${esc(question.sample_id)}"${roundId ? ` data-ev-round="${esc(roundId)}"` : ""}>${mark(question.verdict)}<span class="ev-q__title">${esc(titleOf(question))}</span><span class="ev-q__note">${esc(note)}</span></button>`;
  const changedNote = (after: string) => readText(after === "passed" ? "workbench.settings-evaluation.now-right" : after === "failed" ? "workbench.settings-evaluation.now-wrong" : "workbench.settings-evaluation.now-cannot-tell");

  const sets = (detail: EvaluationRoundDetail) => {
    const changes = new Map((detail.against?.changed ?? []).map(change => [change.sample_id, change]));
    const rows = detail.sets.map(({ set_id, tally: counts, compared }) => {
      const open = state.openSet === set_id, words = SET_NAMES[set_id];
      const shown = detail.questions.filter(question => question.set_id === set_id && (question.verdict !== "passed" || changes.has(question.sample_id)));
      return `<tr><td><button type="button" class="ev-link" data-ev-set="${set_id}" aria-expanded="${open}">${esc(readText(words.name))}</button><div class="ev-low ev-xs">${esc(readText(words.about))}</div></td>
        <td class="ev-num">${esc(`${counts.passed} / ${counts.total}`)}${counts.unknown ? `<div class="ev-low ev-xs">${esc(readText("workbench.settings-evaluation.cannot-tell-count", { count: number(counts.unknown) }))}</div>` : ""}</td>
        <td class="ev-num">${compared ? delta(compared.after.passed, compared.before.passed) : ""}</td>
        <td class="ev-num">${renderButton({ variant: "ghost", label: readText(open ? "workbench.settings-evaluation.close" : "workbench.settings-evaluation.questions"), attrs: { "data-ev-set": set_id } })}</td></tr>
        ${open ? `<tr><td colspan="4" class="ev-sub">${shown.map(question => questionRow(question, changes.has(question.sample_id) ? changedNote(changes.get(question.sample_id)!.after) : readText("workbench.settings-evaluation.open-question"), detail.round.round_id)).join("")}
          <p class="ev-low ev-xs">${esc(readText("workbench.settings-evaluation.others-right", { count: number(counts.total - shown.length) }))}</p></td></tr>` : ""}`;
    }).join("");
    return `<table class="ev-table ev-sets"><thead><tr><th>${esc(readText("workbench.settings-evaluation.col-set"))}</th><th class="ev-num">${esc(readText("workbench.settings-evaluation.col-right"))}</th>
      <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-vs-last"))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  };

  const changed = (detail: EvaluationRoundDetail) => {
    const list = detail.against?.changed ?? [];
    if (!list.length) return "";
    const byId = new Map(detail.questions.map(question => [question.sample_id, question]));
    return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.changed"))}</h2>${list.flatMap(change => {
      const question = byId.get(change.sample_id);
      return question ? [questionRow(question, changedNote(change.after), detail.round.round_id)] : [];
    }).join("")}`;
  };

  const mine = () => {
    const results = state.ownResults ?? {}, done = state.own.filter(sample => results[sample.sample_id]?.length);
    const right = done.filter(sample => results[sample.sample_id]![0]!.verdict === "passed").length;
    const before = done.filter(sample => results[sample.sample_id]![1]?.verdict === "passed").length;
    const importBtn = renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.import-conversation"), attrs: { "data-ev-import": "" } });
    const add = renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.write-question"), attrs: { "data-ev-write": "" } });
    if (!state.own.length && !state.unreadable.own) return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.mine"))}</h2>
      <p class="ev-lead">${esc(readText("workbench.settings-evaluation.mine-empty"))}</p><div class="ev-row">${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.write-first"), attrs: { "data-ev-write": "" } })}${importBtn}</div>`;
    const origin = (sample: EvaluationSampleView) => results[sample.sample_id]?.length ? "" : readText("workbench.settings-evaluation.not-done-yet");
    return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.mine"))}<span class="ev-gap"></span>${importBtn}${add}</h2>
      ${done.length ? `<p class="ev-row ev-small"><strong>${esc(String(right))}</strong><span class="ev-low">/ ${esc(String(done.length))}</span>${done.some(sample => results[sample.sample_id]![1]) ? delta(right, before) : ""}
      <span class="ev-low">${esc(readText("workbench.settings-evaluation.mine-apart"))}</span></p>` : ""}
      ${state.own.map(sample => {
        const [last, earlier] = results[sample.sample_id] ?? [];
        const note = !last ? origin(sample) : earlier && earlier.verdict !== last.verdict ? changedNote(last.verdict) : readText("workbench.settings-evaluation.open-question");
        return `<button type="button" class="ev-q" data-ev-question="${esc(sample.sample_id)}">${mark(last?.verdict ?? null)}<span class="ev-q__title">${esc(sample.title)}</span><span class="ev-q__note">${esc(note)}</span></button>`;
      }).join("")}${unreadable(state.unreadable.own)}`;
  };

  const costs = (detail: EvaluationRoundDetail) => {
    const before = detail.against?.round, now = detail.round;
    const per = (round: EvaluationRoundView) => {
      const done = Math.max(1, round.tally.passed + round.tally.failed + round.tally.unknown);
      const missing = usageMissing(round.usage);
      const tokenText = missing
        ? "–"
        : tokens(Math.round((round.usage.input_tokens + round.usage.output_tokens) / done)) + (round.usage.requests_without_usage > 0 ? partialMark() : "");
      return [seconds(round.usage.elapsed_ms === null || !round.usage.timed_runs ? null : round.usage.elapsed_ms / round.usage.timed_runs),
        tokenText, missing ? "–" : percent(round.usage.cache_read_tokens, round.usage.input_tokens),
        readText("workbench.settings-evaluation.count-questions", { count: number(round.usage.requests_without_usage) })];
    };
    const labels = ["workbench.settings-evaluation.cost-time", "workbench.settings-evaluation.cost-tokens", "workbench.settings-evaluation.cost-cache", "workbench.settings-evaluation.cost-unreported"] as const;
    const was = before ? per(before) : [], is = per(now);
    return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.costs"))}</h2><table class="ev-table"><thead><tr><th></th>${before ? `<th class="ev-num">${esc(readText("workbench.settings-evaluation.col-last"))}</th>` : ""}
      <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-this"))}</th></tr></thead><tbody>${labels.map((key, at) => `<tr><td>${esc(readText(key))}</td>${before ? `<td class="ev-num ev-low">${esc(was[at]!)}</td>` : ""}<td class="ev-num">${esc(is[at]!)}</td></tr>`).join("")}</tbody></table>`;
  };

  const tries = () => {
    if (!state.tries.length) return "";
    const share = (experiment: EvaluationExperimentView, unseen: boolean) => {
      const layers = experiment.layers.filter(layer => unseen ? layer.purpose !== "tuning" : layer.purpose === "tuning");
      const count = (side: "baseline" | "candidate") => layers.reduce((all, layer) => ({ right: all.right + layer[side].passed, of: all.of + layer.compared }), { right: 0, of: 0 });
      const was = count("baseline"), is = count("candidate");
      return was.of ? `<td class="ev-num${unseen && is.right < was.right ? " ev-bad" : ""}">${esc(`${percent(was.right, was.of)} → ${percent(is.right, is.of)}`)}</td>` : `<td class="ev-num ev-low">–</td>`;
    };
    const outcome = { kept: "workbench.settings-evaluation.kept", dropped: "workbench.settings-evaluation.dropped", undecided: "workbench.settings-evaluation.undecided" } as const;
    return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.tries"))}</h2><table class="ev-table"><thead><tr><th>${esc(readText("workbench.settings-evaluation.col-change"))}</th>
      <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-practised"))}</th><th class="ev-num">${esc(readText("workbench.settings-evaluation.col-unseen"))}</th>
      <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-outcome"))}</th></tr></thead><tbody>${state.tries.map(experiment => {
      const open = state.openTry === experiment.experiment_id;
      return `<tr><td><button type="button" class="ev-link" data-ev-try="${esc(experiment.experiment_id)}" aria-expanded="${open}">${esc(experiment.title)}</button>${open
        ? `<div class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.idea", { idea: experiment.hypothesis }))}${experiment.decision_note ? `<br>${esc(experiment.decision_note)}` : ""}</div>` : ""}</td>
        ${share(experiment, false)}${share(experiment, true)}<td class="ev-num ev-small">${esc(readText(outcome[experiment.decision]))}</td></tr>`;
    }).join("")}</tbody></table>${unreadable(state.unreadable.tries)}`;
  };

  const earlier = () => {
    const done = state.rounds.filter(finishedAll);
    if (!done.length) return unreadable(state.unreadable.rounds);
    return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.earlier"))}</h2>${done.map((round, at) => `<div class="ev-q ev-q--flat"><span class="ev-q__title">${esc(when(round.started_at))}
      <span class="ev-low ev-small">${esc(roundLine(round))}</span></span><span class="ev-num">${esc(`${round.tally.passed} / ${round.tally.total}`)}</span>${at
      ? renderButton({ variant: "ghost", label: readText("workbench.settings-evaluation.compare"), attrs: { "data-ev-against": round.round_id } }) : ""}</div>`).join("")}${unreadable(state.unreadable.rounds)}`;
  };

  function draw() {
    const { latest, current } = state;
    if (state.allowed === false) {
      paint(`<p class="ev-lead">${esc(readText("workbench.settings-evaluation.needs-records"))}</p><div class="ev-box ev-row"><div class="ev-grow"><strong>${esc(readText("workbench.settings-evaluation.records-off"))}</strong>
        <div class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.records-off-note"))}</div></div>${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.allow"), attrs: { "data-ev-allow": "" } })}</div>`);
      return;
    }
    if (!latest && !current) {
      paint(`${state.recent ? recent(state.recent) : `<p class="ev-lead">${esc(readText("workbench.settings-evaluation.first"))}</p>`}${how()}${go()}${mine()}${unreadable(state.unreadable.rounds)}`);
      return;
    }
    const top = latest ? `<div class="ev-row ev-top">${tally(latest.round.tally)}${latest.against ? delta(latest.against.compared.after.passed, latest.against.compared.before.passed) : ""}
      ${latest.round.tally.unknown ? `<span class="ev-low">${esc(readText("workbench.settings-evaluation.also-cannot-tell", { count: number(latest.round.tally.unknown) }))}</span>` : ""}</div>
      <p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.done-when", { when: when(latest.round.started_at), line: roundLine(latest.round) }))}${latest.against?.differences.length
        ? " " + esc(readText("workbench.settings-evaluation.rough-compare")) : ""}</p>` : "";
    paint(`${current ? running(current) : state.recent ? recent(state.recent) : ""}${top}${latest ? sets(latest) + changed(latest) : ""}${mine()}${latest ? costs(latest) : ""}
      ${current?.round.state === "running" ? "" : `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.again"))}</h2>${how()}${go()}`}
      ${tries()}${earlier()}<p class="ev-low ev-small ev-foot">${esc(readText("workbench.settings-evaluation.kept-here"))}</p>`);
  }

  const act = async (work: () => Promise<unknown>) => {
    if (state.busy) return;
    state.busy = true;
    try { await work(); } catch (error) { showFailure(error); } finally { state.busy = false; await read(); }
  };

  root.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-ev-set],[data-ev-try],[data-ev-start],[data-ev-stop],[data-ev-resume],[data-ev-question],[data-ev-write],[data-ev-import],[data-ev-against],[data-ev-allow],[data-ev-pick],[data-ev-retry]");
    if (!target || !body.contains(target)) return;
    const data = target.dataset;
    if (data.evRetry !== undefined) void read();
    else if (data.evSet !== undefined) { state.openSet = state.openSet === data.evSet ? null : data.evSet as EvaluationSetId; draw(); }
    else if (data.evTry !== undefined) { state.openTry = state.openTry === data.evTry ? null : data.evTry; draw(); }
    else if (data.evAgainst !== undefined) { state.against = data.evAgainst; void read(); }
    else if (data.evAllow !== undefined) void act(() => callObservation("settings/set", { uses: { evaluation: true } }));
    else if (data.evStop !== undefined) void act(() => callEvaluation("rounds/stop", { round_id: data.evStop }));
    else if (data.evResume !== undefined) void act(() => callEvaluation("rounds/resume", { round_id: data.evResume }));
    else if (data.evStart !== undefined) {
      const model = chosenModel(), { scope } = chosenScope();
      void act(() => callEvaluation("rounds/start", { scope, times: state.times, ...(model ? { model: { provider_id: model.provider_id, model_id: model.model_id } } : {}) }));
    } else if (data.evWrite !== undefined) openForm(root, { mode: "write" }, read);
    else if (data.evImport !== undefined) openImportPicker(root, picked => openForm(root, { mode: "from", draft: `${picked.project_id}:${picked.work_id}:${picked.run_id}` }, read));
    else if (data.evQuestion !== undefined) {
      const sample_id = data.evQuestion, own = state.own.find(sample => sample.sample_id === sample_id);
      const loadedRounds = [state.latest, state.recent, state.current].filter((detail): detail is EvaluationRoundDetail => detail !== undefined);
      const clickedRoundId = data.evRound;
      const ownLatestRunId = state.ownResults?.[sample_id]?.[0]?.run_id;
      const detail = clickedRoundId
        ? loadedRounds.find(item => item.round.round_id === clickedRoundId)
        : own
          ? loadedRounds.find(item => ownLatestRunId !== undefined && item.questions.some(q => q.sample_id === sample_id && q.run_ids.includes(ownLatestRunId)))
          : loadedRounds.find(item => item.questions.some(q => q.sample_id === sample_id));
      const question = detail?.questions.find(item => item.sample_id === sample_id);
      const before_run_id = detail?.against?.changed.find(change => change.sample_id === sample_id)?.before_run_id;
      const against_round_id = detail?.against?.round.round_id;
      openQuestion(root, {
        sample_id,
        latest: state.latest,
        recent: state.recent,
        current: state.current,
        ...(question ? { question } : {}),
        ...(detail ? { round_id: detail.round.round_id } : {}),
        ...(question ? { run_ids: question.run_ids } : {}),
        ...(before_run_id ? { before_run_id } : {}),
        ...(against_round_id ? { against_round_id } : {}),
        own,
        results: state.ownResults?.[sample_id] ?? [],
        edit: (start: FormStart) => openForm(root, start, read),
      }, read);
    } else if (data.evPick !== undefined) {
      if (target.hasAttribute("disabled")) return;
      const pick = data.evPick;
      const shown = chosenModel() ?? models.find(option => option.default);
      const options = pick === "model" ? models.map(model => ({ label: model.provider_name + " · " + model.model_id, ...(model.default ? { note: readText("workbench.settings-evaluation.model-default-note") } : {}),
          chosen: shown !== undefined && modelKey(model) === modelKey(shown), choose: () => { state.model = model.default ? null : modelKey(model); } }))
        : pick === "scope" ? scopes().map(scope => ({ label: scope.label, ...(scope.note ? { note: scope.note } : {}), chosen: JSON.stringify(scope.scope) === JSON.stringify(chosenScope().scope),
          choose: () => { state.scope = JSON.stringify(scope.scope); } }))
        : pick === "times" ? ([1, 3] as const).map(times => ({ label: timesLabel(times), note: readText(times === 1 ? "workbench.settings-evaluation.times-once-note" : "workbench.settings-evaluation.times-thrice-note"),
          chosen: state.times === times, choose: () => { state.times = times; } }))
        : comparableRounds().map(round => ({ label: when(round.started_at, "month-day"), note: roundLine(round),
          chosen: round.round_id === state.latest?.against?.round.round_id, choose: () => { state.against = round.round_id; void read(); } }));
      openMenu(target, options, draw, () => { if (pending) { pending = false; refresh(); } }, event);
    }
  });

  // A round reports each question it finishes on the Home's page bus (`platform` frame, topic `evaluation`). A page the settings put away
  // stops listening the first time it hears; one out of sight, or under an open menu, reads when it is next shown or the menu closes.
  let lost = false, pending = false;
  const refresh = () => {
    if (!root.isConnected) { stop(); return; }
    if (!root.checkVisibility() || document.querySelector("[data-ev-menu]")) { pending = true; return; }
    void read();
  };
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) { if (frame.kind === "reset" || frame.kind === "platform" && frame.topic === "evaluation") refresh(); },
    status(status) { if (status === "lost") lost = true; else if (status === "open" && lost) { lost = false; refresh(); } },
  });
  function stop() { stream?.close(); }
  globalThis.addEventListener?.("pagehide", stop, { once: true });
  void read();
  return () => { if (!root.isConnected) stop(); else { pending = false; void read(); } };
}
