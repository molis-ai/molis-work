import type { RecurrenceRule, RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { escapeHtml as esc, icon, renderAlert, renderButton, renderInput, renderMenu, renderMenuItem, renderStateRing, renderSwitch, recurrenceText, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PROJECT_KIND } from "@molis-ai/molis-work-contracts/services/work-line";
import { nextRecurrenceTimes } from "@molis-ai/molis-work-plugin-sdk/recurrence";
import type { IssueLine, IssuesView, RhythmView, RunLine } from "../issue-actions.js";
import { READ_NAME } from "../model.js";
import type { BriefVersion, Claim, IssueGap, IssueKind, IssueLength, NextOption, PrivateRead } from "../model.js";
import type { BriefView } from "../store.js";

const uiText = globalThis.t, said = globalThis.say;
const day = (iso: string, style: "weekday-month-day" | "month-day" | "month-day-time" | "time" | "weekday" | "datetime") => globalThis.format.date(iso, style);

/** What is being set up and is not kept yet: the first rhythm, or one more. */
export interface RhythmDraft { repeat: RecurrenceTiming; length: IssueLength; focus: string }
export interface IssuesState {
  view: IssuesView | null;
  /** Older ones the person asked for, after the first page. */
  more: IssueLine[]; cursor: string | null;
  error: unknown;
  /** The entry in front: an issue, or one that was not written. Null: the newest there is. */
  shown: string | null;
  brief: BriefView | null;
  /** One that came while another was being read: it waits until the person turns to it. */
  ready: string | null;
  /** The rhythm open under its line, `+` for one being added. */
  fold: string;
  /** The words of the sentence whose choices are open, as `<rhythm>:when`, and the rhythm whose own pattern is being set. */
  menu: string; pattern: string;
  draft: RhythmDraft | null;
  /** What of the person's own content is read stands open in the rhythm that is. */
  reads: boolean;
  busy: boolean;
  /** The rhythm the person pressed for, until its run is known: the page says so at once. */
  asked: string;
  /** The earlier one the person turned to, until it is read: its line is marked at once and the page keeps what it shows. */
  turning: string;
  /** What the person typed over a sentence and could not be saved yet, by the sentence: it stands there until it is saved or taken back. */
  readonly typed: Map<string, string>;
}
export const issuesState = (): IssuesState => ({ view: null, more: [], cursor: null, error: null, shown: null, brief: null, ready: null, fold: "", menu: "", pattern: "", draft: null, reads: false, busy: false, asked: "", turning: "", typed: new Map() });

const KIND = { daily: "work-brief.kind.daily", weekly: "work-brief.kind.weekly", monthly: "work-brief.kind.monthly", quarterly: "work-brief.kind.quarterly", yearly: "work-brief.kind.yearly" } as const satisfies Record<IssueKind, string>;
const LENGTH = { three: "work-brief.length.three", page: "work-brief.length.page" } as const satisfies Record<IssueLength, string>;
const GLYPH = { "feed:read": "inbox", "sessions:history": "terminal", "work-records:read": "clock", "workspace:read": "folder", "connections:use": "link" } as const satisfies Record<PrivateRead, Parameters<typeof icon>[0]>;
export const readName = (permission: PrivateRead) => uiText.text(READ_NAME[permission]);
export const kindName = (kind: IssueKind) => uiText.text(KIND[kind]);
/** Weekdays have a word of their own; the shared one would list all five. */
const isWeekdays = (rule: RecurrenceRule) => rule.unit === "week" && rule.every === 1 && [...rule.weekdays ?? []].sort().join() === "1,2,3,4,5";
const ruleText = (rule: RecurrenceRule) => isWeekdays(rule) ? uiText.text("work-brief.issues.weekdays") : recurrenceText(rule);
export const whenText = ({ rule, time }: RecurrenceTiming) => uiText.text("work-brief.issues.when", { rule: ruleText(rule), time });
/** Plain, like every word here: it is escaped where it is drawn. */
export const namesOf = (names: readonly string[]) => globalThis.format.list.text(names);

/** The patterns the sentence offers at once; any other comes from the shared editor. */
export const PATTERNS: readonly RecurrenceRule[] = [{ unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5] }, { unit: "day", every: 1 }, { unit: "week", every: 1, weekdays: [5] }, { unit: "week", every: 1, weekdays: [1] }, { unit: "month", every: 1, day: { on: "date", date: 1 } }];
export const TIMES = ["07:00", "08:30", "12:00", "17:00", "21:00"] as const;

