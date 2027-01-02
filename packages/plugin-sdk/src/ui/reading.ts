import { cx, escapeHtml, renderAttrs, type AttrValue } from "./html.js";
import { icon, renderButton, renderStateRing, type MwButtonOptions, type PluginIconName, type StateRingState } from "./state-ring.js";

// The parts one turn of a conversation is read with (docs/design/conversation-reading/README.md, decision 120): how it went in one line,
// what it made, what is still not known, and the conversation's materials. The Assistant, Coding and the component board draw them from
// here; the rules are the design system's (`CONVERSATION_READING_STYLES`). Every word is the caller's, already in the reader's language.

type Attrs = Readonly<Record<string, AttrValue>>;

export interface MwProcessStep {
  readonly icon: PluginIconName;
  readonly text: string;
  /** What it came to, only when that needs saying: declined, not confirmed, did not run. */
  readonly note?: string;
  /** `running` now, `failed` for good, `verify` not known yet. A refusal is the person's own decision and has no mark. */
  readonly state?: Extract<StateRingState, "running" | "failed" | "verify">;
  /** Trusted markup under the step: a command's output, the facts of a call, a check. */
  readonly detail?: string;
  readonly attrs?: Attrs;
}

export interface MwProcessLineOptions {
  /** `live`: going on, the words change in place. `waiting`: held for the person. `paused`: the person paused it. `ended`: over, whatever it came to. */
  readonly state: "live" | "waiting" | "paused" | "ended";
  readonly text: string;
  /** While it goes on, a few quiet words on what it is doing: how much of it, or on whose account. */
  readonly beside?: string;
  /** While it goes on, what already did not come out: beside the words, and never cut with them. */
  readonly amiss?: string;
  /** What the person refused, said beside the line so it is read without opening it. */
  readonly declined?: string;
  /** How long it took; only an ended turn says it. */
  readonly time?: string;
  /** When a turn that goes on began: the page writes how long that is and moves it on. */
  readonly since?: string;
  readonly steps: readonly MwProcessStep[];
  readonly open?: boolean;
  /** Its words are someone's own and may run long: it keeps to one line, and they are read whole behind it. */
  readonly brief?: boolean;
  /** The last lines a running command printed, shown while the line is closed. */
  readonly tail?: readonly string[];
  readonly attrs?: Attrs;
}

const PROCESS_MARK = { live: "running", waiting: "approval", paused: "paused" } as const;

/** One step of the turn, inside its line. */
function renderProcessStep(step: MwProcessStep): string {
  return `<li class="mw-process__step"${step.state ? ` data-state="${step.state}"` : ""}${renderAttrs(step.attrs ?? {})}><i>${step.state ? renderStateRing({ state: step.state, size: 14 }) : icon(step.icon)}</i>`
    + `<span>${escapeHtml(step.text)}${step.note ? `<small>${escapeHtml(step.note)}</small>` : ""}</span>${step.detail ? `<div class="mw-process__detail">${step.detail}</div>` : ""}</li>`;
}

/** The lines a running command printed last. */
export function renderProcessTail(lines: readonly string[]): string {
  return lines.length ? `<pre class="mw-process__tail" translate="no">${lines.map(escapeHtml).join("\n")}</pre>` : "";
}

/** How a turn went: one line that stays where it is, from the first step to the end, with its steps behind it. */
export function renderProcessLine(options: MwProcessLineOptions): string {
  const mark = options.state === "ended" ? icon("chevron-right") : renderStateRing({ state: PROCESS_MARK[options.state], size: 16 });
  const line = `<i>${mark}</i><span class="mw-process__words"><span class="mw-process__text">${escapeHtml(options.text)}</span>`
    + (options.beside ? `<span class="mw-process__beside">${escapeHtml(options.beside)}</span>` : "")
    + (options.amiss ? `<span class="mw-process__amiss">${escapeHtml(options.amiss)}</span>` : "")
    + (options.declined ? `<span class="mw-process__declined">${escapeHtml(options.declined)}</span>` : "")
    + (options.time && options.state === "ended" ? `<time>${escapeHtml(options.time)}</time>` : options.since && options.state === "live" ? `<time data-reading-since="${escapeHtml(options.since)}"></time>` : "") + "</span>";
  const attrs = ` data-state="${options.state}"${options.brief ? " data-brief" : ""}${renderAttrs(options.attrs ?? {})}`, tail = options.tail?.length ? renderProcessTail(options.tail) : "";
  // Nothing behind the line yet: words only, not a control that opens on nothing.
  if (!options.steps.length) return `<div class="mw-process"${attrs}><div class="mw-process__line">${line}</div>${tail}</div>`;
  return `<div class="mw-process"${attrs}><details${options.open ? " open" : ""}><summary class="mw-process__line">${line}</summary>`
    + `<ol class="mw-process__steps">${options.steps.map(renderProcessStep).join("")}</ol></details>${tail}</div>`;
}

