import { cx, escapeHtml, renderAttrs, type AttrValue } from "./html.js";

export interface KanbanCard {
  readonly id: string;
  readonly title: string;
  readonly hint?: string;
  /** Other parts under the title, as HTML: a badge, an amount, a small button. */
  readonly body?: string;
  readonly attrs?: Record<string, AttrValue>;
}
export interface KanbanColumn {
  readonly id: string;
  readonly label: string;
  /** What stands at the head beside the count, such as a sum. */
  readonly note?: string;
  readonly cards: readonly KanbanCard[];
}

/**
 * 看板: things that go from one stage to the next, a column for each stage. `bindKanban` (`/browser`) lets the person drag a card to another
 * column, or move it with Alt and the arrow keys. Give the stage a place in what opens from the card as well: on a phone that is how it is changed.
 */
export function renderKanban(options: { label: string; columns: readonly KanbanColumn[]; className?: string; attrs?: Record<string, AttrValue> }): string {
  return `<div class="${cx("mw-kanban", options.className)}" data-slot="kanban" role="group" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${options.columns.map(({ id, label, note, cards }) =>
    `<section class="mw-kanban__column" data-kanban-column="${escapeHtml(id)}" aria-label="${escapeHtml(label)}"><header><strong>${escapeHtml(label)}</strong><span class="mw-num" data-kanban-count>${cards.length}</span>${note ? `<small class="mw-num">${escapeHtml(note)}</small>` : ""}</header><ul>${cards.map(card =>
      `<li class="mw-kanban__card" data-kanban-card="${escapeHtml(card.id)}" tabindex="0" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"${renderAttrs(card.attrs)}><strong>${escapeHtml(card.title)}</strong>${card.hint ? `<span>${escapeHtml(card.hint)}</span>` : ""}${card.body ?? ""}</li>`).join("")}</ul></section>`).join("")}</div>`;
}