type Act = Omit<MwButtonOptions, "label"> & { value?: string };
const act = (label: string, action: string, { value, attrs, ...rest }: Act = {}) => renderButton({ variant: "secondary", size: "sm", ...rest, label, attrs: { ...attrs, "data-wb-act": action, ...(value === undefined ? {} : { "data-wb-value": value }), "data-wb-focus": `${action}:${value ?? ""}` } });
const link = (label: string, action: string, value = "") => `<button type="button" class="wi-link" data-wb-act="${action}" data-wb-value="${esc(value)}" data-wb-focus="${esc(`${action}:${value}`)}">${esc(label)}</button>`;
const spacer = `<span class="wi-space"></span>`;

// ---- The rhythm, as one sentence ------------------------------------------------------------------------------------------------

/** A sentence of the dictionary with its words made pressable: the order of the words is each language's own. Its open choices are blocks, so it cannot stand in a `<p>`. */
function sentence(id: string, { repeat, length }: RhythmDraft, menu: string): string {
  const marks = { rule: "\u0001", time: "\u0002", length: "\u0003" }, words = { rule: ruleText(repeat.rule), time: repeat.time, length: uiText.text(LENGTH[length]) };
  const labels = { rule: "work-brief.issues.choose-rule", time: "work-brief.issues.choose-time", length: "work-brief.issues.choose-length" } as const;
  const token = (part: keyof typeof marks) => {
    const name = `${id}:${part}`, open = menu === name;
    return `<span class="wi-at"><button type="button" class="wi-word" data-wb-act="menu" data-wb-value="${esc(name)}" data-wb-focus="${esc(`menu:${name}`)}" aria-haspopup="menu" aria-expanded="${open}" aria-label="${esc(uiText.text(labels[part], { value: words[part] }))}">${esc(words[part])}</button>${open ? choices(id, part, repeat, length) : ""}</span>`;
  };
  return esc(uiText.text("work-brief.issues.say", marks)).replace(/([\u0001-\u0003])([^\s\p{L}\p{N}\u0001-\u0003]?)/gu, (_, mark: string, after: string) => {
    const word = token((Object.keys(marks) as (keyof typeof marks)[]).find(part => marks[part] === mark)!);
    // A mark that follows a word never begins a line.
    return after ? `<span class="wi-kept">${word}${after}</span>` : word;
  });
}
function choices(id: string, part: "rule" | "time" | "length", repeat: RecurrenceTiming, length: IssueLength): string {
  const item = (label: string, value: string, checked: boolean) => renderMenuItem({ label, checked, attrs: { "data-wb-act": "choose", "data-wb-value": `${id}|${part}|${value}` } });
  const items = part === "rule" ? PATTERNS.map((rule, index) => item(ruleText(rule), String(index), JSON.stringify(rule) === JSON.stringify(repeat.rule))).join("") + renderMenuItem({ label: uiText.text("work-brief.issues.other-repeat"), iconName: "refresh", attrs: { "data-wb-act": "pattern", "data-wb-value": id } })
    : part === "time" ? TIMES.map(time => item(time, time, time === repeat.time)).join("") : (["three", "page"] as const).map(one => item(uiText.text(LENGTH[one]), one, one === length)).join("");
  return `<div class="wi-menu">${renderMenu({ items })}${part === "time" ? `<label class="wi-time"><span>${esc(uiText.text("work-brief.issues.other-time"))}</span>${renderInput({ type: "time", value: repeat.time, attrs: { "data-wi-time": id, "data-wb-focus": `time:${id}` } })}</label>` : ""}</div>`;
}
const focusField = (id: string, focus: string) => `<label class="wi-focus"><span>${esc(uiText.text("work-brief.issues.focus"))}</span><textarea class="mw-textarea" data-fit rows="1" data-wi-focus="${esc(id)}" data-wb-focus="${esc(`focus:${id}`)}" placeholder="${esc(uiText.text("work-brief.issues.focus-hint"))}">${esc(focus)}</textarea></label>`;
/** The shared repeat editor's place, under the sentence whose pattern it sets. */
const patternBox = (id: string, open: boolean) => open ? `<div class="wi-pattern"><div data-wi-pattern="${esc(id)}"></div><div class="wi-row">${act(uiText.text("work-brief.issues.use-pattern"), "pattern-use", { value: id, variant: "primary" })}${act(uiText.text("work-brief.issues.cancel"), "pattern-off", { value: id })}</div></div>` : "";
const firstTime = (timing: RecurrenceTiming) => nextRecurrenceTimes(timing, Date.now())[0]?.at;
const comes = (iso: string) => day(iso, "month-day-time");
/** On, and its rule has no time left: nothing comes of it any more, though nobody turned it off. */
const ended = (one: RhythmView) => one.enabled && !one.next_at;
/** When the first one of what is being set up comes, or that its rule never comes up. */
const firstAt = (key: "work-brief.issues.once-on" | "work-brief.issues.first-at", at: string | undefined) => `<span class="wi-note">${esc(at ? uiText.text(key, { at: comes(at) }) : uiText.text("work-brief.error.rhythm-over"))}</span>`;

