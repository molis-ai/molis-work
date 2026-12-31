import { escapeHtml, icon, numberArg, renderButton, renderSkeleton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The markup of the matters page (specs/work-mainline §4.1; docs/design/whole-product, 122-1): the line that is done from top to bottom, the
 * list for putting matters in order, and the same line beside the page it leads to. Drawn from plain values, so the page and the component
 * board show the same thing. Nothing here reads a store or decides what comes first: `workPathOf` does.
 */

const e = escapeHtml;
/** One stop of the line: its dot, what stands beside it, and the key its movement is followed by. */
export const stop = (kind: string, key: string, dot: string, body: string, row: Linkable = {}) => `<div class="mt-stop" data-stop="${kind}" data-mt-key="${e(key)}"${pairOf(row)}><i aria-hidden="true">${dot}</i><div>${body}</div></div>`;
const button = (label: string, attrs: Record<string, string>, variant: "primary" | "secondary" | "ghost" = "secondary", glyph?: PluginIconName) =>
  renderButton({ variant, size: "sm", label, attrs, ...(glyph ? { icon: glyph } : {}) });

/**
 * How two matters bear on each other, in one line of words at the end of the later one's row: pressed, both come to the front (`renderMatterScene`).
 * `words`: what is said, with the name in it apart. `order`: that is which of the two goes first. `suggested`: an assistant says so, from what it read.
 * `undo`: it was just put away.
 */
export interface MatterLinkView { readonly id: string; readonly words: readonly [before: string, name: string, after: string]; readonly order?: true; readonly suggested?: true; readonly undo?: true; readonly settled?: true }
/** `matter_id`: the matter a row is of, on the first row of each. `pair`: it is one of the two that are drawn together. `link`: the words, each row's own: the later one says them, and where there is no room at its end the first one does, under it. */
export interface Linkable { readonly pair?: "first" | "later"; readonly matter_id?: string; readonly link?: MatterLinkView }
const pairOf = ({ pair, matter_id }: Linkable) => (pair ? ` data-mt-pair="${pair}"` : "") + (matter_id === undefined ? "" : ` data-mt-matter="${e(matter_id)}"`);
/** Two threads that come together, where the rows themselves are not drawn together. */
const THREADS = `<svg viewBox="0 0 40 20" aria-hidden="true">${[0, 1, 2, 3].map(at => `<path d="M1 ${3 + at * .6}C14 ${2 + at * 3} 20 ${14 - at * 2} 39 ${9.4 + at * .5}M1 ${17 - at * .6}C14 ${18 - at * 3} 20 ${6 + at * 2} 39 ${10.6 - at * .5}"/>`).join("")}</svg>`;
export function renderMatterLink({ pair, link }: Linkable): string {
  if (!pair || !link) return "";
  const [before, name, after] = link.words, words = `${pair === "first" ? THREADS : ""}${link.suggested ? icon("sparkles") : ""}<span title="${e(link.words.join(""))}"${name ? " data-named" : ""}>${e(before)}${name ? `<b>${e(name)}</b>` : ""}${e(after)}</span>`, at = `class="mt-link" data-at="${pair}"`;
  return link.settled ? `<span ${at} role="status">${words}</span>` : link.undo ? `<span ${at} role="status">${words}<button type="button" data-mt-link-undo="${e(link.id)}">${e(t.text("workbench.mainline.undo"))}</button></span>` : `<button type="button" ${at} data-mt-link="${e(link.id)}" aria-expanded="false"${link.suggested ? ` aria-label="${e(t.text("workbench.matters.link-suggested", { words: link.words.join("") }))}"` : ""}>${words}</button>`;
}

/**
 * Two matters side by side over the page they are on, and across from them what it is about and what can be done. `mark`: what is said under a name.
 * `says`: what the one that is `on` says; without an id, it is said whichever is. `reads`: what is written in each, word for word, with the few words
 * in it to hold against the other's; or a thing of each, `mark`, and the `times` it was used. `title`: what it came to, once it is answered.
 */
export interface MatterSceneView {
  readonly label: string;
  readonly names: readonly { readonly id: string; readonly name: string; readonly mark: string; readonly on: boolean }[];
  readonly caption: string;
  readonly thing?: string;
  readonly title?: string;
  readonly reads?: readonly { readonly id: string; readonly quote: string; readonly mark: string; readonly times?: readonly string[]; /** That time it was not: the times it was stand out from it. */ readonly not?: ReadonlySet<number>; /** This time, on a line of its own. */ readonly now?: string }[];
  readonly says: readonly { readonly id: string; readonly lines: readonly string[] }[];
  readonly actions: string;
}
export const renderSceneChoice = (what: string, label: string): string => `<button class="mt-scene-choice" type="button" data-mt-scene="${what}">${e(label)}</button>`;
export const renderSceneSays = (says: MatterSceneView["says"]): string => says.map(({ id, lines }) => `<div data-of="${e(id)}">${lines.map(line => `<p>${e(line)}</p>`).join("")}</div>`).join("");
/** What an assistant read in one of the two: the words to compare, large, and the sentence they are in. */
const renderSceneReads = (reads: NonNullable<MatterSceneView["reads"]>): string => reads.map(({ id, quote, mark, times, not, now }) => {
  if (times) return `<div data-of="${e(id)}"><strong>${e(mark)}</strong><p class="mt-scene-times">${times.map((at, index) => `<span${not?.size && !not.has(index) ? " data-went" : ""}>${e(at)}</span>`).join("")}${now === undefined ? "" : `<b>${e(now)}</b>`}</p></div>`;
  const at = quote.indexOf(mark);
  return `<div data-of="${e(id)}"><strong>${e(mark)}</strong><p>${at < 0 ? e(quote) : `${e(quote.slice(0, at))}<b>${e(mark)}</b>${e(quote.slice(at + mark.length))}`}</p></div>`;
}).join("");
export const renderMatterScene = ({ names, caption, thing, title, reads, says, actions }: MatterSceneView): string => names.map(one => `<button class="mt-scene-name" type="button" data-mt-scene-of="${e(one.id)}" tabindex="${one.on ? 0 : -1}" aria-pressed="${one.on}" aria-label="${e([one.name, one.mark].filter(Boolean).join(" · "))}"><span class="mt-scene-word">${e(one.name)}</span><small>${e(one.mark)}</small></button>`).join("")
  + `<div class="mt-scene-side"><p>${e(caption)}</p>${thing === undefined ? "" : `<button class="mt-scene-thing" type="button" data-mt-scene="thing" aria-label="${e(t.text("workbench.matters.link-open", { thing }))}"><span>${e(thing)}</span>${icon("external")}</button>`}${title === undefined ? "" : `<strong class="mt-scene-title" role="status">${e(title)}</strong>`}${reads ? `<div class="mt-scene-reads">${renderSceneReads(reads)}</div>` : ""}<div class="mt-scene-says" aria-live="polite">${renderSceneSays(says)}</div><div class="mt-scene-acts">${actions}</div></div>`
  + renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("common.control.close"), attrs: { "data-mt-scene": "close" } });

