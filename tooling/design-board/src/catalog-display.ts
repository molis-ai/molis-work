import { activeUiLocale, escapeHtml, icon, renderAlert, renderButton, renderEmpty, renderSkeleton, renderStateRing, renderMenu, renderMenuItem, renderNote, renderNotice, renderNoticeBell, renderNoticeList, renderColumnChart, renderFigure, renderPresentationBlock, renderHeatGrid, renderShareBar, renderSparkline, renderSwitch, renderTrendChart, renderBadge, renderPopover, renderPresentationForm, renderSheet, say, type PresentationFormValues, renderCodingRoundMaterials, renderEnvChecklist, renderMaterialIssueRow, renderMaterialsFunnel, renderMaterialsTrack, renderScopeDeltaCard, renderTaskAttemptBudget, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { compareChange, renderDiff, type DiffSides, type DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { section, specimen, type CatalogSay, mark } from "./catalog-parts.js";
import type { FormKind, OwnedPresentationObject } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { PresentationBlockAnswers, PresentationBlockGives, PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import { presentationOwnerHue, RECOVERY_PARTS_STYLES, renderFileRow } from "@molis-ai/molis-work-design-system";

// The board's 展示逻辑 chapter: how content is shown when there is none, while it loads, when it failed, when the result is
// not known, when it does not fit, and how two versions are compared. Every part here is drawn by the product's own renderers
// (`renderEmpty`, `renderAlert`, `renderSkeleton`, `renderDiff`, `molisShowMore`); the styles below are the board's own scaffolding.


/**
 * Empty, loading, failed and unknown. Each says the same three things in order (what is the case, what it means for the
 * person's work, the way on), and the loading one waits a quarter of a second before it shows anything, which the two
 * buttons let a person feel: the quick load never flashes a skeleton.
 */
export function contentStatesSection(say: CatalogSay): string {
  const empty = renderEmpty({
    icon: "archive", title: say("workbench.catalog-board.dp.empty-title"), body: say("workbench.catalog-board.dp.empty-body"),
    action: renderButton({ label: say("workbench.catalog-board.dp.empty-action"), variant: "primary", size: "sm", icon: "plus" }),
  });
  const rows = [say("workbench.catalog-board.dp.load-row-1"), say("workbench.catalog-board.dp.load-row-2"), say("workbench.catalog-board.dp.load-row-3")];
  const loading = `<div class="mw-display-load" data-display-load>
      <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.dp.load-quick"), variant: "secondary", size: "sm", attrs: { "data-display-load-run": "120" } })}${renderButton({ label: say("workbench.catalog-board.dp.load-slow"), variant: "secondary", size: "sm", attrs: { "data-display-load-run": "1400" } })}<span class="mw-display-load__clock mw-num" data-display-load-clock aria-live="polite"></span></div>
      <ul class="mw-display-rows" data-display-load-list aria-busy="false">${rows.map(row => `<li><span>${escapeHtml(row)}</span></li>`).join("")}</ul>
      <template data-display-load-skeleton>${[72, 56, 64].map(width => `<li>${renderSkeleton({ className: "mw-display-load__bar" }).replace("<span ", `<span style="inline-size:${width}%" `)}</li>`).join("")}</template>
    </div>`;
  const failed = renderEmpty({
    icon: "alert", className: "mw-empty--error", title: say("workbench.catalog-board.dp.fail-title"), body: say("workbench.catalog-board.dp.fail-body"),
    action: `<div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-board.dp.fail-retry"), variant: "secondary", size: "sm", icon: "refresh" })}${renderButton({ label: say("workbench.catalog-board.dp.fail-copy-id"), variant: "ghost", size: "sm", icon: "copy", attrs: { "data-catalog-copy": "ok" } })}</div>`,
  });
  const unknown = renderAlert({
    tone: "warning", title: say("workbench.catalog-board.dp.unknown-title"), body: say("workbench.catalog-board.dp.unknown-body"),
    actions: [{ label: say("workbench.catalog-board.dp.unknown-check"), variant: "secondary", size: "sm" }],
  });
  const order = `<ol class="mw-display-order">${([
    [say("workbench.catalog-board.dp.order-now"), say("workbench.catalog-board.dp.order-now-body")],
    [say("workbench.catalog-board.dp.order-effect"), say("workbench.catalog-board.dp.order-effect-body")],
    [say("workbench.catalog-board.dp.order-way"), say("workbench.catalog-board.dp.order-way-body")],
  ] as const).map(([title, body], at) => `<li><span class="mw-num">${at + 1}</span><strong>${escapeHtml(title)}</strong><span>${escapeHtml(body)}</span></li>`).join("")}</ol>`;
  return section("content-states", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.order-caption")), order)}
      <div class="mw-display-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.dp.empty-caption")), `<div class="mw-display-stage">${empty}</div>`)}
        ${specimen(escapeHtml(say("workbench.catalog-board.dp.fail-caption")), `<div class="mw-display-stage">${failed}</div>`)}
      </div>
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.load-caption")), loading)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.unknown-caption")), `<div class="mw-display-narrow">${unknown}</div>`)}
    </div>`);
}

/**
 * What does not fit is cut by the styles, never by the data: a title keeps one line and shows whole on hover or focus, a
 * description that helps a decision gets two lines, a row of chips fades on the side that has more, and a long list keeps its
 * first five in sight (a failure is never tucked away).
 */
export function overflowSection(say: CatalogSay): string {
  const long = say("workbench.catalog-board.dp.of-long-title");
  const line = `<div class="mw-display-fit"><div class="mw-display-fit__row" tabindex="0" title="${escapeHtml(long)}">${icon("file")}<span class="mw-display-fit__title">${escapeHtml(long)}</span><span class="mw-num">12:40</span></div>
      <div class="mw-display-fit__row" tabindex="0">${icon("file")}<span class="mw-display-fit__title">${escapeHtml(say("workbench.catalog-board.dp.of-short-title"))}</span><span class="mw-num">09:05</span></div></div>`;
  const clamp = `<div class="mw-display-fit"><p class="mw-display-fit__two">${escapeHtml(say("workbench.catalog-board.dp.of-two-lines"))}</p></div>`;
  const chips = [1, 2, 3, 4, 5, 6, 7, 8].map(at => `<span class="mw-badge mw-badge--neutral">${escapeHtml(say("workbench.catalog-board.dp.of-chip", { n: at }))}</span>`).join("");
  const fade = `<div class="mw-display-fit"><div class="mw-display-chips" data-overflow-fade>${chips}</div></div>`;
  const items = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(at => `<li${at === 7 ? ' data-failed' : ""}>${renderStateRing({ state: at === 7 ? "failed" : "done" })}<span>${escapeHtml(say(at === 7 ? "workbench.catalog-board.dp.of-item-failed" : "workbench.catalog-board.dp.of-item", { n: at }))}</span></li>`).join("");
  const more = `<ul class="mw-display-rows" data-display-more data-display-more-label="${escapeHtml(say("workbench.catalog-board.dp.of-more-label"))}">${items}</ul>`;
  return section("overflow", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-line-caption")), line)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-two-caption")), clamp)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-fade-caption")), fade)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-more-caption")), more)}
    </div>`);
}

