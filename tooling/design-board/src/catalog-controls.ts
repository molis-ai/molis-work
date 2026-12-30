import { escapeHtml, icon, renderAlert, renderAutocomplete, renderAvatar, renderBadge, renderButton, renderCalendar, renderCheckbox, renderCheckboxGroup, renderDatePicker, renderEmpty, renderField, renderFieldset, renderForm, renderInput, renderInputGroup, renderKbd, renderLabel, renderMeter, renderNumberField, renderOtpField, renderProgress, renderRadio, renderRadioGroup, renderSelect, renderSeparator, renderSeverityGrid, renderSkeleton, renderSlider, renderSpinner, renderStatusMark, renderSwitch, renderTextarea, renderToast, renderToggle, renderNote, renderSourceLadder, type MwSourceLayer, renderChoice, renderDirectoryPanel, renderDirectoryRow, renderFrame, renderScrollArea } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAccordion, renderBreadcrumb, renderCollapsible, renderCombobox, renderPagination, renderTabs, renderToggleGroup, renderToolbar, renderAlertDialog, renderCommand, renderContextMenu, renderDialog, renderDrawer, renderMenu, renderMenuGroup, renderMenuItem, renderHint, renderPopover, renderPreviewCard, renderSheet, renderTooltip } from "@molis-ai/molis-work-design-system";
import { mark, resolveCatalogSay, section, specimen, type CatalogSay } from "./catalog-parts.js";

// The catalog board's control specimens: buttons, fields, forms, feedback, overlays, menus and tabs.

