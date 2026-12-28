import { Node } from "prosemirror-model";
import { Decoration, DecorationSet, EditorView, ViewMutationRecord } from "prosemirror-view";
import { SIZE_KEYS, actions, bindCardAction, closePagesPopover, dsIcon, field, keepFocus, keepOut, overlayRoot, pagesPopoverAnchor, sizeHandle, t } from "./editor-ui.js";
import type { PagesEditorMountOptions, Translate } from "./editor-ui.js";
import { composing, placeOverlay } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { flipTaskAt, nudgeColumnShare, setBookmarkTitle, setImageCaption, setImageWidth, setToggleOpen } from "./commands.js";
import { PAGES_CODE_LANGUAGES, bookmarkLabel, calloutIconFor, imageAlt, linkClickOpens, safePagesBookmarkTitle, safePagesCalloutTone, safePagesHref, safePagesImageCaption, safePagesImageSrc, safePagesImageWidth, safePagesLanguage } from "./schema-attrs.js";
import { setColumnWidth } from "./table-edit.js";
import { onPictureArrived } from "./editor-pictures.js";
import type { PagesPictures } from "./editor-pictures.js";
import { adjustedColumnShares, pagesSchema, safePagesColumnShare, safePagesColumnWidth } from "./schema.js";
import type { CopyLabels } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { NodeSelection, Plugin, PluginKey } from "prosemirror-state";
import { highlightRanges } from "./code-highlight.js";

// Reference, task, and event cards with their anchored editing popovers.


const CARD_LOOK = { ref: ["link", "pages.editor.choose-a-page"], task: ["clipboard", "pages.editor.task"], event: ["calendar", "pages.editor.event"] } as const;

export function cardNodeView(kind: "ref" | "task" | "event", node: Node, view: EditorView, getPos: () => number | undefined, options: PagesEditorMountOptions) {
  const translate = options.translate;
  const dom = document.createElement("article");
  const words = () => {
    const { title, status, due, at } = node.attrs;
    const key = kind === "ref" ? "pages.editor.page-mention" : "pages.editor.no-date";
    const task = kind === "task" ? statusLabel(String(status), translate) : null;
    const subtitle = task && due ? t(translate, "pages.editor.task-status-date", { status: task, date: { kind: "date", at: String(due), style: "date" } })
      : task ?? (kind === "event" && at ? t(translate, "pages.editor.event-date", { date: { kind: "date", at: String(at), style: "date" } }) : t(translate, key));
    const heading = dom.querySelector("strong"), line = dom.querySelector(".pages-card-body > span");
    if (heading && !title) heading.textContent = t(translate, kind === "ref" && node.attrs.page_id ? "pages.doc.untitled" : CARD_LOOK[kind][1]);
    if (line) line.textContent = subtitle;
  };
  const paint = (current: Node) => {
    node = current;
    const { title, status, description } = current.attrs;
    // One card for all three: the mark, the title (or what to fill in), and one line under it; a task adds its note.
    dom.className = "pages-card pages-card--" + kind + (kind === "task" ? " is-" + String(status || "todo") : "");
    dom.innerHTML = `<span class="pages-card-mark">${dsIcon(CARD_LOOK[kind][0])}</span><span class="pages-card-body"><strong class="${title ? "" : "is-placeholder"}">${escapeHtml(String(title || ""))}</strong><span></span>${kind === "task" && description ? `<p>${escapeHtml(String(description))}</p>` : ""}</span>`;
    words();
  };
  paint(node);
  bindCardAction(dom, () => {
    const pos = getPos();
    if (pos == null) return;
    if (kind === "ref") {
      if (node.attrs.page_id) options.onOpenPage?.(String(node.attrs.page_id));
      else pickPage(view, pos, node, options);
      return;
    }
    editCard(kind, view, pos, node, options);
  });
  return {
    dom,
    ignoreMutation: () => true,
    update(next: Node) {
      if (next.type !== node.type) return false;
      paint(next);
      return true;
    },
  };
}

