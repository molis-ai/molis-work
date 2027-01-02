import type { PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HomeBlock, HomePieceContent, HomeViewOffer, SurfaceBlockOffer, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { activeUiLocale, escapeHtml as e, format, icon, presentationBlockSubject, renderButton, renderPresentationBlock, renderSwitch, say, sentTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { HomeFigure } from "./figures.js";
import { HOME_WIDTHS, isRemovable, widthOf } from "./layout.js";
import { pieceTools, requestHistory, troubleHtml, type PieceView } from "./pieces.js";

// The home's cells: each block stands in one, on a page of six columns. Every cell has its grip and the edge that changes its width at hand,
// shown where the pointer is, as a document's blocks have. While the person customizes the page they stay shown, and the name opens the look.

const word = (key: string, args: Record<string, string | number> = {}): string => say.text({ owner: "workbench", key,
  args: Object.entries(args).map(([name, value]) => typeof value === "number" ? { name, kind: "number" as const, number: value } : { name, kind: "text" as const, text: value }) });

export interface CellView extends PieceView {
  editing: boolean;
  /** The page is a suggestion to look at: nothing on it can be moved until it is answered. */
  suggested?: boolean;
  /** The block whose look and size are open. */
  open: string | null;
  figures: ReadonlyMap<string, HomeFigure>;
  /** Turns a plugin's own path into one this page may load a picture from. */
  media(pluginId: string, path: string): string;
  /** The document of what a plugin draws itself. */
  frame(pluginId: string, viewId: string): string;
  /** What is being drawn and is not saved yet, by block. */
  drawings: ReadonlyMap<string, HomePieceContent>;
}
/** What stands in a cell. `live` takes the person's hand while it is open: it is drawn in. */
export interface CellContent { title: string; body: string;
  /** The title already says why nothing stands in it. */
  told?: true;
  /** It stands without its name: a line of the page's own, a picture, a note the person gave none. */
  bare?: boolean; defaultRows?: number; piece?: HomePieceContent; live?: boolean;
  /** Said and asked about the block, under it and never inside it: it did not run, or it asks to change something. */
  beside?: string }

const LOOK_KEYS = {
  figure: "workbench.home.look.figure", progress: "workbench.home.look.progress", columns: "workbench.home.look.columns", trend: "workbench.home.look.trend",
  share: "workbench.home.look.share", total: "workbench.home.look.total", list: "workbench.home.look.list", wall: "workbench.home.look.wall", single: "workbench.home.look.single",
} as const satisfies Record<PresentationBlockLook, string>;
export const lookName = (look: PresentationBlockLook) => word(LOOK_KEYS[look]);
const WIDTH_WORDS = { 2: "⅓", 3: "½", 4: "⅔" } as const;

const FIGURE_STATES = {
  disabled: "workbench.home.word.disabled", unoffered: "workbench.home.figure.unoffered", reading: "workbench.home.word.reading",
} as const;

/** Which of its variants the figures are, in their owner's words: without it two sums of one table look the same. Nothing where the title or the unit already says it. */
export function variantOf(read: HomeFigure | undefined, plugin: string, title: string): string {
  if (read?.state !== "ok") return "";
  const chosen = read.answer.choices?.find(({ id }) => id === read.answer.choice)?.label, name = chosen ? variantName(chosen, plugin, read.owner_prefix) : "";
  const unit = "unit" in read.answer && read.answer.unit ? variantName(read.answer.unit, plugin, read.owner_prefix) : "";
  return name === title || name === unit ? "" : name;
}
/** Bound to its owner like the rest of the answer: a word that is not the owner's own is not shown. */
function variantName(label: TextRef, plugin: string, prefix: string): string {
  const words = sentTextOwner(plugin, prefix), bound = words && tryOwnedTextRef(label, words);
  return bound ? say.text(bound) : "";
}

/** A plugin's figures or pictures. One that cannot be shown says why in its place, so the page keeps its shape. */
export function figureHtml(block: Extract<HomeBlock, { kind: "figure" }>, title: string, view: CellView): string {
  const read = view.figures.get(block.id);
  if (!read || read.state === "loading") return `<p class="mw-first-page__quiet">${e(word(FIGURE_STATES.reading))}</p>`;
  return figureBody(read, block.plugin_id, block.look, { title, titled: true, media: path => view.media(block.plugin_id, path) });
}
/** The object behind one picture or line of figures, where its owner names one. */
export const blockSubject = (read: HomeFigure | undefined, place: number) => read?.state === "ok" ? presentationBlockSubject(read.gives, read.answer, place) : undefined;
/** The same wherever a block stands; `titled` when its title is already over it. */
export function figureBody(read: SurfaceBlockResult, plugin: string, look: PresentationBlockLook | undefined, shown: { title: string; titled?: boolean; media(path: string): string }): string {
  const options = { ...shown, locale: activeUiLocale() };
  if (read.state === "disabled" || read.state === "unoffered") return `<p class="mw-first-page__quiet">${e(word(FIGURE_STATES[read.state]))}</p>`;
  if (read.state !== "ok") return renderPresentationBlock({ state: read.state }, undefined, options);
  return renderPresentationBlock({ owner: plugin, owner_prefix: read.owner_prefix, gives: read.gives, answer: read.answer } as Parameters<typeof renderPresentationBlock>[0], look && read.looks.includes(look) ? look : read.looks[0], options);
}

const key = (verb: string, ...parts: (string | number)[]) => ["cell", verb, ...parts.map(part => encodeURIComponent(String(part)))].join(":");
const control = (label: string, name: string, attrs: Record<string, string> = {}) => renderButton({ label, variant: "ghost", size: "sm", attrs: { "data-home-control": name, ...attrs } });

function choice(label: string, field: string, block: HomeBlock, options: readonly (readonly [value: string | number, label: string])[], chosen: string | number): string {
  return `<div class="home-cell__field"><span>${e(label)}</span><span class="mw-toggle-group" role="group" aria-label="${e(label)}">${options.map(([value, text]) =>
    `<button type="button" class="mw-toggle${value === chosen ? " is-current" : ""}" data-home-control="${e(key("set", block.id, field, value))}" aria-pressed="${value === chosen}">${e(text)}</button>`).join("")}</span></div>`;
}
const toggle = (label: string, field: string, block: HomeBlock, on: boolean) =>
  renderSwitch({ label, checked: on, attrs: { "data-home-cell-toggle": field, "data-home-cell-of": block.id } });

/** What can be changed about this block, and nothing that would change nothing. */
function options(block: HomeBlock, blocks: readonly HomeBlock[], view: CellView, { defaultRows, piece }: CellContent): string {
  const read = view.figures.get(block.id), answer = read?.state === "ok" ? read : undefined;
  const looks = block.kind === "plugin" ? choice(word("workbench.home.cell.look"), "form", block, [["", word("workbench.home.layout.style.auto")], ["row", word("workbench.home.look.list")], ["card", word("workbench.home.look.card")]], block.form ?? "")
    : answer && answer.looks.length > 1 ? choice(word("workbench.home.cell.look"), "look", block, answer.looks.map(look => [look, lookName(look)] as const), block.kind === "figure" && block.look && answer.looks.includes(block.look) ? block.look : answer.looks[0]!) : "";
  const prefix = read?.state === "loading" ? read.owner_prefix : answer?.owner_prefix;
  const choices = read?.state === "loading" ? read.choices : answer?.answer.choices;
  const variants = block.kind === "figure" && choices && prefix !== undefined ? `<label class="home-cell__field"><span>${e(word("workbench.home.cell.variant"))}</span><select class="mw-select" data-home-cell-variant="${e(block.id)}">${choices.map(({ id, label }) =>
    `<option value="${e(id)}"${id === (block.choice || answer?.answer.choice) ? " selected" : ""}>${e(variantName(label, block.plugin_id, prefix) || id)}</option>`).join("")}</select></label>` : "";
  const selected = "count" in block ? block.count : undefined;
  const count = defaultRows === undefined ? "" : choice(word("workbench.home.cell.count"), "count", block,
    [...new Set([3, defaultRows, selected ?? defaultRows, 8])].sort((a, b) => a - b).map(value => [value, String(value)] as const), selected ?? defaultRows);
  const framed = block.kind !== "piece" || piece?.kind !== "picture" ? "" : choice(word("workbench.home.picture.height"), "height", block, [["", word("workbench.home.picture.height-own")], ["short", word("workbench.home.picture.height-short")], ["medium", word("workbench.home.picture.height-medium")], ["tall", word("workbench.home.picture.height-tall")]], block.height ?? "")
    + (block.height ? choice(word("workbench.home.picture.fit"), "whole", block, [["", word("workbench.home.picture.fit-fill")], ["true", word("workbench.home.picture.fit-whole")]], block.whole ? "true" : "") : "");
  const own = block.kind === "piece" ? pieceTools(block, piece, view) : block.kind === "text" ? `<textarea class="mw-input home-cell__text" rows="4" data-home-cell-body="${e(block.id)}" aria-label="${e(word("workbench.home.cell.text"))}" placeholder="${e(word("workbench.home.cell.text-hint"))}">\n${e(block.body)}</textarea>` : "";
  return `<div class="home-cell__options">
    <textarea class="mw-input home-cell__name" rows="1" data-home-cell-name="${e(block.id)}" aria-label="${e(word("workbench.home.layout.text-title"))}" placeholder="${e(word("workbench.home.cell.name-hint"))}">\n${e(block.name ?? "")}</textarea>${own}
    ${looks}${variants}${count}${framed}${choice(word("workbench.home.cell.width"), "width", block, HOME_WIDTHS.map(width => [width, width === 6 ? word("workbench.home.cell.width-full") : WIDTH_WORDS[width]] as const), widthOf(block))}
    <div class="home-cell__fields">${toggle(word("workbench.home.layout.text-title"), "untitled", block, !block.untitled)}${toggle(word("workbench.home.cell.tint"), "tinted", block, Boolean(block.tinted))}
      ${isRemovable(block, blocks) ? control(word("workbench.home.layout.remove"), key("remove", block.id)) : ""}</div></div>`;
}

/** One cell. `title` is what the block is called; `rows` how many it opens with, where it has rows. */
export function cellHtml(block: HomeBlock, blocks: readonly HomeBlock[], content: CellContent, view: CellView): string {
  const open = view.editing && view.open === block.id, state = `${block.tinted ? " is-tinted" : ""}${block.untitled ? " is-untitled" : ""}${view.editing ? " is-editing" : ""}${open ? " is-open" : ""}${content.bare || block.untitled ? " is-bare" : ""}`;
  // Outside customizing they are for the pointer alone: a keyboard walks what the page says, and finds them again under 「自定义首页」.
  const still = view.editing ? "" : ' tabindex="-1"';
  const grip = view.suggested ? "" : `<button type="button" class="home-cell__grip" data-home-grip="${e(block.id)}" aria-label="${e(word("workbench.home.cell.move", { name: content.title }))}"${still}>${icon("grip")}</button>`;
  const head = view.editing ? `<div class="home-cell__head">
      <button type="button" class="home-cell__title" data-home-control="${e(key("open", block.id))}" aria-expanded="${open}"><span>${e(content.title)}</span>${icon("chevron-down")}</button>
      ${renderButton({ label: word("workbench.home.cell.put-away"), variant: "ghost", size: "sm", icon: "eye-off", iconOnly: true, className: "home-cell__away", attrs: { "data-home-control": key("hide", block.id), title: word("workbench.home.cell.put-away") } })}</div>${open ? options(block, blocks, view, content) : ""}` : "";
  const read = block.kind === "figure" ? view.figures.get(block.id) : undefined;
  const stale = read?.state === "ok" && read.stale;
  // Remain reachable while the figure itself is inert in the layout editor.
  const retry = stale || read?.state === "unreadable" ? `<p class="mw-first-page__quiet">${stale ? `<span role="status">${e(word("workbench.home.figure.stale"))}</span> ` : ""}${control(word("workbench.home.word.reread"), key("refresh", block.id))}</p>` : "";
  const resize = view.suggested ? "" : `<button type="button" class="home-cell__resize" data-home-resize="${e(block.id)}" aria-label="${e(word("workbench.home.cell.resize", { name: content.title }))}"${still}></button>`;
  return `<div class="home-cell${state}" data-home-cell="${e(block.id)}" data-home-width="${widthOf(block)}">${grip}${head}<div class="home-cell__body"${view.editing && !content.live ? " inert" : ""}>${content.body || (view.editing && !content.told && !content.beside && !(content.piece?.kind === "page" && open) ? `<p class="mw-first-page__quiet">${e(word("workbench.home.cell.nothing-yet"))}</p>` : "")}</div>${content.beside ?? ""}${retry}${resize}</div>`;
}

export interface EditBarView {
  canUndo: boolean; custom: boolean; hiddenRows: number; pending: "save" | "read" | null;
  /** The last step was taken back, so the way back from here is forward. */
  undone: boolean;
  /** Asking for an arrangement, which is said in the workbench's input: that it is thought about, or why nothing came of it. */
  asking: { busy: boolean; queued?: boolean; returned?: readonly string[]; removed?: readonly string[]; trouble?: string; fault?: string };
  proposal?: { why: string; changes: readonly string[] };
}

/** The suggestion on the page, over it: why, each change with a way to leave it out, and the two answers. */
const proposalBar = ({ why, changes }: NonNullable<EditBarView["proposal"]>): string =>
  `<div class="home-edit is-proposal" data-home-cell="edit-bar" role="group" aria-label="${e(word("workbench.home.ask.title"))}"><p class="home-edit__why" role="status">${e(why)}</p><div class="home-ask__changes">${changes.map((change, index) =>
    `<span class="home-ask__change">${e(change)}<button type="button" data-home-control="ask:leave:${index}" aria-label="${e(word("workbench.home.ask.leave-out", { name: change }))}">${icon("x")}</button></span>`).join("")}</div><div class="home-edit__acts">${
    control(word("workbench.home.ask.drop"), "ask:drop")}${renderButton({ label: word("workbench.home.ask.agree"), variant: "primary", size: "sm", attrs: { "data-home-control": "ask:agree" } })}</div></div>`;

const askLine = ({ busy, queued, returned, removed, trouble, fault }: EditBarView["asking"]): string => busy || trouble || returned?.length || removed?.length ? `<div class="home-ask" data-home-cell="ask">${
  busy ? `<span role="status"><span class="mw-spinner" aria-hidden="true"></span>${e(word("workbench.home.ask.busy"))}</span>${control(word("workbench.home.ask.stop"), "ask:stop")}` : ""}${queued ? `<span role="status">${e(word("workbench.home.ask.queued"))}</span>` : ""}${trouble ? troubleHtml(trouble, fault) : ""}${requestHistory(returned)}${requestHistory(removed, true)}</div>` : "";

/** What stands over the page while it is being customized: a suggestion to answer, or that one is being thought about. */
export const overPage = (state: EditBarView): string => (state.proposal ? proposalBar(state.proposal) : "") + askLine(state.asking);

/** The page's own line while it is being customized: how to, what went wrong, the ways back and the way out. It takes the place of the line that is there at rest, so nothing under it moves. */
export function editBar(state: EditBarView): string {
  if (state.proposal) return "";
  const said = state.pending ? `<span role="alert">${e(word("workbench.home.edit.check-first"))}</span>${control(word(state.pending === "save" ? "workbench.home.edit.save-again" : "workbench.home.layout.reload"), "layout:save-again")}` : `<span class="home-edit__how" title="${e(word("workbench.home.edit.how"))}">${e(word("workbench.home.edit.how"))}</span>`;
  const undo = state.pending === "save" ? control(word("workbench.home.layout.abandon"), "layout:abandon")
    : state.canUndo && !state.pending ? control(word(state.undone ? "workbench.home.layout.redo" : "workbench.home.layout.undo"), "layout:undo") : "";
  const acts = (state.hiddenRows ? control(word("workbench.home.layout.restore-hidden-rows", { count: state.hiddenRows }), "layout:row-reset-hidden") : "")
    + undo + (state.custom ? renderButton({ label: word("workbench.home.layout.reset"), variant: "ghost", size: "sm", disabled: Boolean(state.pending), attrs: { "data-home-control": "layout:reset" } }) : "");
  return `<div class="home-edit" role="toolbar" aria-label="${e(word("workbench.home.layout.title"))}"><div class="home-edit__said">${said}</div>${acts ? `<div class="home-edit__acts">${acts}</div>` : ""}${
    renderButton({ label: word("workbench.home.layout.done"), variant: "primary", size: "sm", attrs: { "data-home-control": "layout:done" } })}</div>`;
}

/** A small likeness of the look: what the person picks looks like what they get. */
type OwnTile = "text" | "picture" | "ink" | "page" | "view";
const MINIATURES: Readonly<Record<PresentationBlockLook | OwnTile, string>> = {
  figure: "<b>24</b>", total: "<b>206</b>", progress: '<b>¾</b><i style="--w:75%"></i>', columns: '<q style="--h:62%"></q><q style="--h:46%"></q><q style="--h:92%"></q>',
  trend: '<svg viewBox="0 0 80 44" preserveAspectRatio="none"><path d="M0 34C16 30 24 36 40 22S64 8 80 12"/></svg>', share: '<u style="--g:5"></u><u style="--g:3"></u><u style="--g:2"></u>',
  list: "<s></s><s></s><s></s>", wall: "<em></em><em></em><em></em>", single: "<em></em>", text: '<s style="--w:70%"></s><s></s><s style="--w:52%"></s>', picture: "<em></em>", page: icon("sparkles"), view: icon("package"),
  ink: '<svg viewBox="0 0 80 44" preserveAspectRatio="none"><path d="M4 30C14 4 24 4 26 20S34 42 44 24 60 6 76 22"/></svg>',
};
/** Before the figures are read only what nearly any of them can take is offered; the rest is under the block's own look once it stands. */
const FIRST_LOOKS = { value: ["figure"], series: ["columns", "list"], media: ["wall", "single"] } as const satisfies Record<SurfaceBlockOffer["gives"], readonly PresentationBlockLook[]>;
/** The looks an offered block is shown by, its owner's own first one among them. */
export const firstLooks = (offer: SurfaceBlockOffer): readonly PresentationBlockLook[] => offer.look && !(FIRST_LOOKS[offer.gives] as readonly string[]).includes(offer.look) ? [offer.look, ...FIRST_LOOKS[offer.gives]] : FIRST_LOOKS[offer.gives];
const tile = (look: PresentationBlockLook | OwnTile, label: string, name: string) =>
  `<button type="button" class="home-add__tile" data-home-control="${e(name)}"><span class="home-add__mini" data-look="${look}" aria-hidden="true">${MINIATURES[look]}</span><span>${e(label)}</span></button>`;

export interface AddView {
  hidden: readonly { id: string; title: string }[];
  /** What has a place on the page and nothing to show in it yet. */
  waiting: readonly string[];
  /** `null` while what the plugins offer is being read, `"unread"` when it could not be. */
  offers: readonly SurfaceBlockOffer[] | null | "unread";
  /** What the plugins draw themselves. */
  views: readonly HomeViewOffer[];
  ownerName(pluginId: string): string;
  /** What became of the pictures the person last put here. */
  said?: { text: string; failed: boolean } | null;
  /** A block about one object, waiting for the person to pick which. */
  picking: { offer: SurfaceBlockOffer; look: PresentationBlockLook; found: readonly { id: string; label: string }[];
    /** There are more than the page has read, so one can be looked for by name. */
    more: boolean; failed?: boolean; searched?: boolean } | null;
}

/** What can be put on the page, at its foot: what was put away, the person's own, then each plugin's declared figures and pictures. */
export function addPanel(view: AddView): string {
  const offers = view.offers === "unread" ? [] : view.offers ?? [];
  const group = (name: string, body: string) => `<section class="home-add__group"><h3>${e(name)}</h3>${body}</section>`;
  const owners = [...new Set([...offers, ...view.views].map(offer => offer.plugin_id))];
  const away = view.hidden.length ? group(word("workbench.home.add.put-away"), `<div class="home-add__away">${view.hidden.map(({ id, title }) =>
    renderButton({ label: title, variant: "secondary", size: "sm", icon: "plus", attrs: { "data-home-control": key("show", id) } })).join("")}</div>`) : "";
  const plugins = owners.map(owner => {
    const mine = offers.filter(offer => offer.plugin_id === owner), picking = view.picking?.offer.plugin_id === owner ? view.picking : null;
    const tiles = mine.flatMap(offer => firstLooks(offer).map(look =>
      tile(look, FIRST_LOOKS[offer.gives].length > 1 ? `${say.text(offer.title)} · ${lookName(look)}` : say.text(offer.title), ["add", "figure", ...[offer.plugin_id, offer.block_id, look].map(encodeURIComponent)].join(":")))).join("")
      + view.views.filter(offer => offer.plugin_id === owner).map(offer => tile("view", offer.title, ["add", "view", ...[owner, offer.view_id].map(encodeURIComponent)].join(":"))).join("");
    const pick = picking ? `<div class="home-add__pick" role="group" aria-label="${e(word("workbench.home.add.which", { name: say.text(picking.offer.title) }))}"><p>${e(word("workbench.home.add.which", { name: say.text(picking.offer.title) }))}</p>${
      picking.found.map(({ id, label }) => renderButton({ label, variant: "secondary", size: "sm", attrs: { "data-home-control": "add:about:" + encodeURIComponent(id) } })).join("")}${
      picking.found.length ? "" : `<span class="mw-first-page__quiet" role="status">${e(word(picking.failed ? "workbench.home.word.unreadable" : picking.searched ? "workbench.home.add.none-found" : "workbench.home.add.none-to-show"))}</span>`}${
      picking.more ? `<input class="mw-input" type="search" data-home-pick-query aria-label="${e(word("workbench.home.add.find"))}" placeholder="${e(word("workbench.home.add.find"))}">` : ""}</div>` : "";
    return group(view.ownerName(owner), `<div class="home-add__tiles">${tiles}</div>${pick}`);
  }).join("");
  return `<section class="home-add" data-home-cell="add-panel"><h2>${e(word("workbench.home.add.title"))}</h2>${away}<div class="home-add__groups">${
    group(word("workbench.home.add.own"), `<div class="home-add__tiles">${tile("picture", word("workbench.home.add.picture"), "add:picture")}${tile("text", word("workbench.home.add.text"), "add:text")}${tile("ink", word("workbench.home.add.ink"), "add:ink")}${tile("page", word("workbench.home.add.page"), "add:page")}</div>${
      view.said ? `<p class="home-add__said" role="${view.said.failed ? "alert" : "status"}">${e(view.said.text)}</p>` : ""}`)}${
    plugins}${view.offers === null ? `<p class="mw-first-page__quiet">${e(word("workbench.home.word.reading"))}</p>` : view.offers === "unread" ? `<p class="mw-first-page__quiet" role="alert">${e(word("workbench.home.add.unread"))} ${control(word("workbench.home.retry"), "add:read-again")}</p>` : ""}</div>${
    view.waiting.length ? `<p class="home-add__waiting">${e(word("workbench.home.add.waiting", { names: format.list.text([...view.waiting]) }))}</p>` : ""}</section>`;
}
