import { escapeHtml, icon, renderButton, renderSkeleton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The markup of the matters page (specs/work-mainline §4.1; docs/design/whole-product, 122-1): the line that is done from top to bottom, the
 * list for putting matters in order, and the same line beside the page it leads to. Drawn from plain values, so the page and the component
 * board show the same thing. Nothing here reads a store or decides what comes first: `workPathOf` does.
 */

const e = escapeHtml;
/** One stop of the line: its dot, what stands beside it, and the key its movement is followed by. */
export const stop = (kind: string, key: string, dot: string, body: string) => `<div class="mt-stop" data-stop="${kind}" data-mt-key="${e(key)}"><i aria-hidden="true">${dot}</i><div>${body}</div></div>`;
const button = (label: string, attrs: Record<string, string>, variant: "primary" | "secondary" | "ghost" = "secondary", glyph?: PluginIconName) =>
  renderButton({ variant, size: "sm", label, attrs, ...(glyph ? { icon: glyph } : {}) });

export interface PathSourceView { readonly icon: PluginIconName; readonly plugin: string; readonly title: string }
/** What stands before the person: why it is this one, the thing itself, how to answer it, and what goes on once it is answered. */
export interface PathNowView {
  readonly key: string;
  readonly lead: string;
  readonly why: string;
  readonly when?: string;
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
export interface PathRowView { readonly itemId?: string; readonly key: string; readonly title: string; readonly when?: string; readonly note?: string; readonly running?: boolean; readonly open?: boolean; readonly inside?: string }
export interface PathView {
  /** What happened, the latest last, so it stands right above what is before the person; `earlierMore`: there is more before it. */
  readonly earlier: readonly { readonly itemId?: string; readonly key: string; readonly when: string; readonly title: string }[];
  readonly earlierMore: boolean;
  readonly settled: readonly { readonly itemId?: string; readonly key: string; readonly title: string; readonly undo: boolean }[];
  readonly now?: PathNowView;
  readonly next: readonly PathRowView[];
  /** Said when nothing is left for the person: what comes to them next. */
  readonly clear: string;
  readonly ahead: readonly PathRowView[];
  /** Open matters nothing on the line belongs to: with something in them already, and with nothing yet. */
  readonly resting: readonly PathRowView[];
  readonly idle: readonly PathRowView[];
}

const matterMenu = (id: string, title: string) => renderButton({ variant: "ghost", size: "sm", icon: "more", iconOnly: true,
  label: t.text("workbench.matters.more-named", { name: title }), attrs: { "data-mt-menu": id, "aria-haspopup": "menu", "aria-expanded": "false" } });

function renderNow(view: PathNowView, preview: boolean): string {
  const just = view.state === "just";
  const title = preview && view.matter && !just
    ? `<button type="button" ${refAttrs(view.matter.id)}><span>${e(view.title)}</span>${paperclip()}</button>`
    : e(view.title);
  return stop(just ? "just" : "now", view.key, just ? icon("check") : "",
    (view.lead || view.why || view.when || view.canPutOff ? `<div class="mt-lead"><b>${e(view.lead)}</b><span>${e(view.why)}</span>${view.when ? `<time>${e(view.when)}</time>` : ""}${view.canPutOff && !just ? button(t.text("workbench.matters.put-off"), { "data-mt-off": view.key, "aria-label": t.text("workbench.matters.put-off"), title: t.text("workbench.matters.put-off"), "aria-haspopup": "menu", "aria-expanded": "false" }, "ghost", "clock") : ""}</div>` : "")
    + `<div class="mt-heading"><h2 class="mt-title" data-mt-text tabindex="-1">${title}</h2>${view.matter ? matterMenu(view.matter.id, view.matter.title) : ""}</div>${view.body ? `<div class="mt-body">${view.body}</div>` : ""}`
    + (view.source && !just ? `<button class="mt-source" type="button" data-mt-go="${e(view.key)}">${icon(view.source.icon)}<b>${e(view.source.plugin)}</b><span>${e(view.source.title)}</span>${icon("chevron-right")}</button>` : "")
    + (view.actions ? `<div class="mt-acts">${view.actions}</div>` : "")
    + (view.after?.rows.length ? `<div class="mt-after"><small>${e(view.after.lead)}</small><ul>${view.after.rows.map((row, at) => `<li style="--at:${at}">${e(row)}</li>`).join("")}</ul></div>` : "") + (view.matter?.detail ?? ""));
}

const refAttrs = (id: string) => `data-mt-refs="${e(id)}" aria-expanded="false" aria-controls="mt-contents" aria-description="${e(t.text("workbench.mainline.view-contents"))}"`;
const paperclip = () => `<span class="mt-clip" aria-hidden="true">${icon("paperclip")}</span>`;

function rowBody(row: PathRowView, attrs: string, hint = "", line = false) {
  const when = row.when === undefined ? "" : `<time>${e(row.when)}</time>`;
  const title = `<span data-mt-text>${e(row.title)}</span>`;
  if (!line || !row.itemId) return `<button class="mt-row" type="button" ${attrs}>${when}${title}<small>${e(row.note ?? hint)}</small></button>${row.inside ?? ""}`;
  const action = hint || t.text("workbench.matters.go-look");
  return `<div class="mt-ref-line"><button class="mt-row" type="button" ${refAttrs(row.itemId)}>${when}${title}${row.note ? `<small>${e(row.note)}</small>` : ""}${paperclip()}</button>`
    + `<button type="button" class="mt-step-action" ${attrs} aria-label="${e(action)} · ${e(row.title)}" title="${e(action)}">${hint ? e(hint) : icon("chevron-right")}</button></div>${row.inside ?? ""}`;
}

const QUIET = { resting: "workbench.matters.resting", idle: "workbench.matters.idle" } as const;
/** The line as a page: what is behind, the one thing before the person, what follows, where it ends, and what comes by itself. */
export function renderPath(view: PathView, surface: "page" | "menu" = "page"): string {
  const preview = surface === "page";
  const past = (row: PathRowView) => preview && row.itemId ? `<button class="mt-row mt-past" type="button" ${refAttrs(row.itemId)}><span data-mt-text>${e(row.title)}</span>${paperclip()}</button>` : `<span data-mt-text>${e(row.title)}</span>`;
  const head = (key: string, words: string) => stop("head", key, "", `<small data-mt-text>${e(words)}</small>`);
  // Both hold nothing for anyone to do now; which of them was ever begun is what the person wants to tell apart.
  const quiet = (key: keyof typeof QUIET, rows: readonly PathRowView[], hint: string) => rows.length ? head(key, t.text(QUIET[key])) + rows.map(row => stop("idle", "idle:" + row.key, "", rowBody(row, `data-mt-start="${e(row.key)}"`, hint, preview))).join("") : "";
  return `<div class="mt-line">`
    + (view.earlierMore ? stop("old", "old", "", button(t.text("workbench.matters.earlier"), { "data-mt-earlier": "" }, "ghost")) : "")
    + view.earlier.map(row => stop("old", "old:" + row.key, "", `<time>${e(row.when)}</time>${past(row)}`)).join("")
    + view.settled.map(row => stop("done", row.key, icon("check"), `${past(row)}${row.undo ? button(t.text("workbench.mainline.undo"), { "data-mt-undo": row.key }, "ghost") : ""}`)).join("")
    + (view.now ? renderNow(view.now, preview) : stop("clear", "clear", icon("check"), `<h2 class="mt-title" data-mt-text tabindex="-1">${e(t.text("workbench.matters.clear"))}</h2>${view.clear ? `<p class="mt-clear">${e(view.clear)}</p>` : ""}`))
    + view.next.map((row, at) => stop(at ? "far" : "next", row.key, "", rowBody(row, `data-mt-first="${e(row.key)}"`, t.text("workbench.matters.do-first"), preview))).join("")
    + (view.now ? stop("end", "end", icon("flag"), `<span data-mt-text>${e(t.text("workbench.matters.end"))}</span>`) : "")
    + (view.ahead.length ? head("ahead", t.text("workbench.matters.ahead")) + view.ahead.map(row => stop(row.running ? "running" : "ahead", "ahead:" + row.key, "", rowBody(row, `data-mt-ahead="${e(row.key)}" aria-expanded="${row.open === true}"`, "", preview))).join("") : "")
    + quiet("resting", view.resting, t.text("workbench.matters.carry-on")) + quiet("idle", view.idle, t.text("workbench.matters.start-this"))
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
    + view.next.map((row, at) => stop(at ? "far" : "next", row.key, "", rowBody(row, `data-mt-first="${e(row.key)}"`))).join("")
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

/** The same detail follows a step on the line and a name in the list. Only an actual empty read offers the two ways to start. */
export function renderMatterThings(id: string, things: readonly MatterThingView[] | undefined, progress: readonly MatterProgressView[] = [],
  options: { expanded?: boolean; failed?: boolean; hasStep?: boolean } = {}): string {
  const { expanded, failed, hasStep } = options;
  const empty = things?.length === 0 && !progress.length && !failed;
  if (empty && !hasStep) return renderMatterStart(id);
  const summary = things && !failed && !empty
    ? [progress.length ? t.text("workbench.matters.progress-count", { n: progress.length }) : "",
      things.length ? t.text("workbench.matters.material-count", { n: things.length }) : ""].filter(Boolean).join(" · ")
    : t.text("workbench.matters.details");
  const fold = expanded === undefined ? "" : button(summary, { "data-mt-details": id, "aria-expanded": String(expanded) }, "ghost", expanded ? "chevron-down" : "chevron-right");
  if (expanded === false) return fold;
  const content = failed ? `<div role="alert">${e(t.text("workbench.matters.read-failed"))} ${button(t.text("common.control.retry"), { "data-mt-reload": id })}</div>`
    : !things ? renderSkeleton() : things.map(one => `<div class="mt-thing"${one.gone ? " data-gone" : ""}>`
      + `<button type="button" ${one.gone ? "disabled" : ""} data-mt-thing="${e(one.key)}" data-mt-of="${e(id)}"><span>${e(one.title)}</span><b>${e(one.plugin)}</b></button>`
      + (one.removable ? renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.matters.take-out"), attrs: { "data-mt-out": one.key, "data-mt-of": id } }) : "") + `</div>`).join("");
  return fold + `<div class="mt-inside">${progress.map(row => progressRow(row, id)).join("")}${content}`
    + (things && !failed ? `<div class="mt-inside-acts">${addMaterial(id)}${hasStep ? "" : button(t.text("workbench.matters.ask-assistant"), { "data-mt-ask": id }, "ghost", "sparkles")}</div>` : "") + `</div>`;
}

/** Asked before anything is made that stands on a day. */
export const renderMatterDay = (id: string, kind: string, days: readonly { readonly date: string; readonly label: string }[], optional: boolean): string =>
  `<div class="mt-day" role="group" aria-label="${e(t.text("workbench.matters.which-day"))}"><span>${e(t.text("workbench.matters.which-day"))}</span>${days.map(day => button(day.label, { "data-mt-day": day.date, "data-mt-kind": kind, "data-mt-of": id })).join("")}`
  + `<input class="mw-input" type="date" data-mw-date data-mt-day-other data-mt-kind="${e(kind)}" data-mt-of="${e(id)}" aria-label="${e(t.text("workbench.matters.other-day"))}">${optional ? button(t.text("workbench.matters.no-day"), { "data-mt-day": "", "data-mt-kind": kind, "data-mt-of": id }, "ghost") : ""}</div>`;

export interface MatterRowView {
  readonly id: string; readonly title: string; readonly gone: boolean; readonly pinned: boolean; readonly state: "you" | "running" | "";
  readonly note: string; readonly meta: string; readonly kind: string; readonly open: boolean; readonly selected?: boolean; readonly under?: string;
}
export interface MatterGroupView { readonly id: string; readonly name: string; readonly rows: readonly MatterRowView[]; readonly own: boolean; readonly editing?: boolean }

function renderMatterRow(row: MatterRowView, movable: boolean): string {
  const mark = row.selected === undefined
    ? `<button class="mt-tick" type="button" data-mt-done="${e(row.id)}" aria-label="${e(t.text("workbench.matters.done-named", { name: row.title }))}"><i data-state="${row.state}"></i>${icon("check")}</button>`
    : `<label class="mt-tick"><input type="checkbox" data-mt-select="${e(row.id)}"${row.selected ? " checked" : ""} aria-label="${e(t.text("workbench.mainline.select-item", { name: row.title }))}"></label>`;
  return `<div class="mt-item" role="listitem" data-mt-item="${e(row.id)}" data-mt-key="${e(row.id)}"${row.open ? " data-open" : ""}${row.gone ? " data-gone" : ""}${movable ? ` draggable="true"` : ""}><div class="mt-item-head">${mark}`
    + `<button class="mt-item-name" type="button" data-mt-open="${e(row.id)}" aria-expanded="${row.open}"><span title="${e(row.title)}">${e(row.title)}</span>${row.pinned ? icon("pin") : ""}<small>${e(row.note)}</small><em>${e([row.kind, row.meta].filter(Boolean).join(" · "))}</em></button>`
    + (row.gone || row.selected !== undefined ? "" : `<button class="mt-list-ref" type="button" ${refAttrs(row.id)} aria-label="${e(t.text("workbench.mainline.contents-title"))}">${paperclip()}</button>`)
    + matterMenu(row.id, row.title) + `</div>${row.under ?? ""}</div>`;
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

/** The top of the page, which stays where it is: the day, a way to note a matter, and the two faces. */
export function renderMattersHead(view: "line" | "all", day: string, arranged: string | null, draft?: string): string {
  const jotting = draft !== undefined;
  const face = (key: "line" | "all", words: string) => `<button type="button" data-mt-face="${key}" aria-pressed="${view === key}">${e(words)}</button>`;
  return `<header class="mt-head"><h1>${e(t.text("workbench.matters.today"))}<span>${e(day)}</span></h1>${button(t.text("workbench.matters.add"), { "data-mt-jot": "", "aria-expanded": String(jotting) }, "ghost", "plus")}<span class="mt-gap"></span>`
    + (arranged === null ? "" : button(arranged, { "data-mt-arrange": "", "aria-haspopup": "menu", "aria-expanded": "false" }, "ghost", "chevron-down"))
    + `<div class="mw-toggle-group" role="group">${face("line", t.text("workbench.matters.in-order"))}${face("all", t.text("workbench.matters.all"))}</div></header>`
    + (jotting ? `<form class="mt-inline" data-mt-name="jot"><input class="mw-input" type="text" autocomplete="off" value="${e(draft)}" aria-label="${e(t.text("workbench.matters.add"))}" placeholder="${e(t.text("workbench.matters.add-placeholder"))}" required>`
      + renderButton({ type: "submit", variant: "primary", size: "sm", label: t.text("common.control.save") })
      + button(t.text("common.control.cancel"), { "data-mt-cancel-jot": "" }, "ghost") + "</form>" : "");
}
export const renderMattersLoading = (): string => `<div class="mt-wait" role="status" aria-label="${e(t.text("workbench.matters.loading"))}">${renderSkeleton()}${renderSkeleton()}${renderSkeleton()}</div>`;
export const renderMattersFailed = (): string => `<div class="mt-empty" role="alert"><p>${e(t.text("workbench.matters.failed"))}</p>${button(t.text("common.control.retry"), { "data-mt-retry": "" })}</div>`;
export const renderMattersEmpty = (draft = ""): string => `<div class="mt-empty"><p>${e(t.text("workbench.matters.empty"))}</p>${nameForm("item", draft, t.text("workbench.matters.add-placeholder"))}</div>`;
export const renderMatterJot = (): string => `<form class="mt-jot" data-mt-name="jot"><input class="mw-input" type="text" autocomplete="off" aria-label="${e(t.text("workbench.matters.add"))}" placeholder="${e(t.text("workbench.matters.add-placeholder"))}" required><p>${e(t.text("workbench.matters.add-hint"))}</p></form>`;
export function renderMatterEdit(type: "rename" | "ask", id: string, name: string): string {
  const prompt = t.text(type === "ask" ? "workbench.matters.ask-prompt" : "workbench.mainline.rename-item");
  return `<form class="mt-inline" data-mt-name="${type}:${e(id)}"><input class="mw-input" type="text" autocomplete="off" value="${e(name)}" aria-label="${e(prompt)}" placeholder="${e(prompt)}" required>`
    + renderButton({ type: "submit", variant: "primary", size: "sm", label: t.text(type === "ask" ? "workbench.matters.ask-assistant" : "common.control.save") })
    + button(t.text("common.control.cancel"), { "data-mt-cancel-edit": id }, "ghost") + "</form>";
}