function statusLabel(status: string, translate: Translate | undefined): string {
  return t(translate, status === "doing" ? "pages.editor.doing" : status === "done" ? "pages.editor.done" : "pages.editor.todo");
}

function pickPage(view: EditorView, pos: number, node: Node, options: PagesEditorMountOptions): void {
  closePagesPopover(".pages-pop[data-open=ref]");
  const pages = options.pages?.() ?? [];
  const pop = document.createElement("div");
  pop.className = "pages-pop";
  pop.dataset.open = "ref";
  const scope = pagesPopoverAnchor(view, pop, pos, pos + node.nodeSize);
  if (!pages.length) {
    const empty = document.createElement("p");
    empty.textContent = t(options.translate, "pages.list.no-match");
    pop.append(empty);
  }
  pages.forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pages-slash-item";
    button.innerHTML = `<span class="pages-slash-icon">${dsIcon("note")}</span><strong>${escapeHtml(item.title || t(options.translate, "pages.doc.untitled"))}</strong>`;
    button.addEventListener("click", () => {
      const at = scope.at(); if (!at?.intact) return;
      view.dispatch(view.state.tr.setNodeMarkup(at.from, undefined, { ...view.state.doc.nodeAt(at.from)?.attrs, page_id: item.id, title: item.title }));
      scope.close();
    });
    pop.append(button);
  });
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "mw-btn mw-btn--ghost";
  cancel.textContent = t(options.translate, "pages.action.cancel");
  cancel.addEventListener("click", scope.close);
  pop.append(cancel);
  overlayRoot().append(pop);
  placeOverlay(pop, view.coordsAtPos(pos), "below");
}

function editCard(kind: "task" | "event", view: EditorView, pos: number, node: Node, options: PagesEditorMountOptions): void {
  closePagesPopover(".pages-pop[data-open=card]");
  const pop = document.createElement("div");
  pop.className = "pages-pop";
  pop.dataset.open = "card";
  const scope = pagesPopoverAnchor(view, pop, pos, pos + node.nodeSize);
  const title = field(options.translate, "pages.editor.title", String(node.attrs.title || ""), "text");
  pop.append(title.label);
  // What the card's own fields say, written with its title when confirmed.
  let read: () => Record<string, string>;
  if (kind === "task") {
    const description = field(options.translate, "pages.editor.description", String(node.attrs.description || ""), "text");
    const status = document.createElement("label");
    status.textContent = t(options.translate, "pages.editor.status");
    const select = document.createElement("select");
    select.className = "mw-select";
    [["todo", "pages.editor.todo"], ["doing", "pages.editor.doing"], ["done", "pages.editor.done"]].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = t(options.translate, label);
      if (node.attrs.status === value) option.selected = true;
      select.append(option);
    });
    status.append(select);
    const due = field(options.translate, "pages.editor.due-date", String(node.attrs.due || ""), "date");
    pop.append(description.label, status, due.label);
    read = () => ({ description: description.read(), status: select.value, due: due.read() });
  } else {
    const date = field(options.translate, "pages.editor.date", String(node.attrs.at || ""), "date");
    pop.append(date.label);
    read = () => ({ at: date.read() });
  }
  pop.append(actions(options.translate, () => {
    const at = scope.at(); if (!at?.intact) return;
    view.dispatch(view.state.tr.setNodeMarkup(at.from, undefined, { ...view.state.doc.nodeAt(at.from)?.attrs, title: title.read(), ...read() }));
    scope.close();
  }, scope.close));
  overlayRoot().append(pop);
  window.molisEnhanceDateInputs?.(pop);
  placeOverlay(pop, view.coordsAtPos(pos), "below");
  title.input.focus();
}

// Node views for document layout, containers, and inline references.


