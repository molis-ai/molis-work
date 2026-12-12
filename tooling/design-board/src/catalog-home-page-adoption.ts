// The component board's specimens for Batch 37-1's three generated-page adoption parts (docs/design/generated-page-adoption/
// README.md「组件板新增」, Plan B): compare adopt bar, check summary, and field-level edit conflict. The rules and renderers live
// in `home-page-adoption.ts`, shared with the workbench's First Page. Sample copy is fictional; nothing is read from a Home.
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Say } from "./catalog-composer.js";
import { section, specimen } from "./catalog-parts.js";
import {
  HOME_PAGE_ADOPTION_STYLES,
  renderCheckSummary,
  renderCompareAdoptBar,
  renderEditConflict,
  type CheckSummaryItem,
} from "@molis-ai/molis-work-design-system";

export const HOME_PAGE_ADOPTION_BOARD_STYLES = HOME_PAGE_ADOPTION_STYLES + `
  .mw-catalog :is([data-primitive="compare-adopt-bar"], [data-primitive="check-summary"], [data-primitive="edit-conflict"]) .mw-catalog__specimens {
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 460px), 1fr));
    align-items: start;
  }
  .mw-catalog :is([data-primitive="compare-adopt-bar"], [data-primitive="check-summary"], [data-primitive="edit-conflict"]) .mw-catalog__row {
    display: grid; gap: 10px; min-width: 0;
  }
  .mw-catalog [data-compare-frame] {
    display: grid; grid-template-rows: minmax(72px, auto) auto;
    border-radius: var(--r-card, 12px); border: 1px solid var(--line);
    background: var(--paper); overflow: visible;
  }
  .mw-catalog [data-compare-frame] > p {
    margin: 0; padding: 14px 16px; color: var(--muted); font-size: 12px; line-height: 1.5;
  }
  .mw-catalog [data-compare-frame] > .mw-compare-adopt-bar {
    position: relative; border-radius: 0 0 var(--r-card, 12px) var(--r-card, 12px);
  }
  .mw-catalog [data-check-open-stage] { padding-bottom: 184px; }
`;

function sampleChecks(say: Say, kind: "passed" | "failed" | "conflict" | "dep-off"): CheckSummaryItem[] {
  const items: CheckSummaryItem[] = [
    { state: kind === "failed" ? "failed" : "done", text: say(kind === "failed" ? "workbench.catalog-home-adoption.check-public-failed" : "workbench.catalog-home-adoption.check-public-ok") },
    { state: "done", text: say("workbench.catalog-home-adoption.check-sandbox-ok") },
    { state: "done", text: say("workbench.catalog-home-adoption.check-scope-ok") },
    { state: "done", text: say("workbench.catalog-home-adoption.check-layout-ok") },
  ];
  if (kind === "dep-off") {
    items.push({ state: "waiting", text: say("workbench.catalog-home-adoption.check-dep-off-note") });
  }
  return items;
}

