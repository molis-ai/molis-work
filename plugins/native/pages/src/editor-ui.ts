import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Plugin, Selection, Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { freezePagesFocus, pagesFocusKey, releasePagesFrozen, resolvePagesFrozen } from "./focus.js";
import type { PagesFocus } from "./focus.js";
import { acceptedImageFile, safePagesImageSrc, safePagesImageWidth } from "./schema-attrs.js";
import type { PagesAiResult } from "./schema-attrs.js";
import { composing, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scrollChildIntoView } from "./floating.js";
import type { Node } from "prosemirror-model";
import { commentAt, insertImage } from "./commands.js";
import { picturesFor } from "./editor-pictures.js";
import type { PagesPictures } from "./editor-pictures.js";
import { pagesSchema, safePagesColumnShare, safePagesColumnWidth } from "./schema.js";
import { nudgeColumnShare } from "./commands-containers.js";
import { setImageWidth } from "./commands-blocks.js";
import { setColumnWidth } from "./table-edit.js";

// Types shared by the editor entry and its internal views.


export interface PagesEditorHandle {
  readonly view: EditorView;
  /** Takes down what the editor put around itself (the link and comment previews, the popup, its listeners). */
  readonly release: () => void;
  /** Run a writing command on the current selection from outside the editor (the context toolbar); see `PagesCommandPreset`. */
  readonly runCommand?: (command: string, style: string | undefined, preset?: PagesCommandPreset) => Promise<void>;
  /** The tools the context toolbar draws for the selection, with their pressed state. */
  readonly tools: () => PagesToolGroup[];
  /** The person clicked a tool in the toolbar. */
  readonly runTool: (id: string) => void;
  /** Where the selection is on screen, for the toolbar to sit next to. */
  readonly screen: () => { left: number; right: number; top: number; bottom: number };
}

export interface PagesToolItem {
  readonly id: string;
  readonly label: string;
  readonly glyph?: string;
  readonly icon?: string;
  readonly pressed?: boolean;
  readonly opens?: "panel";
}
export interface PagesToolGroup {
  readonly id: string;
  readonly collapse: "never" | "overflow";
  readonly items: readonly PagesToolItem[];
}

/**
 * A command started from outside the editor. The selection is frozen at once; `prepare` then supplies the exact
 * command from the offer the Host prepared, and the result is placed by `mode` after the person accepts it.
 */
export interface PagesCommandPreset {
  readonly mode?: "replace" | "insert_after";
  readonly prepare?: () => Promise<{ command: string; style?: string; text?: string }>;
  readonly title?: string;
  readonly okLabel?: string;
  /** The focus the bar's actions were ranked for; the command runs on its range, and not at all once it changed. */
  readonly localId?: string;
  /** `object`: the command acts on the whole document (整篇), with its current text, whatever is selected. */
  readonly scope?: "object";
}

export interface PagesListItem {
  readonly id: string;
  readonly title: string;
}

export interface PagesEditorMountOptions {
  doc?: unknown;
  onChange?: () => void;
  translate?: (value: string) => string;
  pages?: () => readonly PagesListItem[];
  onOpenPage?: (id: string) => void;
  onComment?: (markId: string) => void;
  runAi?: (input: { command: string; text: string; style?: string }, signal: AbortSignal) => Promise<Pick<PagesAiResult, "text" | "not_shorter" | "items" | "json_invalid" | "truncated">>;
  /** One accepted candidate keeps its request identity through an uncertain save; current gates navigation after the write. */
  onCreateFromAi?: (input: { title: string; text: string; request_id: string }, current: () => boolean) => Promise<void>;
  /** What the person has in hand, whenever it changes (specs/archive/contextual-interaction §4.1); `null` is the page as a whole. */
  onFocus?: (focus: PagesFocus | null) => void;
  /** The tools or their pressed state may have changed (after every transaction); the surface asks `tools()`. */
  onTools?: () => void;
  /** Where the selection is on screen may have changed (a scroll, a resize): the surface reports its focus again. */
  onScreen?: () => void;
  /**
   * Hands the context toolbar a small form to draw under itself (`node: null` takes it down). True when the toolbar took it; false
   * when there is no toolbar to show it (a whole-document action started from the Assistant), and the editor shows it itself.
   */
  openPanel?: (panel: { node: HTMLElement | null; label?: string; onClose?: () => void; keep?: boolean }) => boolean;
  /** Where the document's pictures are kept. */
  pictures?: PagesPictures;
  /** Extra ProseMirror plugins from the embedding surface, added after the editor's own. */
  plugins?: readonly Plugin[];
}

