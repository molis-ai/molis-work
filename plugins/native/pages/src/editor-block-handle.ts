import { Decoration, DecorationSet } from "prosemirror-view";
import type { EditorView } from "prosemirror-view";
import { composing, followScroll, pinAt } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DragPreview, commitDrag } from "./drag-preview.js";
import { dragRows, dropLevelRange, previewCopySpan, previewSpan, spanRoots, spanRows } from "./reorder.js";
import type { DragRow } from "./reorder.js";
import { rowGapAt } from "./floating.js";
import { dsIcon, overlayRoot, stopEvent, t } from "./editor-ui.js";
import type { Translate } from "./editor-ui.js";
import { chromePlugin } from "./editor-plugins.js";
import { codeHighlightPlugin } from "./editor-nodes.js";
import { EMPTY_HOVER, PagesBlockMenu, hoverKey, rowAtPosition, rowAtSelection } from "./editor-block-menu.js";
import { NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import { blockMenuShortcut, blockMenuTarget, blockSpanFromRange, blockSpanFromSelection, blockSpanStep, deleteSpan, duplicateSpan, handleAnchor, hoverPosAfter, insertSlashBelow, replaceSpan } from "./commands.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mentionKey, slashKey } from "./editor-insert-menu.js";

export function createHandlePosition(view: EditorView, handle: HTMLElement) {
  let pos = -1;
  let gripFollowsCaret = false;
  const hideHandle = () => {
    handle.hidden = true;
  };
  const placeHandle = (rowPos: number, force = false, followingCaret = false) => {
    const node = rowPos >= 0 ? view.state.doc.nodeAt(rowPos) : null;
    const dom = node ? view.nodeDOM(rowPos) : null;
    if (!node || !(dom instanceof HTMLElement)) {
      hideHandle();
      return;
    }
    const shown = !handle.hidden;
    handle.hidden = false; // It has no width to measure until then.
    const rect = dom.getBoundingClientRect();
    const pm = view.dom.getBoundingClientRect();
    const gutter = Number.parseFloat(getComputedStyle(view.dom).paddingLeft) || 64;
    const contentLeft = pm.left + gutter;
    const handleWidth = handle.offsetWidth;
    // Beside the text, and never past the room the pane leaves for it.
    const gap = dom.closest(".pages-column") ? 4 : Math.min(14, Math.max(2, gutter - handleWidth));
    const indent = Math.max(0, rect.left - contentLeft);
    const minLeft = pm.left + 6;
    const maxLeft = rect.left - handleWidth - gap;
    const top = Math.round(rect.top + 2);
    const left = Math.round(Math.min(minLeft + indent, maxLeft));
    if (!force && pos === rowPos && handle.dataset.at === left + "," + top && shown && handle.classList.contains("is-caret") === followingCaret) return;
    gripFollowsCaret = followingCaret;
    handle.classList.toggle("has-note", Boolean(node.attrs.note));
    handle.classList.toggle("is-caret", followingCaret);
    pinAt(handle, left, top);
    handle.dataset.at = left + "," + top;
    pos = rowPos;
  };
  return {
    get pos() { return pos; },
    hide: hideHandle,
    place: placeHandle,
    follow() { if (!handle.hidden) placeHandle(pos, true, gripFollowsCaret); },
  };
}

export type Drag = {
  source: EditorState["doc"];
  pointerId: number;
  from: number;
  anchor: number;
  head: number;
  gap: number;
  level: number;
  requestedLevel: number;
  originX: number;
  originY: number;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  active: boolean;
  alt: boolean;
  previewCopy: boolean;
} | null;

export function createDragRendering(view: EditorView, ghost: HTMLElement,
  readDrag: () => Drag, readMotion: () => DragPreview | null) {
  const workspace = view.dom.closest<HTMLElement>(".pages-workspace");
  const INDENT = 24;
  let dragFrame = 0;
  const rowBox = (rowPos: number) => {
    const box = readMotion()?.sourceBox(rowPos);
    if (box) return box;
    const el = view.nodeDOM(rowPos);
    return el instanceof HTMLElement ? el.getBoundingClientRect() : null;
  };
  const gapAt = (clientY: number, rows: readonly DragRow[]) => rowGapAt(clientY, rows.map(row => {
    const rect = rowBox(row.pos);
    return { top: rect?.top ?? 0, bottom: rect ? rect.top + rect.height : 0, indent: row.indent };
  }));
  const levelAt = (clientX: number, rows: readonly DragRow[], gap: number) => {
    const prev = gap > 0 ? rows[gap - 1] : undefined;
    const range = dropLevelRange(rows, gap);
    const left = prev ? rowBox(prev.pos)?.left : undefined;
    const baseLeft = left ?? (view.dom.getBoundingClientRect().left
      + (Number.parseFloat(getComputedStyle(view.dom).paddingLeft) || 52));
    const raw = (prev?.indent ?? 0) + Math.round((clientX - baseLeft) / INDENT);
    return Math.max(range.min, Math.min(range.max, raw));
  };
  const renderDrag = () => {
    const drag = readDrag(), motion = readMotion();
    dragFrame = 0;
    if (!drag?.active || !motion) return;
    if (workspace) {
      const rect = workspace.getBoundingClientRect();
      const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
      const edge = Math.min(48, (bottom - top) / 6);
      const velocity = drag.y < top + edge ? -Math.min(12, (top + edge - drag.y) / 4)
        : drag.y > bottom - edge ? Math.min(12, (drag.y - bottom + edge) / 4) : 0;
      const previous = workspace.scrollTop;
      if (velocity) workspace.scrollTop += velocity;
      if (workspace.scrollTop !== previous) scheduleDrag();
    }
    ghost.style.transform = `translate(${Math.round(drag.x + drag.offsetX)}px, ${Math.round(drag.y + drag.offsetY - 4)}px)`;
    const rows = dragRows(motion.layoutSource);
    const gap = gapAt(drag.y, rows);
    const level = levelAt(drag.x + drag.offsetX, rows, gap);
    if (gap === drag.gap && level === drag.requestedLevel && drag.alt === drag.previewCopy) return;
    const preview = drag.alt
      ? previewCopySpan(motion.layoutSource, drag.anchor, drag.head, gap, level)
      : previewSpan(motion.layoutSource, drag.anchor, drag.head, gap, level);
    drag.gap = gap;
    drag.requestedLevel = level;
    drag.previewCopy = drag.alt;
    drag.level = preview?.level ?? level;
    ghost.classList.toggle("is-copy", drag.alt);
    motion.update(preview?.doc ?? motion.layoutSource);
    const slot = motion.slot();
    if (slot) ghost.style.width = Math.round(slot.width) + "px";
  };
  const scheduleDrag = () => {
    if (!dragFrame) dragFrame = requestAnimationFrame(renderDrag);
  };
  return {
    schedule: scheduleDrag,
    flush(commit: boolean) {
      if (dragFrame) {
        cancelAnimationFrame(dragFrame);
        dragFrame = 0;
        if (commit) renderDrag();
      }
      // Rendering may schedule another frame while scrolling.
      if (dragFrame) cancelAnimationFrame(dragFrame);
      dragFrame = 0;
    },
  };
}

export function showDragGhost(view: EditorView, ghost: HTMLElement, anchor: number, head: number) {
  const roots = spanRoots(view.state.doc, anchor, head);
  const sources = roots.map(root => view.nodeDOM(root.pos)).filter((node): node is HTMLElement => node instanceof HTMLElement);
  const boxes = sources.map(node => node.getBoundingClientRect());
  const left = Math.min(...boxes.map(box => box.left));
  const rect = { left, top: Math.min(...boxes.map(box => box.top)), width: Math.max(...boxes.map(box => box.right)) - left };
  const clone = document.createElement("div");
  clone.className = "ProseMirror";
  for (const [index, source] of sources.entries()) {
    const gap = index > 0 ? sources[index - 1].nextElementSibling : null;
    if (gap?.classList.contains("pages-insert-line")) clone.append(gap.cloneNode(true));
    const copy = source.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("script, .pages-insert-line").forEach(node => node.remove());
    copy.classList.remove("is-block-selected", "is-block-hover", "ProseMirror-selectednode", "is-dragging");
    clone.append(copy);
  }
  ghost.replaceChildren(clone);
  const count = roots.length;
  if (count > 1) {
    const badge = document.createElement("span");
    badge.className = "pages-drag-count";
    badge.textContent = String(count);
    ghost.append(badge);
  }
  ghost.style.width = Math.round(rect.width) + "px";
  ghost.hidden = false;
  return rect;
}

/** One pointer gesture owns its preview until release, cancellation or teardown. */
export function createBlockDrag(view: EditorView, handle: HTMLElement, translate: Translate | undefined,
  setHover: (pos: number, dragging?: boolean) => void, closeMenu: () => void) {
  const grip = handle.querySelector<HTMLElement>("[data-pages-grip]")!;
  const ghost = document.createElement("div");
  ghost.className = "pages-block-ghost pages-editor-host";
  ghost.hidden = true;
  ghost.setAttribute("aria-hidden", "true");
  let drag: Drag = null;
  let motion: DragPreview | null = null;
  let suppressClick = false;
  const rendering = createDragRendering(view, ghost, () => drag, () => motion);
  const trackPointer = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return false;
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.alt = event.altKey;
    return true;
  };
  const stopDrag = (commit: boolean) => {
    if (!drag) return;
    rendering.flush(commit);
    const { source, from, anchor, head, gap, level, active: wasActive, pointerId, alt } = drag;
    drag = null;
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
    if (wasActive) suppressClick = true;
    const valid = Boolean(commit && wasActive && motion?.source === view.state.doc
      && (alt ? previewCopySpan : previewSpan)(view.state.doc, anchor, head, gap, level));
    let committed = false;
    const apply = () => {
      committed = valid && commitDrag(view, anchor, head, gap, level,
        tr => tr.setMeta(hoverKey, { span: null, pos: -1, dragging: false }), alt);
      if (!committed) setHover(source !== view.state.doc ? -1 : from, false);
    };
    try {
      if (wasActive && motion) motion.finish(apply, ghost.getBoundingClientRect());
      else apply();
    } finally {
      ghost.classList.remove("is-copy");
      ghost.hidden = true;
      ghost.replaceChildren();
      ghost.style.transform = "";
      handle.classList.remove("is-dragging");
      document.documentElement.classList.remove("is-pages-dragging");
    }
    if (committed) view.focus();
  };
  return {
    ghost,
    get busy() { return drag != null; },
    get active() { return Boolean(drag?.active); },
    schedule: rendering.schedule,
    stop: stopDrag,
    begin(event: PointerEvent, pos: number) {
      if (drag || event.button !== 0) return;
      suppressClick = false;
      const target = event.target as HTMLElement;
      const plus = target.closest("[data-pages-plus]");
      if (!plus && (!grip.contains(target) || pos < 0)) return;
      stopEvent(event);
      if (plus || event.shiftKey) return;
      closeMenu();
      motion?.destroy();
      motion = null;
      grip.setPointerCapture(event.pointerId);
      const hover = hoverKey.getState(view.state) ?? EMPTY_HOVER;
      const covered = hover.anchor >= 0
        && spanRows(view.state.doc, hover.anchor, hover.head).some((row) => row.pos === pos);
      drag = {
        source: view.state.doc,
        pointerId: event.pointerId,
        from: pos,
        anchor: covered ? hover.anchor : pos,
        head: covered ? hover.head : pos,
        gap: -1,
        level: -1,
        requestedLevel: -1,
        originX: event.clientX,
        originY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        offsetX: 0,
        offsetY: 0,
        active: false,
        alt: event.altKey,
        previewCopy: false,
      };
    },
    move(event: PointerEvent) {
      if (!trackPointer(event) || !drag) return;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY) < 5) return;
        const dom = view.nodeDOM(drag.from);
        if (!(dom instanceof HTMLElement)) {
          stopDrag(false);
          return;
        }
        drag.active = true;
        const rect = showDragGhost(view, ghost, drag.anchor, drag.head);
        drag.offsetX = rect.left - drag.originX;
        drag.offsetY = rect.top - drag.originY;
        handle.classList.add("is-dragging");
        document.documentElement.classList.add("is-pages-dragging");
        view.dispatch(view.state.tr.setMeta(hoverKey, {
          pos: drag.from,
          dragging: true,
          span: { anchor: drag.anchor, head: drag.head },
        }));
        motion = new DragPreview(view, drag.anchor, drag.head, [chromePlugin(translate, true), codeHighlightPlugin()]);
      }
      rendering.schedule();
    },
    end(event: PointerEvent) {
      if (!trackPointer(event) || !drag) return;
      if (drag.active) rendering.schedule();
      stopDrag(drag.active);
    },
    cancel(event: PointerEvent) {
      if (drag?.pointerId === event.pointerId) stopDrag(false);
    },
    consumeClick() {
      if (!suppressClick) return false;
      suppressClick = false;
      return true;
    },
    update() {
      if (drag && drag.source !== view.state.doc) {
        suppressClick = true;
        stopDrag(false);
      }
    },
    destroy() {
      drag = null;
      rendering.flush(false);
      motion?.destroy();
      document.documentElement.classList.remove("is-pages-dragging");
      ghost.remove();
    },
  };
}

