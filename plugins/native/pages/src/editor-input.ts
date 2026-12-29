import { dropHoveredGroup, dropSelectedBlock, duplicateHoveredGroup, hoverKey, hoveredGroup, nudgeEditor } from "./editor-block-menu.js";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { undoInputRule } from "prosemirror-inputrules";
import { confirmCodeFence } from "./input-rules.js";
import { keymap } from "prosemirror-keymap";
import { splitListItem } from "prosemirror-schema-list";
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state";
import type { Command, Plugin, Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { applyHeading, applyListSelection, clearInlineMarks, clearSpanMarks, collapseEmptyColumn, collapseSelectedBlock, commentAt, continueBeforeStart, continuePastEnd, duplicateEnclosingRow, enterHeading, enterInToggle, exitWrappedBlock, hardBreakAtSpanEnd, headingLevelAt, indentListItem, indentUnderPrevious, insertAfterSelectedBlock, insertAfterSpan, insertCodeIndent, insertHardBreak, leaveCodeDown, leaveCodeUp, leaveEmptyCodeLine, linkAt, listKindAt, markCovers, moveColumnEdge, moveSelectedBlock, outdentFromContainer, outdentListItem, removeCodeIndent, selectBlockThenAll, selectNeighborAtom, toggleInlineMark, toggleSpanMark, toggleTaskChecked, toggleTaskGroup, turnGroup, turnRowInto, unwrapAtStart } from "./commands.js";
import { openFind } from "./editor-plugins.js";
import { addTableRow, atLastTableCell, moveTableColumn, moveTableEdge, tableHit } from "./table-edit.js";
import { pagesSchema } from "./schema.js";
import { keepFocus, sizeKeys, t } from "./editor-ui.js";
import type { PagesEditorMountOptions, PagesToolGroup, Translate } from "./editor-ui.js";
import { PAGES_COMMENT_ICON } from "./ui.js";
import { followScroll, placeOverlay } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bookmarkLabel, safePagesHref } from "./schema-attrs.js";

export function pagesKeymap(openLink: (view: EditorView) => void, translate?: (text: string) => string): Plugin {
  return keymap({ ...shortcutKeys(openLink), ...blockKeys(), ...navigationKeys(), ...sizeKeys(translate) });
}

function shortcutKeys(openLink: (view: EditorView) => void): Record<string, Command> {
  return {
    "Mod-z": undo,
    "Mod-y": redo,
    "Mod-Shift-z": redo,
    "Mod-c": (state, _dispatch, editor) => {
      if (state.selection.empty || !editor) return false;
      return document.execCommand("copy");
    },
    "Mod-x": (state, _dispatch, editor) => {
      if (state.selection.empty || !editor) return false;
      return document.execCommand("cut");
    },
    "Mod-b": commandToggle("strong"),
    "Mod-i": commandToggle("em"),
    "Mod-u": commandToggle("underline"),
    "Mod-e": commandToggle("code"),
    "Mod-Shift-x": commandToggle("strike"),
    "Mod-k": (_state, _dispatch, view) => {
      if (!view) return false;
      openLink(view);
      return true;
    },
    "Mod-f": (_state, _dispatch, editor) => {
      if (!editor) return false;
      openFind(editor);
      return true;
    },
    "Shift-Enter": (state, dispatch, editor) => {
      const group = editor ? hoveredGroup(editor) : null;
      if (group) {
        const tr = hardBreakAtSpanEnd(state, group.anchor, group.head);
        if (tr && dispatch) dispatch(tr);
        return true;
      }
      return insertHardBreak(state, dispatch);
    },
    "Mod-d": (_state, _dispatch, view) => {
      if (!view) return false;
      if (duplicateHoveredGroup(view)) return true;
      const tr = duplicateEnclosingRow(view.state);
      if (!tr) return false;
      view.dispatch(tr.scrollIntoView());
      view.focus();
      return true;
    },
    "Mod-Enter": (state, dispatch, editor) => {
      if (editor) {
        const group = hoveredGroup(editor);
        const flipped = group ? toggleTaskGroup(state, group.anchor, group.head) : null;
        if (flipped) {
          if (dispatch) dispatch(flipped.scrollIntoView());
          return true;
        }
      }
      return toggleTaskChecked(state, dispatch);
    },
    "Mod-Alt-0": turnCurrent("paragraph"),
    "Mod-Alt-1": turnCurrent("heading1"),
    "Mod-Alt-2": turnCurrent("heading2"),
    "Mod-Alt-3": turnCurrent("heading3"),
    "Mod-Shift-8": turnCurrent("bullet_list"),
    "Mod-Shift-7": turnCurrent("ordered_list"),
    "Mod-Shift-9": turnCurrent("task_list"),
  };
}

