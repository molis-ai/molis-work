import { type AttrValue, cx, escapeHtml, renderAttrs, safeLocalHref } from "./html.js";
import { renderButton, icon, type PluginIconName } from "./state-ring.js";
import { trySharedUiText, tryUiText } from "./text.js";
import { composing } from "../browser/floating-and-ime.js";
import type { SettingsPageContext } from "@molis-ai/molis-work-contracts/platform/ui";
import type { MwTone } from "./feedback.js";

type MwControlSize = "sm" | "md" | "lg";

interface MwInputOptions {
  name?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  describedBy?: string;
  size?: MwControlSize;
  className?: string;
  attrs?: Record<string, AttrValue>;
}

export function renderInput(options: MwInputOptions = {}): string {
  return `<input class="${cx("mw-input", options.size && `mw-input--${options.size}`, options.className)}" data-slot="input"${
    options.invalid ? " aria-invalid=\"true\"" : ""
  }${renderAttrs({
    id: options.id,
    name: options.name,
    type: options.type ?? "text",
    value: options.value,
    placeholder: options.placeholder,
    required: options.required,
    disabled: options.disabled,
    "aria-describedby": options.describedBy,
    ...options.attrs,
  })}>`;
}

export function renderTextarea(options: MwInputOptions & { rows?: number } = {}): string {
  return `<textarea class="${cx("mw-textarea", options.size && `mw-textarea--${options.size}`, options.className)}" data-slot="textarea" rows="${options.rows ?? 3}"${
    options.invalid ? " aria-invalid=\"true\"" : ""
  }${renderAttrs({
    id: options.id,
    name: options.name,
    placeholder: options.placeholder,
    required: options.required,
    disabled: options.disabled,
    "aria-describedby": options.describedBy,
    ...options.attrs,
  })}>${escapeHtml(options.value ?? "")}</textarea>`;
}

export function renderSelect(options: MwInputOptions & { optionsHtml?: string } = {}): string {
  return `<select class="${cx("mw-select", options.size && `mw-select--${options.size}`, options.className)}" data-slot="select"${
    options.invalid ? " aria-invalid=\"true\"" : ""
  }${renderAttrs({
    id: options.id,
    name: options.name,
    required: options.required,
    disabled: options.disabled,
    "aria-describedby": options.describedBy,
    ...options.attrs,
  })}>${options.optionsHtml ?? ""}</select>`;
}