export function buttonSection(say: CatalogSay = resolveCatalogSay()): string {
  const primary = renderButton({ label: say("common.control.save"), variant: "primary" });
  const secondary = renderButton({ label: say("common.control.cancel"), variant: "secondary" });
  const ghost = renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", icon: "more" });
  const danger = renderButton({ label: say("workbench.catalog-board.ds.ctrl-delete"), variant: "danger" });
  const dangerOutline = renderButton({ label: say("workbench.catalog-board.ds.ctrl-move-trash"), variant: "danger-outline" });
  const link = renderButton({ label: say("workbench.catalog-board.ds.ctrl-open-link"), variant: "link" });
  const iconBtn = renderButton({ label: say("common.control.close"), variant: "ghost", size: "icon", icon: "x", iconOnly: true });
  const loading = renderButton({ label: say("workbench.catalog-board.ds.ctrl-saving"), variant: "primary", loading: true });
  const loadingIcon = renderButton({ label: say("workbench.catalog-board.ds.ctrl-exporting"), variant: "secondary", icon: "download", loading: true });
  const disabled = renderButton({ label: say("workbench.capabilities.unavailable"), variant: "primary", disabled: true });
  const disabledSecondary = renderButton({ label: say("workbench.catalog-board.ds.ctrl-secondary-unavailable"), variant: "secondary", disabled: true });
  const sizes = ["sm", "md", "lg"].map((size) => renderButton({ label: size, variant: "secondary", size: size as "sm" | "md" | "lg" })).join("");
  return section("button", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-primary-action")), `${primary}${secondary}${ghost}`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-destructive")), `${danger}${dangerOutline}`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-text-icon")), `${link}${iconBtn}`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-states")), `${loading}${loadingIcon}${disabled}${disabledSecondary}`)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-sizes")), `<div class="mw-catalog__sizes">${sizes}</div>`)}
    </div>`);
}

export function fieldSection(say: CatalogSay = resolveCatalogSay()): string {
  const input = renderField({
    label: say("workbench.catalog-board.ds.ctrl-goal-name"),
    required: true,
    hint: say("workbench.catalog-board.ds.ctrl-goal-hint"),
    control: renderInput({ name: "catalog-title", placeholder: say("workbench.catalog-board.ds.ctrl-goal-placeholder"), required: true }),
  });
  const invalid = renderField({
    label: say("workbench.catalog-board.ds.ctrl-invalid-label"),
    error: say("workbench.catalog-board.ds.ctrl-invalid-error"),
    control: renderInput({ name: "catalog-invalid", invalid: true, value: "" }),
  });
  const disabledField = renderField({
    label: say("workbench.catalog-board.ds.ctrl-readonly-label"),
    hint: say("workbench.catalog-board.ds.ctrl-readonly-hint"),
    control: renderInput({ name: "catalog-disabled", value: say("workbench.catalog-board.ds.ctrl-sample-unify"), disabled: true }),
  });
  const textarea = renderField({
    label: say("workbench.catalog-board.ds.ctrl-outcome-label"),
    control: renderTextarea({ name: "catalog-outcome", placeholder: say("workbench.catalog-board.ds.ctrl-outcome-placeholder") }),
  });
  const select = renderField({
    label: say("workbench.catalog-board.ds.ctrl-parent-goal"),
    control: renderSelect({
      name: "catalog-parent",
      optionsHtml: `<option value="">${escapeHtml(say("workbench.catalog-board.ds.ctrl-standalone-goal"))}</option><option value="a">${escapeHtml(say("workbench.catalog-board.ds.ctrl-product-chain"))}</option>`,
    }),
  });
  const checks = `${renderCheckbox({ name: "catalog-dep", label: say("workbench.catalog-board.ds.ctrl-dep-required"), checked: true })}${renderCheckbox({ name: "catalog-dep-off", label: say("workbench.catalog-board.ds.ctrl-dep-disabled"), disabled: true })}${renderRadio({ name: "catalog-radio", value: "a", label: say("workbench.catalog-board.ds.ctrl-option-a"), checked: true })}${renderRadio({ name: "catalog-radio", value: "b", label: say("workbench.catalog-board.ds.ctrl-option-b") })}${renderSwitch({ name: "catalog-switch", label: say("workbench.catalog-board.ds.ctrl-enable-schedule"), checked: true })}`;
  const group = renderInputGroup({
    start: icon("search"),
    control: renderInput({ type: "search", placeholder: say("workbench.catalog-board.ds.ctrl-search-all") }),
  });
  const fieldset = renderFieldset({
    legend: say("workbench.catalog-board.ds.ctrl-fieldset-legend"),
    hint: say("workbench.catalog-board.ds.ctrl-fieldset-hint"),
    body: renderCheckbox({ name: "catalog-fs", label: say("workbench.catalog-board.ds.ctrl-ds-primitives") }),
  });
  const standaloneLabel = say("workbench.catalog-board.ds.ctrl-spec-label");
  return section("field", say, `<div class="mw-catalog__specimens">
      ${mark("field", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-default")), input))}
      ${mark("input", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-error")), invalid))}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-disabled")), disabledField)}
      ${mark("textarea", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-multiline")), textarea))}
      ${mark("select", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-select")), select))}
      ${mark("label", specimen(escapeHtml(standaloneLabel), renderLabel({ text: standaloneLabel })))}
      ${mark("checkbox", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-choice-controls")), checks))}
      ${mark("input-group", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-input-group")), group))}
      ${mark("fieldset", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-fieldset")), fieldset))}
    </div>`);
}

export function groupsSection(say: CatalogSay = resolveCatalogSay()): string {
  return section("groups", say, `<div class="mw-catalog__specimens">${mark("checkbox-group", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-checkbox-group")), renderCheckboxGroup({
      legend: say("workbench.catalog-board.ds.ctrl-completion-deps"),
      body: renderCheckbox({ name: "g1", label: say("workbench.catalog-board.ds.ctrl-design-system") }) + renderCheckbox({ name: "g2", label: say("workbench.catalog-board.ds.ctrl-browser-verify") }),
    })))}${mark("radio-group", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-radio-group")), renderRadioGroup({
      legend: say("workbench.catalog-board.ds.ctrl-view-legend"),
      name: "catalog-view",
      items: [{ value: "list", label: say("workbench.catalog-board.ds.ctrl-view-list"), checked: true }, { value: "board", label: say("workbench.catalog-board.ds.ctrl-view-board") }],
    })))}${mark("switch", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-switch")), renderSwitch({ name: "catalog-switch-2", label: say("workbench.catalog-board.ds.ctrl-show-archived"), checked: false })))}</div>`);
}

export function advancedFieldSection(say: CatalogSay = resolveCatalogSay()): string {
  return section("advanced-field", say, `<div class="mw-catalog__specimens">
      ${mark("number-field", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-number")), renderNumberField({ name: "priority", value: 50, min: 0, max: 100 })))}
      ${mark("otp-field", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-otp")), renderOtpField({ name: "otp" })))}
      ${mark("slider", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-slider")), renderSlider({ name: "density", value: 28, min: 24, max: 44, label: say("workbench.catalog-board.ds.ctrl-density-label") })))}
      ${mark("meter", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-meter")), renderMeter({ value: 64, label: say("workbench.catalog-board.ds.ctrl-subitem-progress") })))}
      ${mark("autocomplete", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-autocomplete")), renderAutocomplete({
      placeholder: say("workbench.catalog-board.ds.ctrl-search-goal"),
      items: `<button type="button" role="option">${escapeHtml(say("workbench.catalog-board.ds.ctrl-sample-unify"))}</button><button type="button" role="option">${escapeHtml(say("workbench.catalog-board.ds.ctrl-product-chain"))}</button>`,
    })))}
    </div>`);
}

export function formSection(say: CatalogSay = resolveCatalogSay()): string {
  const primary = renderButton({ label: say("common.control.save"), variant: "primary" });
  const secondary = renderButton({ label: say("common.control.cancel"), variant: "secondary" });
  const input = renderField({
    label: say("workbench.catalog-board.ds.ctrl-goal-name"),
    required: true,
    hint: say("workbench.catalog-board.ds.ctrl-goal-hint"),
    control: renderInput({ name: "catalog-title", placeholder: say("workbench.catalog-board.ds.ctrl-goal-placeholder"), required: true }),
  });
  const form = renderForm({
    header: `<div><h2>${escapeHtml(say("workbench.catalog-board.ds.ctrl-form-title"))}</h2><p>${escapeHtml(say("workbench.catalog-board.ds.ctrl-form-subtitle"))}</p></div>`,
    body: input,
    footer: `${secondary}${primary}`,
    className: "mw-catalog-form",
  });
  return section("form", say, form);
}

export function badgeSection(say: CatalogSay = resolveCatalogSay()): string {
  const draft = say("workbench.catalog-board.ds.ctrl-status-draft");
  const done = say("workbench.catalog-board.ds.ctrl-status-done");
  const review = say("workbench.catalog-board.ds.ctrl-status-review");
  const badges = `<div class="mw-catalog__row">${([[draft, "neutral"], [say("workbench.assistant-delivery.progress"), "info"], [done, "success"], [review, "warning"], [say("workbench.assistant-delivery.failed"), "danger"]] as const)
    .map(([label, tone]) => renderBadge({ label, tone }))
    .join("")}</div><div class="mw-catalog__row">${([[draft, "draft", "idle"], [say("workbench.assistant-delivery.progress"), "doing", "progress"], [done, "done", "done"], [review, "verify", "attention"], [say("workbench.assistant-delivery.failed"), "failed", "blocked"]] as const)
    .map(([label, state, tone]) => renderStatusMark({ label, state, tone }))
    .join("")}</div>`;
  const alerts = renderAlert({ title: say("workbench.catalog-board.ds.ctrl-alert-fail-title"), body: say("workbench.catalog-board.ds.ctrl-alert-fail-body"), tone: "danger" })
    + renderAlert({ title: say("workbench.catalog-board.ds.ctrl-alert-ok-title"), body: say("workbench.catalog-board.ds.ctrl-alert-ok-body"), tone: "success" });
  const empty = renderEmpty({
    icon: "terminal",
    title: say("workbench.catalog-board.ds.ctrl-empty-session-title"),
    body: say("workbench.catalog-board.ds.ctrl-empty-session-body"),
    action: renderButton({ label: say("workbench.catalog-board.ds.ctrl-empty-session-action"), icon: "plus", variant: "primary" }),
  });
  const emptyStarts = renderEmpty({
    icon: "note",
    title: say("workbench.catalog-board.ds.ctrl-empty-doc-title"),
    body: say("workbench.catalog-board.ds.ctrl-empty-doc-body"),
    action: `<div class="mw-empty__actions">${renderButton({ label: say("workbench.catalog-board.ds.ctrl-empty-from-template"), icon: "library", variant: "secondary" })}${renderButton({ label: say("workbench.catalog-board.ds.ctrl-empty-import-doc"), icon: "upload", variant: "secondary" })}</div>`,
  });
  return section("badge", say, `<div class="mw-catalog__specimens">
      ${mark("badge", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-status-badges")), badges))}
      ${mark("alert", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-alerts")), alerts))}
      ${mark("empty", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-empty-one")), empty))}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-empty-several")), emptyStarts)}
    </div>`);
}

/**
 * The 3 × 3 position mark (risk plugin, batch 17): every place in both sizes, the tone the caller picks, the axis titles,
 * and how it sits in a 390-wide overview row. Light, dark and forced colours come from the board's switches.
 */
export function severityGridSection(say: CatalogSay = resolveCatalogSay()): string {
  const levels = [say("workbench.catalog-board.ds.sev-level-low"), say("workbench.catalog-board.ds.sev-level-medium"), say("workbench.catalog-board.ds.sev-level-high")];
  const tone = (row: number, column: number) => row + column >= 5 ? "danger" as const : row + column === 4 ? "warning" as const : "neutral" as const;
  const every = (size: "small" | "large") => [3, 2, 1].flatMap((row) => [1, 2, 3].map((column) => renderSeverityGrid({
    row, column, tone: tone(row, column), size, label: say("workbench.catalog-board.ds.sev-cell-label", { impact: levels[row - 1]!, likelihood: levels[column - 1]! }),
  }))).join("");
  // The second specimen demonstrates the English axes in every locale. Both describe the same marked cell.
  const cell = { row: 3, column: 2 } as const;
  const english = [say("workbench.catalog-board.ds.sev-axes-en-low"), say("workbench.catalog-board.ds.sev-axes-en-medium"), say("workbench.catalog-board.ds.sev-axes-en-high")];
  const axes = [levels, english].map((words, example) => {
    const impact = words[cell.row - 1]!, likelihood = words[cell.column - 1]!;
    return renderSeverityGrid({
      ...cell, tone: tone(cell.row, cell.column), size: "large",
      label: say(example ? "workbench.catalog-board.ds.sev-axes-label-2" : "workbench.catalog-board.ds.sev-axes-label-1", { impact, likelihood }),
      rowLabel: say(example ? "workbench.catalog-board.ds.sev-axes-row-2" : "workbench.catalog-board.ds.sev-axes-row-1", { impact }),
      columnLabel: say(example ? "workbench.catalog-board.ds.sev-axes-col-2" : "workbench.catalog-board.ds.sev-axes-col-1", { likelihood }),
    });
  }).join("");
  const row = `<div style="inline-size: min(390px, 100%); display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px">${
    renderSeverityGrid({ row: 2, column: 3, tone: "danger", label: say("workbench.catalog-board.ds.sev-row-label") })}<span style="flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${escapeHtml(say("workbench.catalog-board.ds.sev-row-title"))}</span>${
    renderBadge({ label: say("workbench.catalog-board.ds.sev-row-status"), tone: "info" })}</div>`;
  return section("severity-grid", say, `<div class="mw-catalog__specimens">
      ${mark("severity-grid", specimen(escapeHtml(say("workbench.catalog-board.ds.sev-spec-small")), every("small")))}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.sev-spec-large")), every("large"))}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.sev-spec-axes")), axes)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ds.sev-spec-row")), row)}
    </div>`);
}

export function feedbackSection(say: CatalogSay = resolveCatalogSay()): string {
  return section("feedback", say, `<div class="mw-catalog__specimens">
      ${mark("toast", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-toast")), `<div class="mw-catalog__toasts">${renderToast({ message: say("workbench.catalog-board.ds.ctrl-toast-saved"), tone: "success" })}${renderToast({ message: say("workbench.catalog-board.ds.ctrl-toast-trashed"), action: { label: say("workbench.catalog-board.ds.ctrl-undo") } })}${renderToast({ message: say("workbench.catalog-board.ds.ctrl-toast-failed"), tone: "danger" })}</div>`))}
      ${mark("spinner", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-spinner")), renderSpinner({ label: say("workbench.catalog-board.ds.ctrl-loading") })))}
      ${mark("skeleton", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-skeleton")), renderSkeleton()))}
      ${mark("progress", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-progress")), renderProgress({ value: 40, label: say("workbench.catalog-board.ds.ctrl-subitem-progress") })))}
      ${mark("kbd", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-kbd")), renderKbd("⇧F10")))}
      ${mark("avatar", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-avatar")), renderAvatar({ label: say("workbench.catalog-board.ds.ctrl-avatar-name") })))}
    </div>`);
}

export function separatorSection(say: CatalogSay = resolveCatalogSay()): string {
  return section("separator", say, renderSeparator());
}

export function calendarSection(say: CatalogSay = resolveCatalogSay()): string {
  const title = say("workbench.catalog-board.ds.cal-title-sep-2026");
  const weekdays = [
    say("workbench.catalog-board.ds.cal-wd-mon"),
    say("workbench.catalog-board.ds.cal-wd-tue"),
    say("workbench.catalog-board.ds.cal-wd-wed"),
    say("workbench.catalog-board.ds.cal-wd-thu"),
    say("workbench.catalog-board.ds.cal-wd-fri"),
    say("workbench.catalog-board.ds.cal-wd-sat"),
    say("workbench.catalog-board.ds.cal-wd-sun"),
  ];
  const calendar = renderCalendar({ year: 2026, month: 8, today: "2026-09-17", selected: "2026-09-10", title, weekdays });
  const datePicker = renderDatePicker({
    name: "catalog-date",
    value: "2026-09-17",
    placeholder: say("workbench.catalog-board.ds.cal-placeholder"),
    calendar: { year: 2026, month: 8, today: "2026-09-17", selected: "2026-09-17", compact: true, title, weekdays },
  });
  return section("calendar", say, `<div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.ds.cal-spec-month")), calendar)}${mark("date-picker", specimen(escapeHtml(say("workbench.catalog-board.ds.cal-spec-picker")), datePicker))}</div>`);
}

export function overlaySection(say: CatalogSay = resolveCatalogSay()): string {
  const primary = renderButton({ label: say("common.control.save"), variant: "primary" });
  const secondary = renderButton({ label: say("common.control.cancel"), variant: "secondary" });
  const danger = renderButton({ label: say("workbench.catalog-board.ds.ctrl-delete"), variant: "danger" });
  const closeLabel = say("common.control.close");
  const input = renderField({
    label: say("workbench.catalog-board.ds.ctrl-goal-name"),
    required: true,
    hint: say("workbench.catalog-board.ds.ctrl-goal-hint"),
    control: renderInput({ name: "catalog-title", placeholder: say("workbench.catalog-board.ds.ctrl-goal-placeholder"), required: true }),
  });
  const sheet = renderSheet({
    labelledBy: "catalog-sheet-title",
    title: say("workbench.catalog-board.ds.ctrl-sheet-title"),
    description: say("workbench.catalog-board.ds.ctrl-sheet-desc"),
    body: input,
    footer: `${secondary}${primary}`,
    closeLabel,
    attrs: { "data-catalog-demo": "sheet" },
  });
  const dialog = renderDialog({
    labelledBy: "catalog-dialog-title",
    title: say("workbench.catalog-board.ds.ctrl-dialog-title"),
    description: say("workbench.catalog-board.ds.ctrl-dialog-desc"),
    body: `<p>${escapeHtml(say("workbench.catalog-board.ds.ctrl-dialog-body"))}</p>`,
    footer: `${secondary}${primary}`,
    closeLabel,
    attrs: { "data-catalog-demo": "dialog" },
  });
  const alertDialog = renderAlertDialog({
    labelledBy: "catalog-alert-title",
    title: say("workbench.catalog-board.ds.ctrl-move-trash"),
    description: say("workbench.catalog-board.ds.ctrl-alert-desc"),
    body: `<p>${escapeHtml(say("workbench.catalog-board.ds.ctrl-alert-body"))}</p>`,
    footer: `${secondary}${danger}`,
    closeLabel,
    attrs: { "data-catalog-demo": "alert" },
  });
  const drawer = renderDrawer({
    labelledBy: "catalog-drawer-title",
    title: say("workbench.catalog-board.ds.ctrl-drawer-title"),
    description: say("workbench.catalog-board.ds.ctrl-drawer-desc"),
    body: `<p>Goals / Feed / Session</p>`,
    footer: secondary,
    closeLabel,
    attrs: { "data-catalog-demo": "drawer" },
  });
  return section("overlay", say, `
      <div class="mw-catalog__specimens">${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-open-overlays")), `
        ${renderButton({ label: say("workbench.catalog-board.ds.ctrl-open-sheet"), variant: "secondary", attrs: { "data-catalog-open": "sheet" } })}
        ${renderButton({ label: say("workbench.catalog-board.ds.ctrl-open-dialog"), variant: "secondary", attrs: { "data-catalog-open": "dialog" } })}
        ${renderButton({ label: say("workbench.catalog-board.ds.ctrl-open-alert"), variant: "danger-outline", attrs: { "data-catalog-open": "alert" } })}
        ${renderButton({ label: say("workbench.catalog-board.ds.ctrl-open-drawer"), variant: "secondary", attrs: { "data-catalog-open": "drawer" } })}
      `)}</div>
      ${mark("sheet", sheet)}${mark("dialog", dialog)}${mark("alert-dialog", alertDialog)}${mark("drawer", drawer)}`);
}

export function menuSection(say: CatalogSay = resolveCatalogSay()): string {
  return section("menu", say, `<div class="mw-catalog__specimens">${mark("menu", specimen(say("workbench.catalog-controls.menu"), renderMenu({
      items: renderMenuGroup({ items: renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-rename"), iconName: "edit", shortcut: "F2" }) + renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-copy-link"), iconName: "link", shortcut: "⌘C" }) + renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-move-project"), iconName: "folder", disabled: true }) })
        + renderMenuGroup({ items: renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-delete"), iconName: "trash", danger: true, shortcut: "⌘⌫" }) }),
    })))}${mark("context-menu", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-context-menu")), renderContextMenu({
      items: renderMenuGroup({ label: say("workbench.catalog-board.ds.ctrl-menu-display"), items: renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-line-numbers"), checked: true }) + renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-word-wrap"), checked: false }) })
        + renderMenuGroup({ items: renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-pin-tab"), iconName: "pin" }) + renderMenuItem({ label: say("workbench.catalog-board.ds.ctrl-menu-close-tab"), iconName: "x", danger: true, shortcut: "⌘W" }) }),
    })))}${mark("popover", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-popover")), renderPopover({ body: `<div class="mw-catalog__row">${renderInput({ name: "catalog-link", placeholder: say("workbench.catalog-board.ds.ctrl-popover-placeholder"), size: "sm" })}${renderButton({ label: say("workbench.catalog-board.ds.ctrl-apply"), variant: "primary" })}</div>`, preview: true })))}${mark("tooltip", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-hint")), renderHint({ id: "catalog-hint", label: say("workbench.catalog-board.ds.ctrl-hint-label"), text: say("workbench.catalog-board.ds.ctrl-hint-text") })) + specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-tooltip")), renderTooltip({ text: say("workbench.catalog-board.ds.ctrl-tooltip-goal") })))}${mark("command", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-command")), renderCommand({
      labelledBy: "catalog-command",
      placeholder: say("workbench.catalog-board.ds.ctrl-command-placeholder"),
      groups: `<button type="button" role="option">${escapeHtml(say("workbench.catalog-board.ds.ctrl-command-item"))}</button>`,
    })))}${mark("preview-card", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-preview")), renderPreviewCard({ title: say("workbench.catalog-board.ds.ctrl-sample-unify"), body: say("workbench.catalog-board.ds.ctrl-preview-body") })))}</div>`);
}

export function tabsSection(say: CatalogSay = resolveCatalogSay()): string {
  const primary = renderButton({ label: say("common.control.save"), variant: "primary" });
  const ghost = renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", icon: "more" });
  return section("tabs", say, `<div class="mw-catalog__specimens">${mark("tabs", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-tabs")), renderTabs({
      label: say("workbench.catalog-board.ds.ctrl-tabs-aria"),
      tabs: [{ id: "overview", label: say("workbench.catalog-board.ds.ctrl-tab-overview"), selected: true }, { id: "agenda", label: say("workbench.catalog-board.ds.ctrl-tab-schedule") }],
    })))}${mark("toolbar", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-toolbar")), renderToolbar({ body: primary + ghost })))}${mark("toggle", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-toggle")), renderToggle({ label: say("workbench.catalog-board.ds.ctrl-toggle-pin"), pressed: true })))}${mark("toggle-group", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-toggle-group")), renderToggleGroup({
      viewSwitch: true, label: say("workbench.catalog-board.ds.ctrl-view-legend"),
      items: [{ value: "list", label: say("workbench.catalog-board.ds.ctrl-view-list"), current: true }, { value: "board", label: say("workbench.catalog-board.ds.ctrl-view-board") }, { value: "canvas", label: say("workbench.catalog-board.ds.ctrl-view-canvas") }],
    })))}${mark("collapsible", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-collapsible")), renderCollapsible({ summary: say("workbench.catalog-board.ds.ctrl-collapsible-summary"), body: `<p>${escapeHtml(say("workbench.catalog-board.ds.ctrl-collapsible-body"))}</p>` })))}${specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-disclosure")), `<details class="mw-disclosure"><summary>${escapeHtml(say("workbench.catalog-board.ds.ctrl-disclosure-summary"))}</summary></details>`)}${mark("combobox", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-combobox")), renderCombobox({
      placeholder: say("workbench.catalog-board.ds.ctrl-select-goal"),
      items: `<button type="button" role="option">${escapeHtml(say("workbench.catalog-board.ds.ctrl-product-chain"))}</button>`,
    })))}${mark("accordion", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-accordion")), renderAccordion({
      items: [
        { summary: say("workbench.catalog-board.ds.ctrl-acc-project"), body: `<p>${escapeHtml(say("workbench.catalog-board.ds.ctrl-acc-project-body"))}</p>`, open: true },
        { summary: say("workbench.catalog-board.ds.ctrl-acc-rules"), body: `<p>${escapeHtml(say("workbench.catalog-board.ds.ctrl-acc-rules-body"))}</p>` },
      ],
    })))}${mark("pagination", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-pagination")), renderPagination({ page: 2, pages: 5 })))}${mark("breadcrumb", specimen(escapeHtml(say("workbench.catalog-board.ds.ctrl-spec-breadcrumb")), renderBreadcrumb({
      items: [{ label: say("workbench.catalog-board.ds.ctrl-bc-planning"), href: "#" }, { label: say("workbench.catalog-board.ds.ctrl-bc-work-type") }, { label: say("workbench.catalog-board.ds.ctrl-bc-current") }],
    })))}</div>`);
}

// The board's parts for a setting that falls back to a wider layer (docs/design/role-scope/README.md「组件板新增」, plan C decided
// by the user 2026-11-04): the source ladder that lays the layers out nearest first, and the quiet note under a control. Their rules
// are SOURCE_LADDER_STYLES in the served sheets, since the role settings in a project and in Settings draw them.


/** The four layers of a role, from nearest to farthest, each with where it stands in this specimen. */
function roleLadder(say: CatalogSay, states: readonly [MwSourceLayer["state"], MwSourceLayer["state"], MwSourceLayer["state"], MwSourceLayer["state"]], values: { project?: string; mine?: string } = {}): string {
  const names = [say("workbench.catalog-source-ladder.task"), say("workbench.catalog-source-ladder.project"), say("workbench.catalog-source-ladder.mine"), say("workbench.catalog-source-ladder.otherwise")];
  const shown = [say("workbench.catalog-source-ladder.task-only"), values.project ?? say("workbench.catalog-source-ladder.not-set"), values.mine ?? say("workbench.catalog-source-ladder.not-set"), say("workbench.catalog-source-ladder.assistant")];
  return renderSourceLadder({ label: say("workbench.catalog-source-ladder.label"), layers: names.map((name, index) => ({ name, value: shown[index]!, state: states[index]! })) });
}

export function sourceLadderSection(say: CatalogSay): string {
  const reviewer = say("workbench.catalog-source-ladder.reviewer"), researcher = say("workbench.catalog-source-ladder.researcher");
  return section("source-ladder", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-source-ladder.follows-mine"), roleLadder(say, ["empty", "empty", "on", "under"], { mine: researcher }))}
    ${specimen(say("workbench.catalog-source-ladder.project-own"), roleLadder(say, ["empty", "on", "under", "under"], { project: reviewer, mine: researcher }))}
    ${specimen(say("workbench.catalog-source-ladder.project-off"), roleLadder(say, ["empty", "off", "under", "on"], { project: say("workbench.catalog-source-ladder.weekly-off"), mine: researcher }))}
    ${specimen(say("workbench.catalog-source-ladder.nothing-set"), roleLadder(say, ["empty", "empty", "empty", "on"]))}
    ${specimen(say("workbench.catalog-source-ladder.long-value"), roleLadder(say, ["empty", "on", "under", "under"], { project: say("workbench.catalog-source-ladder.long-name"), mine: researcher }))}
  </div>`);
}

export function noteSection(say: CatalogSay): string {
  return section("note", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-source-ladder.note-plain"), renderNote({ text: say("workbench.catalog-source-ladder.note-narrow"), icon: "shield" }))}
    ${specimen(say("workbench.catalog-source-ladder.note-history"), renderNote({ text: say("workbench.catalog-source-ladder.note-restore"), icon: "history" }))}
    ${specimen(say("workbench.catalog-source-ladder.note-warning"), renderNote({ text: say("workbench.catalog-source-ladder.note-warn-text"), tone: "warning", icon: "circle-alert" }))}
  </div>`);
}

// The catalog board's choice group and composition specimens: the same primitives put together as product pages do.

export function choiceSection(say: CatalogSay = resolveCatalogSay()): string {
  return section("choice", say, `<div class="mw-catalog__specimens">
    ${mark("choice", specimen(escapeHtml(say("workbench.catalog-board.ds.choice-btn-caption")), `<div class="mw-choice-group" role="group" aria-label="${escapeHtml(say("workbench.catalog-board.ds.choice-theme-aria"))}" data-catalog-choice-group>${renderChoice({ label: say("workbench.context-onboarding.light"), icon: "sun", selected: true })}${renderChoice({ label: say("workbench.context-onboarding.dark"), icon: "moon" })}${renderChoice({ label: say("workbench.catalog-board.ds.choice-follow-system"), icon: "system" })}</div>`))}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.choice-link-caption")), `<div class="mw-choice-group" role="group" aria-label="${escapeHtml(say("workbench.catalog-board.ds.choice-lang-aria"))}">${renderChoice({ label: say("workbench.catalog-board.ds.choice-lang-zh"), href: "#choice", selected: true })}${renderChoice({ label: "English", href: "#choice" })}</div>`)}
  </div>`);
}

export function composeSection(say: CatalogSay = resolveCatalogSay()): string {
  const firstTitle = say("workbench.catalog-board.ds.compose-item-1-title");
  const firstCaption = say("workbench.catalog-board.ds.compose-item-1-caption");
  const goalsLabel = say("workbench.catalog-board.ds.compose-goals-label");
  const composeRows = [
    [firstTitle, firstCaption, "progress"],
    [say("workbench.catalog-board.ds.compose-item-2-title"), say("workbench.catalog-board.ds.compose-item-2-caption"), "attention"],
    [say("workbench.catalog-board.ds.compose-item-3-title"), say("workbench.catalog-board.ds.compose-item-3-caption"), "idle"],
  ].map(([title, caption, tone], index) => renderDirectoryRow({
    title, caption, icon: "target", density: "meta", current: index === 0, statusTone: tone as "progress" | "attention" | "idle",
    attrs: { "data-compose-item": title, "data-compose-caption": caption },
  })).join("");
  const composeSplit = `<div class="mw-compose mw-compose--split" data-compose-split>
    <div class="mw-compose__list">${renderDirectoryPanel({ pluginId: "compose-list", label: goalsLabel, listLabel: goalsLabel, listRole: "none", body: composeRows, add: { label: say("workbench.catalog-board.ds.compose-new-goal") } })}</div>
    <div class="mw-compose__detail">${renderFrame({
      title: firstTitle,
      description: firstCaption,
      action: renderButton({ label: say("workbench.catalog-board.ds.compose-record-progress"), variant: "primary", size: "sm", icon: "plus" }),
      panel: `<p data-compose-body>${escapeHtml(say("workbench.catalog-board.ds.compose-detail-body"))}</p>`,
    })}</div>
  </div>`;
  const composeFilterMenu = renderMenu({
    items: renderMenuItem({ label: say("workbench.catalog-board.ds.compose-filter-active"), iconName: "check" })
      + renderMenuItem({ label: say("workbench.catalog-board.ds.compose-filter-archived"), iconName: "archive" })
      + renderMenuItem({ label: say("workbench.catalog-board.ds.compose-filter-clear"), iconName: "x" }),
    labelledBy: "compose-filter-button",
    className: "mw-anchored-menu",
    attrs: { id: "compose-filter-menu", popover: "auto" },
  });
  const filterLabel = say("workbench.catalog-board.ds.compose-filter-action");
  const newLabel = say("workbench.catalog-board.ds.compose-new-action");
  const composeToolbar = `<div class="mw-compose mw-compose--toolbar">${renderToolbar({ body: `
    <div class="mw-compose__search">${renderInputGroup({ start: icon("search"), control: renderInput({ type: "search", placeholder: say("workbench.catalog-board.ds.compose-search-placeholder") }) })}</div>
    ${renderToggleGroup({ viewSwitch: true, label: say("workbench.catalog-board.ds.compose-view-label"), items: [{ value: "list", label: say("workbench.catalog-board.ds.compose-view-list"), current: true }, { value: "board", label: say("workbench.catalog-board.ds.compose-view-board") }, { value: "canvas", label: say("workbench.catalog-board.ds.compose-view-canvas") }] })}
    ${renderButton({ label: filterLabel, variant: "secondary", icon: "filter", attrs: { id: "compose-filter-button", "data-anchored-menu": true, popovertarget: "compose-filter-menu", "aria-controls": "compose-filter-menu", "aria-expanded": "false", "aria-haspopup": "menu" } })}${composeFilterMenu}
    <span class="mw-compose__spacer"></span>
    ${renderButton({ label: newLabel, variant: "primary", icon: "plus" })}` })}</div>`;
  const composeForm = renderForm({
    header: `<div><h2>${escapeHtml(say("workbench.catalog-board.ds.compose-form-title"))}</h2><p>${escapeHtml(say("workbench.catalog-board.ds.compose-form-subtitle"))}</p></div>`,
    body: renderAlert({ title: say("workbench.catalog-board.ds.compose-form-alert-title"), body: say("workbench.catalog-board.ds.compose-form-alert-body"), tone: "danger" })
      + renderField({ label: say("workbench.catalog-board.ds.compose-form-url-label"), error: say("workbench.catalog-board.ds.compose-form-url-error"), control: renderInput({ name: "compose-url", value: "example", invalid: true }) })
      + renderField({ label: say("workbench.catalog-board.ds.compose-form-name-label"), hint: say("workbench.catalog-board.ds.compose-form-name-hint"), control: renderInput({ name: "compose-name", value: say("workbench.catalog-board.ds.compose-form-name-value") }) })
      + renderField({ label: say("workbench.catalog-board.ds.compose-form-note-label"), control: renderTextarea({ name: "compose-note", placeholder: say("workbench.catalog-board.ds.compose-form-note-placeholder") }) }),
    footer: `${renderButton({ label: say("common.control.cancel"), variant: "secondary" })}${renderButton({ label: say("common.control.save"), variant: "primary" })}`,
    className: "mw-catalog-form",
  });
  const composeDialog = renderDialog({
    labelledBy: "compose-dialog-title",
    title: say("workbench.catalog-board.ds.compose-move-title"),
    description: say("workbench.catalog-board.ds.compose-move-desc"),
    body: renderField({ label: say("workbench.catalog-board.ds.compose-move-project-label"), control: renderSelect({ name: "compose-project", optionsHtml: `<option>${escapeHtml(say("workbench.catalog-board.ds.compose-project-demo"))}</option><option>${escapeHtml(say("workbench.catalog-board.ds.compose-project-growth"))}</option><option>Research</option>` }) })
      + `<div class="mw-compose__anchor mw-compose__anchor--inline">${renderButton({ label: say("workbench.catalog-board.ds.compose-more-actions"), variant: "secondary", icon: "more", attrs: { "data-compose-menu-toggle": "", "aria-expanded": "false", "aria-haspopup": "menu" } })}<div class="mw-compose__menu" data-compose-menu hidden>${renderMenu({ items: renderMenuItem({ label: say("workbench.catalog-board.ds.compose-copy-link"), iconName: "link" }) + renderMenuItem({ label: say("workbench.catalog-board.ds.compose-move-trash"), iconName: "trash", danger: true }) })}</div></div>`,
    footer: `${renderButton({ label: say("common.control.cancel"), variant: "secondary", attrs: { "data-dialog-close": "" } })}${renderButton({ label: say("workbench.catalog-board.ds.compose-move-confirm"), variant: "primary" })}`,
    closeLabel: say("common.control.close"),
    attrs: { "data-catalog-demo": "compose-dialog" },
  });
  const composeLong = `<div class="mw-compose mw-compose--long">${renderScrollArea({
    className: "mw-compose__scroll",
    body: `<h3>${escapeHtml(say("workbench.catalog-board.ds.compose-long-heading"))}</h3><p>${escapeHtml(say("workbench.catalog-board.ds.compose-long-intro"))}</p>
      <pre class="mw-compose__code"><code>pnpm --filter ./packages/design-system --filter ./apps/workbench run build && node dist/web/server.js --port 4251 --home ~/.molis-work</code></pre>
      ${renderScrollArea({ className: "mw-compose__nested", body: Array.from({ length: 12 }, (_, index) => `<p>${escapeHtml(say("workbench.catalog-board.ds.compose-long-attachment", { index: index + 1 }))}</p>`).join("") })}
      ${Array.from({ length: 6 }, (_, index) => `<p>${escapeHtml(say("workbench.catalog-board.ds.compose-long-paragraph", { index: index + 1 }))}</p>`).join("")}`,
  })}</div>`;
  const composeNarrow = `<div class="mw-compose mw-compose--narrow" data-compose-narrow>
    <div class="mw-compose__density"><span>${escapeHtml(say("workbench.catalog-board.ds.compose-density-label"))}</span><div class="mw-choice-group" role="group" aria-label="${escapeHtml(say("workbench.context-onboarding.interface-density"))}">${renderChoice({ label: say("workbench.context-onboarding.standard"), icon: "rows", selected: true, attrs: { "data-density-option": "standard" } })}${renderChoice({ label: say("workbench.context-onboarding.compact"), icon: "list", attrs: { "data-density-option": "compact" } })}</div></div>
    <div class="mw-compose__resizable">${renderToolbar({ body: `${renderButton({ label: newLabel, variant: "primary", icon: "plus" })}${renderButton({ label: filterLabel, variant: "secondary", icon: "filter" })}${renderButton({ label: say("workbench.catalog-board.ds.compose-workflow-action"), variant: "ghost", icon: "workflow" })}` })}${renderDirectoryPanel({ pluginId: "compose-narrow", label: goalsLabel, listLabel: goalsLabel, listRole: "none", body: composeRows })}</div>
    <p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-board.ds.compose-narrow-hint"))}</p>
  </div>`;
  return section("compose", say, `<div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.compose-spec-split")), composeSplit)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.compose-spec-toolbar")), composeToolbar)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.compose-spec-form")), composeForm)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.compose-spec-dialog")), renderButton({ label: say("workbench.catalog-board.ds.compose-open-dialog"), variant: "secondary", attrs: { "data-catalog-open": "compose-dialog" } }) + composeDialog)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.compose-spec-long")), composeLong)}
    ${specimen(escapeHtml(say("workbench.catalog-board.ds.compose-spec-narrow")), composeNarrow)}
  </div>`);
}

type UsageText = (say: CatalogSay) => string;

// When each part on the board is for, and what it is not for. The words are in the board's locale pack
// (`workbench.catalog-board.use.<section>-when`, `-avoid`); a section listed here has the first, and the second where `avoid` is set.
// A rule belongs here only when DESIGN.md or the design skill already states it: the board repeats the rule beside the part, it does not make new ones.
// `names` says what the part is called where the specimen's own classes would not (an attribute, a token, a page function).
export const CATALOG_USAGE: Readonly<Record<string, { readonly when: UsageText; readonly avoid?: UsageText; readonly names?: readonly string[] }>> = {
  "list-stage": { when: say => say("workbench.catalog-board.use.list-stage-when"), avoid: say => say("workbench.catalog-board.use.list-stage-avoid"), names: [".mw-stage-list-detail", "[data-detail-mode]", "[data-stage-view]", "[data-list-width=wide]"] },
  "selection-bar": { when: say => say("workbench.catalog-board.use.selection-bar-when"), avoid: say => say("workbench.catalog-board.use.selection-bar-avoid"), names: [".mw-selection-bar", "[aria-multiselectable]"] },
  "detail-bar": { when: say => say("workbench.catalog-board.use.detail-bar-when"), avoid: say => say("workbench.catalog-board.use.detail-bar-avoid"), names: [".plugin-stage-detail-bar", ".plugin-stage-back"] },
  "dimmed-rows": { when: say => say("workbench.catalog-board.use.dimmed-rows-when"), avoid: say => say("workbench.catalog-board.use.dimmed-rows-avoid"), names: ["[data-dimmed]"] },
  widths: { when: say => say("workbench.catalog-board.use.widths-when"), avoid: say => say("workbench.catalog-board.use.widths-avoid"), names: ["--measure-reading", "--measure-form", "--measure-stage", "--measure-wide", "--master-w", "--master-w-wide"] },
  "window-blur": { when: say => say("workbench.catalog-board.use.window-blur-when"), avoid: say => say("workbench.catalog-board.use.window-blur-avoid"), names: ["[data-window-active=false]"] },
  reflow: { when: say => say("workbench.catalog-board.use.reflow-when"), avoid: say => say("workbench.catalog-board.use.reflow-avoid"), names: ["window.molisReflow"] },
  transfer: { when: say => say("workbench.catalog-board.use.transfer-when"), avoid: say => say("workbench.catalog-board.use.transfer-avoid"), names: ["window.molisCraft.transfer", "data-mw-transfer-source"] },
  "content-states": { when: say => say("workbench.catalog-board.use.content-states-when"), avoid: say => say("workbench.catalog-board.use.content-states-avoid"), names: [".mw-empty", ".mw-empty--error", ".mw-skeleton", ".mw-alert"] },
  overflow: { when: say => say("workbench.catalog-board.use.overflow-when"), avoid: say => say("workbench.catalog-board.use.overflow-avoid"), names: ["[data-overflow-fade]", "window.molisShowMore"] },
  "before-after": { when: say => say("workbench.catalog-board.use.before-after-when"), avoid: say => say("workbench.catalog-board.use.before-after-avoid"), names: [".mw-diff", ".mw-diff-split"] },
  notifications: { when: say => say("workbench.catalog-board.use.notifications-when"), avoid: say => say("workbench.catalog-board.use.notifications-avoid"), names: [".mw-notice-bell", ".mw-notices", ".mw-notice"] },
  charts: { when: say => say("workbench.catalog-board.use.charts-when"), avoid: say => say("workbench.catalog-board.use.charts-avoid"), names: [".mw-figure", ".mw-columns", ".mw-chart", ".mw-share", ".mw-heat", ".mw-spark"] },
  "workspace-frame": { when: say => say("workbench.catalog-board.use.workspace-frame-when"), avoid: say => say("workbench.catalog-board.use.workspace-frame-avoid"), names: ["--sheet-shadow", "--lift-1", "--lift-2", "--lift-3"] },
  "text-directory": { when: say => say("workbench.catalog-board.use.text-directory-when"), avoid: say => say("workbench.catalog-board.use.text-directory-avoid"), names: [".mw-text-dir"] },
  "side-column": { when: say => say("workbench.catalog-board.use.side-column-when"), avoid: say => say("workbench.catalog-board.use.side-column-avoid"), names: [".mw-side-column", ".mw-side-block"] },
  "resident-bar": { when: say => say("workbench.catalog-board.use.resident-bar-when"), avoid: say => say("workbench.catalog-board.use.resident-bar-avoid"), names: [".mw-bar-circle", ".mw-capsule", ".mw-bar-tool"] },
  "task-board": { when: say => say("workbench.catalog-board.use.task-board-when"), avoid: say => say("workbench.catalog-board.use.task-board-avoid"), names: [".mw-tasks", ".mw-task-line", ".mw-task-mark", ".mw-task-glance", ".mw-step-change", ".mw-step-add", ".mw-step-said", ".mw-step-work"] },
  "record-tabs": { when: say => say("workbench.catalog-board.use.record-tabs-when"), avoid: say => say("workbench.catalog-board.use.record-tabs-avoid"), names: [".mw-record-tabs", ".mw-record-path", ".mw-record-steps", ".mw-command-record"] },
  composition: { when: say => say("workbench.catalog-board.use.composition-when"), avoid: say => say("workbench.catalog-board.use.composition-avoid"), names: [".mw-page-head", ".mw-rails", ".mw-lead-row", ".mw-agent-dot"] },
  "composition-levels": { when: say => say("workbench.catalog-board.use.composition-levels-when"), avoid: say => say("workbench.catalog-board.use.composition-levels-avoid"), names: [".mw-well", "[aria-current]"] },
  "composition-settings": { when: say => say("workbench.catalog-board.use.composition-settings-when"), avoid: say => say("workbench.catalog-board.use.composition-settings-avoid"), names: [".mw-well", ".mw-well__row"] },
  "composition-budget": { when: say => say("workbench.catalog-board.use.composition-budget-when"), names: ["[data-budget-stage]"] },
  button: { when: say => say("workbench.catalog-board.use.button-when"), avoid: say => say("workbench.catalog-board.use.button-avoid") },
  "button-group": { when: say => say("workbench.catalog-board.use.button-group-when"), avoid: say => say("workbench.catalog-board.use.button-group-avoid") },
  choice: { when: say => say("workbench.catalog-board.use.choice-when"), avoid: say => say("workbench.catalog-board.use.choice-avoid") },
  field: { when: say => say("workbench.catalog-board.use.field-when"), avoid: say => say("workbench.catalog-board.use.field-avoid") },
  groups: { when: say => say("workbench.catalog-board.use.groups-when"), avoid: say => say("workbench.catalog-board.use.groups-avoid") },
  form: { when: say => say("workbench.catalog-board.use.form-when"), avoid: say => say("workbench.catalog-board.use.form-avoid") },
  "drop-zone": { when: say => say("workbench.catalog-board.use.drop-zone-when"), avoid: say => say("workbench.catalog-board.use.drop-zone-avoid") },
  calendar: { when: say => say("workbench.catalog-board.use.calendar-when"), avoid: say => say("workbench.catalog-board.use.calendar-avoid") },
  tabs: { when: say => say("workbench.catalog-board.use.tabs-when"), avoid: say => say("workbench.catalog-board.use.tabs-avoid") },
  feedback: { when: say => say("workbench.catalog-board.use.feedback-when"), avoid: say => say("workbench.catalog-board.use.feedback-avoid") },
  "platform-feedback": { when: say => say("workbench.catalog-board.use.platform-feedback-when"), avoid: say => say("workbench.catalog-board.use.platform-feedback-avoid") },
  overlay: { when: say => say("workbench.catalog-board.use.overlay-when"), avoid: say => say("workbench.catalog-board.use.overlay-avoid") },
  menu: { when: say => say("workbench.catalog-board.use.menu-when"), avoid: say => say("workbench.catalog-board.use.menu-avoid") },
  badge: { when: say => say("workbench.catalog-board.use.badge-when"), avoid: say => say("workbench.catalog-board.use.badge-avoid") },
  "status-ring": { when: say => say("workbench.catalog-board.use.status-ring-when"), avoid: say => say("workbench.catalog-board.use.status-ring-avoid") },
  directory: { when: say => say("workbench.catalog-board.use.directory-when"), avoid: say => say("workbench.catalog-board.use.directory-avoid") },
  rows: { when: say => say("workbench.catalog-board.use.rows-when"), avoid: say => say("workbench.catalog-board.use.rows-avoid") },
  "data-table": { when: say => say("workbench.catalog-board.use.data-table-when"), avoid: say => say("workbench.catalog-board.use.data-table-avoid") },
  layout: { when: say => say("workbench.catalog-board.use.layout-when"), avoid: say => say("workbench.catalog-board.use.layout-avoid") },
  motion: { when: say => say("workbench.catalog-board.use.motion-when"), avoid: say => say("workbench.catalog-board.use.motion-avoid") },
  foundation: { when: say => say("workbench.catalog-board.use.foundation-when"), avoid: say => say("workbench.catalog-board.use.foundation-avoid") },
  composer: { when: say => say("workbench.catalog-board.use.composer-when"), avoid: say => say("workbench.catalog-board.use.composer-avoid") },
  "settings-rows": { when: say => say("workbench.catalog-board.use.settings-rows-when"), avoid: say => say("workbench.catalog-board.use.settings-rows-avoid") },
  "list-detail": { when: say => say("workbench.catalog-board.use.list-detail-when") },
};
