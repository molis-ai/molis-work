import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { EditorView } from "prosemirror-view";
import type { NodeView } from "prosemirror-view";
import { DOMSerializer, Node } from "prosemirror-model";
import { EditorState, NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import { hoverKey, hoveredGroup } from "./editor-block-menu.js";
import { blockSpanToRow, docStart, focusBelowContent, headingIndexAt, popEscape, replaceSelectedBlock, replaceSpan, revealHeading, selectEnclosingBlock, splitTaskItem, toggleTaskChecked, toggleTaskGroup, tripleClickSelection } from "./commands.js";
import { outwardDocument } from "./outward.js";
import { datedCards, linkClickOpens, safePagesHref } from "./schema-attrs.js";
import { chromePlugin, findPlugin, handleDragOver, handleDrop, handlePaste, writeSpanClipboard } from "./editor-plugins.js";
import { emptyDoc, nodeFromUnknown, pagesNodeJSON, pagesSchema, safePagesHeadingLevel } from "./schema.js";
import { endPagesTransients, keepFocus, overlayRoot, t } from "./editor-ui.js";
import type { PagesEditorHandle, PagesEditorMountOptions, Translate } from "./editor-ui.js";
import { bookmarkNodeView, calendarNodeView, calloutNodeView, cardNodeView, cellNodeView, codeHighlightPlugin, codeNodeView, columnNodeView, imageNodeView, mentionNodeView, taskNodeView, tocNodeView, toggleNodeView } from "./editor-nodes.js";
import type { TitleInput } from "./realtime-words.js";
import { createEditorPreviews, editorSelectionScreen, editorToolDefinitions, editorToolGroups, pagesKeymap } from "./editor-input.js";
import { baseKeymap } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history } from "prosemirror-history";
import { pagesInputRules } from "./input-rules.js";
import { keymap } from "prosemirror-keymap";
import { mentionPlugin, slashPlugin } from "./editor-insert-menu.js";
import { nodesToMarkdown } from "./markdown.js";
import { pagesFocusPlugin } from "./focus.js";
import { icon, activeUiIntlLocale, firstDayOfWeek, format, mountReadingIndex, type ReadingIndexItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hoverHandlePlugin } from "./editor-block-handle.js";
import { absorbBlocks, blockIdsPlugin, withBlockIds } from "./editor-block-ids.js";
import { createBlockForms, createEditorAi, createEditorPopup, createTextForms } from "./editor-popup.js";
import { carriedPicturesPlugin, heldPicturesPlugin, usePictures } from "./editor-pictures.js";
import { editorRoom } from "./realtime-room.js";
import { peerCursorPlugin } from "./realtime-presence.js";

type Make = (node: Node, view: EditorView, getPos: () => number | undefined) => NodeView;

/** How each block type of the document is drawn; a callout asks `openCalloutStyle` for its icon and tone form. */
export function pagesNodeViews(options: PagesEditorMountOptions, openCalloutStyle: (view: EditorView, pos: number, anchor: HTMLElement) => void) {
  const { translate } = options;
  const withTranslate = (make: (...args: [...Parameters<Make>, Translate | undefined]) => NodeView): Make => (node, current, getPos) => make(node, current, getPos, translate);
  const card = (kind: "ref" | "task" | "event"): Make => (node, current, getPos) => cardNodeView(kind, node, current, getPos, options);
  const cell = withTranslate(cellNodeView);
  return {
    column: withTranslate(columnNodeView),
    image: (node: Node, current: EditorView, getPos: () => number | undefined) => imageNodeView(node, current, getPos, translate, options.pictures),
    bookmark: withTranslate(bookmarkNodeView),
    table_cell: cell,
    table_header: cell,
    task_item: taskNodeView,
    toggle: toggleNodeView,
    callout: (node: Node, current: EditorView, getPos: () => number | undefined) => calloutNodeView(node, getPos, translate,
      (pos, anchor) => openCalloutStyle(current, pos, anchor)),
    page_mention: (node: Node) => mentionNodeView(node, options),
    page_ref: card("ref"),
    task_card: card("task"),
    event_card: card("event"),
    calendar: calendarNodeView,
    toc: tocNodeView,
    code_block: withTranslate(codeNodeView),
  };
}