/** The board's one change, drawn by the platform's comparison. */
export function sampleDiff(say: CatalogSay, mode: "unified" | "split"): string {
  const side = (version: number): DiffSides["before"] => ({ workspace_id: "board", workspace_name: say("workbench.catalog-board.dp.diff-workspace"), path: say("workbench.catalog-board.dp.diff-path"), source_plugin_id: "board", content_version: version });
  const view = compareChange<string>(null, { before: side(3), after: side(4) }, { before: say("workbench.catalog-board.dp.diff-before"), after: say("workbench.catalog-board.dp.diff-after") });
  const labels: DiffViewLabels = {
    before: "workbench.catalog-board.dp.diff-label-before", after: "workbench.catalog-board.dp.diff-label-after", pinned: "workbench.catalog-board.dp.diff-label-pinned",
    mismatch: "workbench.catalog-board.dp.diff-label-mismatch", partial: "workbench.catalog-board.dp.diff-label-partial", coarse: "workbench.catalog-board.dp.diff-label-coarse", created: "workbench.catalog-board.dp.diff-label-created",
    removed: "workbench.catalog-board.dp.diff-label-removed", identical: "workbench.catalog-board.dp.diff-label-identical", comment_before: "workbench.catalog-board.dp.diff-label-comment", comment_after: "workbench.catalog-board.dp.diff-label-comment",
    insert: "workbench.catalog-board.dp.diff-label-insert", delete: "workbench.catalog-board.dp.diff-label-delete", same: "workbench.catalog-board.dp.diff-label-same", reveal: "workbench.catalog-board.dp.diff-label-reveal",
  };
  const primitives = { escape: (value: unknown) => escapeHtml(String(value ?? "")), text: (key: string, values?: Record<string, string | number>) => say(key, values), icon: (name: string) => icon(name as Parameters<typeof icon>[0]) };
  return `<div class="mw-display-diff">${renderDiff({ view: { ...view, mode }, primitives, labels })}</div>`;
}

