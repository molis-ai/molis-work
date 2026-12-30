import { cx, escapeHtml, renderAttrs, renderCollapsible, t, uiTextOrFallback as uiDefault, type AttrValue } from "@molis-ai/molis-work-plugin-sdk/ui";


export { renderCollapsible };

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

export function renderToolbar(options: { body: string; className?: string }): string {
  return `<div class="${cx("mw-toolbar", options.className)}" data-slot="toolbar" role="toolbar">${options.body}</div>`;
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

export function renderAccordion(options: {
  items: ReadonlyArray<{ summary: string; body: string; open?: boolean }>;
  className?: string;
}): string {
  return `<div class="${cx("mw-accordion", options.className)}" data-slot="accordion">${
    options.items.map((item) => renderCollapsible(item)).join("")
  }</div>`;
}

export function renderPagination(options: {
  page: number;
  pages: number;
  hasMore?: boolean;
  disabled?: boolean;
  className?: string;
  label?: string;
  previousLabel?: string;
  nextLabel?: string;
}): string {
  const label = options.label ?? uiDefault("Pagination", () => t.text("common.pagination.label"));
  const previous = options.previousLabel ?? uiDefault("Previous", () => t.text("common.pagination.previous"));
  const next = options.nextLabel ?? uiDefault("Next", () => t.text("common.pagination.next"));
  const total = Math.max(1, Math.floor(options.pages));
  const current = Math.min(Math.max(1, Math.floor(options.page)), total);
  const hasMore = Boolean(options.hasMore);
  const disabled = Boolean(options.disabled);
  const tokens: Array<number | "gap"> = [];
  if (total <= 7) {
    for (let i = 1; i <= total; i++) tokens.push(i);
  } else {
    tokens.push(1);
    const start = Math.max(2, current - 1);
    const end = Math.min(total - 1, current + 1);
    if (start > 2) tokens.push("gap");
    for (let i = start; i <= end; i++) tokens.push(i);
    if (end < total - 1) tokens.push("gap");
    tokens.push(total);
  }
  if (hasMore) tokens.push("gap");
  const buttons = tokens.map((token) => token === "gap"
    ? '<span class="mw-pagination__gap" aria-hidden="true">…</span>'
    : `<button type="button" class="${cx("mw-pagination__page", token === current && "is-current")}" data-pagination="page" data-page="${token}"${
        token === current ? ' aria-current="page"' : ""
      }${disabled ? " disabled" : ""}>${token}</button>`).join("");
  const prevDisabled = disabled || current <= 1;
  const nextDisabled = disabled || (!hasMore && current >= total);
  return `<nav class="${cx("mw-pagination", options.className)}" data-slot="pagination" aria-label="${escapeHtml(label)}">
    <button type="button" class="mw-pagination__page mw-pagination__nav" data-pagination="prev" data-page="${Math.max(1, current - 1)}"${prevDisabled ? " disabled" : ""} aria-label="${escapeHtml(previous)}">${escapeHtml(previous)}</button>
    ${buttons}
    <button type="button" class="mw-pagination__page mw-pagination__nav" data-pagination="next" data-page="${current + 1}"${nextDisabled ? " disabled" : ""} aria-label="${escapeHtml(next)}">${escapeHtml(next)}</button>
  </nav>`;
}

export function renderBreadcrumb(options: {
  items: ReadonlyArray<{ label: string; href?: string }>;
  className?: string;
  label?: string;
}): string {
  const label = options.label ?? uiDefault("Breadcrumb", () => t.text("common.breadcrumb.label"));
  return `<nav class="${cx("mw-breadcrumb", options.className)}" data-slot="breadcrumb" aria-label="${escapeHtml(label)}"><ol>${
    options.items.map((item, index) => {
      const last = index === options.items.length - 1;
      const inner = item.href && !last
        ? `<a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a>`
        : `<span${last ? " aria-current=\"page\"" : ""}>${escapeHtml(item.label)}</span>`;
      return `<li>${inner}</li>`;
    }).join("")
  }</ol></nav>`;
}

export function renderCombobox(options: {
  labelledBy?: string;
  placeholder?: string;
  items: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<div class="${cx("mw-combobox", options.className)}" data-slot="combobox"${renderAttrs(options.attrs)}>
    <input class="mw-input" role="combobox" aria-expanded="false" aria-autocomplete="list"${
      options.labelledBy ? ` aria-labelledby="${escapeHtml(options.labelledBy)}"` : ""
    } placeholder="${escapeHtml(options.placeholder ?? "")}">
    <div class="mw-combobox__list" role="listbox">${options.items}</div>
  </div>`;
}
