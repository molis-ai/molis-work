import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { required, uiText } from "./page.js";
import { applyColumn, drawCell, removeColumn, updateNumber } from "./table.js";
import type { Column, DatasetPage } from "./types.js";

type Field = HTMLInputElement | HTMLTextAreaElement;
const fields = "[data-cell], [data-dataset-title], [data-dataset-description]";

/** One undo step per field visit. Never write an old table back over a new one. */
function installEdits({ el, s, scope }: DatasetPage): void {
  const { workspace } = el;
  const options = { signal: scope.signal };
  type Edit = { selector: string; before: string; after: string };
  const undo: Edit[] = [], redo: Edit[] = [];
  let epoch = 0, active: Field | null = null, before = "", visiting: Edit | undefined;
  const sync = () => {
    if (s.editorSeq !== epoch) {
      epoch = s.editorSeq;
      active = null;
      undo.length = redo.length = 0;
    }
    for (const [selector, steps] of [["[data-sheet-undo]", undo], ["[data-sheet-redo]", redo]] as const) {
      const next = steps.at(-1);
      const field = next && workspace.querySelector<Field>(next.selector);
      const disabled = !next || !field || field.value !== (steps === undo ? next.after : next.before) || s.grouped;
      for (const btn of workspace.querySelectorAll<HTMLButtonElement>(selector)) btn.disabled = disabled;
    }
  };
  const draw = new MutationObserver(sync);
  draw.observe(el.tableEl, { childList: true, attributes: true, attributeFilter: ["hidden"] });
  scope.own(() => draw.disconnect());
  workspace.addEventListener("focusin", event => {
    const input = (event.target as Element).closest<Field>(fields);
    if (!input) return;
    sync();
    active = input;
    visiting = undefined;
    before = input.value;
  }, options);
  let restoring = false;
  workspace.addEventListener("input", event => {
    const input = event.target as Field;
    if (input instanceof HTMLInputElement && input.type === "number") updateNumber(input);
    if (restoring || !active || active !== input || input.validity.badInput) return;
    if (visiting) undo.pop();
    visiting = undefined;
    if (before !== input.value) {
      const row = input.closest<HTMLElement>("[data-dataset-row]")?.dataset.rowId;
      const selector = row ? `[data-row-id="${CSS.escape(row)}"] [data-cell][data-column-id="${CSS.escape(input.dataset.columnId!)}"]`
        : input === el.titleInput ? "[data-dataset-title]" : "[data-dataset-description]";
      visiting = { selector, before, after: input.value };
      undo.push(visiting);
      if (undo.length > 60) undo.shift();
      redo.length = 0;
    }
    sync();
  }, options);
  function move(back: boolean): void {
    const from = back ? undo : redo, to = back ? redo : undo, change = from.at(-1);
    if (!change || s.grouped || epoch !== s.editorSeq) return;
    let field = workspace.querySelector<Field>(change.selector);
    if (!field || field.value !== (back ? change.after : change.before)) return;
    const value = back ? change.before : change.after;
    const td = field.closest<HTMLTableCellElement>("td[data-kind]");
    if (td) {
      const column = s.selected?.columns.find(item => item.id === field?.dataset.columnId);
      const row = td.closest<HTMLTableRowElement>("[data-dataset-row]");
      if (!row || !column || !s.selected) return;
      field = drawCell(td, column, value, s.selected.at.start + row.sectionRowIndex + 1);
    } else field.value = value;
    from.pop();
    to.push(change);
    restoring = true;
    try {
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus();
      before = field.value;
      visiting = undefined;
    } finally { restoring = false; sync(); }
  }
  workspace.addEventListener("click", event => {
    const button = (event.target as Element).closest("[data-sheet-undo], [data-sheet-redo]");
    if (button) move(button.hasAttribute("data-sheet-undo"));
  }, options);
  workspace.addEventListener("keydown", event => {
    if (event.isComposing || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z"
        || workspace.dataset.panel !== "grid" || (event.target as Element).closest("input, textarea, [contenteditable]")) return;
    event.preventDefault();
    move(!event.shiftKey);
  }, options);
}