function compareAdoptBarSection(say: Say): string {
  const discard = renderButton({ label: say("workbench.catalog-home-adoption.discard-draft"), variant: "ghost", size: "sm" });
  const frame = (bar: string) => `<div data-compare-frame><p>${say("workbench.catalog-home-adoption.compare-frame-placeholder")}</p>${bar}</div>`;

  const ready = frame(renderCompareAdoptBar({
    summary: renderCheckSummary({ id: "board-cmp-ready", label: say("workbench.catalog-home-adoption.status-passed"), tone: "done", state: "done", items: sampleChecks(say, "passed") }),
    actions: discard,
    primary: renderButton({ label: say("workbench.catalog-home-adoption.adopt-ellipsis"), variant: "primary", size: "sm", key: "↵" }),
  }));
  const failed = frame(renderCompareAdoptBar({
    summary: renderCheckSummary({ id: "board-cmp-failed", label: say("workbench.catalog-home-adoption.status-failed"), tone: "blocked", state: "failed", items: sampleChecks(say, "failed") }),
    actions: discard,
    primary: renderButton({ label: say("workbench.catalog-home-adoption.adopt-ellipsis"), variant: "primary", size: "sm", key: "↵", disabled: true, attrs: { title: say("workbench.catalog-home-adoption.adopt-disabled-check") } }),
  }));
  const conflict = frame(renderCompareAdoptBar({
    summary: renderCheckSummary({ id: "board-cmp-conflict", label: say("workbench.catalog-home-adoption.status-conflict"), tone: "attention", state: "conflict", items: sampleChecks(say, "conflict") }),
    actions: discard,
    primary: renderButton({ label: say("workbench.catalog-home-adoption.adopt-ellipsis"), variant: "primary", size: "sm", key: "↵", disabled: true, attrs: { title: say("workbench.catalog-home-adoption.adopt-disabled-conflict") } }),
  }));

  return section("compare-adopt-bar", say("workbench.catalog-home-adoption.section-compare-adopt-bar"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-home-adoption.specimen-compare-ready"), ready)}
    ${specimen(say("workbench.catalog-home-adoption.specimen-compare-failed"), failed)}
    ${specimen(say("workbench.catalog-home-adoption.specimen-compare-conflict"), conflict)}
  </div>`);
}

function checkSummarySection(say: Say): string {
  const statesRow = `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">${[
    renderCheckSummary({ id: "board-chk-passed", label: say("workbench.catalog-home-adoption.status-passed"), tone: "done", state: "done", placement: "down", items: sampleChecks(say, "passed") }),
    renderCheckSummary({ id: "board-chk-failed", label: say("workbench.catalog-home-adoption.status-failed"), tone: "blocked", state: "failed", placement: "down", items: sampleChecks(say, "failed") }),
    renderCheckSummary({ id: "board-chk-conflict", label: say("workbench.catalog-home-adoption.status-conflict"), tone: "attention", state: "conflict", placement: "down", items: sampleChecks(say, "conflict") }),
    renderCheckSummary({ id: "board-chk-dep", label: say("workbench.catalog-home-adoption.status-dep-off"), tone: "hold", state: "waiting", placement: "down", items: sampleChecks(say, "dep-off") }),
  ].join("")}</div>`;
  const openSample = `<div data-check-open-stage>${renderCheckSummary({
    id: "board-chk-open",
    label: say("workbench.catalog-home-adoption.status-passed"),
    tone: "done",
    state: "done",
    placement: "down",
    open: true,
    items: sampleChecks(say, "passed"),
  })}</div>`;

  return section("check-summary", say("workbench.catalog-home-adoption.section-check-summary"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-home-adoption.specimen-check-states"), statesRow)}
    ${specimen(say("workbench.catalog-home-adoption.specimen-check-open"), openSample)}
  </div>`);
}

function editConflictSection(say: Say): string {
  const pending = renderEditConflict({
    title: say("workbench.catalog-home-adoption.conflict-title"),
    body: say("workbench.catalog-home-adoption.conflict-body"),
    mineLabel: say("workbench.catalog-home-adoption.conflict-mine-label"),
    mineValue: say("workbench.catalog-home-adoption.conflict-mine-value"),
    nextLabel: say("workbench.catalog-home-adoption.conflict-next-label"),
    nextValue: say("workbench.catalog-home-adoption.conflict-next-value"),
    choices: [
      { label: say("workbench.catalog-home-adoption.conflict-keep-mine"), variant: "secondary" },
      { label: say("workbench.catalog-home-adoption.conflict-use-new"), variant: "secondary" },
      { label: say("workbench.catalog-home-adoption.conflict-merge-edit"), variant: "ghost" },
    ],
  });
  const narrow = `<div style="width:min(320px,100%)">${pending}</div>`;
  const resolved = renderEditConflict({
    title: say("workbench.catalog-home-adoption.conflict-title"),
    mineLabel: say("workbench.catalog-home-adoption.conflict-mine-label"),
    mineValue: say("workbench.catalog-home-adoption.conflict-mine-value"),
    nextLabel: say("workbench.catalog-home-adoption.conflict-next-label"),
    nextValue: say("workbench.catalog-home-adoption.conflict-next-value"),
    resolved: { text: say("workbench.catalog-home-adoption.conflict-resolved-text"), changeLabel: say("workbench.catalog-home-adoption.conflict-change-choice") },
  });

  return section("edit-conflict", say("workbench.catalog-home-adoption.section-edit-conflict"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-home-adoption.specimen-conflict-pending"), pending)}
    ${specimen(say("workbench.catalog-home-adoption.specimen-conflict-narrow"), narrow)}
    ${specimen(say("workbench.catalog-home-adoption.specimen-conflict-resolved"), resolved)}
  </div>`);
}

export function homePageAdoptionSections(say: Say): string {
  return compareAdoptBarSection(say) + checkSummarySection(say) + editConflictSection(say);
}