export interface MwMadeRow {
  /** What happened to it, before its name: 已新建, 已更新, 已提交. A check has a mark instead. */
  readonly verb?: string;
  readonly mark?: StateRingState;
  readonly icon?: PluginIconName;
  readonly name: string;
  /** Pressing the name goes to the thing itself; without it the name is words. */
  readonly open?: Attrs;
  readonly meta?: string;
  readonly counts?: { readonly added: number; readonly removed: number };
  /** Its words need reading: a check that did not run, a result that is gone. */
  readonly attention?: boolean;
  readonly actions?: readonly MwButtonOptions[];
  /** The row's other actions, in a menu the page opens. */
  readonly more?: { readonly label: string; readonly attrs?: Attrs };
  /** What opens under the row in place (its changes), and the button that opens it. */
  readonly changes?: { readonly label: string; readonly closeLabel: string; readonly id: string; readonly open?: boolean;
    /** Trusted markup: the platform's comparison, or whatever the caller has escaped itself. */
    readonly html?: string; readonly attrs?: Attrs };
  readonly attrs?: Attrs;
}

/** Lines added and removed, as numbers with a sign: the colour only repeats what the sign says. */
function renderChangeCounts({ added, removed }: { readonly added: number; readonly removed: number }): string {
  return added || removed ? `<span class="mw-made__count" translate="no">${added ? `<b data-added>+${added}</b>` : ""}${removed ? `<b data-removed>−${removed}</b>` : ""}</span>` : "";
}

function madeRow(row: MwMadeRow): string {
  const name = `${row.icon ? icon(row.icon) : ""}<span>${escapeHtml(row.name)}</span>`, changes = row.changes, counts = row.counts ? renderChangeCounts(row.counts) : "";
  const acts = [...changes ? [renderButton({ variant: "ghost", label: changes.open ? changes.closeLabel : changes.label,
    attrs: { "data-made-changes": changes.id, "data-open-label": changes.label, "data-close-label": changes.closeLabel, "aria-expanded": String(Boolean(changes.open)), "aria-controls": changes.id, ...changes.attrs } })] : [],
    ...(row.actions ?? []).map(action => renderButton(action)),
    ...row.more ? [renderButton({ variant: "ghost", icon: "more", iconOnly: true, size: "icon", label: row.more.label, attrs: { title: row.more.label, "aria-haspopup": "menu", "aria-expanded": "false", ...row.more.attrs } })] : []].join("");
  return `<li class="mw-made__item"${row.attention ? " data-attention" : ""}${renderAttrs(row.attrs ?? {})}><div class="${cx("mw-made__row", counts && "mw-made__row--counted")}">`
    + (row.mark ? renderStateRing({ state: row.mark, size: 16 }) : row.verb ? `<span class="mw-made__verb">${escapeHtml(row.verb)}</span>` : "")
    + (row.open ? `<button type="button" class="mw-made__name" title="${escapeHtml(row.name)}"${renderAttrs(row.open)}>${name}</button>` : `<span class="mw-made__name" title="${escapeHtml(row.name)}">${name}</span>`)
    + `${counts}<small>${escapeHtml(row.meta ?? "")}</small>${acts ? `<span class="mw-made__acts">${acts}</span>` : ""}</div>`
    + (changes ? `<div class="mw-made__changes" id="${escapeHtml(changes.id)}"${changes.open ? "" : " hidden"}>${changes.html ?? ""}</div>` : "") + "</li>";
}

/** What a turn made or checked, one thing a row, right under its answer. Nothing made draws nothing. */
export function renderMadeList(options: { readonly rows: readonly MwMadeRow[]; readonly label: string; readonly className?: string; readonly attrs?: Attrs }): string {
  return options.rows.length ? `<ul class="${cx("mw-made", options.className)}" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs ?? {})}>${options.rows.map(madeRow).join("")}</ul>` : "";
}

/** What opens in place under the words that are pressed: `html` is trusted markup, and without any the page reads it (`bindReadingChanges`). `along`: it opens together with what it stands in. */
export interface MwEndBehind { readonly id: string; readonly html?: string; readonly along?: true }

