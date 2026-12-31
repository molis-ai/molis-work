import type {
  EvaluationExperimentListOutput,
  EvaluationExperimentView,
  EvaluationModelChoice,
  EvaluationRoundDetail,
  EvaluationRoundListOutput,
  EvaluationRoundQuestion,
  EvaluationRoundScope,
  EvaluationRoundView,
  EvaluationSampleListOutput,
  EvaluationSampleView,
  EvaluationSetId,
  EvaluationTally,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationSettingsView } from "@molis-ai/molis-work-contracts/services/observation";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { EVALUATION_SETS_APART } from "@molis-ai/molis-work-contracts/services/evaluation";
import { type ApartSet, installMade, isApart, readApart, renderApart, startApart, tickApart } from "./apart.js";
import { openForm, openImportPicker } from "./form.js";
import {
  SET_NAMES,
  callEvaluation,
  callObservation,
  delta,
  esc,
  mark,
  number,
  openMenu,
  openQuestion,
  percent,
  seconds,
  showFailure,
  titleOf,
  tokens,
  when,
  type FormStart,
} from "./question.js";

export interface EvaluationModelOption extends EvaluationModelChoice { readonly provider_name: string; readonly default?: boolean }

interface State {
  allowed: boolean | null;
  rounds: readonly EvaluationRoundView[];
  latest?: EvaluationRoundDetail;
  against: string | null;
  current?: EvaluationRoundDetail;
  recent?: EvaluationRoundDetail;
  unreadable: { rounds: number; own: number; tries: number };
  loaded: boolean;
  /** The sets run by themselves, each with its own latest results. */
  apart: readonly ApartSet[];
  /** Runs whose made plugin was handed to the install sheet from this page. */
  handed: ReadonlySet<string>;
  own: readonly EvaluationSampleView[];
  ownResults: EvaluationSampleListOutput["results"];
  tries: readonly EvaluationExperimentView[];
  openSet: EvaluationSetId | null;
  openTry: string | null;
  model: string | null;
  scope: string;
  times: 1 | 3;
  busy: boolean;
}

const SETS = (Object.keys(SET_NAMES) as EvaluationSetId[]).filter(set_id => !EVALUATION_SETS_APART.has(set_id));
/** Which made plugins went to the install sheet, for as long as this window is open: installing happens on another page. */
const HANDED_KEY = "molis-work:evaluation-handed";
const handedRuns = (): Set<string> => { try { return new Set(JSON.parse(sessionStorage.getItem(HANDED_KEY) ?? "[]") as string[]); } catch { return new Set(); } };
const ROUND_PAGES = 10;
const finishedAll = (round: EvaluationRoundView) => round.scope.kind === "all" && round.state === "completed";
const modelKey = (model: EvaluationModelChoice) => model.provider_id + "\u0000" + model.model_id;
const usageMissing = (usage: EvaluationRoundView["usage"]) => usage.requests_without_usage >= usage.model_requests;
const tallyHtml = (counts: EvaluationTally) => `<span class="ev-big">${esc(String(counts.passed))} <small>/ ${esc(String(counts.total))}</small></span>`;
const questionRow = (question: EvaluationRoundQuestion, note: string, roundId?: string) =>
  `<button type="button" class="ev-q" data-ev-question="${esc(question.sample_id)}"${roundId ? ` data-ev-round="${esc(roundId)}"` : ""}>${mark(question.verdict)}<span class="ev-q__title">${esc(titleOf(question))}</span><span class="ev-q__note">${esc(note)}</span></button>`;