export type Translate = (key: string, args?: TextArgs) => string;

// Small DOM helpers shared by editor overlays and node views.

export const t = (translate: Translate | undefined, key: string, args?: TextArgs): string => (translate ?? uiText.text)(key, args);

export const dsIcon = (name: string): string => svgIcon(name);

export function overlayRoot(): HTMLElement {
  return document.querySelector("[data-pages-stage-workspace]")
    ?? document.querySelector("[data-pages=workbench]")
    ?? document.body;
}

export function field(translate: Translate | undefined, label: string, value: string, type: string) {
  const wrap = document.createElement("label");
  wrap.textContent = t(translate, label);
  const input = document.createElement("input");
  input.className = "mw-input";
  input.type = type;
  input.value = value;
  if (type === "date") input.dataset.mwDate = "";
  wrap.append(input);
  return { label: wrap, input };
}

export function actions(translate: Translate | undefined, ok: () => void, cancel: () => void, okLabel = "pages.editor.ok"): HTMLElement {
  const row = document.createElement("div");
  row.className = "pages-pop-actions";
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "mw-btn mw-btn--ghost";
  dismiss.textContent = t(translate, "pages.action.cancel");
  dismiss.addEventListener("click", cancel);
  const save = document.createElement("button");
  save.type = "button";
  save.className = "mw-btn mw-btn--primary";
  save.textContent = t(translate, okLabel);
  save.addEventListener("click", ok);
  row.append(dismiss, save);
  return row;
}

export function keepSelectedVisible(menu: HTMLElement): void {
  const current = menu.querySelector(".is-on");
  if (!(current instanceof HTMLElement)) return;
  menu.scrollTop = scrollChildIntoView(
    { scrollTop: menu.scrollTop, clientHeight: menu.clientHeight },
    { offsetTop: current.offsetTop, offsetHeight: current.offsetHeight },
  );
}

/** A mousedown handler that keeps the editor's selection and focus where they are. */
export const keepFocus = (event: Event): void => event.preventDefault();

/** A handler that keeps an event from reaching the editor underneath. */
export const keepOut = (event: Event): void => event.stopPropagation();