/**
 * Before and after, line by line: the same comparison the product draws for code, settings, prompts and versions, in its
 * two modes. The sign says what a row is as well as its colour does, and the two columns of the side-by-side mode stay on
 * the same lines at every width.
 */
export function diffSection(say: CatalogSay): string {
  return section("before-after", say, `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.diff-unified-caption")), sampleDiff(say, "unified"))}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.diff-split-caption")), sampleDiff(say, "split"))}
    </div>`);
}

export const DISPLAY_BOARD_STYLES = `
  .mw-display-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
  .mw-display-stage { display: grid; place-items: center; min-height: 240px; padding: 24px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-display-narrow { max-width: 560px; }
  .mw-display-order { display: grid; gap: 0; margin: 0; padding: 0; max-width: 760px; list-style: none; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-display-order li { display: grid; grid-template-columns: 20px 132px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 10px 16px; font-size: 13px; line-height: 1.6; }
  .mw-display-order li + li { border-top: 1px solid var(--line); }
  .mw-display-order li > .mw-num { color: var(--faint); font-size: 12px; }
  .mw-display-order strong { color: var(--ink); font-weight: var(--weight-control, 500); }
  .mw-display-order li > span:last-child { color: var(--ink-soft); }
  .mw-display-rows { display: grid; margin: 0; padding: 0; max-width: 560px; list-style: none; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); }
  .mw-display-rows > li { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 12px; color: var(--ink); font-size: 13px; }
  .mw-display-rows > li + li { border-top: 1px solid var(--line); }
  .mw-display-rows > li > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-display-rows > .mw-show-more { justify-self: start; margin: 4px; }
  .mw-display-load { display: grid; gap: 12px; }
  .mw-display-load__clock { color: var(--muted); font-size: 12px; }
  .mw-display-load__bar { height: 12px; }
  .mw-display-fit { inline-size: min(360px, 100%); border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); resize: horizontal; overflow: hidden; }
  .mw-display-fit__row { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 12px; color: var(--ink); font-size: 13px; }
  .mw-display-fit__row + .mw-display-fit__row { border-top: 1px solid var(--line); }
  .mw-display-fit__row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .mw-display-fit__row svg { flex: none; width: 16px; height: 16px; color: var(--ink-soft); }
  .mw-display-fit__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-display-fit__row .mw-num { flex: none; color: var(--muted); font-size: 12px; }
  .mw-display-fit__two { margin: 0; padding: 12px; color: var(--ink-soft); font-size: 13px; line-height: 1.6; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .mw-display-chips { display: flex; gap: 6px; padding: 10px 12px; overflow-x: auto; }
  .mw-display-chips > * { flex: none; }
  .mw-display-diff { max-width: 880px; border: 1px solid var(--line); border-radius: var(--r-card, 12px); background: var(--paper); overflow: hidden; }
  @media (max-width: 560px) { .mw-display-order li { grid-template-columns: 20px minmax(0, 1fr); } .mw-display-order li > span:last-child { grid-column: 2; } }
`;