/** In the personal space: whose overviews are read besides what is in it, and where that is chosen. */
function joinedNote({ joined }: IssuesView, short: boolean): string {
  if (joined === undefined) return "";
  const words = joined === null ? uiText.text("work-brief.issues.joined-unknown") : !joined.length ? uiText.text("work-brief.issues.joined-none") : short ? uiText.text("work-brief.issues.joined-short", { count: joined.length }) : uiText.text("work-brief.issues.joined", { names: namesOf(joined.map(one => one.title)) });
  return `<p class="wi-note">${esc(words)} ${link(uiText.text("work-brief.issues.joined-change"), "projects")}</p>`;
}
/** What is read, and of the person's own content each kind with a switch of its own. It is the same for every rhythm here. */
function readsList({ reads, joined }: IssuesView, busy: boolean): string {
  const row = (glyph: Parameters<typeof icon>[0], name: string, toggle = "") => `<li><label>${icon(glyph)}<span>${esc(name)}</span>${toggle}</label></li>`;
  // What was read by one that is off stands in the text of the records made then.
  const records = reads.some(one => !one.on) && reads.some(one => one.permission === "work-records:read" && one.on) ? `<p class="wi-note">${esc(uiText.text("work-brief.issues.reads-records"))}</p>` : "";
  return `<ul>${row("list", uiText.text(joined === undefined ? "work-brief.issues.reads-project" : "work-brief.issues.reads-personal"))}${reads.map(({ permission, on }) => row(GLYPH[permission], readName(permission),
    renderSwitch({ checked: on, disabled: busy, attrs: { "data-wi-read": permission, "data-wb-focus": `read:${permission}` } }))).join("")}</ul>${records}`;
}
/** `plugins`: others that set the rhythm. They are given what is written, so nothing is read for it that they may not read themselves. */
function readsShort(view: IssuesView, { reads: open, busy }: IssuesState, plugins: NonNullable<RhythmView["for"]>): string {
  const off = view.reads.filter(one => !one.on), count = view.reads.length - off.length;
  const words = plugins.length ? uiText.text("work-brief.issues.for", { plugin: namesOf(plugins.map(one => one.name ?? uiText.text("work-brief.issues.other-plugin"))) }) : off.length ? uiText.text(view.joined === undefined ? "work-brief.issues.reads-withheld" : "work-brief.issues.reads-withheld-personal", { count, names: namesOf(off.map(one => readName(one.permission))) })
    : uiText.text(view.joined === undefined ? "work-brief.issues.reads-short" : "work-brief.issues.reads-short-personal", { count });
  return `<p class="wi-note">${esc(words)} <button type="button" class="wi-link" data-wb-act="reads" data-wb-focus="reads:" aria-expanded="${open}">${esc(uiText.text("work-brief.issues.choose-reads"))}</button></p>${open ? `<div class="wi-reads">${readsList(view, busy)}<p class="wi-note">${esc(uiText.text("work-brief.issues.reads-all"))}</p></div>` : ""}`;
}

/** Before anything is written: one sentence, what will be read, and both ways to begin, on one screen. */
function firstTimeHere(view: IssuesView, draft: RhythmDraft, { menu, pattern, busy }: IssuesState): string {
  const at = firstTime(draft.repeat);
  return `<section class="wi-first"><div class="wi-headline">${sentence("+", draft, menu)}</div>${patternBox("+", pattern === "+")}${focusField("+", draft.focus)}
    <div class="wi-reads"><h2>${esc(uiText.text("work-brief.issues.reads"))}</h2>${readsList(view, busy)}
    <p class="wi-note">${esc(uiText.text("work-brief.issues.reads-only"))}</p>${joinedNote(view, false)}</div>
    <div class="wi-row wi-begin">${act(uiText.text("work-brief.issues.turn-on"), "turn-on", { variant: "primary", size: "md", disabled: busy || !at })}${act(uiText.text("work-brief.issues.try"), "try", { size: "md", disabled: busy || !at })}
    ${firstAt("work-brief.issues.once-on", at)}</div></section>`;
}