function blockKeys(): Record<string, Command> {
  const listItem = pagesSchema.nodes.list_item;
  return {
    Enter: chainCommands(
      confirmCodeFence,
      (state, dispatch, editorView) => {
        const group = editorView ? hoveredGroup(editorView) : null;
        if (!group) return false;
        const tr = insertAfterSpan(state, group.anchor, group.head);
        if (!tr) return false;
        if (dispatch) dispatch(tr.setMeta(hoverKey, { span: null }));
        return true;
      },
      (state, dispatch) => applySelected(insertAfterSelectedBlock(state), dispatch),
      leaveEmptyCodeLine,
      enterInToggle,
      exitWrappedBlock,
      splitListItem(listItem),
      enterHeading,
    ),
    Backspace: (state, dispatch, editor) => {
      if (editor && dropHoveredGroup(editor)) return true;
      return chainCommands(undoInputRule, dropSelectedBlock, moveTableEdge("left"), collapseEmptyColumn, unwrapAtStart, baseKeymap.Backspace)(state, dispatch, editor);
    },
    Delete: (state, dispatch, editor) => {
      if (editor && dropHoveredGroup(editor)) return true;
      return chainCommands(dropSelectedBlock, moveTableEdge("right"), baseKeymap.Delete)(state, dispatch, editor);
    },
    "Mod-\\": (state, dispatch, editor) => {
      if (editor) {
        const group = hoveredGroup(editor);
        if (group) {
          const tr = clearSpanMarks(state, group.anchor, group.head);
          if (!tr) return false;
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        }
      }
      return clearInlineMarks(state, dispatch);
    },
    "Mod-a": selectBlockThenAll,
  };
}

function navigationKeys(): Record<string, Command> {
  return {
    "Mod-Shift-ArrowUp": (_state, _dispatch, view) => view ? nudgeEditor(view, -1) : false,
    "Mod-Shift-ArrowDown": (_state, _dispatch, view) => view ? nudgeEditor(view, 1) : false,
    "Mod-Alt-ArrowLeft": (_state, _dispatch, view) => view ? nudgeTableColumn(view, -1) : false,
    "Mod-Alt-ArrowRight": (_state, _dispatch, view) => view ? nudgeTableColumn(view, 1) : false,
    ArrowLeft: (state, dispatch) => applySelected(collapseSelectedBlock(state, "start"), dispatch) || applySelected(selectNeighborAtom(state, -1), dispatch) || moveTableEdge("left")(state, dispatch) || moveColumnEdge("left")(state, dispatch),
    ArrowRight: (state, dispatch) => applySelected(collapseSelectedBlock(state, "end"), dispatch) || applySelected(selectNeighborAtom(state, 1), dispatch) || moveTableEdge("right")(state, dispatch) || moveColumnEdge("right")(state, dispatch),
    ArrowDown: verticalArrow(1),
    ArrowUp: verticalArrow(-1),
    Tab: tabKey(1),
    "Shift-Tab": tabKey(-1),
  };
}

function turnCurrent(id: string): Command {
  return (_state, _dispatch, view) => {
    if (!view) return false;
    const group = hoveredGroup(view);
    const grouped = group ? turnGroup(view.state, group.anchor, group.head, id) : null;
    if (grouped) {
      view.dispatch(grouped.scrollIntoView());
      view.focus();
      return true;
    }
    let tr: Transaction | null = null;
    if (id === "heading1" || id === "heading2" || id === "heading3") {
      tr = applyHeading(view.state, Number(id.slice(-1)) as 1 | 2 | 3);
    } else if (id === "bullet_list" || id === "ordered_list" || id === "task_list") {
      tr = applyListSelection(view.state, id);
    }
    if (!tr) tr = turnRowInto(view.state, id);
    if (!tr) return false;
    view.dispatch(tr.scrollIntoView());
    view.focus();
    return true;
  };
}