const unreadableNote = (count: number) => count ? `<p class="ev-low ev-xs">${esc(globalThis.t.text("workbench.settings-evaluation.unreadable", { count: number(count) }))}</p>` : "";
const roundLine = (round: EvaluationRoundView) => globalThis.t.text("workbench.settings-evaluation.round-line", { version: round.platform_version, model: round.model.provider_name ?? round.model.model_id });
const partialMark = () => globalThis.t.text("workbench.assistant-side-context.coverage-mark", { mark: globalThis.t.text("workbench.assistant-side-context.partial") });
const timesLabel = (times: 1 | 3) => globalThis.t.text(times === 1 ? "workbench.settings-evaluation.times-once" : "workbench.settings-evaluation.times-thrice");
const changedNote = (after: string) => globalThis.t.text(after === "passed" ? "workbench.settings-evaluation.now-right" : after === "failed" ? "workbench.settings-evaluation.now-wrong" : "workbench.settings-evaluation.now-cannot-tell");

function scopesOf(state: State): readonly { readonly scope: EvaluationRoundScope; readonly label: string; readonly note?: string }[] {
  const readText = globalThis.t.text;
  const latest = state.latest, failed = latest?.questions.filter(question => question.verdict === "failed").length ?? 0;
  // Only a retry refers to the previous round. The live bank may have changed since then.
  return [
    { scope: { kind: "all" }, label: readText("workbench.settings-evaluation.scope-all") },
    ...(latest && failed ? [{ scope: { kind: "failed", round_id: latest.round.round_id } as const, label: readText("workbench.settings-evaluation.scope-failed", { count: number(failed) }), note: readText("workbench.settings-evaluation.scope-failed-note") }] : []),
    ...(state.own.length ? [{ scope: { kind: "own" } as const, label: readText("workbench.settings-evaluation.scope-own"), note: readText("workbench.settings-evaluation.scope-own-note") }] : []),
    ...SETS.map(set_id => ({
      scope: { kind: "set", set_id } as const,
      label: readText("workbench.settings-evaluation.scope-set", { set: readText(SET_NAMES[set_id].name) }),
    })),
  ];
}