export interface PathSourceView { readonly icon: PluginIconName; readonly plugin: string; readonly title: string }
/** What stands before the person: why it is this one, the thing itself, how to answer it, and what goes on once it is answered. */
export interface PathNowView extends Linkable {
  readonly key: string;
  /** The project it is in, where that is another one than the page's. */
  readonly project?: string;
  readonly lead: string;
  readonly why: string;
  readonly when?: string;
  readonly menuTime?: string;
  readonly title: string;
  /** `just`: answered a moment ago, before the next one comes up. */
  readonly state: "now" | "just";
  /** Markup the caller owns: the decision as the line draws it everywhere, or the ways to begin a matter. */
  readonly body?: string;
  readonly source?: PathSourceView;
  readonly actions: string;
  readonly after?: { readonly lead: string; readonly rows: readonly string[] };
  /** The way on once the page it stands on is in front. */
  readonly there?: string;
  readonly canPutOff: boolean;
  /** The subject to manage may be a whole matter, even when the title names just one step. */
  readonly matter?: { readonly id: string; readonly title: string; readonly detail: string };
}
/** `of`: the matter it is in, for one that is drawn together with another and shows something else of itself; or the project, for one of another project. */
export interface PathRowView extends Linkable { readonly menuTime?: string; readonly itemId?: string; readonly key: string; readonly title: string; readonly when?: string; readonly of?: string; readonly note?: string; readonly running?: boolean; readonly open?: boolean; readonly inside?: string; /** Something the person left open that is in no matter: it is gone on with where it is, and finished from here. */ readonly left?: true }
export interface PathView {
  /** What happened, the latest last, so it stands right above what is before the person; `earlierMore`: there is more before it. */
  readonly earlier: readonly { readonly itemId?: string; readonly key: string; readonly when: string; readonly title: string; /** It can be left open again. */ readonly back?: true }[];
  readonly earlierMore: boolean;
  readonly settled: readonly { readonly itemId?: string; readonly key: string; readonly title: string; readonly undo: boolean }[];
  readonly now?: PathNowView;
  readonly next: readonly PathRowView[];
  /** Said when nothing is left for the person: what comes to them next. */
  readonly clear: string;
  readonly ahead: readonly PathRowView[];
  /** Open matters nothing on the line belongs to: with something in them already, along with what was left open in none, and with nothing yet. */
  readonly resting: readonly PathRowView[];
  /** How many more were left open than are shown. */
  readonly restingMore?: number;
  readonly idle: readonly PathRowView[];
}

const matterMenu = (id: string, title: string) => renderButton({ variant: "ghost", size: "sm", icon: "more", iconOnly: true,
  label: t.text("workbench.matters.more-named", { name: title }), attrs: { "data-mt-menu": id, "aria-haspopup": "menu", "aria-expanded": "false" } });

function renderNow(view: PathNowView, preview: boolean): string {
  const just = view.state === "just", when = preview ? view.when : view.menuTime ?? view.when;
  const title = preview && view.matter && !just
    ? `<button type="button" ${refAttrs(view.matter.id)}><span>${e(view.title)}</span>${paperclip()}</button>`
    : e(view.title);
  return stop(just ? "just" : "now", view.key, just ? icon("check") : "",
    (view.lead || view.why || when || view.canPutOff ? `<div class="mt-lead"><b>${e(view.lead)}</b><span>${view.project ? `<b>${e(view.project)}</b>${view.why ? " · " : ""}` : ""}${e(view.why)}</span>${when ? `<time>${e(when)}</time>` : ""}${view.canPutOff && !just ? button(t.text("workbench.matters.put-off"), { "data-mt-off": view.key, "aria-label": t.text("workbench.matters.put-off"), title: t.text("workbench.matters.put-off"), "aria-haspopup": "menu", "aria-expanded": "false" }, "ghost", "clock") : ""}</div>` : "")
    + `<div class="mt-heading"><h2 class="mt-title" data-mt-text tabindex="-1">${title}</h2>${view.matter ? matterMenu(view.matter.id, view.matter.title) : ""}</div>${view.body ? `<div class="mt-body">${view.body}</div>` : ""}`
    + (view.source && !just && (preview || !view.actions) ? `<button class="mt-source" type="button" data-mt-go="${e(view.key)}">${icon(view.source.icon)}<b>${e(view.source.plugin)}</b><span>${e(view.source.title)}</span>${icon("chevron-right")}</button>` : "")
    + (view.actions ? `<div class="mt-acts">${view.actions}</div>` : "")
    + (view.after?.rows.length && (preview || just) ? `<div class="mt-after"><small>${e(view.after.lead)}</small><ul>${view.after.rows.map((row, at) => `<li style="--at:${at}">${e(row)}</li>`).join("")}</ul></div>` : "") + renderMatterLink(view) + (view.matter?.detail ?? ""), view);
}