export function handlePagesTextInput(current: EditorView, _from: number, _to: number, text: string): boolean {
  if (text === " ") {
    const group = hoveredGroup(current);
    const flipped = group ? toggleTaskGroup(current.state, group.anchor, group.head) : null;
    if (flipped) {
      current.dispatch(flipped);
      return true;
    }
    if (current.state.selection instanceof NodeSelection
      && current.state.selection.node.type === pagesSchema.nodes.task_item
      && toggleTaskChecked(current.state, current.dispatch.bind(current))) return true;
  }
  const hover = hoverKey.getState(current.state);
  if (hover && hover.anchor >= 0 && hover.head >= 0 && hover.anchor !== hover.head) {
    const tr = replaceSpan(current.state, hover.anchor, hover.head, text);
    if (tr) current.dispatch(tr.setMeta(hoverKey, { span: null, pos: -1 }).scrollIntoView());
    return true;
  }
  if (!(current.state.selection instanceof NodeSelection)) return false;
  const tr = replaceSelectedBlock(current.state, text);
  if (tr) current.dispatch(tr.scrollIntoView());
  return true;
}

export function handlePagesTripleClick(current: EditorView, pos: number): boolean {
  const target = tripleClickSelection(current.state.doc, pos);
  if (!target) return false;
  const tr = current.state.tr;
  if (target.atom) {
    try { tr.setSelection(NodeSelection.create(tr.doc, target.from)); }
    catch { return false; }
  } else {
    tr.setSelection(TextSelection.create(tr.doc, target.from, target.to));
  }
  current.dispatch(tr);
  return true;
}

export function handlePagesClick(_current: EditorView, _pos: number, event: MouseEvent): boolean {
  const anchor = (event.target as HTMLElement | null)?.closest?.("a[href]");
  if (!(anchor instanceof HTMLAnchorElement)) return false;
  const href = safePagesHref(anchor.getAttribute("href"));
  const bookmark = anchor.closest("[data-pages-bookmark], .pages-bookmark");
  if (bookmark && !linkClickOpens(event)) {
    event.preventDefault();
    return false;
  }
  if (!href || !linkClickOpens(event)) return false;
  event.preventDefault();
  window.open(href, "_blank", "noopener,noreferrer");
  return true;
}

/** The DOM events the editor takes over; its own `blur` is added by the caller, which owns the previews. */
export const pagesDomEvents = {
  mousedown(current: EditorView, event: MouseEvent): boolean {
    if (event.shiftKey && event.button === 0 && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const target = event.target instanceof Element ? event.target : null;
      const inChrome = target?.closest("[data-pages-grip], [data-pages-plus], [data-pages-gap], .pages-block-menu, .pages-provisional");
      const hover = hoverKey.getState(current.state);
      const anchor = hover && hover.anchor >= 0 ? hover.anchor : -1;
      if (!inChrome && anchor >= 0 && target && current.dom.contains(target)) {
        const point = current.posAtCoords({ left: event.clientX, top: event.clientY });
        const span = point ? blockSpanToRow(current.state.doc, anchor, point.pos) : null;
        if (span) {
          event.preventDefault();
          const tr = current.state.tr.setMeta(hoverKey, { span, pos: span.head });
          try { tr.setSelection(NodeSelection.create(tr.doc, span.head)); } catch { /* the caret stays */ }
          current.dispatch(tr);
        } else if (point) {
          event.preventDefault();
        }
        if (span || point) return true;
      }
    }
    if (event.button !== 0 || event.target !== current.dom) return false;
    const end = current.coordsAtPos(current.state.doc.content.size);
    if (event.clientY <= end.bottom + 8) return false;
    const tr = focusBelowContent(current.state);
    if (tr) current.dispatch(tr);
    current.focus();
    event.preventDefault();
    return true;
  },
  copy(current: EditorView, event: ClipboardEvent): boolean {
    return writeSpanClipboard(current, event, false);
  },
  cut(current: EditorView, event: ClipboardEvent): boolean {
    return writeSpanClipboard(current, event, true);
  },
  dragover: handleDragOver,
};

