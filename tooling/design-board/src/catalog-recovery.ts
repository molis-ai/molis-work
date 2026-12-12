// The board's samples for Batch 33's recovery parts (`primitives/recovery-parts.ts`), in the board's own words.
import { renderCodingRoundMaterials, renderEnvChecklist, renderMaterialIssueRow, renderMaterialsFunnel, renderMaterialsTrack, renderRoundReportCard, renderScopeDeltaCard, renderTaskAttemptBudget, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { RECOVERY_PARTS_STYLES, renderFileRow } from "@molis-ai/molis-work-design-system";
import type { Say } from "./catalog-composer.js";
import { mark, section, specimen } from "./catalog-parts.js";

export const RECOVERY_BOARD_STYLES = RECOVERY_PARTS_STYLES + `
  #recovery-closures .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 460px), 1fr)); align-items: start; }
  #recovery-closures .mw-catalog__row { display: grid; gap: 10px; min-width: 0; }
`;

export function recoverySections(say: Say = t): string {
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
    headerText: say("workbench.subtask-conversation.budget-exhausted", { attempt: 2, max: 3, pct: 86 }),
    budgetPercent: 86,
    meterLabel: say("workbench.catalog-recovery.attempt-meter-label", { pct: 86 }),
    retryReasonLabel: say("workbench.catalog-recovery.attempt-retry-reason"),
    retryReasonTone: "warning",
    summaryText: say("workbench.catalog-recovery.attempt-summary"),
    pastSummaryLabel: say("workbench.catalog-recovery.attempt-past-summary", { n: 1 }),
    pastAttempts: [{ state: "blocked", text: say("workbench.catalog-recovery.attempt-past-item") }],
    actions: [{ label: say("workbench.subtask-conversation.extend-budget"), variant: "secondary" }],
  });

  const reportCard = renderRoundReportCard({
    statusLabel: say("workbench.catalog-recovery.report-status"),
    statusTone: "done",
    statusIcon: "status-done",
    finishedAtLabel: say("workbench.catalog-recovery.report-finished-at"),
    headings: {
      delivered: say("workbench.catalog-recovery.report-heading-delivered"),
      verified: say("workbench.catalog-recovery.report-heading-verified"),
      remaining: say("workbench.catalog-recovery.report-heading-remaining"),
    },
    codeRevisionTitle: say("workbench.catalog-recovery.report-revision-title"),
    delivered: [
      { state: "done", text: say("workbench.catalog-recovery.report-delivered-row") },
    ],
    verified: [
      { state: "done", text: say("workbench.catalog-recovery.report-verified-row"), codeRevision: "a18c4f2 · 14:32", status: { label: say("workbench.catalog-recovery.report-verified-status"), tone: "done" } },
    ],
    remaining: [
      { state: "idle", text: say("workbench.catalog-recovery.report-remaining-row"), quiet: true, badge: { label: say("workbench.catalog-recovery.preexisting-badge"), tone: "neutral" } },
    ],
    actions: [
      { label: say("workbench.catalog-recovery.report-accept-action"), variant: "primary", icon: "check" },
      { label: say("workbench.catalog-recovery.report-rerun-action"), variant: "secondary", icon: "refresh" },
    ],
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

  return section("recovery-closures", say("workbench.catalog-recovery.section-title"), `<div class="mw-catalog__specimens">
    ${mark("env-checklist", specimen(say("workbench.catalog-recovery.specimen-env"), envChecklist))}
    ${mark("task-attempt-budget", specimen(say("workbench.catalog-recovery.specimen-attempt"), attemptBudget))}
    ${mark("round-report-card", specimen(say("workbench.catalog-recovery.specimen-report"), reportCard))}
    ${mark("materials-funnel-track", specimen(say("workbench.catalog-recovery.specimen-funnel"), `<div style="display:grid;gap:10px">${funnel}${trackRows}</div>`))}
    ${mark("scope-delta-card", specimen(say("workbench.catalog-recovery.specimen-delta"), scopeDelta))}
    ${mark("round-materials", specimen(say("workbench.catalog-recovery.specimen-materials"), roundMaterials))}
  </div>`);
}