function bindResizeDrag(handle: HTMLElement, onStart: (startX: number) => { move: (ev: PointerEvent) => void; up: (ev: PointerEvent) => void; cancel: () => void }) {
  let stopDrag: (() => void) | undefined;
  handle.addEventListener("mousedown", keepFocus);
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    stopDrag?.();
    const handlers = onStart(event.clientX);
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (stopDrag === cleanup) stopDrag = undefined;
    };
    const move = (ev: PointerEvent) => handlers.move(ev);
    const cancel = () => { cleanup(); handlers.cancel(); };
    const up = (ev: PointerEvent) => { cleanup(); handlers.up(ev); };
    stopDrag = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });
  return () => stopDrag?.();
}

export function columnNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate?: Translate) {
  let current = node;
  const dom = document.createElement("div");
  dom.className = "pages-column";
  dom.dataset.pagesColumn = "1";
  const content = document.createElement("div");
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "pages-column-resize";
  handle.setAttribute("aria-keyshortcuts", SIZE_KEYS);
  const value = sizeHandle(handle, view, getPos, (key, args) => t(translate, key, args));
  const paint = () => {
    const pos = getPos(), own = safePagesColumnShare(current.attrs.width);
    let all = 0;
    if (pos != null) view.state.doc.resolve(pos).parent.forEach((column) => { all += safePagesColumnShare(column.attrs.width); });
    const n = all ? Math.round(own / all * 100) : 100;
    dom.dataset.pagesColumnShare = String(own);
    value(n, 0, 100, t(translate, "pages.editor-size-keys.column-n", { n }));
  };
  const stopDrag = bindResizeDrag(handle, (startX) => {
    const next = dom.nextElementSibling;
    const parent = dom.parentElement, before = parent?.style.gridTemplateColumns ?? "";
    const restore = () => { if (parent) parent.style.gridTemplateColumns = before; };
    const pair = dom.getBoundingClientRect().width + (next instanceof HTMLElement ? next.getBoundingClientRect().width : 0);
    return {
      move(ev) {
        const list = dom.parentElement;
        if (!(list instanceof HTMLElement) || !(next instanceof HTMLElement) || pair <= 0) return;
        const left = safePagesColumnShare(current.attrs.width);
        const right = safePagesColumnShare(Number(next.dataset.pagesColumnShare || 1));
        const sum = left + right;
        const [nextLeft, nextRight] = adjustedColumnShares(left, right, ((ev.clientX - startX) / pair) * sum);
        const tracks = [...list.children].map((child) => {
          if (child === dom) return `${nextLeft}fr`;
          if (child === next) return `${nextRight}fr`;
          return `${safePagesColumnShare((child as HTMLElement).dataset.pagesColumnShare)}fr`;
        });
        list.style.gridTemplateColumns = tracks.join(" ");
      },
      cancel: restore,
      up(ev) {
        restore();
        const pos = getPos();
        if (pos == null || pair <= 0 || !next || dom.nextElementSibling !== next) return;
        const $pos = view.state.doc.resolve(pos);
        if ($pos.parent.type !== pagesSchema.nodes.column_list || $pos.index() + 1 >= $pos.parent.childCount) return;
        const left = safePagesColumnShare($pos.parent.child($pos.index()).attrs.width);
        const right = safePagesColumnShare($pos.parent.child($pos.index() + 1)?.attrs.width);
        const tr = nudgeColumnShare(view.state, $pos.before($pos.depth), $pos.index(), ((ev.clientX - startX) / pair) * (left + right));
        if (tr) view.dispatch(tr);
      },
    };
  });
  handle.setAttribute("aria-label", t(translate, "pages.editor.resize-column"));
  paint();
  dom.append(content, handle);
  return {
    dom,
    contentDOM: content,
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.target === handle || mutation.target === dom,
    destroy: stopDrag,
    update(next: Node) {
      if (next.type !== current.type) return false;
      current = next;
      paint();
      return true;
    },
  };
}