// The board's specimens for notices (the bell, its list, "later", how loudly a source may ask) and for data charts (two
// series over a period, a value against a reference, a whole in shares, and what to show with only a total or with nothing).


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
  return section("notifications", say, `<div class="mw-catalog__specimens">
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

/** Pictures of the board's own, so a wall has something on it without a plugin or a network. */
const picture = (path: string) => { const tone = 30 + Number(path.slice(1)) * 9;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="hsl(215 12% ${tone + 28}%)"/><path d="M0 ${tone + 40}l50-34 38 24 30-16 42 28v60H0z" fill="hsl(215 14% ${tone}%)"/></svg>`)}`; };

/** What another page shows of a plugin (decision 132), drawn by the one renderer from the answers a plugin gives. */
function blockSpecimens(say: CatalogSay): string {
  const as_of = "2026-12-27T08:00:00.000Z", unit = { literal: say("workbench.catalog-board.ch.block-unit") }, drawn = <G extends PresentationBlockGives>(gives: G, answer: PresentationBlockAnswers[G], title: string, looks: readonly PresentationBlockLook[]) =>
    `<div class="mw-chart-looks">${looks.map(look => renderPresentationBlock({ owner: "workbench", owner_prefix: "workbench", gives, answer } as Parameters<typeof renderPresentationBlock>[0], look, { locale: activeUiLocale(), title, media: picture })).join("")}</div>`;
  const parts = ([[say("workbench.catalog-board.ch.share-weekly"), 108], [say("workbench.catalog-board.ch.share-daily"), 72], [say("workbench.catalog-board.ch.share-monthly"), 36], [say("workbench.catalog-board.ch.share-rarely"), 24]] as const).map(([name, value]) => ({ name: { literal: name }, value }));
  const week = [14, 17, null, 21, 19, 18, 23].map((value, at) => ({ name: { literal: String(at + 1) }, value, at: `2026-12-2${at}` }));
  return `${specimen(escapeHtml(say("workbench.catalog-board.ch.block-spec")), drawn("series", { as_of, points: parts, unit, total: 240 }, say("workbench.catalog-board.ch.block-title"), ["columns", "share", "list", "total"]))}
      <div class="mw-stage-pair">
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.block-value-spec")), drawn("value", { as_of, value: 180, max: 240, unit }, say("workbench.catalog-board.ch.block-value-title"), ["figure", "progress"]))}
        ${specimen(escapeHtml(say("workbench.catalog-board.ch.block-gap-spec")), drawn("series", { as_of, points: week, unit }, say("workbench.catalog-board.ch.block-gap-title"), ["trend"]))}
      </div>
      ${specimen(escapeHtml(say("workbench.catalog-board.ch.block-pictures-spec")), drawn("media", { as_of, items: [1, 2, 3, 4].map(n => ({ path: `/${n}`, alt: { literal: say("workbench.catalog-board.ch.block-picture", { n }) } })) }, say("workbench.catalog-board.ch.block-pictures-title"), ["wall", "single"]))}`;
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
  const sum = stat(say("workbench.catalog-board.ch.sum-label"), escapeHtml(say("workbench.catalog-board.ch.sum-value")), say("workbench.catalog-board.ch.sum-unit"), `<span class="mw-figure__change">${escapeHtml(say("workbench.catalog-board.ch.sum-budget"))}</span>`);
  const none = `<figure class="mw-chart"><figcaption>${escapeHtml(say("workbench.catalog-board.ch.none-caption"))}</figcaption>${renderEmpty({ icon: "activity", title: say("workbench.catalog-board.ch.none-title"), body: say("workbench.catalog-board.ch.none-body") })}</figure>`;
  const rules = `<ul class="mw-stage-rules">${[say("workbench.catalog-board.ch.rule-question"), say("workbench.catalog-board.ch.rule-same"), say("workbench.catalog-board.ch.rule-no-pointing"), say("workbench.catalog-board.ch.rule-total"), say("workbench.catalog-board.ch.rule-flat")].map(rule => `<li>${escapeHtml(rule)}</li>`).join("")}</ul>`;
  return section("charts", say, `<div class="mw-catalog__specimens">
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
      ${blockSpecimens(say)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ch.none-spec")), none)}
      ${specimen(escapeHtml(say("workbench.catalog-board.ch.rules-spec")), rules)}
    </div>`);
}

export const NOTICE_BOARD_STYLES = `
  .mw-chart-looks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 28px; inline-size: 100%; align-items: start; }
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