export function confirmSave(handle: PagesEditorHandle) { return editorRoom(handle.view)?.confirm() ?? "confirmed"; }
export function publishTitle(handle: PagesEditorHandle, title: string, input?: TitleInput) { editorRoom(handle.view)?.setTitle(title,input); }
export { emptyDoc, pagesSchema };

/** The document as the Markdown file a person downloads, with the pictures kept inside it, without comments, notes or in-app links. */
export function toMarkdown(value: unknown): string {
  const nodes: Node[] = [];
  outwardDocument(value).forEach((child) => { nodes.push(child); });
  return nodesToMarkdown(nodes, { localImages: true }).trim() + "\n";
}

/** Index widgets are derived from this fixed document, rather than from the live editor's NodeViews. */
function fillStaticIndexes(root: HTMLElement, doc: Node): void {
  const headings: string[] = [];
  doc.descendants(node => { if (node.type.name === "heading") headings.push(node.textContent); });
  const fill = (selector: string, rows: readonly string[]) => root.querySelectorAll(selector).forEach(element => {
    const list = root.ownerDocument.createElement("ul");
    rows.forEach(text => { const item = root.ownerDocument.createElement("li"); item.textContent = text; list.append(item); });
    element.replaceChildren(list);
  });
  fill("[data-pages-toc]", headings);
  fill("[data-pages-calendar]", datedCards(doc));
}

/** The document as a page that leaves Molis Work: what a file, a print or the Word preview shows, without comments, notes or in-app marks. */
export function toHTML(value: unknown): string {
  const node = outwardDocument(value);
  const serializer = DOMSerializer.fromSchema(pagesSchema);
  const wrap = document.createElement("div");
  wrap.append(serializer.serializeFragment(node.content));
  fillStaticIndexes(wrap, node);
  return wrap.innerHTML;
}

function calendarPlugin() {
  return new Plugin({
    view(view) {
      const paint = (next: EditorView) => {
        next.dom.querySelectorAll(".pages-calendar").forEach((host) => {
          renderCalendar(host as HTMLElement, next.state.doc);
        });
      };
      paint(view);
      return { update: (next, previous) => { if (next.state.doc !== previous.doc) paint(next); } };
    },
  });
}

function renderCalendar(host: HTMLElement, doc: Node): void {
  if (!host.isConnected) return;
  const events: Array<{ title: string; at: string; day: number }> = [];
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  doc.descendants((node) => {
    if (node.type !== pagesSchema.nodes.event_card) return;
    const at = String(node.attrs.at || "");
    const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(at);
    if (!match) return;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (date.getFullYear() !== year || date.getMonth() !== month) return;
    events.push({ title: String(node.attrs.title || ""), at, day: date.getDate() });
  });
  const weekStart = firstDayOfWeek(activeUiIntlLocale()); // 1 = Monday .. 7 = Sunday
  const jsWeekStart = weekStart % 7; // 0 = Sunday .. 6 = Saturday
  const first = (new Date(year, month, 1).getDay() - jsWeekStart + 7) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const today = now.getFullYear() === year && now.getMonth() === month ? now.getDate() : 0;
  const marks = new Set(events.map((item) => item.day));
  const header = document.createElement("header"), grid = document.createElement("div");
  grid.className = "pages-calendar-grid";
  header.innerHTML = format.date(`${year}-${String(month + 1).padStart(2, "0")}-01`, "year-month");
  for (let i = 0; i < 7; i += 1) {
    const day = document.createElement("span");
    day.className = "is-weekday";
    day.innerHTML = format.date(`2024-01-${String(7 + ((jsWeekStart + i) % 7)).padStart(2, "0")}`, "weekday-narrow");
    grid.append(day);
  }
  for (let i = 0; i < first; i += 1) grid.append(document.createElement("span"));
  for (let day = 1; day <= days; day += 1) {
    const cell = document.createElement("span"), titles = events.filter((item) => item.day === day).map((item) => item.title);
    cell.classList.toggle("is-on", marks.has(day)); cell.classList.toggle("is-today", day === today);
    cell.innerHTML = format.number(day); cell.title = format.list.text(titles);
    grid.append(cell);
  }
  host.replaceChildren(header, grid);
}