export function cellNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate?: Translate) {
  let current = node;
  const dom = document.createElement(node.type.name === "table_header" ? "th" : "td");
  const content = document.createElement("div");
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "pages-col-resize";
  handle.setAttribute("aria-keyshortcuts", SIZE_KEYS);
  const value = sizeHandle(handle, view, getPos, (key, args) => t(translate, key, args));
  // Without its own width a column is as wide as it is drawn, read again when the handle is reached.
  const read = () => {
    const n = safePagesColumnWidth(current.attrs.colwidth) || Math.round(dom.getBoundingClientRect().width);
    value(n, safePagesColumnWidth(1), safePagesColumnWidth(1e9), t(translate, "pages.editor-size-keys.column-width-n-px", { n }));
  };
  handle.addEventListener("focus", read);
  handle.setAttribute("aria-label", t(translate, "pages.editor.resize-column-width"));
  read();
  const paint = () => {
    const width = safePagesColumnWidth(current.attrs.colwidth);
    if (width) {
      dom.style.width = width + "px";
      dom.dataset.pagesColwidth = String(width);
    } else {
      dom.style.width = "";
      delete dom.dataset.pagesColwidth;
    }
    read();
  };
  const stopDrag = bindResizeDrag(handle, (startX) => {
    const startWidth = dom.getBoundingClientRect().width;
    const column = dom.cellIndex;
    const table = dom.closest("table");
    const cells = table ? [...table.rows].map((row) => row.cells[column]).filter((cell) => cell != null) : [dom];
    const restore = () => cells.forEach(cell => {
      const width = safePagesColumnWidth(cell.dataset.pagesColwidth);
      cell.style.width = width ? width + "px" : "";
    });
    return {
      move(ev) {
        const next = safePagesColumnWidth(startWidth + ev.clientX - startX) + "px";
        cells.forEach((cell) => { cell.style.width = next; });
      },
      cancel: restore,
      up(ev) {
        restore();
        const pos = getPos();
        if (pos == null) return;
        const $pos = view.state.doc.resolve(pos);
        if ($pos.parent.type !== pagesSchema.nodes.table_row || $pos.depth < 2) return;
        const tr = setColumnWidth(view.state, $pos.before($pos.depth - 1), $pos.index(), startWidth + ev.clientX - startX);
        if (tr) view.dispatch(tr);
      },
    };
  });
  paint();
  dom.append(content, handle);
  return {
    dom,
    contentDOM: content,
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.target === handle || mutation.target === dom,
    destroy: stopDrag,
    update(next: Node) {
      if (next.type !== current.type) return false;
      current = next;
      paint();
      return true;
    },
  };
}

export function taskNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate?: Translate) {
  const dom = document.createElement("li");
  dom.className = "pages-task-item" + (node.attrs.checked ? " is-checked" : "");
  const box = document.createElement("input");
  box.type = "checkbox";
  const label = (task: Node) => box.setAttribute("aria-label", task.textContent || t(translate, "pages.editor.task"));
  label(node);
  box.checked = Boolean(node.attrs.checked);
  box.addEventListener("mousedown", keepFocus);
  // The browser toggles the input just before click. Dispatch once, after that native toggle.
  box.addEventListener("click", (event) => {
    const pos = getPos();
    const tr = view.editable && pos != null ? flipTaskAt(view.state, pos) : null;
    if (!tr) { event.preventDefault(); return; }
    view.dispatch(tr);
  });
  const content = document.createElement("div");
  content.className = "pages-task-content";
  dom.append(box, content);
  return {
    dom,
    contentDOM: content,
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.target !== content && !content.contains(mutation.target),
    update(next: Node) {
      if (next.type !== node.type) return false;
      box.checked = Boolean(next.attrs.checked);
      label(next);
      dom.classList.toggle("is-checked", Boolean(next.attrs.checked));
      node = next;
      return true;
    },
  };
}