const title = "Mobile pricing table · review the third column on narrow windows, split panes and long customer names";
const declaration: OwnedPresentationObject = {
  owner: "769402f6-4a20-40fd-b71d-43e5c07df80f",
  owner_prefix: "769402f6-4a20-40fd-b71d-43e5c07df80f",
  kind: "draft",
  fields: [
    { key: "title", role: "title" }, { key: "status", role: "status" },
    { key: "summary", role: "summary" }, { key: "excerpt", role: "excerpt" },
    { key: "updated", role: "updated_at" }, { key: "actor", role: "actor" },
    { key: "progress", role: "progress" }, { key: "where", role: "held_in" },
  ],
  status: { field: "status", map: {
    review: { ring: "answer", attention: "needs_decision" },
    acceptance: { ring: "verify", attention: "needs_acceptance" },
    running: { ring: "running" },
    failed: { ring: "failed", attention: "failed" },
    partial: { ring: "partial", attention: "partial" },
    done: { ring: "done" },
  } },
  forms: {
    chip: { fields: ["title"] },
    row: { fields: ["title", "updated", "actor", "where"] },
    card: { fields: ["title", "summary", "updated", "progress"] },
    peek: { fields: ["title", "summary", "excerpt", "updated", "actor", "progress", "where"] },
  },
};

const owner = (id: string, name: string, icon: PresentationFormValues["ownerDisplay"]["icon"]) =>
  ({ id, display: { name, icon, hue: presentationOwnerHue(id) } });
// Made-up owners (44C, D8=A: the board names no real plugin). The five cool owner hues are shared by more than one plugin, and Drafts,
// Plans and Workshop all hash to indigo. The board's sample rows must still show a second owner's own hue, so the acceptance row
// belongs to Review (blue), whose words are a layout review.
const inbox = owner(declaration.owner, "Drafts", "inbox");
const goals = owner("fac5e56c-3688-4159-9f88-ea9e810defdb", "Plans", "target");
const coding = owner("7208ca4f-10c4-491e-92f7-0114788977ad", "Workshop", "code");
const pages = owner("571d5ade-78b2-49ac-baef-16746726792e", "Review", "note");
const at = "2026-11-08T17:40:00Z";

export interface CatalogPresentationPlugin {
  readonly id: string;
  readonly name: string;
  readonly declared: boolean;
}

