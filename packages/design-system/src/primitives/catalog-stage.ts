// The board's specimens for a list and its open item: the stage the two share, the bar for several selected rows, the bar at
// the head of an open item, rows that are done with, the widths a page answers to, and a window that is not in front.
// The parts are drawn by the SDK's renderers; the styles below are the board's scaffolding around them.
import {
  escapeHtml, icon, renderBadge, renderButton, renderDirectoryRow, renderKbd, renderListDetailStage, renderSelectionBar,
  renderStageDetailBar, renderStateRing, renderToggle, type PluginIconName,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";

const K = "workbench.catalog-board.st.";
type T = (key: string, values?: Record<string, string | number>) => string;
const reader = (say: CatalogSay): T => (key, values) => say(K + key, values);

const ROWS: ReadonlyArray<{ id: string; mark: PluginIconName }> = [
  { id: "review", mark: "file" }, { id: "vendors", mark: "database" }, { id: "guide", mark: "book" }, { id: "release", mark: "clipboard" },
];

function widths(t: T, fits: ReadonlyArray<{ key: string; px: number }>, current: number): string {
  return `<div class="mw-catalog__row"><div class="mw-toggle-group" data-slot="toggle-group" data-seg-thumb role="group" aria-label="${escapeHtml(t("width-label"))}">${
    fits.map((fit, at) => renderToggle({ label: t(fit.key), pressed: at === current, attrs: { "data-stage-demo-width": String(fit.px) } })).join("")
  }</div><span class="mw-stage-demo__px mw-num" data-stage-demo-px></span></div>`;
}

function stage(t: T, mode: "focus" | "split", view: "list" | "detail"): string {
  const rows = ROWS.map((row, at) => renderDirectoryRow({
    title: t(`row-${row.id}`), caption: t(`row-${row.id}-meta`), icon: row.mark, density: "meta",
    selected: view === "detail" && at === 0, attrs: { "data-stage-demo-open": t(`row-${row.id}`) },
  })).join("");
  const toggle = renderButton({ label: t("list-toggle"), icon: "sidebar", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-stage-list-toggle": "", title: `${t("list-toggle")} ⌘\\` } });
  const actions = toggle
    + renderButton({ label: t("detail-assign"), variant: "secondary", size: "sm" })
    + renderButton({ label: t("detail-done"), variant: "primary", size: "sm", icon: "check" })
    + renderButton({ label: t("detail-more"), icon: "more", iconOnly: true, variant: "ghost", size: "sm" });
  const detail = `${renderStageDetailBar({ title: t("row-review"), backLabel: t("back"), actions, attrs: { "data-stage-demo-bar": "" } })}
    <article class="mw-stage-demo__body"><p>${escapeHtml(t("detail-body-1"))}</p><p>${escapeHtml(t("detail-body-2"))}</p></article>`;
  return `<div class="mw-stage-demo" data-stage-demo>
      ${widths(t, [{ key: "width-roomy", px: 980 }, { key: "width-compact", px: 760 }, { key: "width-single", px: 420 }], 0)}
      <div class="mw-stage-demo__frame" data-stage-demo-frame>${renderListDetailStage({ label: t("list-label"), list: `<div class="mw-stage-demo__rows">${rows}</div>`, detail, mode, view })}</div>
    </div>`;
}

/** The container a list and its open item share, in its two modes, at the three widths it answers to. */
export function listStageSection(say: CatalogSay): string {
  const t = reader(say);
  const rules = `<ul class="mw-stage-rules">${["rule-one-page", "rule-split", "rule-narrow", "rule-back"].map(key => `<li>${escapeHtml(t(key))}</li>`).join("")}</ul>`;
  return section("list-stage", escapeHtml(t("stage-title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(t("stage-focus-caption")), stage(t, "focus", "list"))}
      ${specimen(escapeHtml(t("stage-split-caption")), stage(t, "split", "detail"))}
      ${specimen(escapeHtml(t("stage-rules-caption")), rules)}
    </div>`);
}

/** Several rows selected: the bar says how many and what can be done to them all. Click, Shift-click, ⌘A and Esc work here. */
export function selectionBarSection(say: CatalogSay): string {
  const t = reader(say);
  const option = (row: (typeof ROWS)[number], selected: boolean) => renderDirectoryRow({
    title: t(`row-${row.id}`), caption: t(`row-${row.id}-meta`), icon: row.mark, density: "meta", selected,
    attrs: { role: "option", "aria-selected": selected ? "true" : "false" },
  });
  const tools = (wide: boolean) => ([["archive", "select-archive"], ["tag", "select-tag"], ["trash", "select-delete"]] as const).map(([mark, key]) =>
    renderButton({ label: t(key), icon: mark, iconOnly: !wide, variant: "ghost", size: "sm", attrs: wide ? {} : { title: t(key) } })).join("");
  const list = (wide: boolean) => `<div class="mw-stage-demo__select${wide ? " mw-stage-demo__select--wide" : ""}" data-select-demo data-select-demo-count="${escapeHtml(t("select-count"))}">
      <div class="mw-stage-demo__rows" role="listbox" aria-multiselectable="true" aria-label="${escapeHtml(t("list-label"))}" tabindex="0">${ROWS.map((row, at) => option(row, at < 2)).join("")}</div>
      ${renderSelectionBar({ count: t("select-count", { n: 2 }), actions: tools(wide), clearLabel: t("select-clear"), label: t("select-bar-label") })}
    </div>`;
  const keys = `<dl class="mw-stage-keys">${([["⇧", "select-key-range"], ["⌘ A", "select-key-all"], ["Esc", "select-key-clear"]] as const).map(([key, text]) => `<div><dt>${renderKbd(key)}</dt><dd>${escapeHtml(t(text))}</dd></div>`).join("")}</dl>`;
  return section("selection-bar", escapeHtml(t("select-title")), `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("select-rail-caption")), list(false))}
        ${specimen(escapeHtml(t("select-page-caption")), list(true))}
      </div>
      ${specimen(escapeHtml(t("select-keys-caption")), keys)}
    </div>`);
}

/** The one-line bar at the head of an open item, alone: with nothing but the way back, with its full load, and with a long title. */
export function detailBarSection(say: CatalogSay): string {
  const t = reader(say);
  const more = renderButton({ label: t("detail-more"), icon: "more", iconOnly: true, variant: "ghost", size: "sm" });
  const full = renderButton({ label: t("detail-assign"), variant: "secondary", size: "sm" }) + renderButton({ label: t("detail-done"), variant: "primary", size: "sm", icon: "check" }) + more;
  const bar = (title: string, actions: string) => `<div class="mw-stage-demo__bar">${renderStageDetailBar({ title, backLabel: t("back"), actions })}</div>`;
  return section("detail-bar", escapeHtml(t("bar-title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(t("bar-plain-caption")), bar(t("row-guide"), more))}
      ${specimen(escapeHtml(t("bar-full-caption")), bar(t("row-review"), full))}
      ${specimen(escapeHtml(t("bar-long-caption")), `<div class="mw-stage-demo__bar mw-stage-demo__bar--narrow">${renderStageDetailBar({ title: t("bar-long-title"), backLabel: t("back"), actions: full })}</div>`)}
    </div>`);
}

/** Rows that are done with read quieter; what can still be pressed in them reads as usual. */
export function dimmedRowsSection(say: CatalogSay): string {
  const t = reader(say);
  const row = (id: string, mark: PluginIconName, state: "live" | "dimmed" | "faded") => `<li class="mw-item${state === "faded" ? " mw-stage-demo__faded" : ""}"${state === "dimmed" ? " data-dimmed" : ""}><span class="mw-mark">${icon(mark)}</span><span><strong>${escapeHtml(t(`row-${id}`))}</strong><small>${escapeHtml(t(state === "live" ? `row-${id}-meta` : `dim-${id}-meta`))}</small></span><span class="mw-item__end">${
    state === "live" ? renderButton({ label: t("dim-archive"), variant: "ghost", size: "sm", icon: "archive" }) : renderButton({ label: t("dim-restore"), variant: "secondary", size: "sm", icon: "undo" })}</span></li>`;
  const list = `<ul class="mw-items mw-stage-demo__items">${row("review", "file", "live")}${row("vendors", "database", "live")}${row("guide", "book", "dimmed")}${row("release", "clipboard", "dimmed")}</ul>`;
  const wrong = `<ul class="mw-items mw-stage-demo__items">${row("guide", "book", "faded")}${row("release", "clipboard", "faded")}</ul>`;
  return section("dimmed-rows", escapeHtml(t("dim-title")), `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("dim-right-caption")), list)}
        ${specimen(escapeHtml(t("dim-wrong-caption")), wrong)}
      </div>
    </div>`);
}

/** The three widths a pane answers to and the four measures a page is set on. */
export function widthsSection(say: CatalogSay): string {
  const t = reader(say);
  const tiers = `<ol class="mw-width-tiers">${([["roomy", "≥ 960px"], ["compact", "680–959px"], ["single", "< 680px"]] as const).map(([id, range]) =>
    `<li><strong>${escapeHtml(t(`width-${id}`))}</strong><span class="mw-num">${range}</span><span>${escapeHtml(t(`tier-${id}-body`))}</span></li>`).join("")}</ol>`;
  const measures = `<div class="mw-measures">${([["reading", 700], ["form", 760], ["stage", 960], ["wide", 1152]] as const).map(([id, px]) =>
    `<div class="mw-measures__row"><div class="mw-measures__bar" style="inline-size: calc(var(--measure-${id}) / 1152px * 100%)"><code>--measure-${id}</code><span class="mw-num">${px}px</span></div><span>${escapeHtml(t(`measure-${id}`))}</span></div>`).join("")}</div>`;
  const rails = `<dl class="mw-stage-keys">${([["--master-w", "240px", "rail-standard"], ["--master-w-wide", "280px", "rail-wide"], ["--text-start", "44px", "rail-text-start"]] as const).map(([token, px, key]) =>
    `<div><dt><code>${token}</code> <span class="mw-num">${px}</span></dt><dd>${escapeHtml(t(key))}</dd></div>`).join("")}</dl>`;
  return section("widths", escapeHtml(t("widths-title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(t("tiers-caption")), tiers)}
      ${specimen(escapeHtml(t("measures-caption")), measures)}
      ${specimen(escapeHtml(t("rails-caption")), rails)}
    </div>`);
}

/** A window in front and the same window behind another: the accent and the primary action step back, amber does not. */
export function windowBlurSection(say: CatalogSay): string {
  const t = reader(say);
  const pane = (active: boolean) => `<div class="mw-window-demo" data-window-active="${active ? "true" : "false"}"><div class="mw-window-demo__sheet">
      <div class="mw-window-demo__tabs"><span class="mw-window-demo__tab is-current">${escapeHtml(t("row-review"))}</span><span class="mw-window-demo__tab">${escapeHtml(t("row-vendors"))}</span></div>
      <div class="mw-window-demo__body">
        <a class="mw-window-demo__link" href="#window-blur">${escapeHtml(t("blur-link"))}</a>
        <span class="mw-window-demo__line">${renderStateRing({ state: "running" })}<span>${escapeHtml(t("blur-working"))}</span></span>
        <span class="mw-window-demo__line">${renderBadge({ label: t("blur-your-turn"), tone: "warning" })}<span>${escapeHtml(t("blur-approval"))}</span></span>
        <div class="mw-catalog__row">${renderButton({ label: t("detail-done"), variant: "primary", size: "sm", icon: "check" })}${renderButton({ label: t("detail-assign"), variant: "secondary", size: "sm" })}</div>
      </div>
    </div></div>`;
  return section("window-blur", escapeHtml(t("blur-title")), `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("blur-front-caption")), pane(true))}
        ${specimen(escapeHtml(t("blur-behind-caption")), pane(false))}
      </div>
    </div>`);
}

/** Rows that leave, arrive and change places: the ones that stay move to where they now belong. */
export function reflowSection(say: CatalogSay): string {
  const t = reader(say);
  const row = (id: string, mark: PluginIconName) => `<li class="mw-item" data-reflow-row><span class="mw-mark">${icon(mark)}</span><span><strong>${escapeHtml(t(`row-${id}`))}</strong><small>${escapeHtml(t(`row-${id}-meta`))}</small></span><span class="mw-item__end">${
    renderButton({ label: t("reflow-top"), variant: "ghost", size: "sm", attrs: { "data-reflow-top": "" } })}${renderButton({ label: t("reflow-remove"), icon: "x", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-reflow-remove": "", title: t("reflow-remove") } })}</span></li>`;
  const list = `<div class="mw-reflow-demo" data-reflow-demo>
      <div class="mw-catalog__row">${renderButton({ label: t("reflow-add"), variant: "secondary", size: "sm", icon: "plus", attrs: { "data-reflow-add": "" } })}${renderButton({ label: t("reflow-reset"), variant: "ghost", size: "sm", icon: "undo", attrs: { "data-reflow-reset": "" } })}</div>
      <ul class="mw-items" data-reflow-list>${ROWS.map(item => row(item.id, item.mark)).join("")}</ul>
      <template data-reflow-new>${row("new", "note")}</template>
    </div>`;
  return section("reflow", escapeHtml(t("reflow-title")), `<div class="mw-catalog__specimens">${specimen(escapeHtml(t("reflow-caption")), list)}</div>`);
}

export const STAGE_BOARD_STYLES = `
  .mw-stage-demo { display: grid; gap: 12px; inline-size: 100%; }
  .mw-stage-demo__px { color: var(--muted); font-size: 12px; }
  .mw-stage-demo__frame { inline-size: min(100%, 980px); block-size: 340px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); overflow: hidden; resize: horizontal; background: var(--paper); }
  .mw-stage-demo__rows { display: grid; align-content: start; gap: 2px; padding: 8px; min-width: 0; }
  .mw-stage-demo__rows--card { inline-size: min(100%, 440px); border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-stage-demo__body { inline-size: min(100%, var(--measure-reading)); margin-inline: auto; padding: 8px 24px 24px; color: var(--ink-soft); font-size: 13px; line-height: 1.7; }
  .mw-stage-demo__body p { margin: 0 0 12px; }
  .mw-stage-demo__select { position: relative; display: flex; flex-direction: column; inline-size: 240px; block-size: 300px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--surface-soft); overflow: hidden auto; }
  .mw-stage-demo__select--wide { inline-size: min(100%, 520px); background: var(--paper); }
  .mw-stage-demo__select [role="listbox"]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-card, 12px); }
  .mw-stage-demo__bar { inline-size: min(100%, 720px); border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-stage-demo__bar--narrow { inline-size: min(100%, 420px); }
  .mw-stage-demo__bar [data-stage-back] { display: grid; }
  .mw-stage-demo__faded { opacity: .5; }
  .mw-stage-demo__items { inline-size: min(100%, 460px); }
  .mw-stage-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; align-items: start; }
  .mw-stage-rules { display: grid; gap: 6px; margin: 0; padding: 0 0 0 18px; max-width: 760px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; }
  .mw-stage-keys { display: grid; gap: 0; margin: 0; max-width: 760px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-stage-keys > div { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 10px 16px; font-size: 13px; line-height: 1.6; }
  .mw-stage-keys > div + div { border-top: 1px solid var(--line); }
  .mw-stage-keys dt { color: var(--ink); white-space: nowrap; }
  .mw-stage-keys dt code { font-size: 12px; }
  .mw-stage-keys dt .mw-num { color: var(--muted); font-size: 12px; }
  .mw-stage-keys dd { margin: 0; color: var(--ink-soft); }
  .mw-width-tiers { display: grid; margin: 0; padding: 0; max-width: 760px; list-style: none; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-width-tiers li { display: grid; grid-template-columns: 96px 96px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 10px 16px; font-size: 13px; line-height: 1.6; }
  .mw-width-tiers li + li { border-top: 1px solid var(--line); }
  .mw-width-tiers strong { color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-width-tiers .mw-num { color: var(--muted); font-size: 12px; white-space: nowrap; }
  .mw-width-tiers li > span:last-child { color: var(--ink-soft); }
  .mw-measures { display: grid; gap: 10px; inline-size: 100%; }
  .mw-measures__row { display: grid; gap: 4px; color: var(--ink-soft); font-size: 12px; line-height: 1.5; }
  .mw-measures__bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-inline-size: 0; block-size: 28px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: var(--r-control, 8px); background: var(--surface-soft); color: var(--ink); white-space: nowrap; overflow: hidden; }
  .mw-measures__bar code { font-size: 12px; }
  .mw-measures__bar .mw-num { color: var(--muted); font-size: 12px; }
  .mw-window-demo { padding: 12px; border-radius: var(--r-card, 12px); background: var(--desk, var(--page)); }
  .mw-window-demo__sheet { border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); overflow: hidden; }
  .mw-window-demo__tabs { display: flex; gap: 2px; padding: 6px 8px 0; background: var(--rail); }
  .mw-window-demo__tab { padding: 6px 12px; border-radius: 8px 8px 0 0; color: var(--muted); font-size: 12px; line-height: 18px; white-space: nowrap; }
  .mw-window-demo__tab.is-current { background: var(--paper); color: var(--ink); box-shadow: inset 0 2px 0 var(--accent); }
  .mw-window-demo__body { display: grid; gap: 10px; padding: 16px; font-size: 13px; line-height: 20px; color: var(--ink); }
  .mw-window-demo__link { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; justify-self: start; }
  .mw-window-demo__line { display: flex; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; }
  .mw-window-demo__line > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .mw-reflow-demo { display: grid; gap: 12px; inline-size: min(100%, 520px); }
  @media (max-width: 560px) {
    .mw-stage-keys > div, .mw-width-tiers li { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  }
`;