/** Every rhythm on one line above the issue; each opens in place, and what is changed there is kept at once. */
function rhythms(view: IssuesView, state: IssuesState): string {
  const { fold, menu, pattern, draft, busy } = state, soonest = view.rhythms.flatMap(one => one.next_at ?? []).sort()[0], first = draft && firstTime(draft.repeat);
  const chip = (one: RhythmView) => `<button type="button" class="wi-chip" data-wb-act="fold" data-wb-value="${esc(one.rhythm_id)}" data-wb-focus="${esc(`fold:${one.rhythm_id}`)}" aria-expanded="${fold === one.rhythm_id}"${one.enabled ? "" : " data-off"}>${esc(whenText(one.timing))}<span>${esc(!one.enabled ? uiText.text("work-brief.issues.off") : ended(one) ? uiText.text("work-brief.issues.ended") : kindName(one.kind))}</span>${icon("chevron-down")}</button>`;
  const panel = (id: string, asked: RhythmDraft, foot: string, toggle = "", plugins: RhythmView["for"] = []) => `<div class="wi-panel"><div class="wi-row wi-top"><div class="wi-say">${sentence(id, asked, menu)}</div>${toggle}</div>${patternBox(id, pattern === id)}${focusField(id, asked.focus)}${readsShort(view, state, plugins)}${plugins.length ? "" : joinedNote(view, true)}<div class="wi-row">${foot}</div></div>`;
  const under = (id: string, body: string) => `<div class="wi-fold" data-wb-key="fold-${esc(id)}"${fold === id ? " data-open" : " inert"}><div class="wi-fold__in">${body}</div></div>`;
  return `<div class="wi-line">${view.rhythms.map(chip).join("")}<button type="button" class="wi-chip wi-chip--add" data-wb-act="add" data-wb-focus="add:" aria-expanded="${fold === "+"}">${icon("plus")}<span>${esc(uiText.text("work-brief.issues.add"))}</span></button>${spacer}
    <span class="wi-note wi-wide">${esc(soonest ? uiText.text("work-brief.issues.next", { at: comes(soonest) }) : uiText.text(!view.rhythms.length ? "work-brief.issues.no-times" : view.rhythms.some(ended) ? "work-brief.issues.no-next" : "work-brief.issues.all-off"))}</span></div>
    ${view.rhythms.map(one => under(one.rhythm_id, panel(one.rhythm_id, { repeat: one.timing, length: one.length, focus: one.focus }, `${act(uiText.text("work-brief.issues.delete"), "delete", { value: one.rhythm_id, variant: "ghost", disabled: busy })}${ended(one) ? `<span class="wi-note">${esc(uiText.text("work-brief.error.rhythm-over"))}</span>` : ""}`,
      renderSwitch({ checked: one.enabled, disabled: busy, attrs: { "data-wi-switch": one.rhythm_id, "data-wb-focus": `switch:${one.rhythm_id}`, "aria-label": uiText.text("work-brief.issues.switch", { name: kindName(one.kind) }) } }), one.for))).join("")}
    ${draft ? under("+", panel("+", draft, `${act(uiText.text("work-brief.issues.on"), "add-on", { variant: "primary", disabled: busy || !first })}${act(uiText.text("work-brief.issues.cancel"), "add-off")}${firstAt("work-brief.issues.first-at", first ?? undefined)}`)) : ""}`;
}

// ---- One issue -------------------------------------------------------------------------------------------------------------------