function renderRunning(detail: EvaluationRoundDetail): string {
  const readText = globalThis.t.text;
  const { round } = detail, done = round.tally.passed + round.tally.failed + round.tally.unknown, live = round.state === "running";
  const words = readText(live ? "workbench.settings-evaluation.running-at" : "workbench.settings-evaluation.stopped-at", { done: number(done), total: number(round.tally.total) });
  return `<div class="ev-box ev-run" aria-live="polite"><div class="ev-row">${live ? `<span class="ev-spin" aria-hidden="true"></span>` : ""}<strong>${esc(words)}</strong>
    <span class="ev-low">${esc(readText("workbench.settings-evaluation.running-counts", { right: number(round.tally.passed), failed: number(round.tally.failed) }))}</span><span class="ev-gap"></span>
    ${live ? renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.stop"), attrs: { "data-ev-stop": round.round_id } })
      : round.stopped_by === "model_unavailable" ? `<span class="ev-low">${esc(readText("workbench.settings-evaluation.stopped-model"))}</span>${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.carry-on"), attrs: { "data-ev-resume": round.round_id } })}`
      : renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.carry-on"), attrs: { "data-ev-resume": round.round_id } })}</div>
    <div class="ev-bar"><i style="width:${round.tally.total ? Math.round(done / round.tally.total * 100) : 0}%"></i></div></div>`;
}

function renderSets(detail: EvaluationRoundDetail, openSet: EvaluationSetId | null): string {
  const readText = globalThis.t.text;
  const changes = new Map((detail.against?.changed ?? []).map(change => [change.sample_id, change]));
  const rows = detail.sets.map(({ set_id, tally: counts, compared }) => {
    const open = openSet === set_id, words = SET_NAMES[set_id];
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
}

function renderChanged(detail: EvaluationRoundDetail): string {
  const list = detail.against?.changed ?? [];
  if (!list.length) return "";
  const byId = new Map(detail.questions.map(question => [question.sample_id, question]));
  return `<h2 class="ev-h2">${esc(globalThis.t.text("workbench.settings-evaluation.changed"))}</h2>${list.flatMap(change => {
    const question = byId.get(change.sample_id);
    return question ? [questionRow(question, changedNote(change.after), detail.round.round_id)] : [];
  }).join("")}`;
}

function renderMine(state: State): string {
  const readText = globalThis.t.text;
  const results = state.ownResults ?? {}, done = state.own.filter(sample => results[sample.sample_id]?.length);
  const right = done.filter(sample => results[sample.sample_id]![0]!.verdict === "passed").length;
  const before = done.filter(sample => results[sample.sample_id]![1]?.verdict === "passed").length;
  const importBtn = renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.import-conversation"), attrs: { "data-ev-import": "" } });
  const add = renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.write-question"), attrs: { "data-ev-write": "" } });
  if (!state.own.length && !state.unreadable.own) {
    return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.mine"))}</h2>
      <p class="ev-lead">${esc(readText("workbench.settings-evaluation.mine-empty"))}</p><div class="ev-row">${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.write-first"), attrs: { "data-ev-write": "" } })}${importBtn}</div>`;
  }
  return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.mine"))}<span class="ev-gap"></span>${importBtn}${add}</h2>
    ${done.length ? `<p class="ev-row ev-small"><strong>${esc(String(right))}</strong><span class="ev-low">/ ${esc(String(done.length))}</span>${done.some(sample => results[sample.sample_id]![1]) ? delta(right, before) : ""}
    <span class="ev-low">${esc(readText("workbench.settings-evaluation.mine-apart"))}</span></p>` : ""}
    ${state.own.map(sample => {
      const [last, earlier] = results[sample.sample_id] ?? [];
      const note = !last ? readText("workbench.settings-evaluation.not-done-yet") : earlier && earlier.verdict !== last.verdict ? changedNote(last.verdict) : readText("workbench.settings-evaluation.open-question");
      return `<button type="button" class="ev-q" data-ev-question="${esc(sample.sample_id)}">${mark(last?.verdict ?? null)}<span class="ev-q__title">${esc(sample.title)}</span><span class="ev-q__note">${esc(note)}</span></button>`;
    }).join("")}${unreadableNote(state.unreadable.own)}`;
}

function renderCosts(detail: EvaluationRoundDetail): string {
  const readText = globalThis.t.text;
  const before = detail.against?.round, now = detail.round;
  const per = (round: EvaluationRoundView) => {
    const done = round.tally.passed + round.tally.failed + round.tally.unknown;
    const tokenText = !done || usageMissing(round.usage) ? "–" : tokens(Math.round((round.usage.input_tokens + round.usage.output_tokens) / done)) + (round.usage.requests_without_usage > 0 ? partialMark() : "");
    const timed = done > 0 && round.usage.timed_runs === done * round.times;
    return [
      seconds(timed && round.usage.elapsed_ms !== null ? round.usage.elapsed_ms / done : null),
      tokenText,
      percent(round.usage.matched_cache_read_tokens, round.usage.matched_prompt_tokens)
        + (round.usage.matched_prompt_tokens && round.usage.requests_without_cache_pair ? partialMark() : ""),
      readText("workbench.settings-evaluation.count-questions", { count: number(round.usage.requests_without_usage) }),
    ];
  };
  const labels = ["workbench.settings-evaluation.cost-time", "workbench.settings-evaluation.cost-tokens", "workbench.settings-evaluation.cost-cache", "workbench.settings-evaluation.cost-unreported"] as const;
  const was = before ? per(before) : [], is = per(now);
  return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.costs"))}</h2><table class="ev-table"><thead><tr><th></th>${before ? `<th class="ev-num">${esc(readText("workbench.settings-evaluation.col-last"))}</th>` : ""}
    <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-this"))}</th></tr></thead><tbody>${labels.map((key, at) => `<tr><td>${esc(readText(key))}</td>${before ? `<td class="ev-num ev-low">${esc(was[at]!)}</td>` : ""}<td class="ev-num">${esc(is[at]!)}</td></tr>`).join("")}</tbody></table>`;
}

