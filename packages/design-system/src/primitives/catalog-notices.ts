// The board's specimens for notices (the bell, its list, "later", how loudly a source may ask) and for data charts (two
// series over a period, a value against a reference, a whole in shares, and what to show with only a total or with nothing).
import {
  escapeHtml, renderButton, renderEmpty, renderMenu, renderMenuItem, renderNote, renderNotice, renderNoticeBell, renderNoticeList,
  renderShareBar, renderSwitch, renderTrendChart,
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
  const total = `<div class="mw-stats"><div><article class="mw-stat"><p>${escapeHtml(t("sum-label"))}</p><strong>2,480<small>${escapeHtml(t("sum-unit"))}</small></strong><p class="mw-stat__delta">${escapeHtml(t("sum-budget"))}</p></article></div></div>`;
  const none = `<figure class="mw-chart"><figcaption>${escapeHtml(t("none-caption"))}</figcaption>${renderEmpty({ icon: "activity", title: t("none-title"), body: t("none-body") })}</figure>`;
  const rules = `<ul class="mw-stage-rules">${["rule-question", "rule-same", "rule-no-pointing", "rule-total"].map(key => `<li>${escapeHtml(t(key))}</li>`).join("")}</ul>`;
  return section("charts", escapeHtml(t("title")), `<div class="mw-catalog__specimens">
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("two-spec")), two)}
        ${specimen(escapeHtml(t("ref-spec")), crossed)}
      </div>
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(t("share-spec")), share)}
        ${specimen(escapeHtml(t("none-spec")), none)}
      </div>
      ${specimen(escapeHtml(t("sum-spec")), total)}
      ${specimen(escapeHtml(t("rules-spec")), rules)}
    </div>`);
}

export const NOTICE_BOARD_STYLES = `
  .mw-notice-demo__bell { display: inline-grid; justify-items: center; gap: 8px; min-inline-size: 96px; small { color: var(--muted); font-size: 11px; line-height: 16px; white-space: nowrap; } }
  .mw-notice-demo__empty { display: grid; place-items: center; padding: 28px 16px; }
  .mw-notice-demo__menu { position: static; inline-size: min(100%, 260px); }
  .mw-notice-demo__menu--wide { inline-size: min(100%, 340px); }
  .mw-notice-demo__quiet { display: grid; gap: 10px; inline-size: min(100%, 520px); }
`;