/** Where it is at, by the platform's record of its steps and never by its own word. */
function doing(run: RunLine): string {
  const now = [...run.looked ?? []].reverse().find(one => one.state === "reading") ?? run.looked?.at(-1);
  return run.waits ? uiText.text("work-brief.issues.paused") : !run.looked?.length ? uiText.text("work-brief.issues.starting") : now?.state === "reading" ? uiText.text("work-brief.issues.reading", { source: said.text(now.name) }) : uiText.text("work-brief.issues.composing");
}
const ring = (state: "running" | "done" | "failed") => renderStateRing({ state });
const runButtons = (run: RunLine) => !run.run_id ? "" : `${run.work_id ? act(uiText.text("work-brief.issues.follow"), "conversation", { value: run.work_id, variant: "ghost" }) : ""}${act(uiText.text("work-brief.issues.stop"), "stop", { value: run.run_id })}`;
function strip(state: IssuesState, writing: readonly RunLine[], entries: readonly Entry[]): string {
  const came = entries.find(one => one.id !== null && one.id === state.ready), failed = came?.is === "failed";
  const ready = came ? `<div class="wi-strip" role="status" data-wb-key="ready">${ring(failed ? "failed" : "done")}<strong>${esc(failed ? uiText.text("work-brief.issues.not-written-kind", { name: kindName(came.kind) }) : uiText.text("work-brief.issues.ready"))}</strong>${spacer}${act(uiText.text(failed ? "work-brief.issues.see-why" : "work-brief.issues.read-it"), "read", { value: came.id! })}</div>` : "";
  // Two may be written at once, of a daily and a weekly rhythm: each is named and has a stop of its own.
  const words = (run: RunLine) => writing.length > 1 ? uiText.text("work-brief.issues.writing-kind", { name: kindName(run.kind) }) : uiText.text(run.asked === "due" ? "work-brief.issues.writing-due" : "work-brief.issues.writing-now");
  return ready + writing.map(run => `<div class="wi-strip" data-wb-key="writing-${esc(run.rhythm_id)}">${run.waits ? renderStateRing({ state: "paused" }) : ring("running")}<span role="status"><strong>${esc(words(run))}</strong> <span class="wi-note">${esc(doing(run))}</span></span>${spacer}${runButtons(run)}</div>`).join("");
}
/** The first one: there is nothing else to read yet, so what it looks at takes the place. */
const firstWriting = (run: RunLine) => `<article class="wi-issue" data-wb-key="first">${heading(day(run.due_at, "weekday-month-day"), run.kind, "")}<div class="wi-doing">${run.waits ? renderStateRing({ state: "paused" }) : ring("running")}<span role="status">${esc(doing(run))}</span>${spacer}${runButtons(run)}</div>
  <ul class="wi-looked">${(run.looked ?? []).filter(one => one.state !== "refused").map(one => `<li data-state="${one.state}">${one.state === "read" ? icon("check") : ""}${esc(said.text(one.name))}</li>`).join("")}</ul></article>`;

const heading = (when: string, kind: IssueKind, back: string, tag = "") => `<header class="wi-head"><h2 tabindex="-1" data-wb-focus="heading">${esc(when)}</h2><span>${esc(kindName(kind))}</span>${tag ? `<span class="wi-tag">${esc(tag)}</span>` : ""}${back ? `${spacer}${link(uiText.text("work-brief.issues.latest"), "latest")}` : ""}</header>`;