/** What a matter has to do with the others, at the end of what is in it. `link`: pressed, the two come to the front; else the other matter opens. `note`: why there may be less than there is. */
export interface MatterKinView { readonly rows: readonly { readonly id: string; readonly words: string; readonly kind: string; readonly link?: string; readonly unlink?: string }[]; readonly note?: { readonly words: string; readonly action: string } }
export const renderMatterKin = ({ rows, note }: MatterKinView): string => rows.length || note ? `<small>${e(t.text("workbench.matters.rel-with"))}</small>`
  + rows.map(row => `<div class="mt-thing"><button type="button" ${row.link ? `data-mt-link="${e(row.link)}"` : `data-mt-other="${e(row.id)}"`}><span>${e(row.words)}</span><b>${e(row.kind)}</b></button>${row.unlink ? renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.matters.link-unset"), attrs: { "data-mt-unlink": row.unlink } }) : ""}</div>`).join("")
  + (note ? `<p class="mt-kin-note"><span>${e(note.words)}</span>${note.action}</p>` : "") : "";

const refAttrs = (id: string) => `data-mt-refs="${e(id)}" aria-expanded="false" aria-controls="mt-contents" aria-description="${e(t.text("workbench.mainline.view-contents"))}"`;
const paperclip = () => `<span class="mt-clip" aria-hidden="true">${icon("paperclip")}</span>`;

function rowBody(row: PathRowView, attrs: string, hint = "", line = false) {
  const when = row.when === undefined ? "" : `<time>${e(row.when)}</time>`;
  const title = `<span data-mt-text>${e(row.title)}</span>${row.of ? `<span class="mt-of">${e(row.of)}</span>` : ""}`, after = renderMatterLink(row) + (row.inside ?? "");
  if (!line || !row.itemId) return `<button class="mt-row" type="button" ${attrs}>${when}${title}<small>${e(row.note ?? hint)}</small></button>${after}`;
  const action = hint || t.text("workbench.matters.go-look");
  return `<div class="mt-ref-line"><button class="mt-row" type="button" ${refAttrs(row.itemId)}>${when}${title}${row.note ? `<small>${e(row.note)}</small>` : ""}${paperclip()}</button>`
    + `<button type="button" class="mt-step-action" ${attrs} aria-label="${e(action)} · ${e(row.title)}" title="${e(action)}">${hint ? e(hint) : icon("chevron-right")}</button></div>${after}`;
}

const restingMore = (n: number) => stop("idle", "resting-more", "", button(t.text("workbench.matters.resting-more", { n: numberArg(n) }), { "data-mt-resting-more": "" }, "ghost"));
/** What was left open has no contents to show: the whole row goes on with it, and beside that it is finished. */
const leftBody = (row: PathRowView, hint: string) => {
  const done = t.text("workbench.matters.is-done"), named = t.text("workbench.matters.done-named", { name: row.title });
  return `<div class="mt-ref-line"><button class="mt-row" type="button" data-mt-carry="${e(row.key)}"><span data-mt-text>${e(row.title)}</span>${row.note ? `<small>${e(row.note)}</small>` : ""}</button>`
    + `<button type="button" class="mt-step-action" data-mt-over="${e(row.key)}" aria-label="${e(named)}" title="${e(named)}">${e(done)}</button>`
    + `<button type="button" class="mt-step-action" data-mt-carry="${e(row.key)}" aria-label="${e(hint)} · ${e(row.title)}" title="${e(hint)}">${e(hint)}</button></div>`;
};