/** A single editor for the selected heading. Its draft is separate from the grid until Apply. */
function installColumn(page: DatasetPage): void {
  const { el, s, scope } = page;
  const editor = document.createElement("form");
  editor.id = "dataset-column-popup";
  editor.className = "mw-menu mw-anchored-menu dataset-column-editor";
  editor.popover = "auto";
  editor.setAttribute("role", "dialog");
  editor.setAttribute("aria-label", uiText.text("dataset.column.options"));
  editor.innerHTML = `<label>${uiText("dataset.column.name")}<textarea class="mw-input" rows="1" data-fit required data-column-draft></textarea></label>
    <label>${uiText("dataset.column.kind")}<select class="mw-select" data-column-type>
      <option value="text">${uiText("dataset.column.type-text")}</option>
      <option value="number">${uiText("dataset.column.type-number")}</option>
      <option value="date">${uiText("dataset.column.type-date")}</option>
    </select></label>
    <div class="dataset-tool-actions">
      ${renderButton({ label: uiText.text("dataset.column.remove"), variant: "ghost", icon: "trash", attrs: { "data-column-remove": true } })}
      ${renderButton({ label: uiText.text("dataset.dialog.cancel"), variant: "ghost", attrs: { "data-column-cancel": true } })}
      ${renderButton({ label: uiText.text("dataset.column.apply"), type: "submit" })}
    </div>`;
  el.workspace.append(editor);
  const name = required<HTMLTextAreaElement>(editor, "[data-column-draft]"), kind = required<HTMLSelectElement>(editor, "[data-column-type]");
  const remove = required(editor, "[data-column-remove]");
  let anchor: HTMLElement | null = null, epoch = 0;
  const current = () => epoch === s.editorSeq && anchor && anchor.isConnected && s.selected && el.workspace.dataset.panel === "grid";
  function open(button: HTMLElement): void {
    if (!s.selected) return;
    anchor?.removeAttribute("popovertarget");
    anchor = button;
    epoch = s.editorSeq;
    const id = button.closest<HTMLElement>("[data-column-id]")?.dataset.columnId;
    const column = s.selected.columns.find(col => col.id === id);
    name.value = column?.name ?? uiText.text("dataset.column.default-name", { n: s.selected.columns.length + 1 });
    kind.value = column?.type ?? "text";
    kind.dispatchEvent(new Event("change", { bubbles: true }));
    remove.hidden = !column;
    button.setAttribute("data-anchored-menu", "");
    button.setAttribute("popovertarget", editor.id);
    editor.showPopover();
    window.molisFit?.(name);
    name.focus({ preventScroll: true });
    name.select();
  }
  editor.addEventListener("submit", event => {
    event.preventDefault();
    if (!current() || !name.value.trim()) return;
    editor.hidePopover();
    const id = anchor!.closest<HTMLElement>("[data-column-id]")?.dataset.columnId;
    applyColumn(page, id, name.value.trim(), kind.value as Column["type"]);
  });
  name.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
    event.preventDefault();
    editor.requestSubmit();
  });
  remove.addEventListener("click", () => {
    editor.hidePopover();
    if (current()) removeColumn(page, s.selected!, anchor!);
  });
  required(editor, "[data-column-cancel]").addEventListener("click", () => editor.hidePopover());
  el.workspace.addEventListener("click", event => {
    let button = (event.target as Element).closest<HTMLElement>("[data-column-name], [data-dataset-add-column], [data-open-column]");
    if (!button || !s.selected) return;
    event.preventDefault();
    if (button.matches("[data-open-column]")) {
      s.grouped = false;
      page.showView();
      button = el.tableEl.querySelector<HTMLElement>("[data-dataset-add-column]") ?? required<HTMLElement>(el.workspace, "[data-dataset-table-empty] [data-dataset-add-column]");
      button.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    if (editor.matches(":popover-open")) editor.hidePopover();
    open(button);
  }, { signal: scope.signal });
  const redraw = new MutationObserver(() => {
    if (!current() && editor.matches(":popover-open")) editor.hidePopover();
  });
  redraw.observe(el.tableEl, { childList: true });
  redraw.observe(el.workspace, { attributes: true, attributeFilter: ["hidden", "data-panel"] });
  scope.own(() => redraw.disconnect());
}