/** Editable in place. The sources stand beside the words, so a change cannot take them along. */
function claimRow(claim: Claim, numbers: Map<string, number>, briefId: string, typed: string | undefined): string {
  const sources = claim.cites.map(cite => {
    const key = JSON.stringify(cite.subject), number = numbers.get(key) ?? numbers.size + 1;
    numbers.set(key, number);
    const title = cite.title || uiText.text(cite.gap === "gone" ? "work-brief.cite.gone" : "work-brief.cite.unreadable");
    const named = `title="${esc(title)}" aria-label="${esc(uiText.text("work-brief.issues.source", { number, title }))}"`;
    // A whole project is another place to go to, not something to open beside this page.
    if (cite.subject.kind === PROJECT_KIND && cite.title) return `<a class="wi-source" href="/projects/${encodeURIComponent(cite.subject.id)}/" target="_top" ${named}>${number}</a>`;
    return `<button type="button" class="wi-source" data-wb-act="source" data-wb-value="${esc(key)}" ${named}${cite.title ? "" : " disabled"}>${number}</button>`;
  }).join("");
  return `${claim.section ? `<h3>${esc(claim.section)}</h3>` : ""}<p class="wi-claim" data-wb-key="${esc(claim.claim_id)}">${claim.catch_up ? `<span class="wi-tag">${esc(uiText.text("work-brief.issues.catch-up"))}</span>` : ""}<span class="wi-words" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-multiline="false" aria-label="${esc(uiText.text("work-brief.issues.sentence"))}" data-wi-claim="${esc(claim.claim_id)}" data-wi-brief="${esc(briefId)}">${esc(typed ?? claim.text)}</span>${sources}${claim.no_basis ? `<span class="wi-unsourced">${esc(uiText.text("work-brief.issues.no-sources"))}</span>` : ""}${typed !== undefined ? `<span class="wi-edited">${esc(uiText.text("work-brief.issues.unsaved"))}</span>` : claim.edited ? `<span class="wi-edited">${esc(uiText.text("work-brief.issues.edited"))}</span>` : ""}</p>`;
}
function gapRows(gaps: readonly IssueGap[]): string {
  const sources = gaps.flatMap(gap => "source" in gap && !gap.left ? [said.text(gap.name)] : []), taken = gaps.flatMap(gap => "permission" in gap ? [readName(gap.permission)] : []);
  return `${sources.length ? `<p class="wi-gap"><strong>${esc(uiText.text("work-brief.issues.gap", { names: namesOf(sources) }))}</strong> ${esc(uiText.text("work-brief.issues.gap-next"))}</p>` : ""}${taken.length ? `<p class="wi-gap">${esc(uiText.text("work-brief.issues.withheld", { names: namesOf(taken) }))} ${link(uiText.text("work-brief.issues.choose-reads"), "choose-reads")}</p>` : ""}`;
}
const steps = (next: readonly NextOption[]) => next.length ? `<section class="wi-steps"><h2>${esc(uiText.text("work-brief.issues.pick-up"))}</h2>${next.map(option => `<button type="button" class="wi-step" data-wb-act="step" data-wb-value="${esc(option.option_id)}"><span>${esc(option.text)}</span><small>${esc(option.why)}</small>${icon("chevron-right")}</button>`).join("")}</section>` : "";
function coverage({ issue, written_at }: IssueLine, workId: string | null): string {
  const args = { from: day(issue.from, "month-day-time"), to: day(issue.to, "month-day-time"), at: day(written_at, "time") };
  const words = issue.first ? uiText.text("work-brief.issues.covers-first", { from: args.from, at: args.at }) : issue.missed ? uiText.text("work-brief.issues.covers-missed", { ...args, count: issue.missed }) : uiText.text("work-brief.issues.covers", args);
  return `<p class="wi-coverage">${esc(words)}${workId ? ` ${link(uiText.text("work-brief.issues.how"), "conversation", workId)}` : ""}</p>`;
}
const dayOf = (line: Pick<IssueLine, "written_at">) => day(line.written_at, "weekday-month-day");
function issue(line: IssueLine, version: BriefVersion, back: string, sameDay: boolean, workId: string | null, typed: ReadonlyMap<string, string>, hasRhythm: boolean): string {
  const { issue: facts } = line, when = sameDay ? `${dayOf(line)} ${day(line.written_at, "time")}` : dayOf(line), numbers = new Map<string, number>();
  const body = facts.quiet && !version.claims.length ? `<p class="wi-big">${esc(uiText.text("work-brief.issues.nothing-since", { from: day(facts.from, "month-day-time") }))}</p>`
    : facts.raw ? `<div class="wi-raw">${esc(version.claims[0]?.text ?? "")}</div><p class="wi-coverage">${esc(uiText.text("work-brief.issues.raw-note"))}${hasRhythm ? ` ${link(uiText.text("work-brief.issues.again"), "write", facts.rhythm_id)}` : ""}</p>`
    : version.claims.map(claim => claimRow(claim, numbers, line.brief_id, typed.get(claim.claim_id))).join("");
  return `<article class="wi-issue" data-wb-key="${esc(line.brief_id)}"${facts.length === "page" ? " data-page" : ""}>${heading(when, facts.kind, back, facts.raw ? uiText.text("work-brief.issues.no-sources") : "")}${body}${gapRows(facts.gaps)}${steps(version.next)}${coverage(line, workId)}</article>`;
}
function notWritten(run: RunLine, back: string, busy: boolean, hasRhythm: boolean): string {
  const actions = run.problem?.model
    ? (hasRhythm ? act(uiText.text("work-brief.issues.choose-model"), "model", { value: run.rhythm_id, variant: "primary", disabled: busy }) : "")
    : `${hasRhythm ? act(uiText.text("work-brief.issues.again"), "write", { value: run.rhythm_id, variant: "primary", disabled: busy }) : ""}${run.work_id ? act(uiText.text("work-brief.issues.conversation"), "conversation", { value: run.work_id, variant: "ghost" }) : ""}`;
  return `<article class="wi-issue" data-wb-key="${esc(run.run_id)}">${heading(day(run.due_at, "weekday-month-day"), run.kind, back)}<p class="wi-big">${esc(uiText.text("work-brief.issues.not-written"))}</p><p class="wi-why">${esc(run.problem ? said.text(run.problem.text) : "")}</p>${actions ? `\n  <div class="wi-row">${actions}</div>` : ""}</article>`;
}