export function toggleNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate?: Translate) {
  const dom = document.createElement("div");
  dom.className = "pages-toggle" + (node.attrs.open ? " is-open" : "");
  const caret = document.createElement("button");
  caret.type = "button";
  caret.className = "pages-toggle-caret";
  caret.innerHTML = dsIcon("chevron-right");
  caret.setAttribute("aria-label", t(translate, "pages.editor.toggle-2"));
  caret.setAttribute("aria-expanded", String(Boolean(node.attrs.open)));
  caret.addEventListener("mousedown", keepFocus);
  caret.addEventListener("click", () => {
    const pos = getPos();
    if (pos == null) return;
    const tr = setToggleOpen(view.state, pos);
    if (tr) view.dispatch(tr);
  });
  const body = document.createElement("div");
  body.className = "pages-toggle-body";
  dom.append(caret, body);
  return {
    dom,
    contentDOM: body,
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.target !== body && !body.contains(mutation.target),
    update(next: Node) {
      if (next.type !== node.type) return false;
      node = next;
      dom.classList.toggle("is-open", Boolean(next.attrs.open));
      caret.setAttribute("aria-expanded", String(Boolean(next.attrs.open)));
      return true;
    },
  };
}

export function calloutNodeView(
  node: Node,
  getPos: () => number | undefined,
  translate: Translate | undefined,
  onPick: (pos: number, anchor: HTMLElement) => void,
) {
  const dom = document.createElement("aside");
  const mark = document.createElement("button");
  mark.type = "button";
  mark.className = "pages-callout-mark";
  mark.dataset.pagesCalloutPick = "1";
  const label = t(translate, "pages.editor.change-icon-or-colour");
  mark.setAttribute("aria-label", label); mark.title = label;
  mark.addEventListener("mousedown", keepFocus);
  mark.addEventListener("click", (event) => {
    event.preventDefault();
    const pos = getPos();
    if (pos !== undefined) onPick(pos, mark);
  });
  const body = document.createElement("div");
  body.className = "pages-callout-body";
  const paint = (current: Node) => {
    node = current;
    dom.className = "pages-callout";
    dom.dataset.pagesCallout = safePagesCalloutTone(current.attrs.tone);
    mark.innerHTML = dsIcon(calloutIconFor(current.attrs.icon, current.attrs.tone));
  };
  paint(node);
  dom.append(mark, body);
  return {
    dom,
    contentDOM: body,
    ignoreMutation: (mutation: ViewMutationRecord) => mutation.target !== body && !body.contains(mutation.target),
    update(next: Node) {
      if (next.type !== node.type) return false;
      paint(next);
      return true;
    },
  };
}

export function mentionNodeView(node: Node, options: PagesEditorMountOptions) {
  const dom = document.createElement("span");
  dom.className = "pages-mention";
  const name = (current: Node) => "@" + String(current.attrs.title || t(options.translate, "pages.doc.untitled"));
  dom.textContent = name(node);
  bindCardAction(dom, () => {
    if (node.attrs.page_id) options.onOpenPage?.(String(node.attrs.page_id));
  });
  return {
    dom,
    ignoreMutation: () => true,
    update(next: Node) {
      if (next.type !== node.type) return false;
      node = next;
      const label = name(next);
      if (dom.textContent !== label) dom.textContent = label;
      return true;
    },
  };
}

export function calendarNodeView() {
  const dom = document.createElement("div");
  dom.className = "pages-calendar";
  return {
    dom,
    ignoreMutation: () => true,
    update() {
      return true;
    },
  };
}

export function tocNodeView() {
  const dom = document.createElement("nav");
  dom.className = "pages-toc";
  dom.setAttribute("data-pages-toc", "1");
  return {
    dom,
    ignoreMutation: () => true,
    update() {
      return true;
    },
  };
}