export function presentationSection(locale: string, boardSay: CatalogSay, plugins: readonly CatalogPresentationPlugin[] = []): string {
  const peekLabel = say.text({ owner: "workbench", key: "common.presentation.peek" }, { locale });
  const closeLabel = say.text({ owner: "workbench", key: "common.presentation.close" }, { locale });
  const sample = {
    title, status: "review", summary: "The third column wraps on phones. The reply draft and a retry of the preview export are ready for review.",
    excerpt: "Thanks for reporting this. The corrected layout keeps prices on the same line at narrow widths.",
    updated: at, actor: "Lin", progress: 60, where: "project",
  };
  const draw = (form: FormKind, read: PresentationFormValues["read"], plugin = inbox, actions?: PresentationFormValues["actions"]) =>
    renderPresentationForm({ ...declaration, owner: plugin.id }, form, { locale, ownerDisplay: plugin.display, read, actions });
  const current = { state: "ok", values: sample } as const;
  const message = { key: "review-message", label: say.text({ owner: "workbench", key: "workbench.presentation.send" }, { locale }), primary: true, consequence: ["external", "irreversible"] } as const;
  const retry = { key: "review-retry", label: say.text({ owner: "workbench", key: "workbench.presentation.retry" }, { locale }), consequence: ["cost"] } as const;
  const chip = draw("chip", current);
  const peek = draw("peek", current, inbox, [
    { key: "show-card", label: message.label, primary: true }, { key: "close-peek", label: closeLabel },
  ]);
  const popover = renderPopover({ body: '<div data-presentation-peek-body></div>', className: "mw-presentation-board__popover",
    attrs: { id: "presentation-popover", role: "dialog", "aria-label": peekLabel } });
  const sheet = renderSheet({ labelledBy: "presentation-sheet-title", title: peekLabel, body: '<div data-presentation-peek-body></div>',
    footer: "", closeLabel, className: "mw-presentation-board__sheet", attrs: { id: "presentation-sheet" } });
  const variants = [
    ["acceptance", "Check the revised mobile layout", pages],
    ["running", "Check the layout against long customer names", coding],
    ["failed", "Export the mobile preview", coding],
    ["partial", "Verify the three pricing breakpoints", coding],
    ["done", "Record the layout requirements", goals],
  ] as const;
  const inventory = plugins.length ? `<section class="mw-presentation-inventory" aria-labelledby="presentation-plugin-declarations">
    <h3 id="presentation-plugin-declarations">${escapeHtml(say.text({ owner: "workbench", key: "workbench.presentation.plugins" }, { locale }))}</h3>
    <ul class="mw-items">${plugins.map(plugin => `<li class="mw-item" data-presentation-plugin-id="${escapeHtml(plugin.id)}">
      <strong>${escapeHtml(plugin.name)}</strong>${renderBadge({
        label: plugin.declared
          ? say.text({ owner: "workbench", key: "workbench.presentation.declared" }, { locale })
          : say.text({ owner: "workbench", key: "workbench.presentation.missing" }, { locale }),
        tone: plugin.declared ? "success" : "neutral",
      })}
    </li>`).join("")}</ul>
  </section>` : "";
  return section("presentation-forms", boardSay, `<div class="mw-presentation-board" data-presentation-example>
    <p class="mw-presentation-board__example">${escapeHtml(say.text({ owner: "workbench", key: "workbench.presentation.example" }, { locale }))}</p>
    <div class="mw-presentation-board__chip"><div id="presentation-board-chip-label">${chip}</div>${renderButton({
      label: peekLabel, variant: "ghost", iconOnly: true, className: "mw-presentation-board__trigger",
      attrs: { "data-presentation-peek": true, "aria-haspopup": "dialog", "aria-expanded": "false", "aria-describedby": "presentation-board-chip-label" },
    })}</div>
    ${draw("row", current, inbox, [message, retry])}
    <div data-presentation-card tabindex="-1">${draw("card", current, inbox, [message, retry])}</div>
    <template data-presentation-peek-template>${peek}</template>${popover}${sheet}
    ${variants.map(([status, title, display]) => draw("row", { state: "ok", values: { ...sample, title, status } }, display)).join("")}
    ${draw("row", { state: "stale", values: { ...sample, title: "Review the last saved draft", where: "personal" }, read_at: at }, goals)}
    ${draw("row", { state: "unreadable" }, goals)}
    ${draw("row", { state: "forbidden" })}
    ${draw("row", { state: "deleted" }, coding)}
  </div>${inventory}`);
}

export const PRESENTATION_BOARD_STYLES = `
  .mw-presentation-board { display: grid; grid-template-columns: minmax(0, 1fr); gap: .7em; min-inline-size: 0; max-inline-size: 50rem; }
  .mw-presentation-board__example { margin: 0; color: var(--muted); }
  .mw-presentation-inventory { margin-block-start: 1.5em; }
  .mw-presentation-inventory h3 { margin: 0 0 .6em; font-size: inherit; }
  .mw-presentation-inventory .mw-item { justify-content: space-between; flex-wrap: wrap; }
  /* A static inventory row: nothing here takes focus, so a long plugin name wraps instead of being cut (VUX-05). */
  .mw-presentation-inventory .mw-item strong { white-space: normal; overflow-wrap: anywhere; }
  .mw-presentation-board__chip { position: relative; justify-self: start; max-inline-size: 100%; }
  .mw-presentation-board__trigger.mw-btn { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; border-radius: var(--sk-r-slot, var(--r-tag)); }
  .mw-presentation-board__trigger.mw-btn:is(:hover, :focus-visible, :active) { background: transparent; }
  @media (max-width: 650px), (pointer: coarse) {
    .mw-presentation-board__chip { display: grid; grid-template-columns: minmax(0, 1fr); align-items: center; min-block-size: var(--control-h, 44px); }
  }
  .mw-presentation-board__anchor { anchor-name: --catalog-presentation-peek; }
  .mw-catalog .mw-presentation-board__popover:popover-open {
    position: fixed; inset: auto; margin: 0; overflow: auto;
    position-anchor: --catalog-presentation-peek; top: calc(anchor(bottom) + .4em); left: anchor(left);
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    inline-size: min(27rem, calc(100vw - 2em)); max-block-size: min(28rem, calc(100dvh - 2em));
  }
  dialog.mw-presentation-board__sheet:not([open]) { display: none; }
  dialog.mw-presentation-board__sheet {
    inset: auto 0 0; inline-size: 100%; block-size: auto; max-block-size: 90dvh;
    border-radius: var(--sk-r-card, var(--r-sheet)) var(--sk-r-card, var(--r-sheet)) 0 0;
  }
  .mw-presentation-board__sheet .mw-form__body { overflow: auto; overscroll-behavior: contain; }
  .mw-presentation-board__sheet .mw-form__footer:empty { display: none; }
`;