export function renderCheckbox(options: {
  name?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  label?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const control = `<input class="mw-check" data-slot="checkbox" type="checkbox"${renderAttrs({
    name: options.name,
    value: options.value,
    checked: options.checked,
    disabled: options.disabled,
    ...options.attrs,
  })}>`;
  if (!options.label) return control;
  return `<label class="${cx("mw-check-row", options.className)}">${control}<span>${escapeHtml(options.label)}</span></label>`;
}

export function renderRadio(options: {
  name: string;
  value: string;
  checked?: boolean;
  disabled?: boolean;
  label: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<label class="${cx("mw-check-row", options.className)}"><input class="mw-radio" data-slot="radio" type="radio"${renderAttrs({
    name: options.name,
    value: options.value,
    checked: options.checked,
    disabled: options.disabled,
    ...options.attrs,
  })}><span>${escapeHtml(options.label)}</span></label>`;
}

export function renderSwitch(options: {
  name?: string;
  checked?: boolean;
  disabled?: boolean;
  label?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const control = `<span class="${cx("mw-switch", options.className)}" data-slot="switch"><input type="checkbox" role="switch"${renderAttrs({
    name: options.name,
    checked: options.checked,
    disabled: options.disabled,
    ...options.attrs,
  })}><span class="mw-switch__track" aria-hidden="true"></span></span>`;
  if (!options.label) return control;
  return `<label class="mw-check-row">${control}<span>${escapeHtml(options.label)}</span></label>`;
}

export function renderField(options: {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  requiredLabel?: string;
  control: string;
  className?: string;
}): string {
  const requiredText = options.requiredLabel ?? trySharedUiText("common.field.required") ?? "*";
  return `<label class="${cx("mw-field", options.className)}" data-slot="field"><span class="mw-field__label">${escapeHtml(options.label)}${
    options.required ? `<small>${escapeHtml(requiredText)}</small>` : ""
  }</span>${options.control}${
    options.hint ? `<small class="mw-field__hint">${escapeHtml(options.hint)}</small>` : ""
  }${options.error ? `<p class="mw-field__error" role="alert">${escapeHtml(options.error)}</p>` : ""}</label>`;
}

export function renderFieldset(options: { legend: string; hint?: string; body: string; className?: string }): string {
  return `<fieldset class="${cx("mw-fieldset", options.className)}" data-slot="fieldset"><legend>${escapeHtml(options.legend)}</legend>${
    options.hint ? `<p class="mw-field__hint">${escapeHtml(options.hint)}</p>` : ""
  }${options.body}</fieldset>`;
}

export function renderInputGroup(options: { start?: string; control: string; end?: string; className?: string }): string {
  return `<div class="${cx("mw-input-group", options.className)}" data-slot="input-group">${options.start ?? ""}${options.control}${options.end ?? ""}</div>`;
}

export function renderForm(options: {
  header: string;
  body: string;
  footer: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<form class="${cx("mw-form", options.className)}" data-slot="form"${renderAttrs(options.attrs)}><header class="mw-form__header">${options.header}</header><div class="mw-form__body">${options.body}</div><footer class="mw-form__footer">${options.footer}</footer></form>`;
}

export function renderLabel(options: { text: string; forId?: string; className?: string }): string {
  return `<label class="${cx("mw-label", options.className)}" data-slot="label"${
    options.forId ? ` for="${escapeHtml(options.forId)}"` : ""
  }>${escapeHtml(options.text)}</label>`;
}

export function renderCheckboxGroup(options: {
  legend: string;
  body: string;
  className?: string;
}): string {
  return `<fieldset class="${cx("mw-check-group", options.className)}" data-slot="checkbox-group"><legend>${escapeHtml(options.legend)}</legend>${options.body}</fieldset>`;
}

export function renderRadioGroup(options: {
  legend: string;
  name: string;
  items: ReadonlyArray<{ value: string; label: string; checked?: boolean }>;
  className?: string;
}): string {
  return `<fieldset class="${cx("mw-radio-group", options.className)}" data-slot="radio-group" role="radiogroup"><legend>${escapeHtml(options.legend)}</legend>${
    options.items.map((item) => renderRadio({ name: options.name, value: item.value, label: item.label, checked: item.checked })).join("")
  }</fieldset>`;
}

export function renderNumberField(options: {
  name?: string;
  value?: number | string;
  min?: number;
  max?: number;
  step?: number;
  decrementLabel?: string;
  incrementLabel?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const step = options.step ?? 1;
  const decrement = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "minus",
    iconOnly: true,
    label: options.decrementLabel ?? tryUiText("common.interaction.step-decrease", { step }) ?? "-",
    attrs: { "data-number-step": "-1" },
  });
  const increment = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "plus",
    iconOnly: true,
    label: options.incrementLabel ?? tryUiText("common.interaction.step-increase", { step }) ?? "+",
    attrs: { "data-number-step": "1" },
  });
  return `<div class="${cx("mw-number", options.className)}" data-slot="number-field">${decrement}${renderInput({
    name: options.name,
    type: "number",
    value: options.value == null ? undefined : String(options.value),
    attrs: { min: options.min, max: options.max, step, ...options.attrs },
  })}${increment}</div>`;
}