/** Keep the line in reading order as one step expands. The page and directory keep their own fuller labels. */
export function renderMenuPath(view: PathView, order: ReadonlyMap<string, number>, personal: boolean): string {
  const rows: { key: string; html: string }[] = [];
  const add = (row: PathRowView, kind: string, key: string, attr: string) => {
    const time = row.menuTime ? `<time>${e(row.menuTime)}</time>` : "";
    const pick = `<button class="mt-row" type="button" ${attr}="${e(row.key)}" aria-expanded="false">${time}<span data-mt-text>${e(row.title)}</span>${personal && row.of ? `<span class="mt-of">${e(row.of)}</span>` : ""}</button>`;
    rows.push({ key, html: stop(kind, key, "", pick + renderMatterLink(row), row) });
  };
  if (view.now) rows.push({ key: view.now.key, html: renderNow(view.now, false) });
  view.next.forEach((row, i) => add(row, i ? "far" : "next", row.key, "data-mt-preview"));
  for (const row of view.ahead) add(row, row.running ? "running" : "ahead", "ahead:" + row.key, "data-mt-ahead");
  const quiet = (list: readonly PathRowView[]) => { for (const row of list) add(row, "idle", "idle:" + row.key, row.left ? "data-mt-carry" : "data-mt-start"); };
  quiet(view.resting);
  if (view.restingMore) rows.push({ key: "resting-more", html: restingMore(view.restingMore) });
  quiet(view.idle);
  if (order.size && view.now?.state === "now" && order.has(view.now.key)) {
    rows.sort((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size));
  }
  const settled = view.settled.map(row => stop("done", row.key, icon("check"), `<span data-mt-text>${e(row.title)}</span>${row.undo ? button(t.text("workbench.mainline.undo"), { "data-mt-undo": row.key }, "ghost") : ""}`)).join("");
  const empty = !rows.length && !settled;
  const record = empty ? button(t.text("workbench.jot.label"), { "data-bar-menu": "jot" }, "secondary", "edit") : "";
  const clear = view.now ? "" : stop("clear", "clear", icon("check"), `<h2 class="mt-title" data-mt-text tabindex="-1">${e(t.text("workbench.matters.clear"))}</h2>${record}`);
  return `<div class="mt-line"${!settled && (empty || rows.length === 1 && view.now) ? " data-solo" : ""}>${settled}${clear}${rows.map(row => row.html).join("")}</div>`;
}

const QUIET = { resting: "workbench.matters.resting", idle: "workbench.matters.idle" } as const;
/** The line as a page: what is behind, the one thing before the person, what follows, where it ends, and what comes by itself. */
export function renderPath(view: PathView): string {
  const past = (row: PathRowView) => row.itemId ? `<button class="mt-row mt-past" type="button" ${refAttrs(row.itemId)}><span data-mt-text>${e(row.title)}</span>${paperclip()}</button>` : `<span data-mt-text>${e(row.title)}</span>`;
  const putBack = (row: PathRowView) => { const named = t.text("workbench.matters.put-back-named", { name: row.title }); return `<button type="button" class="mt-step-action" data-mt-back-open="${e(row.key)}" aria-label="${e(named)}" title="${e(named)}">${e(t.text("workbench.matters.put-back"))}</button>`; };
  const head = (key: string, words: string) => stop("head", key, "", `<small data-mt-text>${e(words)}</small>`);
  // Both hold nothing for anyone to do now; which of them was ever begun is what the person wants to tell apart.
  const quiet = (key: keyof typeof QUIET, rows: readonly PathRowView[], hint: string) => rows.length ? head(key, t.text(QUIET[key])) + rows.map(row => stop("idle", "idle:" + row.key, "", row.left ? leftBody(row, hint) : rowBody(row, `data-mt-start="${e(row.key)}"`, hint, true), row)).join("") : "";
  return `<div class="mt-line">`
    + (view.earlierMore ? stop("old", "old", "", button(t.text("workbench.matters.earlier"), { "data-mt-earlier": "" }, "ghost")) : "")
    + view.earlier.map(row => stop("old", "old:" + row.key, "", `<time>${e(row.when)}</time>${past(row)}${row.back ? putBack(row) : ""}`)).join("")
    + view.settled.map(row => stop("done", row.key, icon("check"), `${past(row)}${row.undo ? button(t.text("workbench.mainline.undo"), { "data-mt-undo": row.key }, "ghost") : ""}`)).join("")
    + (view.now ? renderNow(view.now, true) : stop("clear", "clear", icon("check"), `<h2 class="mt-title" data-mt-text tabindex="-1">${e(t.text("workbench.matters.clear"))}</h2>${view.clear ? `<p class="mt-clear">${e(view.clear)}</p>` : ""}`))
    + view.next.map((row, at) => stop(at ? "far" : "next", row.key, "", rowBody(row, `data-mt-first="${e(row.key)}"`, t.text("workbench.matters.do-first"), true), row)).join("")
    + (view.now ? stop("end", "end", icon("flag"), `<span data-mt-text>${e(t.text("workbench.matters.end"))}</span>`) : "")
    + (view.ahead.length ? head("ahead", t.text("workbench.matters.ahead")) + view.ahead.map(row => stop(row.running ? "running" : "ahead", "ahead:" + row.key, "", rowBody(row, `data-mt-ahead="${e(row.key)}" aria-expanded="${row.open === true}"`, "", true), row)).join("") : "")
    + quiet("resting", view.resting, t.text("workbench.matters.carry-on"))
    + (view.restingMore ? restingMore(view.restingMore) : "") + quiet("idle", view.idle, t.text("workbench.matters.start-this"))
    + `</div>`;
}