// Media node views and the code-highlighting plugin they use.
// The type brings `window.molisCopy`, which the workbench page provides; nothing of the package is bundled.

const codeHighlightKey = new PluginKey<DecorationSet>("pages-code-highlight");

export function bookmarkNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate?: Translate) {
  let current = node;
  let selected = false;
  const frame = document.createElement("div");
  frame.className = "pages-bookmark";
  frame.contentEditable = "false";
  const titleInput = document.createElement("textarea");
  titleInput.rows = 1;
  titleInput.dataset.fit = "";
  titleInput.setAttribute("aria-label", t(translate, "pages.editor.name"));
  titleInput.className = "pages-bookmark-title";
  const titleText = document.createElement("strong");
  const url = document.createElement("a");
  url.target = "_blank";
  url.rel = "noreferrer noopener";
  const shownTitle = () => {
    const href = safePagesHref(current.attrs.href);
    return safePagesBookmarkTitle(current.attrs.title) || bookmarkLabel(href) || t(translate, "pages.editor.link");
  };
  const paintWords = () => {
    titleInput.placeholder = t(translate, "pages.editor.name");
    const title = shownTitle(), target = safePagesHref(current.attrs.href) || title;
    if (titleText.textContent !== title) titleText.textContent = title;
    if (url.textContent !== target) url.textContent = target;
  };
  const paint = () => {
    const href = safePagesHref(current.attrs.href);
    paintWords();
    titleInput.hidden = !selected;
    titleText.hidden = selected;
    if (document.activeElement !== titleInput) titleInput.value = shownTitle();
    if (href) url.href = href;
    else url.removeAttribute("href");
  };
  titleInput.addEventListener("mousedown", keepOut);
  titleInput.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.shiftKey && !composing(event)) {
      event.preventDefault();
      view.focus();
    }
  });
  titleInput.addEventListener("input", () => {
    const pos = getPos();
    if (pos == null) return;
    const tr = setBookmarkTitle(view.state, pos, titleInput.value);
    if (tr) view.dispatch(tr);
  });
  titleInput.addEventListener("blur", () => {
    titleInput.value = shownTitle();
  });
  url.addEventListener("click", (event) => {
    const href = safePagesHref(current.attrs.href);
    if (!href || !linkClickOpens(event)) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    window.open(href, "_blank", "noopener,noreferrer");
  });
  frame.append(titleInput, titleText, url);
  paint();
  paintWords();
  return {
    dom: frame,
    ignoreMutation: () => true,
    selectNode() {
      selected = true;
      frame.classList.add("is-selected");
      paint();
    },
    deselectNode() {
      selected = false;
      frame.classList.remove("is-selected");
      paint();
    },
    update(next: Node) {
      if (next.type !== current.type) return false;
      current = next;
      paint();
      return true;
    },
  };
}