function renderTries(state: State): string {
  if (!state.tries.length) return unreadableNote(state.unreadable.tries);
  const readText = globalThis.t.text;
  const share = (experiment: EvaluationExperimentView, unseen: boolean) => {
    const layers = experiment.layers.filter(layer => unseen ? layer.purpose !== "tuning" : layer.purpose === "tuning");
    if (!layers.length) return `<td class="ev-num ev-low">–</td>`;
    const total = layers.reduce((sum, layer) => sum + layer.compared, 0);
    const count = (side: "baseline" | "candidate", verdict: "passed" | "failed" | "unknown") => layers.reduce((sum, layer) => sum + layer[side][verdict], 0);
    const detail = (verdict: "failed" | "unknown", label: string) => {
      const before = count("baseline", verdict), after = count("candidate", verdict);
      if (!before && !after) return "";
      const worse = unseen && verdict === "failed" && after > before;
      const format = (value: number) => readText("common.generated.formatted", { value: number(value) });
      const words = readText("common.punctuation.label-value", { label, value: `${format(before)} → ${format(after)}` });
      return `<div class="ev-xs ${worse ? "ev-bad" : "ev-low"}">${esc(words)}</div>`;
    };
    const rate = `${percent(count("baseline", "passed"), total)} → ${percent(count("candidate", "passed"), total)}`;
    return `<td class="ev-num">${esc(rate)}${detail("failed", readText("workbench.settings-evaluation.mark-failed"))}${detail("unknown", readText("workbench.settings-evaluation.mark-cannot-tell"))}</td>`;
  };
  const outcome = { kept: "workbench.settings-evaluation.kept", dropped: "workbench.settings-evaluation.dropped", undecided: "workbench.settings-evaluation.undecided" } as const;
  return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.tries"))}</h2><table class="ev-table"><thead><tr><th>${esc(readText("workbench.settings-evaluation.col-change"))}</th>
    <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-practised"))}</th><th class="ev-num">${esc(readText("workbench.settings-evaluation.col-unseen"))}</th>
    <th class="ev-num">${esc(readText("workbench.settings-evaluation.col-outcome"))}</th></tr></thead><tbody>${state.tries.map(experiment => {
    const open = state.openTry === experiment.experiment_id;
    return `<tr><td><button type="button" class="ev-link" data-ev-try="${esc(experiment.experiment_id)}" aria-expanded="${open}">${esc(experiment.title)}</button>${open
      ? `<div class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.idea", { idea: experiment.hypothesis }))}${experiment.decision_note ? `<br>${esc(experiment.decision_note)}` : ""}</div>` : ""}</td>
      ${share(experiment, false)}${share(experiment, true)}<td class="ev-num ev-small">${esc(readText(outcome[experiment.decision]))}</td></tr>`;
  }).join("")}</tbody></table>${unreadableNote(state.unreadable.tries)}`;
}

function renderEarlier(state: State): string {
  const done = state.rounds.filter(finishedAll);
  if (!done.length) return unreadableNote(state.unreadable.rounds);
  const readText = globalThis.t.text;
  return `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.earlier"))}</h2>${done.map((round, at) => `<div class="ev-q ev-q--flat"><span class="ev-q__title">${esc(when(round.started_at))}
    <span class="ev-low ev-small">${esc(roundLine(round))}</span></span><span class="ev-num">${esc(`${round.tally.passed} / ${round.tally.total}`)}</span>${at
    ? renderButton({ variant: "ghost", label: readText("workbench.settings-evaluation.compare"), attrs: { "data-ev-against": round.round_id } }) : ""}</div>`).join("")}${unreadableNote(state.unreadable.rounds)}`;
}

function renderHowAndGo(state: State, models: readonly EvaluationModelOption[], busy: boolean): string {
  const readText = globalThis.t.text;
  const scopeList = scopesOf(state);
  const chosenScope = scopeList.find(option => JSON.stringify(option.scope) === state.scope) ?? scopeList[0]!;
  const chosenModel = state.model === null ? undefined : models.find(option => modelKey(option) === state.model);
  const comparable = state.rounds.filter(round => finishedAll(round) && round.round_id !== state.latest?.round.round_id);
  const base = state.rounds.find(round => round.round_id === (state.latest?.against?.round.round_id ?? state.against));
  const token = (name: string, label: string, emptyNote?: string) => emptyNote !== undefined
    ? `<button type="button" class="ev-token" data-ev-pick="${name}" disabled title="${esc(emptyNote)}">${esc(label)}</button>`
    : `<button type="button" class="ev-token" data-ev-pick="${name}" aria-haspopup="menu">${esc(label)}</button>`;
  const model = chosenModel ?? models.find(option => option.default);
  const slots = {
    model: token("model", model ? model.provider_name + " · " + model.model_id : readText("workbench.settings-evaluation.model-default"), models.length ? undefined : readText("workbench.settings-evaluation.model-none-note")),
    scope: token("scope", chosenScope.label),
    times: token("times", timesLabel(state.times)),
    against: token("against", base ? when(base.started_at, "month-day") : readText("workbench.settings-evaluation.against-none"), comparable.length ? undefined : readText("workbench.settings-evaluation.against-none-note")),
  };
  const marked = esc(readText("workbench.settings-evaluation.how", { model: "\u0001model\u0001", scope: "\u0001scope\u0001", times: "\u0001times\u0001", against: "\u0001against\u0001" }));
  const how = `<p class="ev-say">${marked.replace(/\u0001(model|scope|times|against)\u0001/gu, (_, name: keyof typeof slots) => slots[name])}</p>`;
  const same = state.rounds.find(round => round.state === "completed" && JSON.stringify(round.scope) === JSON.stringify(chosenScope.scope) && round.times === state.times);
  const minutes = same?.usage.elapsed_ms != null ? number(Math.max(1, Math.round(same.usage.elapsed_ms / 60_000))) : null;
  const cost = same && minutes !== null
    ? usageMissing(same.usage)
      ? readText("workbench.settings-evaluation.cost-last-no-usage", { minutes })
      : readText("workbench.settings-evaluation.cost-last", { minutes, tokens: tokens(same.usage.input_tokens + same.usage.output_tokens) + (same.usage.requests_without_usage > 0 ? partialMark() : "") })
    : readText("workbench.settings-evaluation.cost-first");
  return `${how}<div class="ev-go">${renderButton({ label: readText("workbench.settings-evaluation.start"), attrs: { "data-ev-start": "" }, disabled: busy })}<span class="ev-low">${esc(cost)}</span></div>`;
}

async function listAllRounds(): Promise<{ rounds: EvaluationRoundView[]; unreadable: number }> {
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
}

/** 设置 › 评测: what the page shows, read again whenever a round moves on. Returns what the page does when it is shown again. */
export function mountEvaluation(root: HTMLElement): () => void {
  const readText = globalThis.t.text;
  const body = root.querySelector<HTMLElement>("[data-ev-body]")!;
  const models: readonly EvaluationModelOption[] = JSON.parse(root.dataset.evModels ?? "[]");
  const state: State = { allowed: null, rounds: [], against: null, apart: [], handed: handedRuns(), own: [], ownResults: {}, tries: [], openSet: null, openTry: null, model: null,
    scope: JSON.stringify({ kind: "all" }), times: 1, busy: false, unreadable: { rounds: 0, own: 0, tries: 0 }, loaded: false };
  let reading = 0, lost = false, pending = false;
  let pendingDraft: string | null = root.dataset.evDraft || null;

  const paint = (html: string) => {
    const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
    const focusedMark = focused && [...focused.attributes].find(attribute => attribute.name.startsWith("data-ev-"));
    body.innerHTML = html;
    if (focusedMark) body.querySelector<HTMLElement>(`[${focusedMark.name}="${CSS.escape(focusedMark.value)}"]`)?.focus({ preventScroll: true });
  };
  const chosenScope = () => { const all = scopesOf(state); return all.find(option => JSON.stringify(option.scope) === state.scope) ?? all[0]!; };
  const chosenModel = () => state.model === null ? undefined : models.find(option => modelKey(option) === state.model);
  const comparableRounds = () => state.rounds.filter(round => finishedAll(round) && round.round_id !== state.latest?.round.round_id);
  const recentBox = (detail: EvaluationRoundDetail) => `<div class="ev-box ev-run"><strong>${esc(readText("workbench.settings-evaluation.just-done", {
    right: number(detail.round.tally.passed), total: number(detail.round.tally.total), when: when(detail.round.started_at) }))}</strong>
    <div>${detail.questions.map(question => questionRow(question, readText("workbench.settings-evaluation.open-question"), detail.round.round_id)).join("")}</div></div>`;

  /** The time a question has taken moves on by itself, for as long as one is under way and this page is there to show it. */
  let ticking: ReturnType<typeof setInterval> | undefined;
  const stopTime = () => { clearInterval(ticking); ticking = undefined; };
  const keepTime = () => {
    if (!state.apart.some(set => set.current?.round.state === "running")) stopTime();
    else ticking ??= setInterval(() => { if (root.isConnected) tickApart(body); else stopTime(); }, 30_000);
  };

  function draw() {
    keepTime();
    const { latest, current } = state, busy = state.busy || state.rounds.some(round => round.state === "running");
    const apart = () => state.apart.map(set => renderApart(set, { running: renderRunning, busy, handed: state.handed })).join("");
    if (state.allowed === false) {
      paint(`<p class="ev-lead">${esc(readText("workbench.settings-evaluation.needs-records"))}</p><div class="ev-box ev-row"><div class="ev-grow"><strong>${esc(readText("workbench.settings-evaluation.records-off"))}</strong>
        <div class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.records-off-note"))}</div></div>${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.allow"), attrs: { "data-ev-allow": "" } })}</div>`);
      return;
    }
    if (!latest && !current) {
      paint(`${state.recent ? recentBox(state.recent) : `<p class="ev-lead">${esc(readText("workbench.settings-evaluation.first"))}</p>`}${renderHowAndGo(state, models, busy)}${apart()}${renderMine(state)}${renderTries(state)}${unreadableNote(state.unreadable.rounds)}`);
      return;
    }
    const top = latest ? `<div class="ev-row ev-top">${tallyHtml(latest.round.tally)}${latest.against ? delta(latest.against.compared.after.passed, latest.against.compared.before.passed) : ""}
      ${latest.round.tally.unknown ? `<span class="ev-low">${esc(readText("workbench.settings-evaluation.also-cannot-tell", { count: number(latest.round.tally.unknown) }))}</span>` : ""}</div>
      <p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.done-when", { when: when(latest.round.started_at), line: roundLine(latest.round) }))}${latest.against?.differences.length
        ? " " + esc(readText("workbench.settings-evaluation.rough-compare")) : ""}</p>` : "";
    paint(`${current ? renderRunning(current) : state.recent ? recentBox(state.recent) : ""}${top}${latest ? renderSets(latest, state.openSet) + renderChanged(latest) : ""}${apart()}${renderMine(state)}${latest ? renderCosts(latest) : ""}
      ${current?.round.state === "running" ? "" : `<h2 class="ev-h2">${esc(readText("workbench.settings-evaluation.again"))}</h2>${renderHowAndGo(state, models, busy)}`}
      ${renderTries(state)}${renderEarlier(state)}<p class="ev-low ev-small ev-foot">${esc(readText("workbench.settings-evaluation.kept-here"))}</p>`);
  }

  const read = async () => {
    const ticket = ++reading;
    try {
      const [settings, rounds, own, tries] = await Promise.all([
        callObservation<ObservationSettingsView>("settings"), listAllRounds(),
        callEvaluation<EvaluationSampleListOutput>("samples/list", { purpose: "own", with_results: true }),
        callEvaluation<EvaluationExperimentListOutput>("experiments/list", { page_size: 20 }),
      ]);
      const all = rounds.rounds, list = all.filter(round => !isApart(round)), latest = list.find(finishedAll);
      const current = list.find(round => round.state === "running" || round.state === "stopped" && round.tally.passed + round.tally.failed + round.tally.unknown < round.tally.total);
      const recent = list.find(round => round.state === "completed" && !finishedAll(round) && (!latest || round.started_at > latest.started_at));
      const against = (state.against && state.against !== latest?.round_id ? state.against : null)
        ?? list.find(round => finishedAll(round) && round.round_id !== latest?.round_id)?.round_id ?? null;
      const detail = (round: EvaluationRoundView | undefined, compared?: string | null) =>
        round ? callEvaluation<EvaluationRoundDetail>("rounds/get", { round_id: round.round_id, ...(compared ? { against: compared } : {}) }) : undefined;
      const [apart, latestDetail, currentDetail, recentDetail] = await Promise.all([
        Promise.all([...EVALUATION_SETS_APART].map(set_id => readApart(set_id, all))),
        detail(latest, against), detail(current?.round_id !== latest?.round_id ? current : undefined), detail(recent && recent.round_id !== current?.round_id ? recent : undefined),
      ]);
      if (ticket !== reading) return;
      Object.assign(state, { allowed: settings.uses.evaluation === true, rounds: all, apart, latest: latestDetail, current: currentDetail, recent: recentDetail, own: own.samples,
        ownResults: own.results ?? {}, tries: tries.experiments, loaded: true,
        unreadable: { rounds: rounds.unreadable, own: own.unreadable_rows ?? 0, tries: tries.unreadable_rows ?? 0 } });
      draw();
      if (pendingDraft && state.allowed === true) { const draft = pendingDraft; pendingDraft = null; openForm(root, { mode: "from", draft }, read); }
    } catch (error) {
      if (ticket !== reading) return;
      if (!state.loaded) paint(`<p class="ev-lead">${esc(readText("workbench.settings-evaluation.load-failed"))}</p>${renderButton({ variant: "secondary", label: readText("common.control.retry"), attrs: { "data-ev-retry": "" } })}`);
      showFailure(error);
    }
  };
  const act = async (work: () => Promise<unknown>) => {
    if (state.busy) return;
    state.busy = true;
    try { await work(); } catch (error) { showFailure(error); } finally { state.busy = false; await read(); }
  };

  root.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-ev-set],[data-ev-try],[data-ev-start],[data-ev-stop],[data-ev-resume],[data-ev-question],[data-ev-write],[data-ev-import],[data-ev-against],[data-ev-allow],[data-ev-pick],[data-ev-retry],[data-ev-apart-start],[data-ev-install],[data-ev-decide]");
    if (!target || !body.contains(target)) return;
    const data = target.dataset;
    if (data.evRetry !== undefined) void read();
    else if (data.evSet !== undefined) { state.openSet = state.openSet === data.evSet ? null : data.evSet as EvaluationSetId; draw(); }
    else if (data.evTry !== undefined) { state.openTry = state.openTry === data.evTry ? null : data.evTry; draw(); }
    else if (data.evAgainst !== undefined) { state.against = data.evAgainst; void read(); }
    else if (data.evAllow !== undefined) void act(() => callObservation("settings/set", { uses: { evaluation: true } }));
    else if (data.evStop !== undefined) void act(() => callEvaluation("rounds/stop", { round_id: data.evStop }));
    else if (data.evResume !== undefined) void act(() => callEvaluation("rounds/resume", { round_id: data.evResume }));
    else if (data.evApartStart !== undefined) void act(() => startApart(data.evApartStart as EvaluationSetId, data.evOnly, chosenModel()));
    else if (data.evDecide !== undefined) void act(() => callEvaluation("reviews/record", { run_id: data.evRun, verdict: data.evDecide }));
    else if (data.evInstall !== undefined) {
      const run_id = data.evInstall;
      void act(async () => {
        await installMade(run_id);
        state.handed = new Set([...state.handed, run_id]);
        try { sessionStorage.setItem(HANDED_KEY, JSON.stringify([...state.handed])); } catch { /* no storage here: the row offers to install again */ }
      });
    }
    else if (data.evStart !== undefined) {
      const model = chosenModel(), { scope } = chosenScope();
      void act(() => callEvaluation("rounds/start", { scope, times: state.times, ...(model ? { model: { provider_id: model.provider_id, model_id: model.model_id } } : {}) }));
    } else if (data.evWrite !== undefined) openForm(root, { mode: "write" }, read);
    else if (data.evImport !== undefined) openImportPicker(root, picked => openForm(root, { mode: "from", draft: `${picked.project_id}:${picked.work_id}:${picked.run_id}` }, read));
    else if (data.evQuestion !== undefined) {
      const sample_id = data.evQuestion, own = state.own.find(sample => sample.sample_id === sample_id);
      const loadedRounds = [state.latest, state.recent, state.current].filter((detail): detail is EvaluationRoundDetail => detail !== undefined);
      const ownLatestRunId = state.ownResults?.[sample_id]?.[0]?.run_id;
      const detail = data.evRound ? loadedRounds.find(item => item.round.round_id === data.evRound)
        : own ? loadedRounds.find(item => ownLatestRunId !== undefined && item.questions.some(q => q.sample_id === sample_id && q.run_ids.includes(ownLatestRunId)))
        : loadedRounds.find(item => item.questions.some(q => q.sample_id === sample_id));
      const question = detail?.questions.find(item => item.sample_id === sample_id);
      const before_run_id = detail?.against?.changed.find(change => change.sample_id === sample_id)?.before_run_id;
      const against_round_id = detail?.against?.round.round_id;
      openQuestion(root, {
        sample_id, latest: state.latest, recent: state.recent, current: state.current,
        ...(question ? { question, run_ids: question.run_ids } : {}), ...(detail ? { round_id: detail.round.round_id } : {}),
        ...(before_run_id ? { before_run_id } : {}), ...(against_round_id ? { against_round_id } : {}),
        own, results: state.ownResults?.[sample_id] ?? [], edit: (start: FormStart) => openForm(root, start, read),
      }, read);
    } else if (data.evPick !== undefined && !target.hasAttribute("disabled")) {
      const pick = data.evPick, shown = chosenModel() ?? models.find(option => option.default);
      const options = pick === "model" ? models.map(model => ({ label: model.provider_name + " · " + model.model_id, ...(model.default ? { note: readText("workbench.settings-evaluation.model-default-note") } : {}),
          chosen: shown !== undefined && modelKey(model) === modelKey(shown), choose: () => { state.model = model.default ? null : modelKey(model); } }))
        : pick === "scope" ? scopesOf(state).map(scope => ({ label: scope.label, ...(scope.note ? { note: scope.note } : {}), chosen: JSON.stringify(scope.scope) === JSON.stringify(chosenScope().scope),
          choose: () => { state.scope = JSON.stringify(scope.scope); } }))
        : pick === "times" ? ([1, 3] as const).map(times => ({ label: timesLabel(times), note: readText(times === 1 ? "workbench.settings-evaluation.times-once-note" : "workbench.settings-evaluation.times-thrice-note"),
          chosen: state.times === times, choose: () => { state.times = times; } }))
        : comparableRounds().map(round => ({ label: when(round.started_at, "month-day"), note: roundLine(round),
          chosen: round.round_id === state.latest?.against?.round.round_id, choose: () => { state.against = round.round_id; void read(); } }));
      openMenu(target, options, draw, () => { if (pending) { pending = false; refresh(); } }, event);
    }
  });

  const refresh = () => {
    if (!root.isConnected) { stop(); return; }
    if (!root.checkVisibility() || document.querySelector("[data-ev-menu]")) { pending = true; return; }
    void read();
  };
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) { if (frame.kind === "reset" || frame.kind === "platform" && frame.topic === "evaluation") refresh(); },
    status(status) { if (status === "lost") lost = true; else if (status === "open" && lost) { lost = false; refresh(); } },
  });
  function stop() { stream?.close(); stopTime(); }
  globalThis.addEventListener?.("pagehide", stop, { once: true });
  void read();
  return () => { if (!root.isConnected) stop(); else { pending = false; void read(); } };
}