/** The same line beside the page a step led to, in the place of the directory. */
export function renderPathRail(view: Pick<PathView, "settled" | "now" | "next">, here: boolean, side: "line" | "directory"): string {
  const { now } = view, just = now?.state === "just";
  const head = `<header class="mt-rail-head"><button type="button" data-mt-side="line" aria-pressed="${side === "line"}">${e(t.text("workbench.matters.today"))}</button>`
    + `<button type="button" data-mt-side="directory" aria-pressed="${side === "directory"}">${e(t.text("workbench.matters.directory"))}</button>`
    + renderButton({ variant: "ghost", size: "sm", icon: "maximize", iconOnly: true, label: t.text("workbench.matters.whole-line"), attrs: { "data-mt-wide": "" } }) + `</header>`;
  if (side === "directory") return head;
  const stage = !now ? stop("clear", "clear", icon("check"), `<b class="mt-title" data-mt-text>${e(t.text("workbench.matters.clear"))}</b><p>${e(t.text("workbench.matters.rest-comes"))}</p>${button(t.text("workbench.matters.leave"), { "data-mt-leave": "" })}`)
    : stop(just ? "just" : "now", now.key, just ? icon("check") : "", `<button class="mt-title" type="button" data-mt-text data-mt-go="${e(now.key)}">${e(now.title)}</button>`
      + (just ? "" : `<p>${e(here && now.body ? t.text("workbench.matters.decide-there") : now.why)}</p>`)
      + (just ? now.actions : here ? now.body ? "" : now.there ?? now.actions : button(t.text("workbench.matters.back-to-this"), { "data-mt-back": now.key })));
  return head + `<div class="mt-line mt-rail">${view.settled.map(row => stop("done", row.key, icon("check"), `<span data-mt-text title="${e(row.title)}">${e(row.title)}</span>`)).join("")}${stage}`
    + view.next.map(({ key, title }, at) => stop(at ? "far" : "next", key, "", rowBody({ key, title }, `data-mt-first="${e(key)}"`))).join("")
    + (now ? stop("end", "end", icon("flag"), `<span data-mt-text>${e(t.text("workbench.matters.end-short"))}</span>`) : "") + `</div>`;
}

/** Where the column has no room: the step in hand as one line over the page. */
export const renderPathStrip = (now: PathNowView | undefined, here: boolean): string => `<div class="mt-strip" data-stop="${now ? now.state : "clear"}"><i aria-hidden="true">${now?.state === "now" ? "" : icon("check")}</i>`
  + `<button class="mt-title" type="button" data-mt-text ${now ? `data-mt-go="${e(now.key)}"` : "data-mt-wide"}>${e(now?.title ?? t.text("workbench.matters.clear"))}</button>`
  + (!now ? button(t.text("workbench.matters.leave"), { "data-mt-leave": "" }) : now.state === "just" ? now.actions : here ? now.body ? "" : now.there ?? now.actions : button(t.text("workbench.matters.back-to-this"), { "data-mt-back": now.key }))
  + renderButton({ variant: "ghost", size: "sm", icon: "maximize", iconOnly: true, label: t.text("workbench.matters.whole-line"), attrs: { "data-mt-wide": "" } }) + `</div>`;

export interface MatterThingView { readonly key: string; readonly title: string; readonly plugin: string; readonly gone: boolean; readonly removable: boolean }
export interface MatterProgressView {
  readonly id: string; readonly title: string; readonly when: string; readonly state: string; readonly canOpen: boolean;
}

const addMaterial = (id: string) => button(t.text("workbench.matters.add-material"), { "data-mt-put": id }, "ghost", "plus");
export const renderMatterStart = (id: string): string =>
  `<div class="mt-ways">${button(t.text("workbench.mainline.start-with-assistant"), { "data-mt-ask": id }, "primary", "sparkles")}${addMaterial(id)}</div>`;

function progressRow(row: MatterProgressView, id: string): string {
  const body = `<time>${e(row.when)}</time><span>${e(row.title)}</span><small>${e(row.state)}</small>`;
  return row.canOpen ? `<button class="mt-progress" type="button" data-mt-progress="${e(row.id)}" data-mt-of="${e(id)}">${body}</button>` : `<div class="mt-progress">${body}</div>`;
}

