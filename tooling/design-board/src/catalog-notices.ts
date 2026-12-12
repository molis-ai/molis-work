// The board's specimens for notices (the bell, its list, "later", how loudly a source may ask) and for data charts (two
// series over a period, a value against a reference, a whole in shares, and what to show with only a total or with nothing).
import {
  escapeHtml, renderButton, renderEmpty, renderMenu, renderMenuItem, renderNote, renderNotice, renderNoticeBell, renderNoticeList,
  renderColumnChart, renderFigure, renderHeatGrid, renderShareBar, renderSparkline, renderSwitch, renderTrendChart,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";


export function notificationsSection(say: CatalogSay): string {
  const bell = (key: string, caption: string, count: number, level?: "strong" | "gentle") => `<span class="mw-notice-demo__bell">${renderNoticeBell({ label: say(key, { n: count }), count, level })}<small>${escapeHtml(say(caption))}</small></span>`;
  const bells = `<div class="mw-catalog__row">${bell("workbench.catalog-board.nt.bell-none", "workbench.catalog-board.nt.bell-none-caption", 0)}${bell("workbench.catalog-board.nt.bell-gentle", "workbench.catalog-board.nt.bell-gentle-caption", 1, "gentle")}${bell("workbench.catalog-board.nt.bell-strong", "workbench.catalog-board.nt.bell-strong-caption", 3, "strong")}${bell("workbench.catalog-board.nt.bell-many", "workbench.catalog-board.nt.bell-many-caption", 120, "strong")}</div>`;
  const go = renderButton({ label: say("workbench.catalog-board.nt.go"), variant: "secondary", size: "sm" });
  const later = renderButton({ label: say("workbench.catalog-board.nt.later"), variant: "ghost", size: "sm", icon: "clock" });
  const tools = renderButton({ label: say("workbench.catalog-board.nt.read-all"), variant: "ghost", size: "sm" }) + renderButton({ label: say("workbench.catalog-board.nt.settings"), icon: "tune", iconOnly: true, variant: "ghost", size: "sm", attrs: { title: say("workbench.catalog-board.nt.settings") } });
  const items = renderNotice({ title: say("workbench.catalog-board.nt.n1-title"), body: say("workbench.catalog-board.nt.n1-body"), meta: say("workbench.catalog-board.nt.n1-meta"), icon: "sparkles", unread: true, actions: go + later })
    + renderNotice({ title: say("workbench.catalog-board.nt.n2-title"), meta: say("workbench.catalog-board.nt.n2-meta"), icon: "calendar", unread: true, actions: go + later })
    + renderNotice({ title: say("workbench.catalog-board.nt.n3-title"), meta: say("workbench.catalog-board.nt.n3-meta"), icon: "note" })
    + renderNotice({ title: say("workbench.catalog-board.nt.n4-title"), meta: say("workbench.catalog-board.nt.n4-meta"), icon: "cloud", dimmed: true });
  const list = renderNoticeList({ title: say("workbench.catalog-board.nt.list-title"), tools, items });
  const none = renderNoticeList({ title: say("workbench.catalog-board.nt.list-title"), items: "", empty: `<div class="mw-notice-demo__empty">${renderEmpty({ icon: "bell", title: say("workbench.catalog-board.nt.empty-title"), body: say("workbench.catalog-board.nt.empty-body") })}</div>` });
  const snooze = renderMenu({ className: "mw-notice-demo__menu", items: ([
    [say("workbench.catalog-board.nt.later-hour"), say("workbench.catalog-board.nt.later-hour-at")],
    [say("workbench.catalog-board.nt.later-tonight"), say("workbench.catalog-board.nt.later-tonight-at")],
    [say("workbench.catalog-board.nt.later-tomorrow"), say("workbench.catalog-board.nt.later-tomorrow-at")],
    [say("workbench.catalog-board.nt.later-monday"), say("workbench.catalog-board.nt.later-monday-at")],
  ] as const).map(([label, shortcut]) => renderMenuItem({ label, shortcut })).join("") });
  const levels = renderMenu({ className: "mw-notice-demo__menu mw-notice-demo__menu--wide", items: ([
    ["strong", say("workbench.catalog-board.nt.level-strong"), say("workbench.catalog-board.nt.level-strong-body")],
    ["gentle", say("workbench.catalog-board.nt.level-gentle"), say("workbench.catalog-board.nt.level-gentle-body")],
    ["silent", say("workbench.catalog-board.nt.level-silent"), say("workbench.catalog-board.nt.level-silent-body")],
    ["off", say("workbench.catalog-board.nt.level-off"), say("workbench.catalog-board.nt.level-off-body")],
  ] as const).map(([key, label, description], at) =>
    renderMenuItem({ label, description, checked: at === 0, id: `board-notice-level-${key}` })).join("") });
  const quiet = `<div class="mw-notice-demo__quiet">${renderSwitch({ label: say("workbench.catalog-board.nt.quiet-hours"), checked: true })}${renderNote({ text: say("workbench.catalog-board.nt.quiet-note") })}</div>`;
  return section("notifications", escapeHtml(say("workbench.catalog-board.nt.title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.nt.bells-caption")), bells)}
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.nt.list-caption")), list)}
        ${specimen(escapeHtml(say("workbench.catalog-board.nt.empty-caption")), none)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.nt.later-caption")), snooze)}
        ${specimen(escapeHtml(say("workbench.catalog-board.nt.levels-caption")), levels)}
      </div>
      ${specimen(escapeHtml(say("workbench.catalog-board.nt.quiet-caption")), quiet)}
    </div>`);
}

export function chartsSection(say: CatalogSay): string {
  const days = ["workbench.catalog-board.ch.col-d1", "workbench.catalog-board.ch.col-d2", "workbench.catalog-board.ch.col-d3", "workbench.catalog-board.ch.col-d4", "workbench.catalog-board.ch.col-d5", "workbench.catalog-board.ch.col-d6", "workbench.catalog-board.ch.col-d7"];
  const week = [4, 6, 5, 9, 7, 3, 4], before = [3, 4, 6, 5, 6, 2, 3];
  const figure = renderFigure({ value: "38", unit: say("workbench.catalog-board.ch.fig-unit"), change: { direction: "up", good: true, label: say("workbench.catalog-board.ch.fig-change") } });
  const columns = renderColumnChart({
    caption: say("workbench.catalog-board.ch.col-caption"), series: say("workbench.catalog-board.ch.col-series"), compare: say("workbench.catalog-board.ch.col-compare"),
    columns: week.map((value, at) => ({ label: say(days[at]!), value, valueLabel: say("workbench.catalog-board.ch.col-value", { n: value }), compare: before[at]!, compareLabel: say("workbench.catalog-board.ch.col-compare-value", { n: before[at]! }), current: at === week.length - 1 })),
  });
  const lead = `<div class="mw-chart-lead">${figure}${columns}</div>`;
  const two = renderTrendChart({
    caption: say("workbench.catalog-board.ch.two-caption"), start: say("workbench.catalog-board.ch.two-start"), end: say("workbench.catalog-board.ch.two-end"),
    series: [{ name: say("workbench.catalog-board.ch.two-this"), values: [14, 17, 16, 21, 19, 18, 23], summary: say("workbench.catalog-board.ch.two-this-sum") }, { name: say("workbench.catalog-board.ch.two-last"), values: [15, 14, 18, 16, 17, 16, 18], summary: say("workbench.catalog-board.ch.two-last-sum") }],
  });
  const crossed = renderTrendChart({
    caption: say("workbench.catalog-board.ch.ref-caption"), start: say("workbench.catalog-board.ch.ref-start"), end: say("workbench.catalog-board.ch.ref-end"),
    series: [{ name: say("workbench.catalog-board.ch.ref-series"), values: [72, 81, 94, 108, 104, 112, 118], summary: say("workbench.catalog-board.ch.ref-series-sum") }],
    reference: { value: 100, label: say("workbench.catalog-board.ch.ref-label") },
  });
  const share = renderShareBar({
    caption: say("workbench.catalog-board.ch.share-caption"), total: say("workbench.catalog-board.ch.share-total"),
    parts: ([[say("workbench.catalog-board.ch.share-weekly"), 108, 0.45], [say("workbench.catalog-board.ch.share-daily"), 72, 0.3], [say("workbench.catalog-board.ch.share-monthly"), 36, 0.15], [say("workbench.catalog-board.ch.share-rarely"), 24, 0.1]] as const).map(([key, count, part]) =>
      ({ name: key, value: say("workbench.catalog-board.ch.share-count", { n: count }), share: part, shareLabel: `${Math.round(part * 100)}%` })),
  });
  const levels = [0, 1, 2, 1, 3, 2, 0, 1, 2, 4, 3, 1, 1, 3, 2, 4, 2, 0, 2, 3, 4, 2, 1, 0, 1, 2, 3, 3, 4, 2, 0, 0, 1, 0, 1, 2, 1, 0, 0, 1, 2, 1, 0, 1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 2, 1, 0] as const;
  const heat = renderHeatGrid({
    caption: say("workbench.catalog-board.ch.heat-caption"),
    rows: [say("workbench.catalog-board.ch.heat-d1"), say("workbench.catalog-board.ch.heat-d2"), say("workbench.catalog-board.ch.heat-d3"), say("workbench.catalog-board.ch.heat-d4"), say("workbench.catalog-board.ch.heat-d5")].map((day, row) => ({ label: row % 2 === 0 ? day : "", cells: levels.slice(row * 12, row * 12 + 12).map((level, week) => ({ level, label: say("workbench.catalog-board.ch.heat-cell", { w: week + 1, d: day, n: level * 3 }) })) })),
  });
  const stat = (label: string, value: string, unit: string, change: string, spark = "") =>
    `<div class="mw-chart-stat"><p>${escapeHtml(label)}</p><div><strong>${value}<small>${escapeHtml(unit)}</small></strong>${spark}</div>${change}</div>`;
  const total = stat(say("workbench.catalog-board.ch.spark-label"), "14", say("workbench.catalog-board.ch.spark-unit"), `<span class="mw-figure__change" data-good="true"><i aria-hidden="true">↓</i>${escapeHtml(say("workbench.catalog-board.ch.spark-change"))}</span>`,
    renderSparkline({ values: [34, 30, 31, 27, 26, 24, 25, 21, 22, 18, 20, 14], label: say("workbench.catalog-board.ch.spark-aria") }));
  const sum = stat(say("workbench.catalog-board.ch.sum-label"), "2,480", say("workbench.catalog-board.ch.sum-unit"), `<span class="mw-figure__change">${escapeHtml(say("workbench.catalog-board.ch.sum-budget"))}</span>`);
  const none = `<figure class="mw-chart"><figcaption>${escapeHtml(say("workbench.catalog-board.ch.none-caption"))}</figcaption>${renderEmpty({ icon: "activity", title: say("workbench.catalog-board.ch.none-title"), body: say("workbench.catalog-board.ch.none-body") })}</figure>`;
  const rules = `<ul class="mw-stage-rules">${[say("workbench.catalog-board.ch.rule-question"), say("workbench.catalog-board.ch.rule-same"), say("workbench.catalog-board.ch.rule-no-pointing"), say("workbench.catalog-board.ch.rule-total"), say("workbench.catalog-board.ch.rule-flat")].map(rule => `<li>${escapeHtml(rule)}</li>`).join("")}</ul>`;
  return section("charts", escapeHtml(say("workbench.catalog-board.ch.title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.ch.col-spec")), lead)}
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.two-spec")), two)}
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.ref-spec")), crossed)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.share-spec")), share)}
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.heat-spec")), heat)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.spark-spec")), total)}
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.sum-spec")), sum)}
      </div>
      ${specimen(escapeHtml(say("workbench.catalog-board.ch.none-spec")), none)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ch.rules-spec")), rules)}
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
