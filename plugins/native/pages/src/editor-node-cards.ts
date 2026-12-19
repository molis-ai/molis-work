// Reference, task, and event cards with their anchored editing popovers.
import { Node } from "prosemirror-model";
import { EditorView } from "prosemirror-view";
import { closePagesPopover, pagesPopoverAnchor } from "./editor-transient.js";
import { placeOverlay } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PagesEditorMountOptions, Translate } from "./editor-types.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { t, dsIcon, overlayRoot, field, actions } from "./editor-view-ui.js";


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
    if (heading && !title) heading.textContent = t(translate, CARD_LOOK[kind][1]);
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
  words();
  dom.addEventListener("mousedown", (event) => {
    event.preventDefault();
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
    button.innerHTML = `<span class="pages-slash-icon">${dsIcon("note")}</span><strong>${escapeHtml(item.title)}</strong>`;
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
    read = () => ({ description: description.input.value, status: select.value, due: due.input.value });
  } else {
    const date = field(options.translate, "pages.editor.date", String(node.attrs.at || ""), "date");
    pop.append(date.label);
    read = () => ({ at: date.input.value });
  }
  pop.append(actions(options.translate, () => {
    const at = scope.at(); if (!at?.intact) return;
    view.dispatch(view.state.tr.setNodeMarkup(at.from, undefined, { ...view.state.doc.nodeAt(at.from)?.attrs, title: title.input.value, ...read() }));
    scope.close();
  }, scope.close));
  overlayRoot().append(pop);
  window.molisEnhanceDateInputs?.(pop);
  placeOverlay(pop, view.coordsAtPos(pos), "below");
  title.input.focus();
}
