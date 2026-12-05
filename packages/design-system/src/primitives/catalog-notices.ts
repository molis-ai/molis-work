// The board's specimens for notices (the bell, its list, "later", how loudly a source may ask) and for data charts (two
// series over a period, a value against a reference, a whole in shares, and what to show with only a total or with nothing).
import {
  escapeHtml, renderButton, renderEmpty, renderMenu, renderMenuItem, renderNote, renderNotice, renderNoticeBell, renderNoticeList,
  renderColumnChart, renderFigure, renderHeatGrid, renderShareBar, renderSparkline, renderSwitch, renderTrendChart,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";

type T = (key: string, values?: Record<string, string | number>) => string;

export function notificationsSection(say: CatalogSay): string {
  const t: T = (key, values) => say("workbench.catalog-board.nt." + key, values);
  const bell = (key: string, count: number, level?: "strong" | "gentle") => `<span class="mw-notice-demo__bell">${renderNoticeBell({ label: t(key, { n: count }), count, level })}<small>${escapeHtml(t(`${key}-caption`))}</small></span>`;
  const bells = `<div class="mw-catalog__row">${bell("bell-none", 0)}${bell("bell-gentle", 1, "gentle")}${bell("bell-strong", 3, "strong")}${bell("bell-many", 120, "strong")}</div>`;
  const go = renderButton({ label: t("go"), variant: "secondary", size: "sm" });
  const later = renderButton({ label: t("later"), variant: "ghost", size: "sm", icon: "clock" });
  const tools = renderButton({ label: t("read-all"), variant: "ghost", size: "sm" }) + renderButton({ label: t("settings"), icon: "tune", iconOnly: true, variant: "ghost", size: "sm", attrs: { title: t("settings") } });
  const items = renderNotice({ title: t("n1-title"), body: t("n1-body"), meta: t("n1-meta"), icon: "sparkles", unread: true, actions: go + later })
    + renderNotice({ title: t("n2-title"), meta: t("n2-meta"), icon: "calendar", unread: true, actions: go + later })
    + renderNotice({ title: t("n3-title"), meta: t("n3-meta"), icon: "note" })
    + renderNotice({ title: t("n4-title"), meta: t("n4-meta"), icon: "cloud", dimmed: true });
  const list = renderNoticeList({ title: t("list-title"), tools, items });
  const none = renderNoticeList({ title: t("list-title"), items: "", empty: `<div class="mw-notice-demo__empty">${renderEmpty({ icon: "bell", title: t("empty-title"), body: t("empty-body") })}</div>` });
  const snooze = renderMenu({ className: "mw-notice-demo__menu", items: (["hour", "tonight", "tomorrow", "monday"] as const).map(key => renderMenuItem({ label: t(`later-${key}`), shortcut: t(`later-${key}-at`) })).join("") });
  const levels = renderMenu({ className: "mw-notice-demo__menu mw-notice-demo__menu--wide", items: (["strong", "gentle", "silent", "off"] as const).map((key, at) =>
    renderMenuItem({ label: t(`level-${key}`), description: t(`level-${key}-body`), checked: at === 0, id: `board-notice-level-${key}` })).join("") });
  const quiet = `<div class="mw-notice-demo__quiet">${renderSwitch({ label: t("quiet-hours"), checked: true })}${renderNote({ text: t("quiet-note") })}</div>`;
  return section("notifications", escapeHtml(t("title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(t("bells-caption")), bells)}
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("list-caption")), list)}
        ${specimen(escapeHtml(t("empty-caption")), none)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("later-caption")), snooze)}
        ${specimen(escapeHtml(t("levels-caption")), levels)}
      </div>
      ${specimen(escapeHtml(t("quiet-caption")), quiet)}
    </div>`);
}

export function chartsSection(say: CatalogSay): string {
  const t: T = (key, values) => say("workbench.catalog-board.ch." + key, values);
  const week = [4, 6, 5, 9, 7, 3, 4], before = [3, 4, 6, 5, 6, 2, 3];
  const figure = renderFigure({ value: "38", unit: t("fig-unit"), change: { direction: "up", good: true, label: t("fig-change") } });
  const columns = renderColumnChart({
    caption: t("col-caption"), series: t("col-series"), compare: t("col-compare"),
    columns: week.map((value, at) => ({ label: t(`col-d${at + 1}`), value, valueLabel: t("col-value", { n: value }), compare: before[at]!, compareLabel: t("col-compare-value", { n: before[at]! }), current: at === week.length - 1 })),
  });
  const lead = `<div class="mw-chart-lead">${figure}${columns}</div>`;
  const two = renderTrendChart({
    caption: t("two-caption"), start: t("two-start"), end: t("two-end"),
    series: [{ name: t("two-this"), values: [14, 17, 16, 21, 19, 18, 23], summary: t("two-this-sum") }, { name: t("two-last"), values: [15, 14, 18, 16, 17, 16, 18], summary: t("two-last-sum") }],
  });
  const crossed = renderTrendChart({
    caption: t("ref-caption"), start: t("ref-start"), end: t("ref-end"),
    series: [{ name: t("ref-series"), values: [72, 81, 94, 108, 104, 112, 118], summary: t("ref-series-sum") }],
    reference: { value: 100, label: t("ref-label") },
  });
  const share = renderShareBar({
    caption: t("share-caption"), total: t("share-total"),
    parts: ([["weekly", 108, 0.45], ["daily", 72, 0.3], ["monthly", 36, 0.15], ["rarely", 24, 0.1]] as const).map(([key, count, part]) =>
      ({ name: t(`share-${key}`), value: t("share-count", { n: count }), share: part, shareLabel: `${Math.round(part * 100)}%` })),
  });
  const levels = [0, 1, 2, 1, 3, 2, 0, 1, 2, 4, 3, 1, 1, 3, 2, 4, 2, 0, 2, 3, 4, 2, 1, 0, 1, 2, 3, 3, 4, 2, 0, 0, 1, 0, 1, 2, 1, 0, 0, 1, 2, 1, 0, 1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 2, 1, 0] as const;
  const heat = renderHeatGrid({
    caption: t("heat-caption"),
    rows: [1, 2, 3, 4, 5].map((day, row) => ({ label: row % 2 === 0 ? t(`heat-d${day}`) : "", cells: levels.slice(row * 12, row * 12 + 12).map((level, week) => ({ level, label: t("heat-cell", { w: week + 1, d: t(`heat-d${day}`), n: level * 3 }) })) })),
  });
  const stat = (label: string, value: string, unit: string, change: string, spark = "") =>
    `<div class="mw-chart-stat"><p>${escapeHtml(label)}</p><div><strong>${value}<small>${escapeHtml(unit)}</small></strong>${spark}</div>${change}</div>`;
  const total = stat(t("spark-label"), "14", t("spark-unit"), `<span class="mw-figure__change" data-good="true"><i aria-hidden="true">↓</i>${escapeHtml(t("spark-change"))}</span>`,
    renderSparkline({ values: [34, 30, 31, 27, 26, 24, 25, 21, 22, 18, 20, 14], label: t("spark-aria") }));
  const sum = stat(t("sum-label"), "2,480", t("sum-unit"), `<span class="mw-figure__change">${escapeHtml(t("sum-budget"))}</span>`);
  const none = `<figure class="mw-chart"><figcaption>${escapeHtml(t("none-caption"))}</figcaption>${renderEmpty({ icon: "activity", title: t("none-title"), body: t("none-body") })}</figure>`;
  const rules = `<ul class="mw-stage-rules">${["rule-question", "rule-same", "rule-no-pointing", "rule-total", "rule-flat"].map(key => `<li>${escapeHtml(t(key))}</li>`).join("")}</ul>`;
  return section("charts", escapeHtml(t("title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(t("col-spec")), lead)}
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("two-spec")), two)}
        ${specimen(escapeHtml(t("ref-spec")), crossed)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("share-spec")), share)}
        ${specimen(escapeHtml(t("heat-spec")), heat)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("spark-spec")), total)}
        ${specimen(escapeHtml(t("sum-spec")), sum)}
      </div>
      ${specimen(escapeHtml(t("none-spec")), none)}
      ${specimen(escapeHtml(t("rules-spec")), rules)}
    </div>`);
}