export function renderOtpField(options: {
  length?: number;
  name?: string;
  digitLabel?: (index: number, length: number) => string;
  className?: string;
} = {}): string {
  const length = options.length ?? 6;
  const cells = Array.from({ length }, (_, index) => {
    const ariaLabel = options.digitLabel
      ? options.digitLabel(index, length)
      : tryUiText("common.field.otp-digit", { index: index + 1, length }) ?? `${index + 1}/${length}`;
    return `<input class="mw-otp__cell" data-slot="otp-cell" type="text" inputmode="numeric" maxlength="1" autocomplete="${index === 0 ? "one-time-code" : "off"}"${
      options.name ? ` name="${escapeHtml(options.name)}-${index}"` : ""
    } aria-label="${escapeHtml(ariaLabel)}">`;
  }).join("");
  return `<div class="${cx("mw-otp", options.className)}" data-slot="otp-field">${cells}</div>`;
}

export function renderSlider(options: {
  name?: string;
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  disabled?: boolean;
  className?: string;
}): string {
  const min = options.min ?? 0;
  const max = options.max ?? 100;
  const value = options.value ?? 40;
  const span = max - min;
  const progress = span === 0 ? 0 : ((value - min) / span) * 100;
  const input = `<input class="${cx("mw-slider", options.className)}" data-slot="slider" type="range" min="${min}" max="${max}" value="${value}"${renderAttrs({
    name: options.name,
    step: options.step,
    disabled: options.disabled,
    style: `--slider-progress: ${progress}%`,
  })}>`;
  if (!options.label) return input;
  return `<div class="mw-slider-field" data-slot="slider-field">
    <div class="mw-slider-field__meta"><span>${escapeHtml(options.label)}</span><output>${value}</output></div>
    ${input}
  </div>`;
}

export function renderMeter(options: { value: number; max?: number; label?: string; className?: string }): string {
  const max = options.max ?? 100;
  return `<meter class="${cx("mw-meter", options.className)}" data-slot="meter" min="0" max="${max}" value="${options.value}"${
    options.label ? ` aria-label="${escapeHtml(options.label)}"` : ""
  }>${options.value}/${max}</meter>`;
}

