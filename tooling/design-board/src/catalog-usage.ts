import type { CatalogSay } from "./catalog-parts.js";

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
  "content-states": { when: say => say("workbench.catalog-board.use.content-states-when"), avoid: say => say("workbench.catalog-board.use.content-states-avoid"), names: [".mw-empty", ".mw-empty--error", ".mw-skeleton", ".mw-alert"] },
  overflow: { when: say => say("workbench.catalog-board.use.overflow-when"), avoid: say => say("workbench.catalog-board.use.overflow-avoid"), names: ["[data-overflow-fade]", "window.molisShowMore"] },
  "before-after": { when: say => say("workbench.catalog-board.use.before-after-when"), avoid: say => say("workbench.catalog-board.use.before-after-avoid"), names: [".mw-diff", ".mw-diff-split"] },
  notifications: { when: say => say("workbench.catalog-board.use.notifications-when"), avoid: say => say("workbench.catalog-board.use.notifications-avoid"), names: [".mw-notice-bell", ".mw-notices", ".mw-notice"] },
  charts: { when: say => say("workbench.catalog-board.use.charts-when"), avoid: say => say("workbench.catalog-board.use.charts-avoid"), names: [".mw-figure", ".mw-columns", ".mw-chart", ".mw-share", ".mw-heat", ".mw-spark"] },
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