export const NOTICE_BOARD_STYLES = `
  .mw-chart-lead { display: grid; gap: 20px; box-sizing: border-box; width: 100%; max-width: 560px; }
  .mw-chart-lead .mw-chart { inline-size: 100%; }
  .mw-chart-stat { display: grid; gap: 2px; box-sizing: border-box; width: 100%; max-width: 260px; }
  .mw-chart-stat > p { margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-chart-stat > div { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .mw-chart-stat strong { display: flex; align-items: baseline; gap: 6px; color: var(--ink); font-size: 24px; line-height: 32px; font-weight: var(--weight-title, 600); letter-spacing: -.02em; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .mw-chart-stat strong small { color: var(--muted); font-size: 12px; font-weight: var(--weight-body, 400); letter-spacing: 0; }
  .mw-notice-demo__bell { display: inline-grid; justify-items: center; gap: 8px; min-inline-size: 96px; small { color: var(--muted); font-size: 11px; line-height: 16px; white-space: nowrap; } }
  .mw-notice-demo__empty { display: grid; place-items: center; padding: 28px 16px; }
  .mw-notice-demo__menu { position: static; inline-size: min(100%, 260px); }
  .mw-notice-demo__menu--wide { inline-size: min(100%, 340px); }
  .mw-notice-demo__quiet { display: grid; gap: 10px; inline-size: min(100%, 520px); }
`;