export function commandToggle(markName: string): Command {
  return (state, dispatch, editor) => {
    if (editor) {
      const group = hoveredGroup(editor);
      if (group) {
        const tr = toggleSpanMark(state, group.anchor, group.head, markName);
        if (!tr) return false;
        if (dispatch) dispatch(tr.scrollIntoView());
        return true;
      }
    }
    return toggleInlineMark(markName)(state, dispatch);
  };
}

function applySelected(tr: Transaction | null, dispatch?: (tr: Transaction) => void): boolean {
  if (!tr) return false;
  if (dispatch && (tr.docChanged || tr.selectionSet)) dispatch(tr.scrollIntoView());
  return true;
}

function nudgeTableColumn(view: EditorView, direction: -1 | 1): boolean {
  if (!tableHit(view.state)) return false;
  const moved = moveTableColumn(view.state, direction);
  if (!moved) return true;
  view.dispatch(moved.scrollIntoView());
  view.focus();
  return true;
}

function cellNav(view: EditorView, dir: 1 | -1): boolean {
  if (dir > 0 && atLastTableCell(view.state)) {
    const tr = addTableRow(view.state);
    if (!tr) return false;
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  const $from = view.state.selection.$from;
  let depth = $from.depth;
  while (depth > 0 && $from.node(depth).type.name !== "table_cell" && $from.node(depth).type.name !== "table_header") {
    depth -= 1;
  }
  if (depth === 0) return false;
  const cellPos = dir > 0 ? $from.after(depth) : $from.before(depth);
  const found = TextSelection.findFrom(view.state.doc.resolve(cellPos), dir, true);
  if (!found) return false;
  view.dispatch(view.state.tr.setSelection(found).scrollIntoView());
  return true;
}

function verticalArrow(direction: -1 | 1): Command {
  const edge = direction > 0 ? "down" : "up";
  const continueEdge = direction > 0 ? continuePastEnd : continueBeforeStart;
  const leaveCode = direction > 0 ? leaveCodeDown : leaveCodeUp;
  return (state, dispatch) => {
    const moved = moveSelectedBlock(state, direction);
    if (moved && (moved.docChanged || moved.selectionSet)) {
      if (dispatch) dispatch(moved.scrollIntoView());
      return true;
    }
    if (moved) {
      const extra = continueEdge(state);
      if (extra && dispatch) dispatch(extra);
      return true;
    }
    if (moveTableEdge(edge)(state, dispatch)) return true;
    if (moveColumnEdge(edge)(state, dispatch)) return true;
    if (leaveCode(state, dispatch)) return true;
    if (applySelected(selectNeighborAtom(state, direction), dispatch)) return true;
    const extra = continueEdge(state);
    if (!extra) return false;
    if (dispatch) dispatch(extra);
    return true;
  };
}

function tabKey(dir: -1 | 1): Command {
  const code = dir > 0 ? insertCodeIndent : removeCodeIndent;
  const list = dir > 0 ? indentListItem : outdentListItem;
  const nest = dir > 0 ? indentUnderPrevious : outdentFromContainer;
  return (state, dispatch, view) => {
    if (view && !view.hasFocus()) return false;
    if (view && cellNav(view, dir)) return true;
    if (code(state, dispatch)) return true;
    if (view && state.selection instanceof NodeSelection) {
      const { type } = state.selection.node;
      const group = hoveredGroup(view);
      if (group && (type === pagesSchema.nodes.list_item || type === pagesSchema.nodes.task_item)) {
        const { doc } = state;
        const { anchor, head } = group;
        if (!doc.resolve(anchor).sameParent(doc.resolve(head))) return true;
        // A block selection sits on just the last item. Pass the full range to the list command
        // using the first paragraph in each item, then restore the block selection in one edit.
        const selection = TextSelection.create(doc, anchor + 2, head + 2);
        list(EditorState.create({ doc, selection }), tr => {
          const row = (pos: number) => {
            const at = tr.doc.resolve(tr.mapping.map(pos + 2));
            return at.node(-1).type === type ? at.before(-1) : at.before();
          };
          const span = { anchor: row(anchor), head: row(head) };
          tr.setSelection(NodeSelection.create(tr.doc, span.head));
          dispatch?.(tr.setMeta(hoverKey, { span, pos: -1 }).scrollIntoView());
        });
        return true;
      }
    }
    if (list(state, dispatch)) return true;
    const hover = view ? hoverKey.getState(view.state) : null;
    const changed = nest(state, hover && hover.anchor >= 0 ? hover.anchor : -1, hover && hover.head >= 0 ? hover.head : -1);
    if (changed && dispatch) dispatch(changed.setMeta(hoverKey, { span: null }).scrollIntoView());
    return true;
  };
}

function headingCommand(level: 1 | 2 | 3): Command {
  return (state, dispatch) => {
    const grouped = applyHeading(state, level);
    if (grouped) {
      dispatch?.(grouped);
      return true;
    }
    // Esc can select a whole container. Preserve the note and identity of each text block inside it.
    const tr = state.tr;
    for (const { $from, $to } of state.selection.ranges) {
      tr.setBlockType($from.pos, $to.pos, pagesSchema.nodes.heading, block => ({ ...block.attrs, level }));
    }
    if (!tr.docChanged) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

function listCommand(id: "bullet_list" | "ordered_list" | "task_list"): Command {
  return (state, dispatch) => {
    const tr = applyListSelection(state, id);
    if (!tr) return false;
    dispatch?.(tr);
    return true;
  };
}

export function editorToolDefinitions(translate: Translate | undefined): Array<{ id: string; group: "marks" | "blocks" | "insert"; label: string; glyph?: string; icon?: string; run?: (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean; panel?: "tone" | "link" | "comment" }> {
  return [
    { id: "strong", group: "marks", label: t(translate, "pages.editor.bold"), glyph: "B", run: commandToggle("strong") },
    { id: "em", group: "marks", label: t(translate, "pages.editor.italic"), glyph: "I", run: commandToggle("em") },
    { id: "underline", group: "marks", label: t(translate, "pages.editor.underline"), glyph: "U", run: commandToggle("underline") },
    { id: "strike", group: "marks", label: t(translate, "pages.editor.strikethrough"), glyph: "S", run: commandToggle("strike") },
    { id: "code", group: "marks", label: t(translate, "pages.editor.code-2"), icon: "code", run: commandToggle("code") },
    { id: "h1", group: "blocks", label: t(translate, "pages.editor.heading-1"), glyph: "H1", run: headingCommand(1) },
    { id: "h2", group: "blocks", label: t(translate, "pages.editor.heading-2"), glyph: "H2", run: headingCommand(2) },
    { id: "h3", group: "blocks", label: t(translate, "pages.editor.heading-3"), glyph: "H3", run: headingCommand(3) },
    { id: "ul", group: "blocks", label: t(translate, "pages.editor.bulleted-list"), icon: "rows", run: listCommand("bullet_list") },
    { id: "ol", group: "blocks", label: t(translate, "pages.editor.numbered-list"), icon: "list-ordered", run: listCommand("ordered_list") },
    { id: "task", group: "blocks", label: t(translate, "pages.editor.checklist"), icon: "check", run: listCommand("task_list") },
    { id: "tone", group: "insert", label: t(translate, "pages.editor.color"), glyph: "A", panel: "tone" },
    { id: "link", group: "insert", label: t(translate, "pages.editor.link"), icon: "link", panel: "link" },
    { id: "comment", group: "insert", label: t(translate, "pages.comments.comments"), icon: PAGES_COMMENT_ICON, panel: "comment" },
  ];
}

// The tools as the toolbar draws them: the editor's commands, with whether each is on for the selection.
export function editorToolGroups(view: EditorView, toolDefs: ReturnType<typeof editorToolDefinitions>): PagesToolGroup[] {
  const { from, to } = view.state.selection;
  const list = listKindAt(view.state), heading = headingLevelAt(view.state);
  const on = (id: string) => (id === "ul" && list === "bullet_list") || (id === "ol" && list === "ordered_list") || (id === "task" && list === "task_list")
    || (/^h[123]$/.test(id) && heading === Number(id.slice(1))) || (Boolean(pagesSchema.marks[id]) && markCovers(view.state.doc, from, to, id));
  const group = (id: "marks" | "blocks" | "insert", collapse: "never" | "overflow"): PagesToolGroup => ({ id, collapse,
    items: toolDefs.filter((tool) => tool.group === id).map((tool) => ({ id: tool.id, label: tool.label, ...(tool.glyph ? { glyph: tool.glyph } : {}),
      ...(tool.icon ? { icon: tool.icon } : {}), ...(tool.run ? { pressed: on(tool.id) } : { opens: "panel" as const }) })) });
  return [group("marks", "overflow"), group("blocks", "overflow"), group("insert", "never")];
}

export function editorSelectionScreen(view: EditorView) {
  const { from, to } = view.state.selection;
  const a = view.coordsAtPos(from), b = view.coordsAtPos(to);
  return { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
}

function previewButton(options: Pick<PagesEditorMountOptions, "translate">, label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = t(options.translate, label);
  return button;
}

function placePreviewRange(view: EditorView, preview: HTMLElement, range: { from: number; to: number }, side: "above" | "below"): void {
  const start = view.coordsAtPos(range.from);
  const end = view.coordsAtPos(range.to);
  placeOverlay(preview, { left: start.left, right: end.left, top: start.top, bottom: end.bottom }, side);
}

/** Keeps preview DOM private; the entry still controls every lifecycle point. */
export function createEditorPreviews(options: Pick<PagesEditorMountOptions, "translate">) {
  const linkPreview = document.createElement("div");
  linkPreview.className = "pages-link-preview";
  linkPreview.hidden = true;
  const linkLabel = document.createElement("span");
  const linkOpen = previewButton(options, "pages.editor.open");
  const linkEdit = previewButton(options, "pages.editor.edit");
  linkPreview.append(linkLabel, linkOpen, linkEdit);
  const commentPreview = document.createElement("div");
  commentPreview.className = "pages-comment-preview";
  commentPreview.hidden = true;
  const commentText = document.createElement("p");
  const commentEdit = previewButton(options, "pages.editor.edit");
  commentPreview.append(commentText, commentEdit);

  function update(current: EditorView): void {
    const selection = current.state.selection;
    if (!selection.empty || !(selection instanceof TextSelection)) {
      linkPreview.hidden = true;
      commentPreview.hidden = true;
      return;
    }
    const link = linkAt(current.state.doc, selection);
    if (link?.href) {
      linkLabel.textContent = bookmarkLabel(link.href) || link.href;
      linkPreview.hidden = false;
      placePreviewRange(current, linkPreview, link, "above");
    } else {
      linkPreview.hidden = true;
    }
    const comment = commentAt(current.state.doc, selection);
    if (comment?.text) {
      commentText.textContent = comment.text;
      commentPreview.hidden = false;
      placePreviewRange(current, commentPreview, comment, "below");
    } else {
      commentPreview.hidden = true;
    }
  }

  function blur(view: EditorView, pop: HTMLElement): false {
    window.setTimeout(() => {
      if (!linkPreview.contains(document.activeElement) && !commentPreview.contains(document.activeElement) && !pop.contains(document.activeElement) && document.activeElement !== view.dom) {
        linkPreview.hidden = true;
        commentPreview.hidden = true;
      }
    }, 120);
    return false;
  }

  function bind(view: EditorView,
    openLink: (view: EditorView) => void, openComment: (view: EditorView) => void): void {
    linkPreview.addEventListener("mousedown", keepFocus);
    commentPreview.addEventListener("mousedown", keepFocus);
    commentEdit.addEventListener("click", () => openComment(view));
    linkOpen.addEventListener("click", () => {
      const found = linkAt(view.state.doc, view.state.selection);
      const href = safePagesHref(found?.href);
      if (href) window.open(href, "_blank", "noopener,noreferrer");
    });
    linkEdit.addEventListener("click", () => openLink(view));
  }

  function follow(view: EditorView, onScreen?: () => void): () => void {
    const reposition = () => {
      if (view.hasFocus()) {
        update(view);
      } else {
        linkPreview.hidden = true;
        commentPreview.hidden = true;
      }
      // The toolbar follows the selection while a form it holds has the focus too.
      onScreen?.();
    };
    const stopScroll = followScroll(linkPreview, reposition);
    window.addEventListener("resize", reposition);
    return () => {
      stopScroll();
      window.removeEventListener("resize", reposition);
    };
  }

  function remove(): void {
    linkPreview.remove();
    commentPreview.remove();
  }

  return { linkPreview, commentPreview, update, blur, bind, follow, remove };
}