function handleWidget(translate: Translate | undefined): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "pages-block-handle";
  wrap.innerHTML = `
  <button type="button" data-pages-plus aria-label="${escapeHtml(t(translate, "pages.editor.insert-block"))}">${dsIcon("plus")}</button>
  <button type="button" data-pages-grip aria-label="${escapeHtml(t(translate, "pages.editor.drag-to-reorder-or-nest"))}">${dsIcon("grip")}</button>`;
  return wrap;
}

/** Coordinates the handle, menu and current gesture for one editor. */
export function createBlockHandle(view: EditorView, translate: Translate | undefined, onNote: (index: number) => void) {
  const handle = handleWidget(translate);
  handle.hidden = true;
  const position = createHandlePosition(view, handle);
  const blockMenu = new PagesBlockMenu(view, translate, () => position.pos, onNote);
  let documentAtUpdate = view.state.doc;
  const menu = blockMenu.dom;
  let menuTick = 0;
  const events = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(target: EventTarget | null, type: K,
    listener: (event: HTMLElementEventMap[K]) => void, options: AddEventListenerOptions = {}) => {
    target?.addEventListener(type, listener as EventListener, { ...options, signal: events.signal });
  };
  const closeMenu = () => blockMenu.close();
  const openMenu = () => blockMenu.open(handle);
  const hoverState = () => hoverKey.getState(view.state) ?? EMPTY_HOVER;
  const setHover = (nextPos: number, dragging = hoverState().dragging) => {
    const current = hoverState();
    if (current.pos === nextPos && current.dragging === dragging) return;
    if (nextPos !== position.pos) closeMenu();
    view.dispatch(view.state.tr.setMeta(hoverKey, { pos: nextPos, dragging }));
  };
  const drag = createBlockDrag(view, handle, translate, setHover, closeMenu);
  overlayRoot().append(handle, menu, drag.ghost);
  const hostEl = view.dom.closest<HTMLElement>(".pages-editor-host") ?? view.dom;
  const workspace = view.dom.closest<HTMLElement>(".pages-workspace");
  const onMove = (event: MouseEvent) => {
    if (event.buttons || drag.busy) return;
    const target = event.target as HTMLElement | null;
    if (target && (handle.contains(target) || menu.contains(target))) return;
    // Over a menu or the bar, or outside the editor: no row is hovered, unless the block menu is open.
    const host = view.dom.closest(".pages-editor-host") ?? view.dom;
    if (target?.closest(".pages-slash, .mw-ctx, .mw-ctx-menu, .mw-ctx-panel, .pages-link-preview, .pages-comment-preview, .pages-pop, .pages-more-menu, .pages-create-menu") || !host.contains(target)) {
      if (menu.hidden) setHover(-1, false);
      return;
    }
    const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
    setHover(found ? rowAtPosition(view.state.doc, found.pos) : -1, false);
  };
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as HTMLElement | null;
    if (target && (handle.contains(target) || menu.contains(target))) return;
    closeMenu();
  };
  const onKey = (event: KeyboardEvent) => {
    if (composing(event)) return;
    if ((drag.busy && event.key === "Escape") || drag.active) {
      stopEvent(event);
      if (event.key === "Escape") drag.stop(false);
      return;
    }
    blockMenu.handleKey(event);
  };
  const onLeave = (event: MouseEvent) => {
    if (drag.busy) return;
    const to = event.relatedTarget as HTMLElement | null;
    if (to && (handle.contains(to) || menu.contains(to) || hostEl.contains(to))) return;
    if (menu.hidden) setHover(-1, false);
  };
  const onScroll = () => {
    if (drag.active) {
      drag.schedule();
      return;
    }
    closeMenu();
    position.follow();
  };
  on(handle, "click", event => clickHandle(view, handle, position, blockMenu, drag, event));
  on(handle, "pointerdown", event => drag.begin(event, position.pos));
  on(handle, "pointermove", drag.move);
  on(handle, "pointerup", drag.end);
  on(handle, "pointercancel", drag.cancel);
  const cancelDrag = () => drag.stop(false);
  on(handle, "lostpointercapture", cancelDrag);
  on(window, "blur", cancelDrag);
  on(window, "resize", () => { cancelDrag(); position.follow(); });
  on(hostEl, "mousemove", onMove);
  on(handle, "mousemove", onMove);
  on(hostEl, "mouseleave", onLeave);
  on(handle, "mouseleave", onLeave);
  on(document, "pointerdown", onPointerDown, { capture: true });
  on(document, "keydown", onKey, { capture: true });
  on(workspace, "scroll", onScroll, { passive: true });
  const stopScroll = followScroll(menu, onScroll);
  return {
    update() {
      if (documentAtUpdate !== view.state.doc) {
        documentAtUpdate = view.state.doc;
        closeMenu();
      }
      drag.update();
      if (drag.active) return;
      const hover = hoverState();
      const { state } = view;
      if (hover.menuTick !== menuTick) {
        menuTick = hover.menuTick;
        const at = blockMenuTarget(state.doc, state.selection.from);
        if (at != null) {
          if (!menu.hidden && position.pos === at) closeMenu();
          else {
            position.place(at, true, false);
            if (position.pos === at) openMenu();
          }
        }
      }
      const hovered = hover.pos >= 0 && state.doc.nodeAt(hover.pos) ? hover.pos : -1;
      const anchor = handleAnchor(hovered, rowAtSelection(state));
      if (!anchor) position.hide();
      else position.place(anchor.pos, false, anchor.followingCaret);
    },
    destroy() {
      drag.destroy();
      events.abort();
      stopScroll();
      handle.remove();
      blockMenu.destroy();
    },
  };
}

