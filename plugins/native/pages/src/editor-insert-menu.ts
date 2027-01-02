import type { Node } from "prosemirror-model";
import { isHistoryTransaction } from "prosemirror-history";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { composing, followScroll, placeOverlay } from "@molis-ai/molis-work-plugin-sdk/browser";
import { applySlash, dismissedMenuRange, hoverMenuIndex, menuKey, slashSession } from "./commands.js";
import { dsIcon, keepFocus, keepSelectedVisible, overlayRoot, ownPagesTransient, readPagesImage, t } from "./editor-ui.js";
import type { PagesEditorMountOptions, PagesListItem, Translate } from "./editor-ui.js";
import { pagesSchema } from "./schema.js";
import { freezePagesFocus, releasePagesFrozen, resolvePagesFrozen } from "./focus.js";
import { escapeHtml, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";

type MenuState = { open: boolean; query: string; index: number; trigger?: "input" | "document" };

export const slashKey = new PluginKey<MenuState & { pos: number }>("pages-slash");
export const mentionKey = new PluginKey<MenuState & { from: number }>("pages-mention");

// Track the same character through query edits and block metadata changes. Typing
// after an existing trigger may open the menu, but never makes that trigger disposable.
function triggerOrigin(tr: Transaction, old: EditorState, previous: MenuState, query: string) {
  if (tr.getMeta("uiEvent") || tr.getMeta("pages-absorbed-blocks") || isHistoryTransaction(tr)) return null;
  const back = tr.mapping.invert();
  const sign = back.mapResult(tr.selection.from - query.length - 1, 1);
  if (!sign.deleted && previous.trigger && sign.pos === old.selection.from - previous.query.length - 1) return previous.trigger;
  const end = back.mapResult(tr.selection.from, -1);
  if (!end.deleted) return null;
  if (sign.deleted && sign.pos === end.pos) return "input";
  return query ? "document" : null;
}

function bareTrigger(menu: MenuState | undefined, state: EditorState) {
  return menu?.open && menu.trigger === "input" && !menu.query && state.selection.$from.parent.content.size === 1;
}

export function paragraphNode(text = ""): Node {
  return text
    ? pagesSchema.nodes.paragraph.create(null, pagesSchema.text(text))
    : pagesSchema.nodes.paragraph.create();
}

function blockFor(id: string): Node {
  const s = pagesSchema;
  if (id === "heading1") return s.nodes.heading.create({ level: 1 });
  if (id === "heading2") return s.nodes.heading.create({ level: 2 });
  if (id === "heading3") return s.nodes.heading.create({ level: 3 });
  if (id === "bullet_list") return s.nodes.bullet_list.create(null, s.nodes.list_item.create(null, paragraphNode()));
  if (id === "ordered_list") return s.nodes.ordered_list.create({ order: 1 }, s.nodes.list_item.create(null, paragraphNode()));
  if (id === "task_list") return s.nodes.task_list.create(null, s.nodes.task_item.create({ checked: false }, paragraphNode()));
  if (id === "callout") return s.nodes.callout.create({ tone: "cyan" }, paragraphNode());
  if (id === "blockquote") return s.nodes.blockquote.create(null, paragraphNode());
  if (id === "code_block") return s.nodes.code_block.create();
  if (id === "toggle") return s.nodes.toggle.create({ open: true }, [paragraphNode(), paragraphNode()]);
  if (id === "horizontal_rule") return s.nodes.horizontal_rule.create();
  if (id === "toc") return s.nodes.toc.create();
  if (id === "table") {
    const header = s.nodes.table_row.create(null, [
      s.nodes.table_header.create(null, paragraphNode()),
      s.nodes.table_header.create(null, paragraphNode()),
    ]);
    const row = s.nodes.table_row.create(null, [
      s.nodes.table_cell.create(null, paragraphNode()),
      s.nodes.table_cell.create(null, paragraphNode()),
    ]);
    return s.nodes.table.create(null, [header, row]);
  }
  if (id === "page_ref") return s.nodes.page_ref.create({ page_id: "", title: "" });
  if (id === "task_card") return s.nodes.task_card.create({ title: "", description: "", status: "todo", due: "" });
  if (id === "event_card") return s.nodes.event_card.create({ title: "", at: localDate() });
  if (id === "calendar") return s.nodes.calendar.create();
  if (id === "columns") {
    return s.nodes.column_list.create(null, [
      s.nodes.column.create(null, paragraphNode()),
      s.nodes.column.create(null, paragraphNode()),
    ]);
  }
  return paragraphNode();
}

function slashItems(translate: Translate | undefined) {
  return [
    { id: "paragraph", icon: "text", group: "basic", label: t(translate, "pages.editor.paragraph"), hint: t(translate, "pages.editor.body") },
    { id: "heading1", icon: "hash", group: "basic", label: t(translate, "pages.editor.heading-1"), hint: "H1" },
    { id: "heading2", icon: "hash", group: "basic", label: t(translate, "pages.editor.heading-2"), hint: "H2" },
    { id: "heading3", icon: "hash", group: "basic", label: t(translate, "pages.editor.heading-3"), hint: "H3" },
    { id: "bullet_list", icon: "rows", group: "basic", label: t(translate, "pages.editor.bulleted-list"), hint: t(translate, "pages.editor.bullets") },
    { id: "ordered_list", icon: "list-ordered", group: "basic", label: t(translate, "pages.editor.numbered-list"), hint: "1." },
    { id: "task_list", icon: "check", group: "basic", label: t(translate, "pages.editor.checklist"), hint: t(translate, "pages.editor.to-do") },
    { id: "callout", icon: "info", group: "basic", label: t(translate, "pages.editor.callout"), hint: t(translate, "pages.editor.callout-2") },
    { id: "blockquote", icon: "message", group: "basic", label: t(translate, "pages.editor.quote"), hint: t(translate, "pages.editor.a-line-worth-keeping") },
    { id: "code_block", icon: "code", group: "basic", label: t(translate, "pages.editor.code-2"), hint: t(translate, "pages.editor.monospace") },
    { id: "table", icon: "grid", group: "basic", label: t(translate, "pages.editor.table"), hint: t(translate, "pages.editor.two-columns") },
    { id: "columns", icon: "columns", group: "basic", label: t(translate, "pages.editor.columns"), hint: t(translate, "pages.editor.side-by-side") },
    { id: "toggle", icon: "chevron-right", group: "basic", label: t(translate, "pages.editor.toggle"), hint: t(translate, "pages.editor.toggle-2") },
    { id: "image", icon: "image", group: "basic", label: t(translate, "pages.editor.image"), hint: t(translate, "pages.editor.upload") },
    { id: "horizontal_rule", icon: "minus", group: "basic", label: t(translate, "pages.editor.divider"), hint: t(translate, "pages.editor.line") },
    { id: "toc", icon: "library", group: "basic", label: t(translate, "pages.editor.table-of-contents"), hint: t(translate, "pages.editor.from-headings") },
    { id: "page_ref", icon: "link", group: "card", label: t(translate, "pages.editor.linked-page"), hint: "@" },
    { id: "task_card", icon: "clipboard", group: "card", label: t(translate, "pages.editor.task-card"), hint: t(translate, "pages.editor.to-do") },
    { id: "event_card", icon: "clock", group: "card", label: t(translate, "pages.editor.event-card"), hint: t(translate, "pages.editor.date") },
    { id: "calendar", icon: "calendar", group: "card", label: t(translate, "pages.editor.calendar"), hint: t(translate, "pages.editor.events-in-this-page") },
  ];
}

function replaceTopBlock(view: EditorView, node: Node): void {
  const tr = applySlash(view.state, node);
  if (!tr) return;
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function matchSlash(item: { id: string; label: string; hint: string }, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [item.id, item.label, item.hint].join(" ").toLowerCase().includes(needle);
}

function dismissPickerOutside<T extends { open: boolean }>(view: EditorView, menu: HTMLElement, key: PluginKey<T>): () => void {
  const dismiss = (event: PointerEvent) => {
    const target = event.target as globalThis.Node | null;
    if (!target || menu.hidden || menu.contains(target) || view.dom.contains(target)) return;
    const current = key.getState(view.state);
    if (current?.open) view.dispatch(view.state.tr.setMeta(key, { ...current, open: false, trigger: undefined }));
  };
  document.addEventListener("pointerdown", dismiss, true);
  return () => document.removeEventListener("pointerdown", dismiss, true);
}

export function slashPlugin(translate: Translate | undefined) {
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = "image/png,image/jpeg,image/gif,image/webp";
  picker.hidden = true;

  const choose = (editor: EditorView, id: string) => {
    if (id === "image") {
      pickSlashImage(picker, editor);
      return;
    }
    replaceTopBlock(editor, blockFor(id));
  };
  return new Plugin({
    key: slashKey,
    state: {
      init: () => ({ open: false, pos: 0, query: "", index: 0 }),
      apply(tr, value, old, next) {
        const meta = tr.getMeta(slashKey);
        if (meta) return meta;
        // Moving the caret through a path in an existing document must not start a command.
        if (!tr.docChanged) return tr.selection.eq(old.selection) ? value : { open: false, pos: 0, query: "", index: 0 };
        const session = slashSession(next);
        const trigger = session && triggerOrigin(tr, old, value, session.query);
        if (!session || !trigger) return { open: false, pos: 0, query: "", index: 0 };
        return {
          // Keep tracking the query even with no matches so Backspace can restore the list.
          open: slashItems(translate).some(item => matchSlash(item, session.query)),
          trigger,
          pos: session.rowPos,
          query: session.query,
          index: session.query === value.query ? value.index : 0,
        };
      },
    },
    appendTransaction(trs, oldState, newState) {
      const was = slashKey.getState(oldState);
      const now = slashKey.getState(newState);
      const session = slashSession(oldState);
      const range = dismissedMenuRange(
        Boolean(was?.open),
        Boolean(now?.open),
        trs.some((tr) => tr.docChanged),
        session && bareTrigger(was, oldState) ? { from: session.from, to: session.to } : null,
        newState.selection.from,
        newState.selection.to,
      );
      if (!range) return null;
      return newState.tr.delete(range.from, range.to);
    },
    props: {
      handleKeyDown(view, event) {
        if (view.composing || composing(event)) return false;
        const value = slashKey.getState(view.state);
        if (!value?.open) return false;
        const items = slashItems(translate).filter((item) => matchSlash(item, value.query));
        const action = menuKey(event.key, items.length);
        if (action === "pass") return false;
        if (action === "close") {
          const session = slashSession(view.state);
          const closed = { open: false, pos: 0, query: "", index: 0 };
          const tr = view.state.tr;
          if (session && bareTrigger(value, view.state)) tr.delete(session.from, session.to);
          view.dispatch(tr.setMeta(slashKey, closed));
          return true;
        }
        if (action === "hold") {
          event.preventDefault();
          return true;
        }
        if (action === "next" || action === "prev") {
          const index = action === "next"
            ? Math.min(items.length - 1, value.index + 1)
            : Math.max(0, value.index - 1);
          view.dispatch(view.state.tr.setMeta(slashKey, { ...value, index }));
          return true;
        }
        event.preventDefault();
        const item = items[Math.min(value.index, items.length - 1)];
        if (item) choose(view, item.id);
        return true;
      },
    },
    view(editorView) {
      const menu = document.createElement("div");
      menu.className = "pages-slash";
      menu.hidden = true;
      overlayRoot().append(menu, picker);
      let rendered = "";
      const dismiss = dismissPickerOutside(editorView, menu, slashKey);
      const stopScroll = followScroll(menu, () => {
        if (menu.hidden) return;
        placeOverlay(menu, editorView.coordsAtPos(editorView.state.selection.from), "below");
      });
      return {
        update(view) {
          const value = slashKey.getState(view.state);
          if (!value?.open) {
            menu.hidden = true;
            return;
          }
          const items = slashItems(translate).filter((item) => matchSlash(item, value.query));
          menu.hidden = false;
          const renderKey = items.map((item) => item.id).join("|");
          if (renderKey !== rendered || !menu.childNodes.length) {
            rendered = renderKey;
            menu.replaceChildren();
            let lastGroup = "";
            items.forEach((item, index) => {
              if (item.group !== lastGroup) {
                lastGroup = item.group;
                const group = document.createElement("p");
                group.className = "pages-slash-group";
                group.textContent = t(translate, item.group === "card" ? "pages.editor.cards" : "pages.editor.basic");
                menu.append(group);
              }
              const button = document.createElement("button");
              button.type = "button";
              button.className = "pages-slash-item" + (index === value.index ? " is-on" : "");
              button.innerHTML = `<span class="pages-slash-icon">${dsIcon(item.icon)}</span><span class="pages-slash-copy"><strong>${escapeHtml(item.label)}</strong><em class="pages-slash-hint">${escapeHtml(item.hint)}</em></span>`;
              button.addEventListener("mouseenter", () => {
                const current = slashKey.getState(view.state);
                if (!current?.open) return;
                const next = hoverMenuIndex(current.index, index, items.length);
                if (next == null) return;
                view.dispatch(view.state.tr.setMeta(slashKey, { ...current, index: next }));
              });
              button.addEventListener("mousedown", keepFocus);
              button.addEventListener("click", () => choose(view, item.id));
              menu.append(button);
            });
            if (!items.length) {
              const empty = document.createElement("p");
              empty.textContent = t(translate, "pages.editor.no-matching-blocks");
              menu.append(empty);
            }
          }
          updateMenuSelection(view, menu, value.index);
        },
        destroy() { stopScroll(); dismiss(); menu.remove(); picker.remove(); },
      };
    },
  });
}

export function mentionPlugin(options: PagesEditorMountOptions) {
  const translate = options.translate;
  const titleOf = (item: PagesListItem) => item.title || t(translate, "pages.doc.untitled");
  const itemsFor = (query: string) => {
    const needle = query.trim().toLowerCase();
    return (options.pages?.() ?? []).filter(item => !needle || titleOf(item).toLowerCase().includes(needle)).slice(0, 8);
  };
  return new Plugin({
    key: mentionKey,
    state: {
      init: () => ({ open: false, from: 0, query: "", index: 0 }),
      apply(tr, value, old, next) {
        const meta = tr.getMeta(mentionKey);
        if (meta) return meta;
        if (!tr.docChanged) return tr.selection.eq(old.selection) ? value : { open: false, from: 0, query: "", index: 0 };
        const slash = slashKey.getState(next);
        if (slash?.open) return { open: false, from: 0, query: "", index: 0 };
        const $from = tr.selection.$from;
        if (!tr.selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code || $from.marks().some(mark => mark.type.spec.code))
          return { open: false, from: 0, query: "", index: 0 };
        const prefix = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
        const matched = /(?:^|\s)@([^\s@]*)$/u.exec(prefix);
        if (!matched || matched[0].includes("\ufffc")) return { open: false, from: 0, query: "", index: 0 };
        const query = matched[1] ?? "";
        const trigger = triggerOrigin(tr, old, value, query);
        if (!trigger) return { open: false, from: 0, query: "", index: 0 };
        const from = $from.start() + (matched.index ?? 0) + (matched[0].startsWith("@") ? 0 : 1);
        return { open: true, trigger, from, query, index: query === value.query ? value.index : 0 };
      },
    },
    appendTransaction(trs, oldState, newState) {
      const was = mentionKey.getState(oldState);
      const now = mentionKey.getState(newState);
      // Dismissing a bare trigger can clear it. A typed @name is also ordinary document text.
      const token = was && bareTrigger(was, oldState) ? { from: was.from, to: was.from + 1 } : null;
      const range = dismissedMenuRange(
        Boolean(was?.open),
        Boolean(now?.open),
        trs.some((tr) => tr.docChanged),
        token,
        newState.selection.from,
        newState.selection.to,
      );
      if (!range) return null;
      return newState.tr.delete(range.from, range.to);
    },
    props: {
      handleKeyDown(view, event) {
        if (view.composing || composing(event)) return false;
        const value = mentionKey.getState(view.state);
        if (!value?.open) return false;
        const items = itemsFor(value.query);
        const action = menuKey(event.key, items.length);
        if (action === "pass") return false;
        if (action === "close") {
          view.dispatch(view.state.tr.setMeta(mentionKey, { open: false, from: 0, query: "", index: 0 }));
          return true;
        }
        if (action === "hold") {
          event.preventDefault();
          return true;
        }
        if (action === "next" || action === "prev") {
          const index = action === "next"
            ? Math.min(items.length - 1, value.index + 1)
            : Math.max(0, value.index - 1);
          view.dispatch(view.state.tr.setMeta(mentionKey, { ...value, index }));
          return true;
        }
        event.preventDefault();
        const item = items[Math.min(value.index, items.length - 1)];
        if (item) insertMention(view, value.from, view.state.selection.from, item);
        return true;
      },
    },
    view(editorView) {
      const menu = document.createElement("div");
      menu.className = "pages-slash pages-mention-menu";
      menu.hidden = true;
      overlayRoot().append(menu);
      let rendered = "";
      const dismiss = dismissPickerOutside(editorView, menu, mentionKey);
      const stopScroll = followScroll(menu, () => {
        if (menu.hidden) return;
        placeOverlay(menu, editorView.coordsAtPos(editorView.state.selection.from), "below");
      });
      return {
        update(view) {
          const value = mentionKey.getState(view.state);
          if (!value?.open) {
            menu.hidden = true;
            return;
          }
          const items = itemsFor(value.query);
          menu.hidden = false;
          const renderKey = JSON.stringify(items);
          if (renderKey !== rendered || !menu.childNodes.length) {
            rendered = renderKey;
            menu.replaceChildren();
            items.forEach((item, index) => {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "pages-slash-item" + (index === value.index ? " is-on" : "");
              button.innerHTML = `<span class="pages-slash-icon">${dsIcon("note")}</span><strong>${escapeHtml(titleOf(item))}</strong>`;
              button.addEventListener("mouseenter", () => {
                const current = mentionKey.getState(view.state);
                if (!current?.open) return;
                const next = hoverMenuIndex(current.index, index, items.length);
                if (next == null) return;
                view.dispatch(view.state.tr.setMeta(mentionKey, { ...current, index: next }));
              });
              button.addEventListener("mousedown", keepFocus);
              button.addEventListener("click", () => {
                const current = mentionKey.getState(view.state);
                if (current?.open) insertMention(view, current.from, view.state.selection.from, item);
              });
              menu.append(button);
            });
            if (!items.length) {
              const empty = document.createElement("p");
              empty.textContent = t(translate, "pages.list.no-match");
              menu.append(empty);
            }
          }
          updateMenuSelection(view, menu, value.index);
        },
        destroy() { stopScroll(); dismiss(); menu.remove(); },
      };
    },
  });
}

function insertMention(view: EditorView, from: number, to: number, item: PagesListItem): void {
  const mention = pagesSchema.nodes.page_mention.create({ page_id: item.id, title: item.title });
  const tr = view.state.tr.replaceWith(from, to, mention);
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function pickSlashImage(picker: HTMLInputElement, editor: EditorView): void {
  const session = slashSession(editor.state);
  const tr = session ? editor.state.tr.delete(session.from, session.to) : editor.state.tr;
  editor.dispatch(tr.setMeta(slashKey, { open: false, pos: 0, query: "", index: 0 }));
  picker.value = "";
  const token = crypto.randomUUID();
  const { from, to } = editor.state.selection;
  if (!freezePagesFocus(editor, token, { from, to }, true)) return;
  const stopPicker = ownPagesTransient(editor, () => {
    picker.onchange = picker.oncancel = null;
    if (!editor.isDestroyed) releasePagesFrozen(editor, token);
  });
  picker.oncancel = stopPicker;
  picker.onchange = () => {
    const anchor = resolvePagesFrozen(editor, token);
    stopPicker();
    const file = picker.files?.[0];
    if (!file || !anchor?.intact) return;
    readPagesImage(editor, file, anchor);
  };
  picker.click();
}

function updateMenuSelection(view: EditorView, menu: HTMLElement, selected: number): void {
  menu.querySelectorAll("button").forEach((button, index) => {
    button.classList.toggle("is-on", index === selected);
    button.setAttribute("aria-current", String(index === selected));
  });
  const coords = view.coordsAtPos(view.state.selection.from);
  placeOverlay(menu, coords, "below");
  keepSelectedVisible(menu);
}