/** The same detail follows a step on the line and a name in the list. Only an actual empty read offers the two ways to start. `kin`: what the matter has to do with the others (`renderMatterKin`). */
export function renderMatterThings(id: string, things: readonly MatterThingView[] | undefined, progress: readonly MatterProgressView[] = [],
  options: { expanded?: boolean; failed?: boolean; hasStep?: boolean; kin?: string } = {}): string {
  const { expanded, failed, hasStep, kin = "" } = options;
  const empty = things?.length === 0 && !progress.length && !failed;
  if (empty && !hasStep) return renderMatterStart(id) + (kin && `<div class="mt-inside">${kin}</div>`);
  const summary = things && !failed && !empty
    ? [progress.length ? t.text("workbench.matters.progress-count", { n: progress.length }) : "",
      things.length ? t.text("workbench.matters.material-count", { n: things.length }) : ""].filter(Boolean).join(" · ")
    : t.text("workbench.matters.details");
  const fold = expanded === undefined ? "" : button(summary, { "data-mt-details": id, "aria-expanded": String(expanded), "aria-label": summary, title: summary }, "ghost", expanded ? "chevron-down" : "chevron-right");
  if (expanded === false) return fold;
  const content = failed ? `<div role="alert">${e(t.text("workbench.matters.read-failed"))} ${button(t.text("common.control.retry"), { "data-mt-reload": id })}</div>`
    : !things ? renderSkeleton() : things.map(one => `<div class="mt-thing"${one.gone ? " data-gone" : ""}>`
      + `<button type="button" ${one.gone ? "disabled" : ""} data-mt-thing="${e(one.key)}" data-mt-of="${e(id)}"><span>${e(one.title)}</span><b>${e(one.plugin)}</b></button>`
      + (one.removable ? renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.matters.take-out"), attrs: { "data-mt-out": one.key, "data-mt-of": id } }) : "") + `</div>`).join("");
  return fold + `<div class="mt-inside">${progress.map(row => progressRow(row, id)).join("")}${content}${kin}`
    + (things && !failed ? `<div class="mt-inside-acts">${addMaterial(id)}${hasStep ? "" : button(t.text("workbench.matters.ask-assistant"), { "data-mt-ask": id }, "ghost", "sparkles")}</div>` : "") + `</div>`;
}

/** Asked before anything is made that stands on a day. */
export const renderMatterDay = (id: string, kind: string, days: readonly { readonly date: string; readonly label: string }[], optional: boolean): string =>
  `<div class="mt-day" role="group" aria-label="${e(t.text("workbench.matters.which-day"))}"><span>${e(t.text("workbench.matters.which-day"))}</span>${days.map(day => button(day.label, { "data-mt-day": day.date, "data-mt-kind": kind, "data-mt-of": id })).join("")}`
  + `<input class="mw-input" type="date" data-mw-date data-mt-day-other data-mt-kind="${e(kind)}" data-mt-of="${e(id)}" aria-label="${e(t.text("workbench.matters.other-day"))}">${optional ? button(t.text("workbench.matters.no-day"), { "data-mt-day": "", "data-mt-kind": kind, "data-mt-of": id }, "ghost") : ""}</div>`;

export interface MatterRowView extends Linkable {
  readonly id: string; readonly title: string; readonly gone: boolean; readonly pinned: boolean; /** `done`: its own plugin says so, and it is not put away yet. */ readonly state: "you" | "running" | "done" | "";
  readonly note: string; readonly meta: string; readonly kind: string; readonly open: boolean; readonly selected?: boolean; readonly under?: string;
}
export interface MatterGroupView { readonly id: string; readonly name: string; readonly rows: readonly MatterRowView[]; readonly own: boolean; readonly editing?: boolean }

function renderMatterRow(row: MatterRowView, movable: boolean): string {
  const mark = row.selected === undefined
    ? `<button class="mt-tick" type="button" data-mt-done="${e(row.id)}" aria-label="${e(t.text(row.state === "done" ? "workbench.matters.put-away-named" : "workbench.matters.done-named", { name: row.title }))}"${row.state === "done" ? ` title="${e(t.text("workbench.mainline.archive-done"))}"` : ""}><i data-state="${row.state}"></i>${icon("check")}</button>`
    : `<label class="mt-tick"><input type="checkbox" data-mt-select="${e(row.id)}"${row.selected ? " checked" : ""} aria-label="${e(t.text("workbench.mainline.select-item", { name: row.title }))}"></label>`;
  return `<div class="mt-item" role="listitem" data-mt-item="${e(row.id)}" data-mt-key="${e(row.id)}"${pairOf(row)}${row.open ? " data-open" : ""}${row.gone ? " data-gone" : ""}${movable ? ` draggable="true"` : ""}><div class="mt-item-head">${mark}`
    + `<button class="mt-item-name" type="button" data-mt-open="${e(row.id)}" aria-expanded="${row.open}"><span title="${e(row.title)}">${e(row.title)}</span>${row.pinned ? icon("pin") : ""}<small>${e(row.note)}</small><em class="mt-item-meta">${e([row.kind, row.meta].filter(Boolean).join(" · "))}</em></button>${row.pair === "later" ? renderMatterLink(row) : ""}`
    + (row.gone || row.selected !== undefined ? "" : `<button class="mt-list-ref" type="button" ${refAttrs(row.id)} aria-label="${e(t.text("workbench.mainline.contents-title"))}">${paperclip()}</button>`)
    + matterMenu(row.id, row.title) + `</div>${row.pair === "first" ? renderMatterLink(row) : ""}${row.under ?? ""}</div>`;
}

const nameForm = (what: string, value: string, label: string) => `<form class="mt-name" data-mt-name="${e(what)}"><input class="mw-input" type="text" value="${e(value)}" aria-label="${e(label)}" placeholder="${e(label)}" required></form>`;

/** Every matter, in the groups and the order the person gave them. */
export function renderMatterList(groups: readonly MatterGroupView[], done: { readonly count: number; readonly open: boolean; readonly rows: readonly { readonly id: string; readonly title: string }[] },
  options: { readonly movable: boolean; readonly adding: boolean; readonly selected?: number }): string {
  return (options.selected === undefined ? "" : `<div class="mt-select"><span>${e(t.text("workbench.mainline.move-selected-to", { n: options.selected }))}</span>${groups.map(group => button(group.name, { "data-mt-send": group.id, ...(options.selected ? {} : { disabled: "" }) })).join("")}${button(t.text("common.control.cancel"), { "data-mt-select-end": "" }, "ghost")}</div>`)
    + groups.map(group => `<section class="mt-group" data-mt-group="${e(group.id)}"><h2>${group.editing ? nameForm("group:" + group.id, group.name, t.text("workbench.mainline.rename-group"))
      : `<span>${e(group.name)}</span>${group.own ? renderButton({ variant: "ghost", size: "sm", icon: "more", iconOnly: true, label: t.text("workbench.matters.more-named", { name: group.name }), attrs: { "data-mt-group-menu": group.id, "aria-haspopup": "menu", "aria-expanded": "false" } }) : ""}`}</h2>`
      + `<div role="list">${group.rows.map(row => renderMatterRow(row, options.movable)).join("") || `<p class="mt-none">${e(t.text("workbench.matters.group-empty"))}</p>`}</div></section>`).join("")
    + (options.adding ? `<section class="mt-group"><h2></h2>${nameForm("group", "", t.text("workbench.mainline.add-group-placeholder"))}</section>` : "")
    + (done.count ? `<section class="mt-group" data-mt-ended><h2><span>${e(t.text("workbench.matters.ended"))}</span></h2><div role="list">${button(t.text("workbench.matters.count", { n: done.count }), { "data-mt-ended-open": "", "aria-expanded": String(done.open) }, "ghost", done.open ? "chevron-down" : "chevron-right")}`
      + (done.open ? done.rows.map(row => `<div class="mt-item" role="listitem" data-past><div class="mt-item-head"><span class="mt-tick"><i data-state="done"></i></span><span class="mt-item-name"><span>${e(row.title)}</span></span>${renderButton({ variant: "ghost", size: "sm", icon: "undo", iconOnly: true, label: t.text("workbench.mainline.restore-item"), attrs: { "data-mt-restore": row.id } })}</div></div>`).join("") : "") + `</div></section>` : "");
}

/** Another project's matters, to be looked at: pressed, one opens in its project. `notes`: why there may be less, or how old it is. */
export interface AwayRowView extends Linkable { readonly key: string; readonly title: string; readonly note: string; readonly state: MatterRowView["state"]; readonly meta: string }
export interface AwayGroupView { readonly id: string; readonly name: string; readonly rows: readonly AwayRowView[]; readonly notes: readonly string[] }
const awayNotes = (notes: readonly string[]) => notes.map(words => `<p class="mt-away-note">${e(words)}</p>`).join("");
export const renderAwayGroups = (groups: readonly AwayGroupView[]): string => groups.map(group => `<section class="mt-group" data-mt-project="${e(group.id)}"><h2><span>${e(group.name)}</span></h2><div role="list">`
  + group.rows.map(row => `<div class="mt-item" role="listitem" data-mt-key="${e(row.key)}"${pairOf(row)}><div class="mt-item-head"><span class="mt-tick">${row.state ? `<i data-state="${row.state}"></i>` : ""}</span>`
    + `<button class="mt-item-name" type="button" data-mt-go="${e(row.key)}" aria-label="${e([t.text("workbench.matters.away-go", { project: group.name }), row.title, row.note, row.meta].filter(Boolean).join(" · "))}"><span title="${e(row.title)}">${e(row.title)}</span><small>${e(row.note)}</small><em class="mt-item-meta">${e(row.meta)}</em></button>${row.pair === "later" ? renderMatterLink(row) : ""}</div>${row.pair === "first" ? renderMatterLink(row) : ""}</div>`).join("")
  + awayNotes(group.notes) + `</div></section>`).join("");
/** The end of either face in the personal space: which projects are on it, and the way to choose them. */
export const renderAwayFoot = (joined: string, notes: readonly string[]): string => `${awayNotes(notes)}<div class="mt-away">${joined ? `<span>${e(joined)}</span>` : ""}<button type="button" data-mt-away aria-expanded="false">${e(t.text(joined ? "workbench.matters.away-change" : "workbench.matters.away-open"))}</button></div>`;

/**
 * The two matters of a relation, small: under the circle and under a reply. Each name leads to what it says or did; `order`: the first one's goes on to
 * the other. `settled`: the person's answer, in place of what can be done.
 */
export interface MatterCardView {
  readonly pair: readonly { readonly name: string; readonly mark: string; readonly source: string }[];
  readonly order: boolean;
  readonly actions?: string;
  readonly settled?: { readonly words: string; readonly undo?: { readonly label: string; readonly do: string } };
}
const CARD_THREADS = 7;
/** The same threads as between the two on the page, standing still: towards each other and apart again, or on from the first to the other. */
function cardThreads(order: boolean): string {
  const rows = [10, 66] as const, near = (value: number) => Math.round(value * 10) / 10;
  const bundle = (from: number, to: number, weight: number) => Array.from({ length: CARD_THREADS }, (_, at) => {
    const off = at / (CARD_THREADS - 1) - .5, wave = Math.sin(at * 1.7 + from) * 3, middle = (rows[from]! + rows[to]!) / 2 + (order ? 0 : from ? -14 : 14) - off * 11 + wave;
    return `<path stroke-width="${at % 3 === 1 ? .9 : .55}" opacity="${(weight * (.5 + .5 * Math.cos(at * 1.1) ** 2)).toFixed(2)}" d="M8 ${near(rows[from]! + off * 2)}C28 ${near(rows[from]! + off * 13 + wave)} 30 ${near(middle)} 42 ${near(middle)}S64 ${near(rows[to]! + off * 2)} 76 ${near(rows[to]! + off * 1.4)}"/>`;
  }).join("");
  return `<svg viewBox="0 0 84 100" preserveAspectRatio="none" aria-hidden="true">${order ? bundle(0, 0, .22) + bundle(0, 1, .75) + bundle(1, 1, .22) : bundle(0, 0, .7) + bundle(1, 1, .7)}</svg>`;
}
export const renderMatterCard = ({ pair, order, actions, settled }: MatterCardView): string => `<div class="mt-card">${cardThreads(order)}${pair.map(({ name, mark, source }) => `<span>${e(name)}</span><div><b>${e(mark)}</b>${source ? `<small title="${e(source)}">${e(source)}</small>` : ""}</div>`).join("")}</div>`
  + (settled ? `<p class="mt-card-over" role="status">${e(settled.words)}${settled.undo ? `<button type="button" data-mt-scene="${e(settled.undo.do)}">${e(settled.undo.label)}</button>` : ""}</p>` : `<div class="mt-scene-acts">${actions ?? ""}</div>`);

/** The end of either face: how the person has their matters read and compared, what that is at, or what came of it. */
/** `more`: what was left out, besides. */
export interface MatterCheckView { readonly words: string; readonly more?: string; readonly name?: string; readonly action?: { readonly do: "check" | "stop"; readonly label: string }; readonly state: "idle" | "going" | "done" }
export const renderMatterCheck = ({ words, name, more, action, state }: MatterCheckView): string => {
  const press = action ? `<button type="button" data-mt-check="" data-do="${action.do}">${e(action.label)}</button>` : "", said = `<span${state === "idle" ? "" : ' role="status"'}>${e(words)}${name ? `<b>${e(name)}</b>` : ""}</span>`;
  return `<div class="mt-check" data-state="${state}">${state === "idle" ? press + said : said + press}${more ? `<small>${e(more)}</small>` : ""}</div>`;
};

/** The projects at the front of the page: their names, and across from them what the one looked at has now and what joining it means. */
export interface AwaySceneView {
  readonly names: readonly { readonly id: string; readonly name: string; readonly mark: string; readonly on: boolean; readonly joined: boolean }[];
  readonly says: readonly { readonly id: string; readonly caption: string; readonly first: string; readonly lines: readonly string[] }[];
  readonly actions: string;
}
export const renderAwayMark = ({ mark, joined }: Pick<AwaySceneView["names"][number], "mark" | "joined">): string => (joined ? icon("check") : "") + e(mark);
export const renderAwaySays = (says: AwaySceneView["says"]): string => says.map(({ id, caption, first, lines }) => `<div data-of="${e(id)}">${caption ? `<small>${e(caption)}</small>` : ""}${first ? `<strong>${e(first)}</strong>` : ""}${lines.map(line => `<p>${e(line)}</p>`).join("")}</div>`).join("");
export const renderAwayScene = ({ names, says, actions }: AwaySceneView): string => `<div class="mt-scene-names">${names.map(one => `<button class="mt-scene-name" type="button" data-mt-scene-of="${e(one.id)}" tabindex="${one.on ? 0 : -1}" aria-pressed="${one.on}" aria-label="${e(`${one.name} · ${one.mark}`)}"${one.joined ? " data-joined" : ""}><span class="mt-scene-word">${e(one.name)}</span><small>${renderAwayMark(one)}</small></button>`).join("")}</div>`
  + `<div class="mt-scene-side"><div class="mt-scene-says" aria-live="polite">${renderAwaySays(says)}</div><div class="mt-scene-acts">${actions}</div></div>`
  + renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("common.control.close"), attrs: { "data-mt-scene": "close" } });