/** One thing of how a turn came out, in a few words of its one line. `behind` opens under the line, one at a time; `open` goes to the thing itself. */
export interface MwEndFact {
  readonly name: string;
  readonly value?: string;
  readonly counts?: { readonly added: number; readonly removed: number };
  readonly behind?: MwEndBehind;
  readonly open?: Attrs;
  readonly attrs?: Attrs;
}

/** What is left of a turn: what it is, and under it where that was seen. */
export interface MwEndItem {
  readonly name: string;
  readonly meta?: string;
  /** It went wrong: the one mark with a colour. */
  readonly failed?: boolean;
  /** Somebody read it that way, and nothing that ran shows it: a ring. */
  readonly read?: boolean;
  readonly behind?: MwEndBehind;
  readonly actions?: readonly MwButtonOptions[];
  readonly attrs?: Attrs;
}

/** One file or command in a list: its name, whose it is, and at the end of the row what it came to. */
export interface MwEndRow {
  readonly name: string;
  readonly note?: string;
  readonly value?: string;
  readonly counts?: { readonly added: number; readonly removed: number };
  readonly failed?: boolean;
  /** The name is code: a command line. */
  readonly code?: boolean;
  readonly behind?: MwEndBehind;
  readonly open?: Attrs;
  readonly attrs?: Attrs;
}

const BRIEF = 72;
/** A command as a sentence or a few words name it: on one line and no longer than can be taken in. Its steps, its record and what the model is told have it whole. */
export function briefCommand(command: string): string {
  const line = command.replace(/\s+/gu, " ").trim(), letters = [...line];
  return letters.length > BRIEF ? `${letters.slice(0, BRIEF).join("").trimEnd()}…` : line;
}

const plainCounts = ({ added, removed }: { readonly added: number; readonly removed: number }) => [...(added ? [`+${added}`] : []), ...(removed ? [`−${removed}`] : [])].join(" ");
const toBehind = ({ id, along }: MwEndBehind): Attrs => ({ "data-made-changes": id, "aria-expanded": "false", "aria-controls": id, ...(along ? { "data-opens-along": "" } : {}) });
const behindHtml = (behind: MwEndBehind | undefined) => behind ? `<div class="mw-did__behind" id="${escapeHtml(behind.id)}" hidden>${behind.html ?? ""}</div>` : "";
/** Words that open something are a button; words with nothing behind them are words. */
const pressed = (className: string, html: string, { behind, open }: { readonly behind?: MwEndBehind | undefined; readonly open?: Attrs | undefined }, more: Attrs = {}) => behind || open
  ? `<button type="button" class="${className}"${renderAttrs({ ...(behind ? toBehind(behind) : {}), ...open, ...more })}>${html}</button>` : `<span class="${className}"${renderAttrs(more)}>${html}</span>`;

/** Files or commands, one a row with what each came to in a column of its own; what is behind a row opens under it. The rules are `DONE_LIST_STYLES`. */
export function renderEndList(rows: readonly MwEndRow[]): string {
  return `<ul class="mw-did">${rows.map(row => {
    const value = [row.counts ? plainCounts(row.counts) : "", row.value ?? ""].filter(Boolean).join(" ");
    return `<li${renderAttrs(row.attrs ?? {})}>${pressed("mw-did__row", `<span class="mw-did__what"${row.code ? " data-code" : ""}><b translate="no">${escapeHtml(row.name)}</b>${row.note ? `<small>${escapeHtml(row.note)}</small>` : ""}</span>`
      + `<span class="mw-did__value"${row.failed ? " data-failed" : ""}>${escapeHtml(value)}</span>`, row)}${behindHtml(row.behind)}</li>`;
  }).join("")}</ul>`;
}

/**
 * How a turn came out, under its answer (115-7): what is left comes first, each in two lines, with one way to have it put right; everything else is
 * one quiet line of words, and the word the person wants to look into opens what is behind it. `note`: what is to be known of all of it, beside that one way.
 * Nothing to say draws nothing.
 */