function jumpToHeading(view: EditorView, at: number, scroll?: HTMLElement): void {
  const tr = revealHeading(view.state, at);
  if (!tr) return;
  view.dispatch(tr);
  view.focus();
  // ProseMirror only scrolls far enough to expose the caret. Bring the chosen section up to the reading line.
  if (scroll) {
    const heading = view.nodeDOM(tr.selection.$from.before());
    if (heading instanceof HTMLElement && heading.getClientRects().length) {
      scroll.scrollTop += heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
    }
  }
}

function refreshToc(view: EditorView, translate?: Translate) {
  const headings: ReadingIndexItem[] = [], annotations = new Set<string>();
  view.state.doc.descendants((node, pos) => {
    for (const mark of node.marks) if (mark.type === pagesSchema.marks.comment && mark.attrs.id) annotations.add(mark.attrs.id);
    if (node.type === pagesSchema.nodes.heading) {
      const target = view.nodeDOM(pos);
      if (target instanceof HTMLElement) headings.push({
        target, level: safePagesHeadingLevel(node.attrs.level), title: node.textContent || t(translate, "pages.doc.untitled"),
      });
    }
  });
  view.dom.querySelectorAll("[data-pages-toc]").forEach((nav) => {
    if (!(nav instanceof HTMLElement) || !nav.isConnected) return;
    nav.replaceChildren();
    const lead = document.createElement("p");
    lead.className = "pages-toc-label";
    lead.textContent = t(translate, "pages.editor.table-of-contents");
    nav.append(lead);
    if (!headings.length) {
      const empty = document.createElement("p");
      empty.textContent = t(translate, "pages.editor.no-headings-yet");
      nav.append(empty);
      return;
    }
    const list = document.createElement("ol");
    headings.forEach((item, index) => {
      const li = document.createElement("li");
      li.dataset.level = String(item.level);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pages-toc-jump";
      button.textContent = item.title;
      button.addEventListener("mousedown", keepFocus);
      button.addEventListener("click", () => jumpToHeading(view, index));
      li.append(button);
      list.append(li);
    });
    nav.append(list);
  });
  return { headings, count: annotations.size };
}

function tocPlugin(translate: Translate | undefined) {
  return new Plugin({
    view(view) {
      const scroll = view.dom.closest<HTMLElement>(".pages-workspace");
      const index = scroll ? mountReadingIndex(scroll, {
        mode: "headings",
        label: t(translate, "pages.doc.sections"),
        go: at => jumpToHeading(view, at, scroll),
      }) : null;
      const nav = index?.popup.parentElement;
      const comments = scroll?.parentElement?.querySelector("[data-pages-comments-open]");
      if (nav && comments) {
        nav.querySelector(".mw-reading-index__toggle > svg")?.remove();
        nav.querySelector(".mw-reading-index__toggle")?.insertAdjacentHTML("beforeend", icon("list"));
        comments.before(nav);
      }
      const marks = comments?.querySelector<HTMLElement>("[data-pages-comment-marks]");
      const paint = (documentChanged: boolean) => {
        if (documentChanged) {
          const { headings, count } = refreshToc(view, translate);
          // These are distinct inline annotations. Whole-document discussions are counted in the side panel.
          if (marks && comments) {
            marks.hidden = !count;
            marks.textContent = count ? String(count) : "";
            comments.setAttribute("aria-label", count ? t(translate, "pages.comments.annotated", { count }) : t(translate, "pages.comments.label"));
          }
          index?.update(headings);
        }
        // Inline tables of contents track the caret, independently of where the person is reading.
        const tables = view.dom.querySelectorAll("[data-pages-toc]");
        if (!tables.length) return;
        const at = headingIndexAt(view.state.doc, view.state.selection.from);
        tables.forEach(table => {
          table.querySelector(".is-on")?.classList.remove("is-on");
          table.querySelectorAll(".pages-toc-jump")[at]?.classList.add("is-on");
        });
      };
      paint(true);
      return {
        update(next, previous) {
          const changed = next.state.doc !== previous.doc;
          if (changed || !next.state.selection.eq(previous.selection)) paint(changed);
        },
        destroy() { index?.destroy(); },
      };
    },
  });
}