export function renderAutocomplete(options: {
  placeholder?: string;
  items: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<div class="${cx("mw-autocomplete", options.className)}" data-slot="autocomplete"${renderAttrs(options.attrs)}>
    <input class="mw-input" role="combobox" aria-expanded="true" aria-autocomplete="list" placeholder="${escapeHtml(options.placeholder ?? "")}">
    <div class="mw-autocomplete__list" role="listbox">${options.items}</div>
  </div>`;
}

export function renderToggle(options: {
  label: string;
  pressed?: boolean;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<button type="button" class="${cx("mw-toggle", options.pressed && "is-current", options.className)}" data-slot="toggle" aria-pressed="${options.pressed ? "true" : "false"}"${renderAttrs(options.attrs)}>${escapeHtml(options.label)}</button>`;
}

/**
 * A choice among a few options, shown side by side: a small white option that turns graphite and shows its
 * check when chosen. The onboarding steps and preference pickers use it; lists of many items do not.
 * Links use aria-current. Buttons expose their state as aria-checked in a radio group, aria-pressed otherwise.
 */
export function renderChoice(options: {
  label: string;
  role?: "radio";
  icon?: PluginIconName;
  selected?: boolean;
  href?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const glyph = options.icon ? icon(options.icon) : "";
  const body = `<span class="mw-choice__label">${glyph}${escapeHtml(options.label)}</span><span class="mw-choice__check" aria-hidden="true">${icon("check")}</span>`;
  const className = cx("mw-choice", options.className);
  const href = options.href ? safeLocalHref(options.href) : null;
  if (href) {
    return `<a class="${className}" data-slot="choice" href="${escapeHtml(href)}"${options.selected ? ' aria-current="true"' : ""}${renderAttrs(options.attrs)}>${body}</a>`;
  }
  const selected = options.selected ? "true" : "false";
  const state = options.role === "radio" ? `role="radio" aria-checked="${selected}"` : `aria-pressed="${selected}"`;
  return `<button type="button" class="${className}" data-slot="choice" ${state}${renderAttrs(options.attrs)}>${body}</button>`;
}

export interface ListboxSelectionOptions {
  /** Pass host.scope.signal for a plugin page. A standalone document can own its handlers until unload. */
  signal?: AbortSignal;
  /** Keep the same set across redraws. The page can clear it when switching views. */
  selected: Set<string>;
  keyOf(row: HTMLElement): string;
  /** Update the batch actions after the options and checkboxes reflect the selection. */
  onChange(rows: readonly HTMLElement[]): void;
  /** Plain click and Enter open the record. In a picker without an open action they toggle the row. */
  open?(key: string): void;
  /** Selector of the row's action button. Its click stays with the page. */
  action?: string;
  /** Selector of an optional checkbox that mirrors the row's selection. */
  checkbox?: string;
  /** Optional selection bar. Escape inside it clears the selection and returns focus to the list. */
  bar?: HTMLElement | null;
  /** Selector of the bar's clear button (defaults to `[data-selection-clear]`). Clicking it clears and returns focus. */
  clearSelector?: string;
}

/**
 * Bind once to a multi-select listbox. Call the returned function after replacing or filtering its options.
 * The frame already handles Tab, arrows, Home and End. Keep the range anchor by key, never by DOM node or position.
 */
export function bindListboxSelection(list: HTMLElement, options: ListboxSelectionOptions): () => void {
  const { signal, selected, keyOf, onChange, open, action, checkbox, bar, clearSelector = "[data-selection-clear]" } = options;
  let anchor: string | undefined;
  const belongs = (row: HTMLElement) => row.closest('[role="listbox"]') === list;
  const available = (row: HTMLElement) => !row.matches(":disabled, [aria-disabled=true]")
    && !list.contains(row.closest("[hidden], [inert]"));
  const rows = () => Array.from(list.querySelectorAll<HTMLElement>('[role="option"]')).filter(belongs);
  const shown = () => rows().filter(available);
  const optionOf = (target: EventTarget | null) => {
    const row = target instanceof Element && target.closest<HTMLElement>('[role="option"]');
    return row && belongs(row) ? row : null;
  };
  const refresh = () => {
    const stale = new Set(selected);
    const picked: HTMLElement[] = [];
    for (const row of rows()) {
      const key = keyOf(row);
      const on = selected.has(key) && available(row);
      if (on) { stale.delete(key); picked.push(row); }
      if (row.getAttribute("aria-selected") !== String(on)) row.setAttribute("aria-selected", String(on));
      const box = checkbox && row.querySelector<HTMLInputElement>(checkbox);
      if (box) box.checked = on;
    }
    for (const key of stale) selected.delete(key);
    if (anchor !== undefined && !selected.has(anchor)) anchor = undefined;
    onChange(picked);
  };
  const toggle = (row: HTMLElement) => {
    anchor = keyOf(row);
    if (selected.has(anchor)) selected.delete(anchor); else selected.add(anchor);
    refresh();
  };
  const range = (all: HTMLElement[], row: HTMLElement) => {
    const from = all.find(entry => keyOf(entry) === anchor) ?? row;
    anchor = keyOf(from);
    const a = all.indexOf(from), b = all.indexOf(row);
    selected.clear();
    for (const entry of all.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(keyOf(entry));
    refresh();
  };
  const activate = (row: HTMLElement) => open ? open(keyOf(row)) : toggle(row);

  // The checkbox is a pointer target. Keep the row as the keyboard stop and let the click paint the whole range.
  if (checkbox) list.addEventListener("mousedown", event => {
    if (!(event.target instanceof Element && event.target.matches(checkbox))) return;
    const row = optionOf(event.target);
    if (!row) return;
    event.preventDefault();
    if (available(row)) row.focus({ preventScroll: true });
  }, { signal });
  list.addEventListener("click", event => {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof Element)) return;
    const row = optionOf(target);
    if (!row || (action && target.closest(action))) return;
    const box = checkbox && target.matches(checkbox);
    // Cancel a checkbox click only when rejecting it. The browser restores its old value on cancellation.
    if (event.button !== 0 || event.altKey || !available(row)) {
      if (box) event.preventDefault();
      return;
    }
    if (!box && (event.shiftKey || event.ctrlKey || event.metaKey)) event.preventDefault();
    if (event.shiftKey) range(shown(), row);
    else if (box || event.ctrlKey || event.metaKey) toggle(row);
    else activate(row);
  }, { signal });

  list.addEventListener("keydown", event => {
    if (event.defaultPrevented || composing(event) || event.altKey) return;
    const { target, key } = event;
    const row = optionOf(target);
    if (!row || !available(row) || !(target instanceof Element)) return;
    const button = action && target.matches(action);
    if (target !== row && !button) return;
    const mod = event.metaKey || event.ctrlKey;
    const vertical = key === "ArrowUp" || key === "ArrowDown";
    if (key === "Escape" && selected.size) {
      event.preventDefault();
      selected.clear();
      refresh();
      if (button) row.focus();
    } else if (button) {
      if (key === "ArrowLeft") { event.preventDefault(); row.focus(); }
      if (vertical) {
        event.preventDefault();
        const all = shown();
        all[all.indexOf(row) + (key === "ArrowUp" ? -1 : 1)]?.querySelector<HTMLElement>(action)?.focus();
      }
    } else if (key === "ArrowRight" && action) {
      event.preventDefault();
      row.querySelector<HTMLElement>(action)?.focus();
    } else if (vertical && event.shiftKey) {
      event.preventDefault();
      const all = shown(), next = all[all.indexOf(row) + (key === "ArrowUp" ? -1 : 1)];
      if (!next) return;
      if (anchor === undefined || !selected.has(anchor)) anchor = keyOf(row);
      next.focus();
      range(all, next);
    } else if (mod && key.toLowerCase() === "a") {
      event.preventDefault();
      selected.clear();
      for (const entry of shown()) selected.add(keyOf(entry));
      refresh();
    } else if (!mod && !event.shiftKey && (key === "Enter" || key === " " || event.code === "Space")) {
      event.preventDefault();
      if (!event.repeat) {
        if (key === "Enter") activate(row); else toggle(row);
      }
    }
  }, { signal });
  if (bar) {
    const clearFromBar = () => {
      const visible = shown();
      const first = visible.find(row => selected.has(keyOf(row))) ?? visible[0];
      const firstKey = first ? keyOf(first) : undefined;
      selected.clear();
      refresh();
      const next = first && first.isConnected && available(first)
        ? first
        : (firstKey !== undefined ? shown().find(row => keyOf(row) === firstKey) : undefined) ?? shown()[0];
      next?.focus();
    };
    bar.addEventListener("keydown", event => {
      if (event.defaultPrevented || composing(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "Escape" || !selected.size) return;
      event.preventDefault();
      clearFromBar();
    }, { signal });
    if (clearSelector) {
      bar.addEventListener("click", event => {
        const target = event.target;
        if (event.defaultPrevented || event.button !== 0 || !(target instanceof Element)) return;
        const button = target.closest(clearSelector);
        if (!button || !bar.contains(button) || button.matches(":disabled, [aria-disabled=true]")) return;
        event.preventDefault();
        clearFromBar();
      }, { signal });
    }
  }
  return refresh;
}

/**
 * The rows a settings page is written in (specs/screen-polish/p5-settings.md): a page is titled sections, each one card of
 * rows, and every line in a card is one of three rows with one control at its end.
 *
 * - 设置行 `renderSettingRow`: a name and one sentence on the left, one control on the right; with `fold` it opens in place.
 * - 对象行 `renderObjectRow`: a mark, a name, a state; it opens in place onto 问句行 (`renderQuestionList`).
 * - 列表行 `renderListToolbar` over the page's own table rows: search first, at most two filters, the rest behind 更多筛选.
 *
 * Names, sentences and states are plain text and are escaped here; controls, answers and bodies are the caller's HTML.
 *
 * Both rows open the same way, a `<details>` with no script, so a plugin's page opens exactly as the workbench's does.
 *
 * What a card holds besides rows has a class and no function, because it is one element around the caller's own content:
 * `mw-settings-section__note` (one muted sentence: loading, nothing yet), `mw-settings-section__block` (a form or a group that
 * is not a row, ruled off from the next), `mw-settings-subhead` (a label over a run of rows), `mw-setting-list` (a `<ul>` of
 * rows a script fills), `mw-setting-row--sub` (a lighter row inside an opened part) and `mw-list-row` (a record under a
 * `renderListToolbar`).
 */

/**
 * A title over a set of rows, on a plugin's page or a settings page. Every settings page is made of these and nothing else, so
 * the pages read alike. `action` sits at the title's end; `lead` (a list's toolbar) sits between the title and the card. Without
 * a title the card stands alone and `id`, the title's, is not written. `titleAttrs` go on the title, for a script that rewrites it.
 */
export function renderSettingsSection(options: {
  title?: string;
  body: string;
  id?: string;
  titleAttrs?: Record<string, AttrValue>;
  action?: string;
  lead?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const heading = options.id ? ` id="${escapeHtml(options.id)}"` : "";
  const head = options.title ? `<header class="mw-settings-section__head"><h2${heading}${renderAttrs(options.titleAttrs)}>${escapeHtml(options.title)}</h2>${options.action ?? ""}</header>` : "";
  return `<section class="${cx("mw-settings-section", options.className)}" data-slot="settings-section"${options.title && options.id ? ` aria-labelledby="${escapeHtml(options.id)}"` : ""}${renderAttrs(options.attrs)}>
    ${head}${options.lead ?? ""}
    <div class="mw-settings-section__rows">${options.body}</div>
  </section>`;
}

/**
 * 设置行. `control` is one control (a switch, a select, a button, a value); a row that only says something has none. With
 * `label`, the whole row is the control's label, so pressing anywhere on it toggles a switch; leave it off when the control is
 * a button or carries its own label.
 *
 * With `fold` the row needs more than one choice and opens in place under itself: the row is the summary of a `<details>`,
 * its control is `fold.label` (what is chosen so far) with a chevron, and `fold.body` is what it opens onto; `fold.open`
 * draws it already open, as `open` does on an object row. `fold.labelAttrs` go on the label, for a script that rewrites it
 * as choices are made; `attrs` go on the `<details>`. A row is one or the other: a folding row takes no `control` or `label`.
 *
 * `detail` is the caller's HTML under the sentence, for what a row has to show that is not a sentence: a path, a command, a
 * note that comes and goes. It is part of what the row says, so it never holds a control.
 */
export function renderSettingRow(options: {
  name: string;
  hint?: string;
  detail?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
  nameAttrs?: Record<string, AttrValue>;
  hintAttrs?: Record<string, AttrValue>;
} & (
  | { control?: string; label?: boolean; fold?: undefined }
  | { fold: { label: string; body: string; open?: boolean; labelAttrs?: Record<string, AttrValue> }; control?: undefined; label?: undefined }
)): string {
  const copy = `<span class="mw-setting-row__copy"><strong${renderAttrs(options.nameAttrs)}>${escapeHtml(options.name)}</strong>${
    options.hint !== undefined ? `<span${renderAttrs(options.hintAttrs)}>${escapeHtml(options.hint)}</span>` : ""
  }${options.detail ?? ""}</span>`;
  const { fold } = options;
  if (fold) {
    return `<details class="${cx("mw-setting-fold", options.className)}" data-slot="setting-fold"${fold.open ? " open" : ""}${renderAttrs(options.attrs)}><summary class="mw-setting-row">${copy}<span class="mw-setting-row__control"><span class="mw-setting-fold__label mw-btn mw-btn--secondary mw-btn--sm"><span${renderAttrs(fold.labelAttrs)}>${escapeHtml(fold.label)}</span>${icon("chevron-down")}</span></span></summary><div class="mw-setting-open">${fold.body}</div></details>`;
  }
  const tag = options.label ? "label" : "div";
  return `<${tag} class="${cx("mw-setting-row", options.className)}" data-slot="setting-row"${renderAttrs(options.attrs)}>${copy}${
    options.control ? `<span class="mw-setting-row__control">${options.control}</span>` : ""
  }</${tag}>`;
}

/** How an object row's state reads, in the platform's tones: fine, nothing to say, needs a look, wrong. `info` marks no state. */
const TONES: ReadonlySet<string> = new Set<Exclude<MwTone, "info">>(["neutral", "success", "warning", "danger"]);

/**
 * 对象行: a connection, a model, a tool, a role. With `body` it opens in place (a chevron at its end); without, a plain row. A
 * state that is not fine (`warning`, `danger`) carries a mark as well as its colour, and what can be done about it goes in
 * `action`, beside it. `action` is never inside the part that opens the row: a button in a `<summary>` is a button in a button.
 * `attrs` go on the row itself; an opening row's `<details>` is its first child.
 */
export function renderObjectRow(options: {
  name: string;
  hint?: string;
  icon?: PluginIconName;
  /** The caller's own mark for the tile (a brand image); `icon` otherwise. */
  mark?: string;
  /** `attrs` go on the state itself: a platform state (`data-mw-state`) draws its ring there, in place of the dot. */
  state?: { label: string; tone?: Exclude<MwTone, "info">; attrs?: Record<string, AttrValue> };
  action?: string;
  body?: string;
  open?: boolean;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const tone = options.state?.tone && TONES.has(options.state.tone) ? options.state.tone : "neutral";
  const state = options.state
    ? `<span class="mw-object-row__state" data-tone="${tone}"${renderAttrs(options.state.attrs)}>${tone === "danger" || tone === "warning" ? icon("circle-alert") : '<i aria-hidden="true"></i>'}<span>${escapeHtml(options.state.label)}</span></span>`
    : "";
  const tile = options.mark ?? (options.icon ? icon(options.icon) : "");
  const main = `<span class="mw-object-row__main">${tile ? `<span class="mw-object-row__tile" aria-hidden="true">${tile}</span>` : ""}<span class="mw-object-row__copy"><strong>${escapeHtml(options.name)}</strong>${
    options.hint !== undefined ? `<span>${escapeHtml(options.hint)}</span>` : ""
  }</span>${state}</span>`;
  const action = options.action ? `<span class="mw-object-row__action">${options.action}</span>` : "";
  const open = `<div class="${cx("mw-object-row", !tile && "mw-object-row--plain", options.className)}" data-slot="object-row"${renderAttrs(options.attrs)}>`;
  if (options.body === undefined) return `${open}<div class="mw-object-row__head">${main}</div>${action}</div>`;
  return `${open}<details class="mw-object-row__fold"${options.open ? " open" : ""}><summary class="mw-object-row__head">${main}<span class="mw-object-row__chevron" aria-hidden="true">${icon("chevron-right")}</span></summary><div class="mw-object-row__body">${options.body}</div></details>${action}</div>`;
}

/** 问句行: what an opened object answers — 装在哪、连得上吗、能做什么、谁在用 — each with at most one thing to do at its end. */
export function renderQuestionList(options: {
  rows: ReadonlyArray<{ question: string; answer: string; action?: string; attrs?: Record<string, AttrValue> }>;
  className?: string;
}): string {
  return `<dl class="${cx("mw-question-list", options.className)}" data-slot="question-list">${options.rows.map(row =>
    `<div class="mw-question"${renderAttrs(row.attrs)}><dt>${escapeHtml(row.question)}</dt><dd>${row.answer}</dd>${row.action ? `<span class="mw-question__action">${row.action}</span>` : ""}</div>`).join("")}</dl>`;
}

export function renderTabs(options: {
  label: string;
  tabs: ReadonlyArray<{ id: string; label: string; selected?: boolean; attrs?: Record<string, AttrValue> }>;
  className?: string;
}): string {
  return `<div class="${cx("mw-tabs", options.className)}" data-slot="tabs"><div class="mw-tabs__list" role="tablist" aria-label="${escapeHtml(options.label)}">${
    options.tabs.map((tab) => `<button type="button" class="${cx("mw-tabs__tab", tab.selected && "is-active")}" role="tab" aria-selected="${tab.selected ? "true" : "false"}"${renderAttrs({
      "data-tab": tab.id,
      ...tab.attrs,
    })}>${escapeHtml(tab.label)}</button>`).join("")
  }</div></div>`;
}

export function renderToggleGroup(options: {
  label: string;
  /** Changes the visible content in place without setting a value. */
  viewSwitch?: boolean;
  items: ReadonlyArray<{ value: string; label: string; current?: boolean; attrs?: Record<string, AttrValue> }>;
  className?: string;
}): string {
  return `<div class="${cx("mw-toggle-group", options.className)}" data-slot="toggle-group"${options.viewSwitch ? " data-view-switch" : ""} role="group" aria-label="${escapeHtml(options.label)}">${
    options.items.map((item) => `<button type="button" class="${cx("mw-toggle", item.current && "is-current")}" aria-pressed="${item.current ? "true" : "false"}"${renderAttrs({
      value: item.value,
      ...item.attrs,
    })}>${escapeHtml(item.label)}</button>`).join("")
  }</div>`;
}

/**
 * The bar over a list of records: the search first, then at most two filters; whatever else the list can be filtered by
 * goes in `more`, behind one 更多筛选 disclosure, and `end` (an add button) sits at the far side.
 */
export function renderListToolbar(options: {
  label: string;
  search: string;
  filters?: string;
  more?: { label: string; body: string };
  end?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<div class="${cx("mw-list-toolbar", options.className)}" data-slot="list-toolbar" role="group" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>
    <div class="mw-list-toolbar__main"><span class="mw-list-toolbar__search">${options.search}</span>${options.filters ?? ""}${
    options.more ? `<details class="mw-list-toolbar__more"><summary class="mw-btn mw-btn--secondary mw-btn--sm">${escapeHtml(options.more.label)}${icon("chevron-down")}</summary><div class="mw-list-toolbar__more-body">${options.more.body}</div></details>` : ""
  }${options.end ? `<span class="mw-list-toolbar__end">${options.end}</span>` : ""}</div>
  </div>`;
}

/** Same non-interactive rows on the authorized page and in the script-free project chooser. */
export function renderSettingsOverview({ overview, projects, project }: SettingsPageContext): string {
  if (!overview) return "";
  const sections = overview.sections.map(({ title, label, rows, note }) => renderSettingsSection({
    title, attrs: { "aria-label": label ?? title },
    body: (note ? `<p class="mw-settings-section__note">${escapeHtml(note)}</p>` : "") + rows.map(row => renderSettingRow(row)).join(""),
  })).join("");
  const chooser = !project && overview.projects ? renderSettingsSection({
    title: overview.projects.title, attrs: { "aria-label": overview.projects.title },
    body: `<p class="mw-settings-section__note">${escapeHtml(overview.projects.hint)}</p>` + projects.map(item => renderSettingRow({
      name: item.name,
      control: `<a class="mw-btn mw-btn--ghost" href="/settings/${encodeURIComponent(overview.section_id)}?project=${encodeURIComponent(item.project_id)}" aria-label="${escapeHtml(item.name)}">${icon("chevron-right")}</a>`,
    })).join(""),
  }) : "";
  return `<header class="settings-heading"><div class="settings-heading-title"><h1>${escapeHtml(overview.title)}</h1></div>
    <p>${escapeHtml(overview.description)}</p></header>${sections}${chooser}`;
}