function clickHandle(view: EditorView, handle: HTMLElement, position: ReturnType<typeof createHandlePosition>,
  blockMenu: PagesBlockMenu, drag: ReturnType<typeof createBlockDrag>, event: MouseEvent) {
  const target = event.target as HTMLElement;
  stopEvent(event);
  if (drag.consumeClick()) return;
  if (target.closest("[data-pages-plus]")) {
    blockMenu.close();
    const tr = insertSlashBelow(view.state, position.pos);
    if (tr) {
      view.dispatch(tr.scrollIntoView());
      view.focus();
    }
    return;
  }
  if (!target.closest("[data-pages-grip]") || drag.busy || position.pos < 0) return;
  const selectSpan = (anchor: number, head: number) => {
    const tr = view.state.tr.setMeta(hoverKey, { span: { anchor, head }, pos: position.pos });
    try { tr.setSelection(NodeSelection.create(tr.doc, head)); } catch { /* leave the caret */ }
    view.dispatch(tr);
  };
  if (event.shiftKey) {
    const hover = hoverKey.getState(view.state) ?? EMPTY_HOVER;
    selectSpan(hover.anchor >= 0 ? hover.anchor : position.pos, position.pos);
    blockMenu.close();
    return;
  }
  selectSpan(position.pos, position.pos);
  if (blockMenu.dom.hidden) blockMenu.open(handle);
  else blockMenu.close();
}