export function renderTurnEnd(options: { readonly label: string; readonly facts: readonly MwEndFact[]; readonly left?: readonly MwEndItem[]; readonly act?: MwButtonOptions; readonly note?: string }): string {
  const { facts, left = [], act, note } = options;
  if (!facts.length && !left.length && !note) return "";
  const items = left.map(item => `<li class="mw-turn-end__item"${item.failed ? " data-failed" : item.read ? " data-read" : ""}${renderAttrs(item.attrs ?? {})}>${pressed("mw-turn-end__name", `<b>${escapeHtml(item.name)}</b>${item.meta ? `<small>${escapeHtml(item.meta)}</small>` : ""}`, item)}`
    + `${behindHtml(item.behind)}${item.actions?.length ? `<div class="mw-turn-end__acts">${item.actions.map(action => renderButton({ variant: "secondary", size: "sm", ...action })).join("")}</div>` : ""}</li>`).join("");
  const line = facts.map(fact => pressed("mw-turn-end__fact", `<span>${escapeHtml(fact.name)}</span>${fact.counts ? `<span translate="no">${plainCounts(fact.counts)}</span>` : ""}${fact.value ? `<span>${escapeHtml(fact.value)}</span>` : ""}`, fact, { ...fact.attrs, ...(fact.behind ? { "data-one-at-a-time": "" } : {}) })).join("");
  return `<section class="mw-turn-end" aria-label="${escapeHtml(options.label)}">${items ? `<ul class="mw-turn-end__left">${items}</ul>` : ""}${act || note ? `<div class="mw-turn-end__act"${left.length ? "" : " data-alone"}>${act ? renderButton({ variant: "secondary", size: "sm", ...act }) : ""}${note ? `<span>${escapeHtml(note)}</span>` : ""}</div>` : ""}`
    + `${line ? `<div class="mw-turn-end__line">${line}</div>${facts.map(fact => behindHtml(fact.behind)).join("")}` : ""}</section>`;
}

/** `open`: not known, the person may check. `checking`: being asked. `settled`: the answer came, and it has to say which. */
export type MwUnsettledOptions = ({ readonly state: "open" | "checking" } | { readonly state: "settled"; readonly happened: boolean }) & {
  readonly text: string;
  /** Only what is right to do now: check while it is open, try again only once it is known not to have happened. */
  readonly action?: MwButtonOptions;
  readonly attrs?: Attrs;
};

/** Something that may or may not have happened. It stays outside the folded line until it is known. Only its words are announced, not its button. */
export function renderUnsettled(options: MwUnsettledOptions): string {
  const mark = options.state === "settled" ? options.happened ? "done" : "stopped" : options.state === "checking" ? "running" : "verify";
  return `<div class="mw-unsettled" data-state="${options.state}"${renderAttrs(options.attrs ?? {})}>${renderStateRing({ state: mark, size: 16 })}<span role="status">${escapeHtml(options.text)}</span>`
    + `${options.action ? renderButton({ variant: "secondary", ...options.action }) : ""}</div>`;
}

export interface MwMaterialRow {
  readonly icon: PluginIconName;
  readonly name: string;
  /** Which one: its version, how much of it, what became of it. Two of the same name differ here. */
  readonly meta?: string;
  readonly open?: Attrs;
  /** Back to the message it came with or the answer that made it; absent when that is not known. */
  readonly turn?: { readonly label: string; readonly title: string; readonly attrs?: Attrs };
  readonly attrs?: Attrs;
}
export interface MwMaterialGroup { readonly title: string; readonly rows: readonly MwMaterialRow[] }

/** The conversation's materials, by how each is related to it. An empty group is not drawn, and neither is an empty list. `foot` is trusted markup. */
export function renderMaterialList(options: { readonly groups: readonly MwMaterialGroup[]; readonly label: string; readonly foot?: string; readonly attrs?: Attrs }): string {
  const groups = options.groups.filter(group => group.rows.length);
  if (!groups.length) return "";
  return `<div class="mw-materials" role="group" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs ?? {})}>${groups.map(group => `<section class="mw-materials__group"><h4>${escapeHtml(group.title)}</h4><ul>${group.rows.map(row => {
    const words = `${icon(row.icon)}<span><b>${escapeHtml(row.name)}</b>${row.meta ? `<small>${escapeHtml(row.meta)}</small>` : ""}</span>`;
    return `<li${renderAttrs(row.attrs ?? {})}>${row.open ? `<button type="button" class="mw-materials__main"${renderAttrs(row.open)}>${words}</button>` : `<span class="mw-materials__main">${words}</span>`}`
      + `${row.turn ? `<button type="button" class="mw-materials__turn" title="${escapeHtml(row.turn.title)}"${renderAttrs(row.turn.attrs ?? {})}>${escapeHtml(row.turn.label)}</button>` : ""}</li>`;
  }).join("")}</ul></section>`).join("")}${options.foot ? `<div class="mw-materials__foot">${options.foot}</div>` : ""}</div>`;
}