export function mount(host: HTMLElement, options: PagesEditorMountOptions = {}): PagesEditorHandle {
  host.replaceChildren();
  const previews = createEditorPreviews(options);
  // The tools the context toolbar draws (context-toolbar §3: an editor's own commands, not actions). `group` is how they sit on the bar.
  const toolDefs = editorToolDefinitions(options.translate);
  overlayRoot().append(previews.linkPreview, previews.commentPreview);

  const popup = createEditorPopup(options);
  const { pop, hidePop } = popup;
  const { openNote, openTone, openCalloutStyle } = createBlockForms(popup, options);
  const { openComment, openLink } = createTextForms(popup, options);
  const { runAiCommand } = createEditorAi(popup, options);

  let view!: EditorView;
  const plugins = [
    history(),
    slashPlugin(options.translate),
    mentionPlugin(options),
    pagesKeymap(openLink, options.translate),
    keymap({ Enter: splitTaskItem }),
    keymap(baseKeymap),
    pagesInputRules(),
    gapCursor(),
    dropCursor({ width: 3, color: false, class: "pages-native-drop" }),
    chromePlugin(options.translate),
    codeHighlightPlugin(),
    hoverHandlePlugin(options.translate, (index) => openNote(view, index)),
    tocPlugin(options.translate),
    calendarPlugin(),
    findPlugin(options.translate),
    keymap({ Escape: selectEnclosingBlock }),
    pagesFocusPlugin({ onFocus: options.onFocus }),
    blockIdsPlugin(options.translate),
    peerCursorPlugin(options.translate),
    ...(options.pictures ? [carriedPicturesPlugin(options.pictures), heldPicturesPlugin(options.pictures)] : []),
    ...(options.plugins ?? []),
  ];

  const runTool = (id: string) => {
    const tool = toolDefs.find((entry) => entry.id === id);
    if (!tool) return;
    if (tool.panel === "tone") openTone(view); else if (tool.panel === "link") openLink(view); else if (tool.panel === "comment") openComment(view);
    else { tool.run?.(view.state, view.dispatch.bind(view)); view.focus(); }
  };

  const attributes = () => ({ role: "textbox", "aria-multiline": "true", "aria-label": t(options.translate, "pages.editor.document-body") });
  let input: string | undefined;
  view = new EditorView(host, {
    attributes,
    state: EditorState.create({
      doc: withBlockIds(nodeFromUnknown(options.doc)),
      plugins,
    }),
    nodeViews: pagesNodeViews(options, openCalloutStyle),
    dispatchTransaction(tr) {
      const session = editorRoom(view);
      if (tr.docChanged && session && !session.writable && !session.applying) return;
      const previous = view.state;
      const {state: next, transactions} = previous.applyTransaction(tr);
      const typed = input;
      if (tr.docChanged) input = undefined;
      view.updateState(next);
      session?.updated(previous.doc, next.doc, !previous.selection.eq(next.selection), transactions, typed);
      previews.update(view);
      options.onTools?.();
      if (tr.docChanged) options.onChange?.();
    },
    handleTextInput: handlePagesTextInput,
    handleTripleClick: handlePagesTripleClick,
    handleClick: handlePagesClick,
    handlePaste(current, event) {
      if (event.isTrusted) {
        const plain = event.clipboardData?.getData("text/plain") ?? "";
        const html = event.clipboardData?.getData("text/html") ?? "";
        input = plain && html ? `${plain}\n${html}` : (plain || html || undefined);
      } else {
        input = undefined;
      }
      return handlePaste(current,event);
    },
    handleDrop,
    handleDOMEvents: {
      ...pagesDomEvents,
      beforeinput(_view, event) {
        input = event.isTrusted ? event.data ?? event.dataTransfer?.getData("text/plain") : undefined;
        return false;
      },
      blur(current) { input = undefined; return previews.blur(current,pop); },
    },
  });
  if (options.pictures) usePictures(view, options.pictures);
  popup.mounted(view);


  previews.update(view);
  previews.bind(view, openLink, openComment);
  const onPopEscape = (event: KeyboardEvent) => {
    if (composing(event) || !popEscape(!pop.hidden, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    hidePop();
    view.focus();
  };
  document.addEventListener("keydown", onPopEscape, true);
  const stopPreviews = previews.follow(view, () => options.onScreen?.());
  return { view, runCommand: (command, style, preset) => runAiCommand(view, command, style, preset), tools: () => editorToolGroups(view, toolDefs), runTool, screen: () => editorSelectionScreen(view),
    release: () => {
      stopPreviews();
      hidePop();
      document.removeEventListener("keydown", onPopEscape, true);
      pop.remove();
      previews.remove();
    } };
}
export function focusStart(handle: PagesEditorHandle): void {
  const { view } = handle;
  const selection = TextSelection.create(view.state.doc, docStart(view.state.doc));
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
  view.focus();
}

export function getDoc(handle: PagesEditorHandle): unknown {
  const body = pagesNodeJSON(handle.view.state.doc);
  const checkpoint = editorRoom(handle.view)?.checkpoint;
  return checkpoint ? { ...body, room_checkpoint: checkpoint } : body;
}

/** Whether a stored body is one this editor can show as it is (an empty body is). */
export function canShow(value: unknown): boolean {
  const content = value && typeof value === "object" ? (value as { content?: unknown }).content : undefined;
  if (!Array.isArray(content) || !content.length) return true;
  try { pagesSchema.nodeFromJSON(value).check(); return true; } catch { return false; }
}

export function setDoc(handle: PagesEditorHandle, value: unknown): void {
  const doc = withBlockIds(nodeFromUnknown(value));
  endPagesTransients(handle.view);
  handle.view.updateState(EditorState.create({
    doc,
    plugins: handle.view.state.plugins,
  }));
}

/** Brings a save's merged body into the editor beside what was typed since `sent` (roadmap item 75); see `absorbBlocks`. */
export function absorb(handle: PagesEditorHandle, sent: unknown, saved: unknown): boolean {
  return absorbBlocks(handle.view, sent, saved);
}

export function destroy(handle: PagesEditorHandle): void {
  endPagesTransients(handle.view);
  handle.release();
  handle.view.destroy();
}

export { readSharedPage } from "./realtime-join.js";
export { connectPageEditor } from "./realtime-room.js";
export { mountComments } from "./comment-side-client.js";
export { bindComments } from "./comment-editor-client.js";
export { editedBlocks } from "./editor-block-ids.js";
export { endPagesTransients } from "./editor-ui.js";
export type { PagesCommandPreset, PagesEditorHandle, PagesEditorMountOptions, PagesListItem, PagesToolGroup, PagesToolItem } from "./editor-ui.js";
export { applyToPagesFrozen, freezePagesFocus, readPagesFocus, releasePagesFrozen, resolvePagesFrozen } from "./focus.js";
export type { FrozenPagesFocus, PagesFocus } from "./focus.js";
export { mountPagesLanding } from "./landing-editor.js";