/** The top of the page, which stays where it is: the day, a way to note a matter, and the two faces. */
export function renderMattersHead(view: "line" | "all", day: string, arranged: string | null, draft?: string): string {
  const jotting = draft !== undefined;
  const face = (key: "line" | "all", words: string) => `<button type="button" data-mt-face="${key}" aria-pressed="${view === key}">${e(words)}</button>`;
  return `<header class="mt-head"><h1>${e(t.text("workbench.matters.today"))}<span>${e(day)}</span></h1>${button(t.text("workbench.matters.add"), { "data-mt-jot": "", "aria-expanded": String(jotting) }, "ghost", "plus")}<span class="mt-gap"></span>`
    + (arranged === null ? "" : button(arranged, { "data-mt-arrange": "", "aria-haspopup": "menu", "aria-expanded": "false" }, "ghost", "chevron-down"))
    + `<div class="mw-toggle-group" data-view-switch role="group">${face("line", t.text("workbench.matters.in-order"))}${face("all", t.text("workbench.matters.all"))}</div></header>`
    + (jotting ? `<form class="mt-inline" data-mt-name="jot"><input class="mw-input" type="text" autocomplete="off" value="${e(draft)}" aria-label="${e(t.text("workbench.matters.add"))}" placeholder="${e(t.text("workbench.matters.add-placeholder"))}" required>`
      + renderButton({ type: "submit", variant: "primary", size: "sm", label: t.text("common.control.save") })
      + button(t.text("common.control.cancel"), { "data-mt-cancel-jot": "" }, "ghost") + "</form>" : "");
}
export const renderMattersLoading = (): string => `<div class="mt-wait" role="status" aria-label="${e(t.text("workbench.matters.loading"))}">${renderSkeleton()}${renderSkeleton()}${renderSkeleton()}</div>`;
export const renderMattersFailed = (): string => `<div class="mt-empty" role="alert"><p>${e(t.text("workbench.matters.failed"))}</p>${button(t.text("common.control.retry"), { "data-mt-retry": "" })}</div>`;
export const renderMattersEmpty = (draft = "", foot = ""): string => `<div class="mt-empty"><p>${e(t.text("workbench.matters.empty"))}</p>${nameForm("item", draft, t.text("workbench.matters.add-placeholder"))}${foot}</div>`;
export const renderMatterJot = (): string => `<form class="mt-jot" data-mt-name="jot"><input class="mw-input" type="text" autocomplete="off" aria-label="${e(t.text("workbench.matters.add"))}" placeholder="${e(t.text("workbench.matters.add-placeholder"))}" required><p>${e(t.text("workbench.matters.add-hint"))}</p></form>`;
export function renderMatterEdit(type: "rename" | "ask", id: string, name: string): string {
  const prompt = t.text(type === "ask" ? "workbench.matters.ask-prompt" : "workbench.mainline.rename-item");
  return `<form class="mt-inline" data-mt-name="${type}:${e(id)}"><input class="mw-input" type="text" autocomplete="off" value="${e(name)}" aria-label="${e(prompt)}" placeholder="${e(prompt)}" required>`
    + renderButton({ type: "submit", variant: "primary", size: "sm", label: t.text(type === "ask" ? "workbench.matters.ask-assistant" : "common.control.save") })
    + button(t.text("common.control.cancel"), { "data-mt-cancel-edit": id }, "ghost") + "</form>";
}