export function installGridTools(page: DatasetPage): void {
  installColumn(page);
  installEdits(page);
  const { el, scope } = page;
  const { workspace, tableEl, filterInput } = el;
  const options = { signal: scope.signal };
  const toggle = required(workspace, "[data-filter-toggle]");
  const rail = required(workspace, ".dataset-scroll"), thumb = required(rail, "i");
  const wrap = tableEl.parentElement!;
  function scroll(): void {
    const max = wrap.scrollWidth - wrap.clientWidth;
    rail.hidden = max < 2 || !wrap.clientWidth;
    if (rail.hidden) return;
    thumb.style.width = 100 * wrap.clientWidth / wrap.scrollWidth + "%";
    thumb.style.marginInlineStart = 100 * wrap.scrollLeft / wrap.scrollWidth + "%";
    for (const btn of rail.querySelectorAll<HTMLButtonElement>("button")) btn.disabled = btn.dataset.scrollColumns === "1" ? wrap.scrollLeft >= max - 1 : wrap.scrollLeft <= 1;
  }
  const observer = new ResizeObserver(scroll);
  for (const item of [wrap, tableEl, el.groupsEl]) observer.observe(item);
  scope.own(() => observer.disconnect());
  wrap.addEventListener("scroll", scroll, options);
  rail.addEventListener("click", event => {
    const direction = (event.target as Element).closest<HTMLElement>("[data-scroll-columns]")?.dataset.scrollColumns;
    if (!direction) return;
    const grouped = el.groupsEl;
    const columns = [...(tableEl.hidden ? grouped : tableEl).querySelectorAll("thead th")];
    const frozen = tableEl.hidden ? 0 : 2;
    const edge = frozen ? columns[1]!.getBoundingClientRect().right : wrap.getBoundingClientRect().left;
    const steps = columns.slice(frozen).map(cell => cell.getBoundingClientRect().left - edge);
    // Land on a column edge. In particular, do not leave the leading digits of an amount under the frozen name.
    const step = direction === "1" ? steps.find(offset => offset > 1) : steps.reverse().find(offset => offset < -1);
    wrap.scrollBy({ left: step ?? Number(direction) * wrap.clientWidth });
  }, options);
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    if (open) filterInput.focus();
  }, options);
  filterInput.addEventListener("keydown", event => {
    if (event.key === "Escape" && !filterInput.value) {
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus();
    }
  }, options);
  tableEl.addEventListener("focusin", event => {
    const td = (event.target as Element).closest<HTMLTableCellElement>("td[data-kind], th[data-kind]");
    if (!td) return;
    const head = tableEl.querySelector<HTMLTableRowElement>("thead tr")!;
    if (td.cellIndex > 1) {
      const bounds = td.getBoundingClientRect();
      const lead = head.cells[1]!, box = wrap.getBoundingClientRect();
      const start = getComputedStyle(lead).position === "sticky" ? lead.getBoundingClientRect().right : box.left;
      if (bounds.left < start) wrap.scrollLeft += bounds.left - start;
      else if (bounds.right > box.right) wrap.scrollLeft += bounds.right - box.right;
    }
    head.cells[td.cellIndex]?.setAttribute("data-current", "");
  }, options);
  tableEl.addEventListener("focusout", () => tableEl.querySelector("[data-current]")?.removeAttribute("data-current"), options);
}