export function stopEvent(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

/** ProseMirror owns the wrapper element. Preserve the selection on press and
 * activate on click so dragging off the card or opening its menu never follows it. */
export function bindCardAction(node: HTMLElement, activate: () => void) {
  node.tabIndex = 0;
  node.setAttribute("role", "button");
  node.addEventListener("mousedown", keepFocus);
  node.addEventListener("click", activate);
  node.addEventListener("keydown", event => {
    if (composing(event) || (event.key !== "Enter" && event.key !== " ")) return;
    stopEvent(event);
    if (!event.repeat) activate();
  });
}

const transients = new WeakMap<EditorView, Set<() => void>>();

/** Resources belong to the document shown by this view, even when the view itself is reused. */
export function ownPagesTransient(view: EditorView, cleanup: () => void): () => void {
  let resources = transients.get(view);
  if (!resources) { resources = new Set(); transients.set(view, resources); }
  const owned = resources;
  const stop = () => { if (owned.delete(stop)) cleanup(); };
  owned.add(stop);
  return stop;
}

export function endPagesTransients(view: EditorView): void {
  const resources = transients.get(view);
  transients.delete(view);
  if (resources) for (const stop of resources) stop();
}

type Anchor = { from: number; to: number };
type ImageCommit = (state: EditorState, src: string, anchor: Anchor) => Transaction | null;

/**
 * Runs `work` while the place it is for is held, then puts what it gives there. Nothing is put when that place was edited meanwhile; a new
 * document ends both the work and the callback.
 */
export function atHeldPlace<T>(view: EditorView, work: (ended: AbortSignal) => Promise<T>, commit: (state: EditorState, value: T, anchor: Anchor) => Transaction | null, range?: Anchor): void {
  const selection = view.state.selection;
  const token = crypto.randomUUID();
  if (!freezePagesFocus(view, token, range ?? { from: selection.from, to: selection.to }, true)) return;
  const nodeSelection = !range && selection instanceof NodeSelection, ending = new AbortController();
  const stop = ownPagesTransient(view, () => {
    ending.abort();
    if (!view.isDestroyed) releasePagesFrozen(view, token);
  });
  work(ending.signal).then(value => {
    if (ending.signal.aborted || view.isDestroyed) return;
    const anchor = resolvePagesFrozen(view, token);
    stop();
    if (!anchor?.intact) return;
    const selected = nodeSelection && view.state.doc.nodeAt(anchor.from)
      ? NodeSelection.create(view.state.doc, anchor.from)
      : TextSelection.between(view.state.doc.resolve(anchor.from), view.state.doc.resolve(anchor.to));
    const tr = commit(view.state.apply(view.state.tr.setSelection(selected)), value, anchor);
    if (tr) { view.dispatch(tr.scrollIntoView()); view.focus(); }
  }, (error: unknown) => {
    if (ending.signal.aborted) return;
    stop();
    picturesFor(view)?.failed(error);
  });
}

const dataUrlOf = (file: File, ended: AbortSignal) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  ended.addEventListener("abort", () => { if (reader.readyState === 1) reader.abort(); }, { once: true });
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = reader.onabort = () => reject(reader.error ?? new Error("Picture could not be read"));
  reader.readAsDataURL(file);
});

/** Puts a picture file in the document. Its bytes go to the library first, so the document, its saves and a shared room only ever carry the reference. */
export function readPagesImage(view: EditorView, file: File, range?: Anchor, commit: ImageCommit = (state, src) => insertImage(state, src)): void {
  if (view.isDestroyed) return;
  const pictures = picturesFor(view);
  if (!acceptedImageFile(file)) { pictures?.refused(file.name); return; }
  atHeldPlace(view, async ended => { const given = await dataUrlOf(file, ended); return pictures ? pictures.add(given) : given; },
    (state, given, anchor) => { const src = safePagesImageSrc(given); return src ? commit(state, src, anchor) : null; }, range);
}

const popovers = new WeakMap<HTMLElement, () => void>();

export function closePagesPopover(selector: string): void {
  const pop = document.querySelector<HTMLElement>(selector);
  if (pop) { popovers.get(pop)?.(); pop.remove(); }
}

export function pagesPopoverAnchor(view: EditorView, pop: HTMLElement, from: number, to: number) {
  const token = crypto.randomUUID();
  freezePagesFocus(view, token, { from, to }, true);
  let active = true;
  const close = ownPagesTransient(view, () => { active = false; popovers.delete(pop); pop.remove(); if (!view.isDestroyed) releasePagesFrozen(view, token); });
  popovers.set(pop, close);
  return { close, at: () => active && !view.isDestroyed && pop.isConnected ? resolvePagesFrozen(view, token) : null };
}

/** One unchecked task per confirmed item, each item's words as the person left them. */
function actionsNode(items: readonly string[]): Node {
  return pagesSchema.nodes.task_list.create(null, items.map(item =>
    pagesSchema.nodes.task_item.create({ checked: false }, pagesSchema.nodes.paragraph.create(null, pagesSchema.text(item)))));
}

export function applyPagesActions(view: EditorView, token: string, items: readonly string[], mode: "replace" | "insert_after"): boolean {
  const at = resolvePagesFrozen(view, token);
  if (!at?.intact) return false;
  const node = actionsNode(items), end = view.state.doc.resolve(at.to);
  const tr = mode === "replace" ? view.state.tr.replaceWith(at.from, at.to, node)
    : view.state.tr.insert(end.depth === 0 ? at.to : end.after(1), node);
  view.dispatch(tr.setMeta(pagesFocusKey, { release: token }).scrollIntoView());
  view.focus();
  return true;
}