export function imageNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate?: Translate, pictures?: PagesPictures) {
  let current = node;
  let selected = false;
  const frame = document.createElement("div");
  frame.className = "pages-image-frame";
  frame.contentEditable = "false";
  const media = document.createElement("div");
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "pages-image-resize";
  handle.setAttribute("aria-keyshortcuts", SIZE_KEYS);
  const value = sizeHandle(handle, view, getPos, (key, args) => t(translate, key, args), (at) => NodeSelection.create(view.state.doc, at));
  // An image without its own width fills its line, and says so.
  const read = () => {
    const n = safePagesImageWidth(current.attrs.width);
    value(n || (media.querySelector("img") ?? frame).getBoundingClientRect().width, safePagesImageWidth(1), safePagesImageWidth(1e9),
      n ? t(translate, "pages.editor-size-keys.width-n-px", { n }) : t(translate, "pages.editor-size-keys.full-width"));
  };
  handle.addEventListener("focus", read);
  handle.setAttribute("aria-label", t(translate, "pages.editor.resize-width"));
  read();
  const caption = document.createElement("textarea");
  caption.rows = 1;
  caption.dataset.fit = "";
  caption.setAttribute("aria-label", t(translate, "pages.editor.caption"));
  caption.className = "pages-image-caption";
  caption.placeholder = t(translate, "pages.editor.caption");
  caption.addEventListener("mousedown", keepOut);
  caption.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.shiftKey && !composing(event)) {
      event.preventDefault();
      view.focus();
    }
  });
  caption.addEventListener("input", () => {
    const pos = getPos();
    if (pos == null) return;
    const tr = setImageCaption(view.state, pos, caption.value);
    if (tr) view.dispatch(tr);
  });
  caption.addEventListener("blur", () => {
    caption.value = safePagesImageCaption(current.attrs.caption);
  });
  const syncCaption = () => {
    const text = safePagesImageCaption(current.attrs.caption);
    caption.hidden = !selected && !text;
    if (document.activeElement !== caption) caption.value = text;
  };
  const broken = (words: string) => {
    const box = document.createElement("div");
    box.className = "pages-image is-broken";
    box.textContent = words;
    media.replaceChildren(box);
  };
  // The picture on show stays while only its width, caption or name changes: a kept one would otherwise be read again and blink.
  let shown: string | undefined;
  const paint = () => {
    const src = safePagesImageSrc(current.attrs.src);
    const alt = String(current.attrs.alt || imageAlt(src) || t(translate, "pages.editor.image"));
    const width = safePagesImageWidth(current.attrs.width);
    frame.style.width = width ? width + "px" : "";
    if (!src) broken(alt);
    else if (shown !== src) {
      const img = document.createElement("img");
      img.className = "pages-image";
      img.dataset.pagesImage = "1";
      media.replaceChildren(img);
      img.addEventListener("load", read, { once: true });
      if (src.startsWith("picture:")) {
        img.addEventListener("error", () => { if (img.parentElement === media) broken(t(translate, "pages.editor.picture-not-here")); }, { once: true });
        pictures?.show(img, src);
      } else img.src = src;
    }
    shown = src;
    const img = media.querySelector("img");
    if (img) img.alt = alt;
    syncCaption();
    read();
  };
  const stopArrivals = onPictureArrived(ref => { if (ref === shown && !media.querySelector("img")?.naturalWidth) { shown = undefined; paint(); } });
  handle.addEventListener("mousedown", keepFocus);
  let stopDrag: (() => void) | undefined;
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    stopDrag?.();
    const img = media.querySelector("img");
    const startX = event.clientX;
    const startWidth = (img ?? frame).getBoundingClientRect().width;
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (stopDrag === cleanup) stopDrag = undefined;
    };
    const move = (ev: PointerEvent) => {
      frame.style.width = safePagesImageWidth(startWidth + ev.clientX - startX) + "px";
    };
    const cancel = () => { cleanup(); paint(); };
    const up = (ev: PointerEvent) => {
      cleanup();
      const pos = getPos();
      if (pos == null) return;
      const parent = frame.parentElement?.getBoundingClientRect().width ?? 0;
      const raw = startWidth + ev.clientX - startX;
      const next = parent > 0 && raw >= parent - 24 ? 0 : safePagesImageWidth(raw);
      const tr = setImageWidth(view.state, pos, next);
      if (tr) view.dispatch(tr);
    };
    stopDrag = cleanup;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });
  frame.append(media, handle, caption);
  paint();
  return {
    dom: frame,
    ignoreMutation: () => true,
    destroy() { stopDrag?.(); stopArrivals(); },
    selectNode() {
      selected = true;
      frame.classList.add("is-selected");
      syncCaption();
    },
    deselectNode() {
      selected = false;
      frame.classList.remove("is-selected");
      syncCaption();
    },
    update(next: Node) {
      if (next.type !== current.type) return false;
      current = next;
      paint();
      return true;
    },
  };
}