// ---- Everything that came -------------------------------------------------------------------------------------------------------

export type Entry = { at: string; kind: IssueKind } & ({ is: "issue"; id: string; line: IssueLine } | { is: "failed"; id: string; run: RunLine } | { is: "missed"; id: null });
/** The newest first: the issues, those not written and the times missed, as far back as the issues that are loaded go. */
export function entriesOf(view: IssuesView, more: readonly IssueLine[], cursor: string | null): Entry[] {
  const lines = [...view.issues.items, ...more], oldest = cursor ? lines.at(-1)?.written_at ?? "" : "";
  return [...lines.map((line): Entry => ({ is: "issue", id: line.brief_id, at: line.written_at, kind: line.issue.kind, line })),
    ...view.runs.filter(run => run.state === "failed").map((run): Entry => ({ is: "failed", id: run.run_id, at: run.due_at, kind: run.kind, run })),
    ...view.missed.map((one): Entry => ({ is: "missed", id: null, at: one.due_at, kind: one.kind }))].filter(one => one.at >= oldest).sort((a, b) => b.at.localeCompare(a.at));
}
export const newestOf = (entries: readonly Entry[]) => entries.find(one => one.id !== null);

const localDay = (iso: string | number) => new Date(iso).toDateString();
function shortDay(iso: string): string {
  const now = Date.now(), DAY = 86_400_000;
  if (localDay(iso) === localDay(now)) return uiText.text("work-brief.issues.today");
  if (localDay(iso) === localDay(now - DAY)) return uiText.text("work-brief.issues.yesterday");
  return day(iso, now - Date.parse(iso) < 6 * DAY ? "weekday" : "month-day");
}
function earlier(entries: readonly Entry[], shown: string | undefined, { cursor }: IssuesState): string {
  const rows = entries.filter(one => one !== newestOf(entries)), kinds = new Set(entries.map(one => one.kind)).size > 1, days = entries.map(one => localDay(one.at));
  if (!rows.length) return "";
  const row = (one: Entry) => {
    const twice = days.filter(at => at === localDay(one.at)).length > 1 && one.is === "issue";
    const text = one.is === "missed" ? uiText.text("work-brief.issues.missed") : one.is === "failed" ? uiText.text("work-brief.issues.failed") : one.line.issue.quiet ? uiText.text("work-brief.issues.quiet") : one.line.opening ?? "";
    const inside = `<span class="wi-day">${esc(shortDay(one.at))}${twice ? ` ${esc(day(one.at, "time"))}` : ""}</span>${kinds ? `<span class="wi-kind">${esc(kindName(one.kind))}</span>` : ""}<span class="wi-opening">${one.is === "missed" ? icon("clock") : ""}${esc(text)}</span>`;
    const quiet = one.is !== "issue" || one.line.issue.quiet ? " data-quiet" : "";
    return one.id === null ? `<li><div class="wi-item"${quiet}>${inside}</div></li>` : `<li><button type="button" class="wi-item"${quiet} data-wb-act="show" data-wb-value="${esc(one.id)}" data-wb-focus="${esc(`show:${one.id}`)}"${one.id === shown ? ' aria-current="true"' : ""}>${inside}</button></li>`;
  };
  return `<section class="wi-earlier"><h2>${esc(uiText.text("work-brief.issues.earlier"))}</h2><ul>${rows.map(row).join("")}</ul>${cursor ? act(uiText.text("work-brief.issues.more"), "more", { variant: "ghost" }) : ""}</section>`;
}
const mainBrief = () => `<button type="button" class="wi-main" data-wb-act="main" data-wb-focus="main:">${icon("note")}<span>${esc(uiText.text("work-brief.issues.main"))}</span><small>${esc(uiText.text("work-brief.issues.main-about"))}</small></button>`;

/** Pressed for and not heard of yet: it stands on the page as the one being written, which it is about to be. */
function askedFor(view: IssuesView, { asked }: IssuesState): RunLine | undefined {
  const rhythm = asked ? view.rhythms.find(one => one.rhythm_id === asked) : undefined, now = new Date().toISOString();
  return rhythm && { run_id: "", rhythm_id: asked, kind: rhythm.kind, title: "", due_at: now, asked: "now", state: "writing", work_id: null, problem: null };
}