interface CommentPopupPorts {
  onComment?: (id: string) => void;
  pop: HTMLDivElement;
  translate?: (value: string) => string;
  actions(translate: ((value: string) => string) | undefined, save: () => void, cancel: () => void): HTMLElement;
  hidePop(): void;
  showPop(): void;
  anchorPop(from: number, to: number): () => { from: number; to: number; intact: boolean } | null;
  applyComment(view: EditorView, from: number, to: number, text: string, id: string): void;
  placePop(bounds: { left: number; right: number; top: number; bottom: number }, side: "below", label: string): void;
}

export function openEditorComment(view: EditorView, options: CommentPopupPorts): void {
    const found = commentAt(view.state.doc, view.state.selection);
    if (!found) return;
    if (options.onComment) {
      const id = found.id || crypto.randomUUID();
      if (!found.id) view.dispatch(view.state.tr.addMark(found.from, found.to, pagesSchema.marks.comment.create({ id, text: "" })));
      options.hidePop();options.onComment(id);
      return;
    }
    options.showPop();
    const anchor = options.anchorPop(found.from, found.to);
    const area = document.createElement("textarea");
    area.className = "mw-input";
    area.rows = 3;
    const label = t(options.translate, "pages.comments.comments");
    area.placeholder = label;
    area.value = found.text;
    options.pop.append(area, options.actions(options.translate, () => {
      const at = anchor(); if (!at?.intact) return;
      options.applyComment(view, at.from, at.to, area.value, found.id); options.hidePop();
    }, options.hidePop));
    options.placePop(view.coordsAtPos(found.from), "below", label); area.focus();
  }

/** Keep an existing annotation intact; ambiguous or empty blocks need an explicit text selection. */
function markCommentBlock(view: EditorView, index: number): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= view.state.doc.childCount) return null;
  const block = view.state.doc.child(index), ids = new Set<string>();
  let from = -1, to = -1, offset = 0;
  for (let i = 0; i < index; i++) offset += view.state.doc.child(i).nodeSize;
  block.descendants((node, pos) => {
    if (!node.isText) return;
    if (from < 0) from = offset + pos + 1;
    to = offset + pos + node.nodeSize + 1;
    for (const mark of node.marks) if (mark.type === pagesSchema.marks.comment && mark.attrs.id) ids.add(String(mark.attrs.id));
  });
  if (from < 0 || ids.size > 1) return null;
  if (ids.size === 1) return [...ids][0]!;
  if (!view.editable) return null;
  const id = crypto.randomUUID();
  view.dispatch(view.state.tr.addMark(from, to, pagesSchema.marks.comment.create({ id, text: "" })));
  return id;
}

/** Locate the surviving mark by identity; never reattach by matching words. */
export function focusComment(handle: { view: EditorView }, id: string): boolean {
  let from = -1, to = -1;
  handle.view.state.doc.descendants((node, pos) => {
    if (node.isText && node.marks.some(mark => mark.type.name === "comment" && mark.attrs.id === id)) {
      if (from < 0) from = pos;
      to = pos + node.nodeSize;
    }
  });
  if (from < 0) return false;
  handle.view.dispatch(handle.view.state.tr.setSelection(TextSelection.create(handle.view.state.doc, from, to)).scrollIntoView());
  handle.view.focus(); return true;
}

export function commentBlock(handle: { view: EditorView }, index: number): string | null {
  return markCommentBlock(handle.view, index);
}

// The keyboard's way to size what a pointer sizes by its handle (specs/visual-ui-experience VUX-06, VUX-23): with the caret
// in it, Mod-Alt-Shift-← and → narrow and widen a selected image, else the table column or layout column the caret is in,
// the innermost first. The same commands as the handles; the handles name these keys (`aria-keyshortcuts`). The new width is
// read out once through the page's one announcer (`window.molisAnnounce`, said by the host page's polite region), at a limit too.

const STEP = 32;
const box = (el: unknown) => (el instanceof Element ? el.getBoundingClientRect().width : 0);

