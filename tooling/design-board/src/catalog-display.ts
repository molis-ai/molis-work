// The board's 展示逻辑 chapter: how content is shown when there is none, while it loads, when it failed, when the result is
// not known, when it does not fit, and how two versions are compared. Every part here is drawn by the product's own renderers
// (`renderEmpty`, `renderAlert`, `renderSkeleton`, `renderDiff`, `molisShowMore`); the styles below are the board's own scaffolding.
import { escapeHtml, icon, renderAlert, renderButton, renderEmpty, renderSkeleton, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { compareChange, renderDiff, type DiffSides, type DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";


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
  return section("content-states", escapeHtml(say("workbench.catalog-board.dp.states-title")), `<div class="mw-catalog__specimens">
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
  return section("overflow", escapeHtml(say("workbench.catalog-board.dp.overflow-title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-line-caption")), line)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-two-caption")), clamp)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-fade-caption")), fade)}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.of-more-caption")), more)}
    </div>`);
}

/**
 * Before and after, line by line: the same comparison the product draws for code, settings, prompts and versions, in its
 * two modes. The sign says what a row is as well as its colour does, and the two columns of the side-by-side mode stay on
 * the same lines at every width.
 */
export function diffSection(say: CatalogSay): string {
  const side = (version: number): DiffSides["before"] => ({ workspace_id: "board", workspace_name: say("workbench.catalog-board.dp.diff-workspace"), path: say("workbench.catalog-board.dp.diff-path"), source_plugin_id: "board", content_version: version });
  const view = compareChange<string>(null, { before: side(3), after: side(4) }, { before: say("workbench.catalog-board.dp.diff-before"), after: say("workbench.catalog-board.dp.diff-after") });
  const labels: DiffViewLabels = {
    before: "workbench.catalog-board.dp.diff-label-before", after: "workbench.catalog-board.dp.diff-label-after", pinned: "workbench.catalog-board.dp.diff-label-pinned",
    mismatch: "workbench.catalog-board.dp.diff-label-mismatch", partial: "workbench.catalog-board.dp.diff-label-partial", coarse: "workbench.catalog-board.dp.diff-label-coarse", created: "workbench.catalog-board.dp.diff-label-created",
    removed: "workbench.catalog-board.dp.diff-label-removed", identical: "workbench.catalog-board.dp.diff-label-identical", comment_before: "workbench.catalog-board.dp.diff-label-comment", comment_after: "workbench.catalog-board.dp.diff-label-comment",
    insert: "workbench.catalog-board.dp.diff-label-insert", delete: "workbench.catalog-board.dp.diff-label-delete", same: "workbench.catalog-board.dp.diff-label-same", reveal: "workbench.catalog-board.dp.diff-label-reveal",
  };
  const primitives = { escape: (value: unknown) => escapeHtml(String(value ?? "")), text: (key: string, values?: Record<string, string | number>) => say(key, values), icon: (name: string) => icon(name as Parameters<typeof icon>[0]) };
  const draw = (mode: "unified" | "split") => `<div class="mw-display-diff">${renderDiff({ view: { ...view, mode }, primitives, labels })}</div>`;
  return section("before-after", escapeHtml(say("workbench.catalog-board.dp.diff-title")), `<div class="mw-catalog__specimens">
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.diff-unified-caption")), draw("unified"))}
      ${specimen(escapeHtml(say("workbench.catalog-board.dp.diff-split-caption")), draw("split"))}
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