export function renderIssues(state: IssuesState, loading: string): string {
  const { view, busy } = state, frame = (body: string, head = "") => `<div class="wi" data-wb-key="issues"><header class="wi-title"><h1>${esc(uiText.text("work-brief.directory.name"))}</h1>${spacer}${head}<span class="wb-help" data-help-slot></span></header>${body}</div>`;
  if (state.error !== null) return frame(renderAlert({ tone: "danger", role: "alert", title: uiText.text("work-brief.page.failed"), attrs: { "data-wb-failure": "" } }));
  if (!view) return frame(loading);
  const entries = entriesOf(view, state.more, state.cursor), newest = newestOf(entries), mine = view.runs.filter(run => run.state === "writing"), asked = mine.some(run => run.rhythm_id === state.asked) ? undefined : askedFor(view, state), writing = asked ? [...mine, asked] : mine, front = entries.find(one => one.id !== null && one.id === state.shown) ?? newest;
  if (!view.rhythms.length && !entries.length && !writing.length) return frame(`${firstTimeHere(view, state.draft!, state)}${mainBrief()}`);
  const on = view.rhythms.filter(one => one.enabled), next = on.flatMap(one => one.next_at ?? []).sort()[0], any = on.length ? on : view.rhythms.slice(0, 1), menu = state.menu === "write";
  // One of a rhythm at a time. Two of a kind are told apart by when they come.
  const taken = (one: RhythmView) => writing.some(run => run.rhythm_id === one.rhythm_id), full = busy || any.every(taken);
  const writeName = (one: RhythmView) => any.filter(other => other.kind === one.kind).length > 1 ? uiText.text("work-brief.issues.write-kind-at", { name: kindName(one.kind), when: whenText(one.timing) }) : uiText.text("work-brief.issues.write-kind", { name: kindName(one.kind) });
  const head = !front || !any.length ? "" : any.length > 1 ? `<span class="wi-at">${act(uiText.text("work-brief.issues.write-now"), "menu", { value: "write", icon: "edit", disabled: full, attrs: { "aria-haspopup": "menu", "aria-expanded": String(menu) } })}${menu ? `<div class="wi-menu wi-menu--end">${renderMenu({ items: any.map(one => renderMenuItem({ label: writeName(one), disabled: taken(one), attrs: { "data-wb-act": "write", "data-wb-value": one.rhythm_id } })).join("") })}</div>` : ""}</span>`
    : act(uiText.text("work-brief.issues.write-now"), "write", { value: any[0]!.rhythm_id, icon: "edit", disabled: full });
  const back = front && front !== newest ? newest!.id! : "", shown = state.brief?.brief?.brief_id === front?.id ? state.brief?.version : undefined;
  const hasRhythm = (id: string) => view.rhythms.some(one => one.rhythm_id === id);
  const lead = !front ? writing.length ? firstWriting(writing[0]!) : `<article class="wi-issue" data-wb-key="wait"><p class="wi-big">${esc(next ? uiText.text("work-brief.issues.first-comes", { at: comes(next) }) : uiText.text(on.length ? "work-brief.issues.no-next" : view.rhythms.length ? "work-brief.issues.all-off" : "work-brief.issues.no-times"))}</p>${any.length ? `<div class="wi-row">${act(uiText.text("work-brief.issues.write-first"), "write", { value: any[0]!.rhythm_id, disabled: busy })}</div>` : ""}</article>`
    : front.is === "failed" ? notWritten(front.run, back, busy, hasRhythm(front.run.rhythm_id)) : front.is === "issue" ? shown ? issue(front.line, shown, back, entries.filter(one => localDay(one.at) === localDay(front.at)).length > 1, state.brief!.work_id ?? null, state.typed, hasRhythm(front.line.issue.rhythm_id)) : loading : "";
  // One was written to see what it is like, and nothing is on: asked once, below it.
  const [only] = view.rhythms, ask = only && !on.length && view.rhythms.length === 1 && view.issues.items.length === 1 && !writing.length ? `<div class="wi-ask"><span>${esc(uiText.text("work-brief.issues.keep-going", { when: whenText(only.timing) }))}</span>${act(uiText.text("work-brief.issues.on"), "switch-on", { value: only.rhythm_id, variant: "primary", disabled: busy })}</div>` : "";
  return frame(`${rhythms(view, state)}${strip(state, front ? writing : writing.slice(1), entries)}${lead}${ask}${earlier(entries, state.turning || (front?.id ?? undefined), state)}${mainBrief()}`, head);
}