export function codeNodeView(node: Node, view: EditorView, getPos: () => number | undefined, translate: Translate | undefined) {
  const dom = document.createElement("div");
  dom.className = "pages-code-block";
  const bar = document.createElement("div");
  bar.className = "pages-code-bar";
  bar.contentEditable = "false";

  const select = document.createElement("select");
  select.className = "pages-code-language";
  select.setAttribute("aria-label", t(translate, "pages.editor.code-language"));
  PAGES_CODE_LANGUAGES.forEach((language) => {
    const option = document.createElement("option");
    option.value = language.id;
    if ("textKey" in language) option.textContent = t(translate, language.textKey);
    else option.textContent = language.label;
    select.append(option);
  });
  select.value = safePagesLanguage(node.attrs.language);

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "pages-code-copy";
  const label = t(translate, "pages.editor.copy-code");
  copy.setAttribute("aria-label", label); copy.title = label;
  copy.innerHTML = dsIcon("copy");

  bar.append(select, copy);
  const pre = document.createElement("pre");
  pre.className = "pages-code";
  const code = document.createElement("code");
  const placeholder = () => { if (code.classList.contains("is-empty")) code.dataset.placeholder = t(translate, "pages.editor.code"); };
  placeholder();
  pre.append(code);
  dom.append(bar, pre);

  select.addEventListener("mousedown", keepOut);
  select.addEventListener("change", () => {
    const pos = getPos();
    if (pos === undefined) return;
    const current = view.state.doc.nodeAt(pos);
    if (!current) return;
    const language = safePagesLanguage(select.value);
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, language }));
    view.focus();
  });
  copy.addEventListener("mousedown", keepFocus);
  // The design system's one copy feedback (VUX-19): a check only once the clipboard took it, a cross when it did not.
  copy.addEventListener("click", () => {
    const pos = getPos();
    const current = pos === undefined ? null : view.state.doc.nodeAt(pos);
    const labels: CopyLabels = { done: t(translate, "pages.editor.copied"), failed: t(translate, "pages.editor.copy-failed") };
    void window.molisCopy?.(copy, current?.textContent ?? "", labels);
  });

  const sync = (next: Node) => {
    const language = safePagesLanguage(next.attrs.language);
    if (select.value !== language) select.value = language;
    pre.dataset.language = language;
    dom.dataset.language = language;
    if (next.content.size === 0) {
      code.classList.add("is-empty");
      placeholder();
    } else {
      delete code.dataset.placeholder;
      code.classList.remove("is-empty");
    }
  };
  sync(node);

  return {
    dom,
    contentDOM: code,
    update(next: Node) {
      if (next.type !== node.type) return false;
      sync(next);
      return true;
    },
    ignoreMutation(mutation: ViewMutationRecord) {
      if (mutation.type === "selection") return false;
      // This attribute is the code block's chrome; a new placeholder is not a document edit.
      if (mutation.type === "attributes" && mutation.target === code && mutation.attributeName === "data-placeholder") return true;
      return !code.contains(mutation.target as globalThis.Node);
    },
  };
}

/** Recolour code blocks only when the document actually moved; highlighting every state is wasted work. */
export function codeHighlightPlugin() {
  const build = (doc: Node): DecorationSet => {
    const found: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (node.type !== pagesSchema.nodes.code_block) return;
      const base = pos + 1;
      highlightRanges(node.textContent, node.attrs.language).forEach((range) => {
        found.push(Decoration.inline(base + range.from, base + range.to, { class: range.className }));
      });
    });
    return DecorationSet.create(doc, found);
  };
  return new Plugin({
    key: codeHighlightKey,
    state: {
      init: (_config, state) => build(state.doc),
      apply: (tr, value: DecorationSet, _old, next) => (tr.docChanged ? build(next.doc) : value),
    },
    props: {
      decorations(state) {
        return codeHighlightKey.getState(state);
      },
    },
  });
}