export function hoverHandlePlugin(translate: Translate | undefined, onNote: (index: number) => void) {
  return new Plugin({
    key: hoverKey,
    state: {
      init: () => EMPTY_HOVER,
      apply(tr, value) {
        const meta = tr.getMeta(hoverKey) as {
          pos?: number;
          dragging?: boolean;
          span?: {
            anchor: number;
            head: number;
          } | null;
          openMenu?: boolean;
        } | undefined;
        let next = value;
        if (meta) {
          next = {
            ...value,
            pos: hoverPosAfter(value.pos, false, typeof meta.pos === "number" ? meta.pos : undefined),
            dragging: typeof meta.dragging === "boolean" ? meta.dragging : value.dragging,
            anchor: meta.span === undefined ? value.anchor : meta.span === null ? -1 : meta.span.anchor,
            head: meta.span === undefined ? value.head : meta.span === null ? -1 : meta.span.head,
          };
        } else if (tr.selectionSet && tr.selection instanceof TextSelection) {
          const span = blockSpanFromRange(tr.doc, tr.selection.from, tr.selection.to);
          next = {
            ...next,
            pos: hoverPosAfter(value.pos, true, undefined),
            anchor: span?.anchor ?? -1,
            head: span?.head ?? -1,
          };
        } else if (tr.selectionSet && tr.selection instanceof NodeSelection) {
          const at = tr.selection.from;
          const pos = hoverPosAfter(value.pos, true, undefined);
          if (dragRows(tr.doc).some((row) => row.pos === at))
            next = { ...next, pos, anchor: at, head: at };
          else
            next = { ...next, pos };
        } else if (tr.docChanged) {
          const anchor = next.anchor >= 0 ? tr.mapping.map(next.anchor) : -1;
          const head = next.head >= 0 ? tr.mapping.map(next.head) : -1;
          next = { ...next, pos: next.pos >= 0 ? tr.mapping.map(next.pos) : -1, anchor, head };
        }
        if (next.pos >= 0 && !tr.doc.nodeAt(next.pos))
          next = { ...next, pos: -1 };
        if (next.anchor >= 0 && (!tr.doc.nodeAt(next.anchor) || !tr.doc.nodeAt(next.head))) {
          next = { ...next, anchor: -1, head: -1 };
        }
        if (meta?.openMenu)
          next = { ...next, menuTick: value.menuTick + 1 };
        else
          next = { ...next, menuTick: value.menuTick };
        return next;
      },
    },
    props: {
      handleKeyDown(view, event) {
        if (composing(event) || view.composing) return false;
        const { state } = view;
        if (blockMenuShortcut(event.key, event.metaKey || event.ctrlKey, event.altKey, event.shiftKey)
          && !slashKey.getState(state)?.open
          && !mentionKey.getState(state)?.open) {
          event.preventDefault();
          const at = blockMenuTarget(state.doc, state.selection.from);
          if (at != null)
            view.dispatch(state.tr.setMeta(hoverKey, { openMenu: true, pos: at }));
          return true;
        }
        const hover = hoverKey.getState(state);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const direction = event.key === "ArrowDown" ? 1 : -1;
          const spanned = Boolean(hover && hover.anchor >= 0 && hover.head >= 0);
          const step = spanned
            ? blockSpanStep(state.doc, hover!.anchor, hover!.head, direction, event.shiftKey)
            : event.shiftKey
              ? blockSpanFromSelection(state.doc, state.selection.from, state.selection.to, direction)
              : null;
          if (!step)
            return false;
          event.preventDefault();
          const tr = state.tr.setMeta(hoverKey, { span: { anchor: step.anchor, head: step.head } });
          try {
            tr.setSelection(NodeSelection.create(tr.doc, step.head));
          } catch { /* atom-only nodes */ }
          view.dispatch(tr.scrollIntoView());
          return true;
        }
        if (!hover || hover.anchor < 0 || hover.head < 0)
          return false;
        if (event.key === "Backspace" || event.key === "Delete") {
          event.preventDefault();
          deleteSpan(hover.anchor, hover.head)(state, (tr) => {
            view.dispatch(tr.setMeta(hoverKey, { span: null, pos: -1 }));
          });
          return true;
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") {
          event.preventDefault();
          duplicateSpan(hover.anchor, hover.head)(state, (tr) => {
            view.dispatch(tr.setMeta(hoverKey, { span: null }));
          });
          return true;
        }
        const printable = event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey;
        if (printable && hover.anchor !== hover.head) {
          event.preventDefault();
          const tr = replaceSpan(state, hover.anchor, hover.head, event.key);
          if (tr)
            view.dispatch(tr.setMeta(hoverKey, { span: null, pos: -1 }).scrollIntoView());
          return true;
        }
        return false;
      },
      decorations: blockDecorations,
    },
    view: view => createBlockHandle(view, translate, onNote),
  });
}

function blockDecorations(state: EditorState) {
  const hover = hoverKey.getState(state);
  if (!hover) return DecorationSet.empty;
  const marked = new Map<number, Set<string>>();
  const mark = (at: number, className: string) => {
    if (!state.doc.nodeAt(at)) return;
    marked.set(at, (marked.get(at) ?? new Set<string>()).add(className));
  };
  if (hover.anchor >= 0 && hover.head >= 0) {
    for (const row of spanRows(state.doc, hover.anchor, hover.head)) {
      mark(row.pos, "is-block-selected");
      if (hover.dragging) mark(row.pos, "is-dragging");
    }
  }
  if (hover.pos >= 0) {
    mark(hover.pos, "is-block-hover");
    if (hover.dragging && hover.anchor < 0) mark(hover.pos, "is-dragging");
  }
  const decorations = [...marked].map(([at, classes]) =>
    Decoration.node(at, at + state.doc.nodeAt(at)!.nodeSize, { class: [...classes].join(" ") }));
  return decorations.length ? DecorationSet.create(state.doc, decorations) : DecorationSet.empty;
}