// The board's samples for Batch 33's recovery parts (`primitives/recovery-parts.ts`), in the board's own words.

export const RECOVERY_BOARD_STYLES = RECOVERY_PARTS_STYLES + `
  #recovery-closures .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 460px), 1fr)); align-items: start; }
  #recovery-closures .mw-catalog__row { display: grid; gap: 10px; min-width: 0; }
`;

export function recoverySections(say: CatalogSay = t): string {
  const envChecklist = renderEnvChecklist({
    title: say("workbench.catalog-recovery.env-title"),
    statusLabel: say("workbench.catalog-recovery.env-status"),
    statusTone: "done",
    statusIcon: "status-done",
    rows: [
      { state: "done", label: say("workbench.catalog-recovery.env-row-worktree-label"), value: say("workbench.catalog-recovery.env-row-worktree-value"), status: { label: say("workbench.catalog-recovery.env-row-worktree-status"), tone: "done" } },
      { state: "done", label: say("workbench.catalog-recovery.env-row-port-label"), value: say("workbench.catalog-recovery.env-row-port-value"), status: { label: say("workbench.catalog-recovery.env-row-port-status"), tone: "done" } },
      { state: "waiting", label: say("workbench.catalog-recovery.env-row-baseline-label"), value: say("workbench.catalog-recovery.env-row-baseline-value"), badge: { label: say("workbench.catalog-recovery.preexisting-badge"), tone: "neutral" } },
    ],
    footer: { title: say("workbench.catalog-recovery.env-footer-title"), detail: say("workbench.catalog-recovery.env-footer-detail") },
  });

  const attemptBudget = renderTaskAttemptBudget({
    headerText: say("common.conversation.budget-exhausted", { attempt: 2, max: 3, pct: 86 }),
    budgetPercent: 86,
    meterLabel: say("workbench.catalog-recovery.attempt-meter-label", { pct: 86 }),
    retryReasonLabel: say("workbench.catalog-recovery.attempt-retry-reason"),
    retryReasonTone: "warning",
    summaryText: say("workbench.catalog-recovery.attempt-summary"),
    pastSummaryLabel: say("workbench.catalog-recovery.attempt-past-summary", { n: 1 }),
    pastAttempts: [{ state: "blocked", text: say("workbench.catalog-recovery.attempt-past-item") }],
    actions: [{ label: say("common.conversation.extend-budget"), variant: "secondary" }],
  });

  const funnel = renderMaterialsFunnel([
    { label: say("workbench.catalog-recovery.funnel-discovered"), value: 18 },
    { label: say("workbench.catalog-recovery.funnel-selected"), value: 11 },
    { label: say("workbench.catalog-recovery.funnel-read"), value: 9 },
    { label: say("workbench.catalog-recovery.funnel-used"), value: 8 },
    { label: say("workbench.catalog-recovery.funnel-adopted"), value: 8 },
  ], say("workbench.catalog-recovery.funnel-aria"));
  const trackRows = `<ul class="mw-file-list is-receipts">${
    renderFileRow({
      name: say("workbench.catalog-recovery.track-doc-name"),
      size: "12 KB",
      state: renderMaterialsTrack({ step: 5, label: say("workbench.catalog-recovery.track-doc-state"), tone: "done", ariaLabel: say("workbench.catalog-recovery.track-doc-aria"), title: say("workbench.catalog-recovery.track-doc-title") }),
      check: { checked: true },
    })
    + renderFileRow({
      name: ".env.local",
      size: "2 KB",
      state: renderMaterialsTrack({ step: 2, stopAt: 3, label: say("workbench.catalog-recovery.track-env-state"), tone: "attention", ariaLabel: say("workbench.catalog-recovery.track-env-aria"), title: say("workbench.catalog-recovery.track-env-title") }),
      check: { checked: true },
      className: "is-issue",
    })
    + renderMaterialIssueRow({
      reason: say("workbench.catalog-recovery.track-env-reason"),
      actions: [
        { label: say("workbench.catalog-recovery.track-env-strip"), variant: "primary" },
        { label: say("workbench.catalog-recovery.track-env-exclude"), variant: "secondary" },
        { label: say("workbench.catalog-recovery.track-env-raw"), variant: "ghost" },
      ],
    })
  }</ul>`;

  const scopeDelta = renderScopeDeltaCard({
    title: say("workbench.catalog-recovery.delta-title"),
    subtitle: say("workbench.catalog-recovery.delta-subtitle"),
    items: [
      { kind: "add", glyph: "plus", title: say("workbench.catalog-recovery.delta-add-title"), detail: say("workbench.catalog-recovery.delta-add-detail") },
      { kind: "rem", glyph: "x", title: say("workbench.catalog-recovery.delta-rem-title"), detail: say("workbench.catalog-recovery.delta-rem-detail") },
      { kind: "keep", glyph: "check", title: say("workbench.catalog-recovery.delta-keep-title"), detail: say("workbench.catalog-recovery.delta-keep-detail") },
      { kind: "redo", glyph: "refresh", title: say("workbench.catalog-recovery.delta-redo-title"), detail: say("workbench.catalog-recovery.delta-redo-detail") },
    ],
  });

  const roundMaterials = renderCodingRoundMaterials({
    title: say("workbench.catalog-recovery.materials-title"),
    summaryLabel: say("workbench.catalog-recovery.materials-summary"),
    summaryTone: "done",
    items: [
      { state: "done", name: say("workbench.catalog-recovery.materials-item-1-name"), how: say("workbench.catalog-recovery.materials-item-1-how"), statusLabel: say("workbench.catalog-recovery.materials-item-1-status"), statusTone: "done" },
      { state: "done", name: say("workbench.catalog-recovery.materials-item-2-name"), how: say("workbench.catalog-recovery.materials-item-2-how"), statusLabel: say("workbench.catalog-recovery.materials-item-2-status"), statusTone: "progress" },
      { state: "waiting", name: say("workbench.catalog-recovery.materials-item-3-name"), how: say("workbench.catalog-recovery.materials-item-3-how"), statusLabel: say("workbench.catalog-recovery.materials-item-3-status"), statusTone: "attention" },
    ],
    footer: { title: say("workbench.catalog-recovery.materials-footer-title"), detail: say("workbench.catalog-recovery.materials-footer-detail") },
  });

  return section("recovery-closures", say, `<div class="mw-catalog__specimens">
    ${mark("env-checklist", specimen(say("workbench.catalog-recovery.specimen-env"), envChecklist))}
    ${mark("task-attempt-budget", specimen(say("workbench.catalog-recovery.specimen-attempt"), attemptBudget))}
    ${mark("materials-funnel-track", specimen(say("workbench.catalog-recovery.specimen-funnel"), `<div style="display:grid;gap:10px">${funnel}${trackRows}</div>`))}
    ${mark("scope-delta-card", specimen(say("workbench.catalog-recovery.specimen-delta"), scopeDelta))}
    ${mark("round-materials", specimen(say("workbench.catalog-recovery.specimen-materials"), roundMaterials))}
  </div>`);
}
