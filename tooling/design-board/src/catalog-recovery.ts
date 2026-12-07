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
  const c = (key: string, values?: Record<string, string | number>) => say(`workbench.catalog-recovery.${key}`, values);
  const envChecklist = renderEnvChecklist({
    title: c("env-title"),
    statusLabel: c("env-status"),
    statusTone: "done",
    statusIcon: "status-done",
    rows: [
      { state: "done", label: c("env-row-worktree-label"), value: c("env-row-worktree-value"), status: { label: c("env-row-worktree-status"), tone: "done" } },
      { state: "done", label: c("env-row-port-label"), value: c("env-row-port-value"), status: { label: c("env-row-port-status"), tone: "done" } },
      { state: "waiting", label: c("env-row-baseline-label"), value: c("env-row-baseline-value"), badge: { label: c("preexisting-badge"), tone: "neutral" } },
    ],
    footer: { title: c("env-footer-title"), detail: c("env-footer-detail") },
  });

  const attemptBudget = renderTaskAttemptBudget({
    headerText: say("workbench.subtask-conversation.budget-exhausted", { attempt: 2, max: 3, pct: 86 }),
    budgetPercent: 86,
    meterLabel: c("attempt-meter-label", { pct: 86 }),
    retryReasonLabel: c("attempt-retry-reason"),
    retryReasonTone: "warning",
    summaryText: c("attempt-summary"),
    pastSummaryLabel: c("attempt-past-summary", { n: 1 }),
    pastAttempts: [{ state: "blocked", text: c("attempt-past-item") }],
    actions: [{ label: say("workbench.subtask-conversation.extend-budget"), variant: "secondary" }],
  });

  const reportCard = renderRoundReportCard({
    statusLabel: c("report-status"),
    statusTone: "done",
    statusIcon: "status-done",
    finishedAtLabel: c("report-finished-at"),
    headings: {
      delivered: c("report-heading-delivered"),
      verified: c("report-heading-verified"),
      remaining: c("report-heading-remaining"),
    },
    codeRevisionTitle: c("report-revision-title"),
    delivered: [
      { state: "done", text: c("report-delivered-row") },
    ],
    verified: [
      { state: "done", text: c("report-verified-row"), codeRevision: "a18c4f2 · 14:32", status: { label: c("report-verified-status"), tone: "done" } },
    ],
    remaining: [
      { state: "idle", text: c("report-remaining-row"), quiet: true, badge: { label: c("preexisting-badge"), tone: "neutral" } },
    ],
    actions: [
      { label: c("report-accept-action"), variant: "primary", icon: "check" },
      { label: c("report-rerun-action"), variant: "secondary", icon: "refresh" },
    ],
  });

  const funnel = renderMaterialsFunnel([
    { label: c("funnel-discovered"), value: 18 },
    { label: c("funnel-selected"), value: 11 },
    { label: c("funnel-read"), value: 9 },
    { label: c("funnel-used"), value: 8 },
    { label: c("funnel-adopted"), value: 8 },
  ], c("funnel-aria"));
  const trackRows = `<ul class="mw-file-list is-receipts">${
    renderFileRow({
      name: c("track-doc-name"),
      size: "12 KB",
      state: renderMaterialsTrack({ step: 5, label: c("track-doc-state"), tone: "done", ariaLabel: c("track-doc-aria"), title: c("track-doc-title") }),
      check: { checked: true },
    })
    + renderFileRow({
      name: ".env.local",
      size: "2 KB",
      state: renderMaterialsTrack({ step: 2, stopAt: 3, label: c("track-env-state"), tone: "attention", ariaLabel: c("track-env-aria"), title: c("track-env-title") }),
      check: { checked: true },
      className: "is-issue",
    })
    + renderMaterialIssueRow({
      reason: c("track-env-reason"),
      actions: [
        { label: c("track-env-strip"), variant: "primary" },
        { label: c("track-env-exclude"), variant: "secondary" },
        { label: c("track-env-raw"), variant: "ghost" },
      ],
    })
  }</ul>`;

  const scopeDelta = renderScopeDeltaCard({
    title: c("delta-title"),
    subtitle: c("delta-subtitle"),
    items: [
      { kind: "add", glyph: "plus", title: c("delta-add-title"), detail: c("delta-add-detail") },
      { kind: "rem", glyph: "x", title: c("delta-rem-title"), detail: c("delta-rem-detail") },
      { kind: "keep", glyph: "check", title: c("delta-keep-title"), detail: c("delta-keep-detail") },
      { kind: "redo", glyph: "refresh", title: c("delta-redo-title"), detail: c("delta-redo-detail") },
    ],
  });

  const roundMaterials = renderCodingRoundMaterials({
    title: c("materials-title"),
    summaryLabel: c("materials-summary"),
    summaryTone: "done",
    items: [
      { state: "done", name: c("materials-item-1-name"), how: c("materials-item-1-how"), statusLabel: c("materials-item-1-status"), statusTone: "done" },
      { state: "done", name: c("materials-item-2-name"), how: c("materials-item-2-how"), statusLabel: c("materials-item-2-status"), statusTone: "progress" },
      { state: "waiting", name: c("materials-item-3-name"), how: c("materials-item-3-how"), statusLabel: c("materials-item-3-status"), statusTone: "attention" },
    ],
    footer: { title: c("materials-footer-title"), detail: c("materials-footer-detail") },
  });

  return section("recovery-closures", c("section-title"), `<div class="mw-catalog__specimens">
    ${mark("env-checklist", specimen(c("specimen-env"), envChecklist))}
    ${mark("task-attempt-budget", specimen(c("specimen-attempt"), attemptBudget))}
    ${mark("round-report-card", specimen(c("specimen-report"), reportCard))}
    ${mark("materials-funnel-track", specimen(c("specimen-funnel"), `<div style="display:grid;gap:10px">${funnel}${trackRows}</div>`))}
    ${mark("scope-delta-card", specimen(c("specimen-delta"), scopeDelta))}
    ${mark("round-materials", specimen(c("specimen-materials"), roundMaterials))}
  </div>`);
}