/** One press: 32 px for an image or a table column, a twentieth of the pair for a layout column. Says the new width. */
const sizeHere = (dir: number, t: Translate): Command => (state, _dispatch, view) => {
  if (!view) return false;
  const { selection: sel } = state, $ = sel.$from, n = pagesSchema.nodes;
  const done = (tr: Transaction | null, said: () => string) => { if (tr) view.dispatch(tr); window.molisAnnounce?.(said()); return true; };
  if (sel instanceof NodeSelection && sel.node.type === n.image) {
    const frame = view.nodeDOM(sel.from) as Element | null, line = box(frame?.parentElement);
    const raw = (safePagesImageWidth(sel.node.attrs.width) || box(frame?.querySelector("img") ?? frame)) + dir * STEP;
    // As with the handle, an image that reaches the line goes back to filling it.
    return done(setImageWidth(state, sel.from, line && raw >= line - 24 ? 0 : raw), () => {
      const width = safePagesImageWidth(view.state.doc.nodeAt(sel.from)?.attrs.width);
      return width ? t("pages.editor-size-keys.width-n-px", { n: width }) : t("pages.editor-size-keys.full-width");
    });
  }
  let d = $.depth;
  while (d > 0 && ![n.table_cell, n.table_header, n.column].includes($.node(d).type)) d--;
  if (!d) return false;
  if ($.node(d).type !== n.column) {
    const width = safePagesColumnWidth($.node(d).attrs.colwidth) || box(view.nodeDOM($.before(d)));
    return done(setColumnWidth(state, $.before(d - 2), $.index(d - 1), width + dir * STEP),
      () => t("pages.editor-size-keys.column-width-n-px", { n: safePagesColumnWidth(view.state.selection.$from.node(d).attrs.colwidth) || Math.round(width) }));
  }
  // A column moves its right edge; the last one moves its left edge, the other way.
  const list = $.node(d - 1), i = $.index(d - 1), pair = Math.min(i, list.childCount - 2), share = (k: number, of = list) => safePagesColumnShare(of.child(k).attrs.width);
  return done(nudgeColumnShare(state, $.before(d - 1), pair, (pair === i ? dir : -dir) * (share(pair) + share(pair + 1)) / 20), () => {
    const now = view.state.selection.$from.node(d - 1);
    let total = 0; now.forEach((column) => { total += safePagesColumnShare(column.attrs.width); });
    return t("pages.editor-size-keys.column-n", { n: Math.round(share(i, now) / total * 100) });
  });
};

export const sizeKeys = (translate?: Translate): Record<string, Command> => {
  const t = translate ?? uiText.text;
  return { "Mod-Alt-Shift-ArrowLeft": sizeHere(-1, t), "Mod-Alt-Shift-ArrowRight": sizeHere(1, t) };
};

/** The keys as `aria-keyshortcuts` names them on this platform, for the handles. */
export const SIZE_KEYS = ["Left", "Right"].map((side) => `${typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control"}+Alt+Shift+Arrow${side}`).join(" ");

/**
 * A sizing handle is a vertical splitter, as the workbench's resizers are: `role=separator` with its value read out, and ← → on
 * the focused handle size what it holds with the same command as the keys, the caret moved there first (`place`; by default
 * into the node at `pos()`). Returns the painter of its value: now, its bounds and the words the keys say.
 */
export function sizeHandle(h: HTMLElement, view: EditorView, pos: () => number | undefined, t?: Translate, place?: (at: number) => Selection) {
  h.setAttribute("role", "separator");
  h.setAttribute("aria-orientation", "vertical");
  h.addEventListener("keydown", (e) => {
    const at = pos(), dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!dir || at == null || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    view.dispatch(view.state.tr.setSelection(place ? place(at) : TextSelection.near(view.state.doc.resolve(at + 1))));
    sizeHere(dir, t ?? uiText.text)(view.state, view.dispatch, view);
    h.focus({ preventScroll: true });
  });
  return (now: number, min: number, max: number, text: string) => {
    for (const [k, v] of [["valuenow", Math.round(now)], ["valuemin", min], ["valuemax", max], ["valuetext", text]]) if (h.getAttribute("aria-" + k) !== String(v)) h.setAttribute("aria-" + k, String(v));
  };
}
