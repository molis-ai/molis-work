import type { EffectClass, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  HomePageDiffResult,
  HomePageOverview,
  HomePageRef,
  HomePageVersionSummary,
} from "@molis-ai/molis-work-contracts/services/home";
import {
  renderCheckSummary,
  renderCompareAdoptBar,
  renderEditConflict,
} from "./mainline-ui.js";
import type { CheckSummaryItem } from "@molis-ai/molis-work-design-system/home-page-adoption";
import {
  escapeHtml,
  icon,
  renderAlert,
  renderBadge,
  renderButton,
  renderPopover,
  renderStatusMark,
  t as uiText,
} from "./mainline-ui.js";

/** What each effect class tells the person approving a page (113 W1-d: all five). */
const EFFECT_TEXT: Readonly<Record<EffectClass, string>> = {
  read: "workbench.home-pages.effect-read",
  local_write: "workbench.home-pages.effect-write",
  exec: "workbench.home-pages.effect-exec",
  external_send: "workbench.home-pages.effect-external-send",
  destructive: "workbench.home-pages.effect-irreversible",
};

export interface InspectedAction extends ExactActionReference {
  readonly title: string;
  readonly description: string;
  readonly provider_title: string;
  readonly operation: string;
  /** Absent when the action is not in the directory any more (`unavailable_code: "missing"`): nothing is guessed. */
  readonly effect?: EffectClass;
  readonly external: boolean;
  readonly metered: boolean;
  readonly available: boolean;
  readonly unavailable_code?: "missing" | "audience_denied" | "disabled" | null;
  readonly unavailable_reason: string | null;
}

export interface InspectReportItem {
  readonly id: "public_actions" | "sandbox_isolation" | "project_scope" | "design_tokens";
  readonly ok: boolean;
  readonly severity: "ok" | "error" | "warning";
  readonly issues: ReadonlyArray<{ readonly code?: string; readonly path: string; readonly reason: string }>;
}

const DESIGN_ISSUE_KEYS: Readonly<Record<string, string>> = {
  inline_style_attr: "workbench.home-pages.issue-inline-style",
  inline_event_handler: "workbench.home-pages.issue-inline-handler",
  external_asset: "workbench.home-pages.issue-external-asset",
  cross_project_path: "workbench.home-pages.issue-cross-project",
  action_not_public: "workbench.home-pages.issue-action-not-public",
  dynamic_eval: "workbench.home-pages.issue-dynamic-eval",
  nested_embed: "workbench.home-pages.issue-nested-embed",
  low_contrast: "workbench.home-pages.issue-low-contrast",
  amber_usage: "workbench.home-pages.issue-amber",
  literal_color: "workbench.home-pages.issue-literal-color",
  pill_radius: "workbench.home-pages.issue-pill-radius",
};

export function localizeDesignIssueReason(issue: { readonly code?: string; readonly reason: string }): string {
  const key = issue.code ? DESIGN_ISSUE_KEYS[issue.code] : undefined;
  return key ? uiText.text(key) : issue.reason;
}

export function localizeUnavailableReason(action: Pick<InspectedAction, "unavailable_code" | "unavailable_reason">): string | null {
  if (action.unavailable_code === "missing") return uiText.text("workbench.home-pages.unavailable-missing");
  if (action.unavailable_code === "audience_denied") return uiText.text("workbench.home-pages.unavailable-audience-denied");
  if (action.unavailable_code === "disabled") return uiText.text("workbench.home-pages.unavailable-disabled");
  return action.unavailable_reason;
}

export interface InspectResponse {
  readonly version: HomePageVersionSummary;
  readonly actions: readonly InspectedAction[];
  readonly report: { readonly ok: boolean; readonly checks: readonly InspectReportItem[] };
  readonly pruned: ReadonlyArray<{ readonly page_id: string; readonly version: number }>;
}

export const homePageRefKey = (ref: HomePageRef): string => `${ref.page_id}@${ref.version}`;
export const homeActionIdKey = (ref: ExactActionReference): string => `${ref.provider_id}|${ref.capability_id}|${ref.version}`;

export function latestUnadoptedDraft(overview: HomePageOverview): HomePageVersionSummary | null {
  const active = overview.selection.kind === "page" ? overview.selection : null;
  const candidates = overview.versions.filter(v => !v.approval);
  if (!candidates.length) return null;
  if (!active) return candidates[0] ?? null;
  const newerOnActive = candidates.find(v => v.page_id === active.page_id && v.version > active.version);
  return newerOnActive ?? candidates[0] ?? null;
}

export function previousApprovedVersion(overview: HomePageOverview): HomePageVersionSummary | null {
  const activeKey = overview.selection.kind === "page" ? homePageRefKey(overview.selection) : null;
  return overview.versions.find(v => v.approval && homePageRefKey(v) !== activeKey) ?? null;
}

export function renderVersionSlotHtml(overview: HomePageOverview, versionMenuOpen: boolean): string {
  if (!overview.versions.length) return "";
  const sel = overview.selection;
  const active = sel.kind === "page" ? overview.versions.find(v => v.page_id === sel.page_id && v.version === sel.version) : null;
  const label = active
    ? uiText.text("workbench.home-pages.version-label", { v: active.version })
    : uiText.text("workbench.home-pages.default-first-page");
  const prev = previousApprovedVersion(overview);
  const rows = overview.versions
    .slice(0, 12)
    .map(v => {
      const isCurrent = Boolean(active && homePageRefKey(v) === homePageRefKey(active));
      const badge = isCurrent
        ? renderBadge({ label: uiText.text("workbench.home-pages.in-use"), tone: "success" })
        : !v.approval
          ? renderBadge({ label: uiText.text("workbench.home-pages.draft"), tone: "info" })
          : renderBadge({ label: uiText.text("workbench.home-pages.approved"), tone: "neutral" });
      const manual = v.author === "person" ? renderBadge({ label: uiText.text("workbench.home-pages.manual-edit"), tone: "neutral" }) : "";
      const actionBtn = isCurrent
        ? ""
        : !v.approval
          ? renderButton({
              label: uiText.text("workbench.home-pages.view-draft"),
              variant: "link",
              size: "sm",
              attrs: { "data-hp-act": "compare", "data-hp-page": v.page_id, "data-hp-ver": String(v.version) },
            })
          : renderButton({
              label: uiText.text("workbench.home-pages.restore-version"),
              variant: "link",
              size: "sm",
              attrs: { "data-hp-act": "open-restore", "data-hp-page": v.page_id, "data-hp-ver": String(v.version) },
            });
      return `<li class="hp-ver-row${isCurrent ? " is-current" : ""}"><div class="hp-ver-row__main"><strong>${escapeHtml(v.title)} · v${v.version}</strong><span class="hp-ver-row__tags">${badge}${manual}</span></div>${actionBtn}</li>`;
    })
    .join("");
  const quickActions = [
    prev
      ? renderButton({
          label: uiText.text("workbench.home-pages.restore-previous"),
          variant: "secondary",
          size: "sm",
          attrs: { "data-hp-act": "open-restore", "data-hp-page": prev.page_id, "data-hp-ver": String(prev.version) },
        })
      : "",
    sel.kind === "page"
      ? renderButton({
          label: uiText.text("workbench.home-pages.back-to-default"),
          variant: "ghost",
          size: "sm",
          attrs: { "data-hp-act": "select-basic" },
        })
      : "",
  ]
    .filter(Boolean)
    .join("");

  const pop = versionMenuOpen
    ? renderPopover({
        preview: true,
        className: "hp-ver-popover",
        attrs: { "data-hp-ver-popover": true },
        body: `<ul class="hp-ver-list">${rows}</ul>${quickActions ? `<div class="hp-ver-foot-actions">${quickActions}</div>` : ""}<p class="hp-ver-note">${escapeHtml(uiText.text("workbench.home-pages.switch-keeps-work"))}</p>`,
      })
    : "";
  return `<span class="hp-ver-wrap"><button type="button" class="mw-btn mw-btn--ghost mw-btn--sm hp-ver-trigger" data-hp-act="toggle-versions" aria-expanded="${versionMenuOpen}">${icon("history")}<span>${escapeHtml(label)}</span>${icon("chevron-down")}</button>${pop}</span>`;
}

export function renderHomeNoticeHtml(options: {
  readonly overview: HomePageOverview;
  readonly comparing: boolean;
  readonly dismissedDraftKey: string | null;
  readonly fallbackAlert: { title: string; body: string; retryRef?: HomePageRef } | null;
  readonly restoreNotice: { page: HomePageRef; title: string } | null;
  readonly yieldPrimary?: boolean;
}): string {
  const parts: string[] = [];
  if (options.fallbackAlert) {
    parts.push(
      renderAlert({
        tone: "warning",
        title: options.fallbackAlert.title,
        body: options.fallbackAlert.body,
        actions: [
          ...(options.fallbackAlert.retryRef
            ? [
                {
                  label: uiText.text("workbench.home-pages.retry-load"),
                  variant: "secondary" as const,
                  size: "sm" as const,
                  attrs: {
                    "data-hp-act": "retry-load",
                    "data-hp-page": options.fallbackAlert.retryRef.page_id,
                    "data-hp-ver": String(options.fallbackAlert.retryRef.version),
                  },
                },
              ]
            : []),
          { label: uiText.text("workbench.home-pages.back-to-default"), variant: "ghost", size: "sm", attrs: { "data-hp-act": "select-basic" } },
        ],
      }),
    );
  }
  if (options.overview.selection.kind === "basic" && options.restoreNotice) {
    parts.push(
      `<p class="hp-quiet-note">${icon("info")}<span>${escapeHtml(uiText.text("workbench.home-pages.saved-can-switch-back", { title: options.restoreNotice.title }))}</span>${renderButton({
        label: uiText.text("workbench.home-pages.switch-back"),
        variant: "link",
        size: "sm",
        attrs: { "data-hp-act": "open-restore", "data-hp-page": options.restoreNotice.page.page_id, "data-hp-ver": String(options.restoreNotice.page.version) },
      })}</p>`,
    );
  }
  const draft = !options.comparing ? latestUnadoptedDraft(options.overview) : null;
  if (draft && homePageRefKey(draft) !== options.dismissedDraftKey) {
    parts.push(
      `<div class="hp-draft-banner" data-home-draft-banner><div class="hp-draft-banner__copy">${renderStatusMark({
        label: uiText.text("workbench.home-pages.draft-ready-title", { v: draft.version }),
        tone: "progress",
        icon: "sparkles",
      })}<span>${escapeHtml(uiText.text("workbench.home-pages.draft-ready-caption"))}</span></div><div class="hp-draft-banner__actions">${renderButton({
        label: uiText.text("workbench.home-pages.dismiss-banner"),
        variant: "ghost",
        size: "sm",
        attrs: { "data-hp-act": "dismiss-draft", "data-hp-key": homePageRefKey(draft) },
      })}${renderButton({
        label: uiText.text("workbench.home-pages.view-draft"),
        variant: options.yieldPrimary ? "secondary" : "primary",
        size: "sm",
        attrs: { "data-hp-act": "compare", "data-hp-page": draft.page_id, "data-hp-ver": String(draft.version) },
      })}</div></div>`,
    );
  }
  return parts.join("");
}

function buildCheckItems(inspect: InspectResponse): CheckSummaryItem[] {
  const labels: Record<InspectReportItem["id"], string> = {
    public_actions: uiText.text("workbench.home-pages.check-public"),
    sandbox_isolation: uiText.text("workbench.home-pages.check-sandbox"),
    project_scope: uiText.text("workbench.home-pages.check-scope"),
    design_tokens: uiText.text("workbench.home-pages.check-design"),
  };
  const items: CheckSummaryItem[] = inspect.report.checks.map(check => ({
    state: check.severity === "error" ? "failed" : check.severity === "warning" ? "waiting" : "done",
    text: check.issues.length
      ? uiText.text("workbench.home-pages.check-item-issue", { label: labels[check.id], reason: localizeDesignIssueReason(check.issues[0]!) })
      : labels[check.id],
  }));
  const missingDep = inspect.actions.filter(action => !action.available);
  if (missingDep.length) {
    items.push({
      state: "waiting",
      text: uiText.text("workbench.home-pages.check-dep-missing", { n: missingDep.length }),
    });
  }
  return items;
}

export function renderCompareShellHtml(activeLabel: string, draft: HomePageVersionSummary): string {
  return `
    <div class="hp-compare-switch">
      <div class="mw-toggle-group" role="group" data-hp-compare-group aria-label="${escapeHtml(uiText.text("workbench.home-pages.compare-which"))}">
        <button type="button" class="mw-toggle" data-hp-view="now" aria-pressed="false">${escapeHtml(uiText.text("workbench.home-pages.side-now"))}</button>
        <button type="button" class="mw-toggle is-current" data-hp-view="draft" aria-pressed="true">${escapeHtml(uiText.text("workbench.home-pages.side-draft"))}</button>
      </div>
    </div>
    <div class="hp-compare-issues" data-hp-compare-issues></div>
    <div class="hp-compare-grid" data-hp-compare-grid data-view="draft">
      <section class="hp-compare-col" data-col="now" aria-label="${escapeHtml(uiText.text("workbench.home-pages.side-now"))}">
        <header class="hp-compare-col__head"><span data-hp-now-badge>${renderBadge({ label: uiText.text("workbench.home-pages.in-use"), tone: "success" })}</span><strong data-hp-now-title>${escapeHtml(activeLabel)}</strong></header>
        <div class="hp-compare-col__body" data-hp-now-stage></div>
      </section>
      <section class="hp-compare-col hp-compare-col--draft" data-col="draft" aria-label="${escapeHtml(uiText.text("workbench.home-pages.side-draft"))}">
        <header class="hp-compare-col__head"><span data-hp-draft-badge>${renderBadge({ label: uiText.text("workbench.home-pages.draft"), tone: "info" })}</span><strong>${escapeHtml(draft.title)} · v${draft.version}</strong><span class="hp-preview-note">${escapeHtml(uiText.text("workbench.home-pages.preview-readonly-note"))}</span></header>
        <div class="hp-compare-col__body" data-hp-draft-stage></div>
      </section>
    </div>
    <div data-hp-compare-bar></div>
  `;
}

export function renderCompareChromeParts(options: {
  readonly draft: HomePageVersionSummary;
  readonly inspect: InspectResponse;
  readonly diff: HomePageDiffResult | null;
  readonly conflictBase: HomePageVersionSummary | null;
  readonly conflictChoice: "mine" | "new" | "merge" | null;
  readonly blocker: "check" | "conflict" | null;
  readonly checksOpen: boolean;
}): { issuesHtml: string; barHtml: string } {
  const { draft, inspect, diff, conflictBase, conflictChoice, blocker, checksOpen } = options;
  const hasManualConflict = conflictBase !== null;
  const checks = buildCheckItems(inspect);
  const hasMissingDep = inspect.actions.some(a => !a.available);
  const summaryLabel =
    blocker === "check"
      ? uiText.text("workbench.home-pages.summary-failed")
      : blocker === "conflict"
        ? uiText.text("workbench.home-pages.summary-conflict")
        : hasMissingDep
          ? uiText.text("workbench.home-pages.summary-dep-off")
          : uiText.text("workbench.home-pages.summary-passed");
  const summaryTone = blocker === "check" ? "blocked" : blocker === "conflict" ? "attention" : hasMissingDep ? "hold" : "done";
  const summaryState = blocker === "check" ? "failed" : blocker === "conflict" ? "conflict" : hasMissingDep ? "waiting" : "done";

  const listSep = uiText.text("common.list.separator");
  const diffMatchesBase = Boolean(diff && conflictBase && diff.page_id === conflictBase.page_id && diff.from_version === conflictBase.version);
  const mineFiles = diffMatchesBase && diff!.files.length > 0
    ? diff!.files.map(f => f.path).join(listSep)
    : conflictBase
      ? conflictBase.files.map(f => f.path).join(listSep) || conflictBase.title
      : "";
  const nextChangedCount = diffMatchesBase ? diff!.files.length : draft.files.length;

  const conflictHtml =
    conflictBase
      ? renderEditConflict({
          title: uiText.text("workbench.home-pages.conflict-title", { v: draft.version }),
          body: uiText.text("workbench.home-pages.conflict-body", { base: conflictBase.version }),
          mineLabel: uiText.text("workbench.home-pages.conflict-mine", { base: conflictBase.version }),
          mineValue: mineFiles,
          nextLabel: uiText.text("workbench.home-pages.conflict-next", { v: draft.version }),
          nextValue: uiText.text("workbench.home-pages.conflict-next-summary", { title: draft.title, n: nextChangedCount }),
          choices: [
            { label: uiText.text("workbench.home-pages.conflict-keep"), variant: "secondary", attrs: { "data-hp-act": "conflict-pick", "data-hp-pick": "mine" } },
            { label: uiText.text("workbench.home-pages.conflict-use-new"), variant: "secondary", attrs: { "data-hp-act": "conflict-pick", "data-hp-pick": "new" } },
            { label: uiText.text("workbench.home-pages.conflict-merge"), variant: "ghost", attrs: { "data-hp-act": "conflict-pick", "data-hp-pick": "merge" } },
          ],
          ...(conflictChoice
            ? {
                resolved: {
                  text:
                    conflictChoice === "mine"
                      ? uiText.text("workbench.home-pages.conflict-picked-mine")
                      : conflictChoice === "new"
                        ? uiText.text("workbench.home-pages.conflict-picked-new")
                        : uiText.text("workbench.home-pages.conflict-picked-merge"),
                  changeLabel: uiText.text("workbench.home-pages.conflict-change"),
                  changeAttrs: { "data-hp-act": "conflict-pick", "data-hp-pick": "" },
                },
              }
            : {}),
        })
      : "";

  const failedIssue = inspect.report.checks.find(c => c.severity === "error")?.issues[0];
  const failedCheckAlert =
    blocker === "check"
      ? renderAlert({
          tone: "danger",
          title: uiText.text("workbench.home-pages.check-failed-title"),
          body: failedIssue ? localizeDesignIssueReason(failedIssue) : uiText.text("workbench.home-pages.check-failed-body"),
        })
      : "";

  const barHtml = renderCompareAdoptBar({
    summary: renderCheckSummary({
      id: "home-compare-checks",
      label: summaryLabel,
      tone: summaryTone,
      state: summaryState,
      items: checks,
      open: checksOpen,
      placement: "up",
      triggerAttrs: { "data-hp-act": "toggle-checks" },
    }),
    actions: renderButton({
      label: uiText.text("workbench.home-pages.close-compare"),
      variant: "ghost",
      size: "sm",
      attrs: { "data-hp-act": "exit-compare" },
    }),
    primary: renderButton({
      label: hasManualConflict && conflictChoice === "mine"
        ? uiText.text("workbench.home-pages.conflict-confirm-mine", { base: conflictBase.version })
        : uiText.text("workbench.home-pages.adopt-ellipsis"),
      variant: "primary",
      size: "sm",
      key: "↵",
      disabled: Boolean(blocker),
      attrs: {
        "data-hp-act": "open-adopt",
        ...(blocker ? { title: uiText.text(blocker === "check" ? "workbench.home-pages.adopt-blocked-check" : "workbench.home-pages.adopt-blocked-conflict") } : {}),
      },
    }),
  });

  return { issuesHtml: `${failedCheckAlert}${conflictHtml}`, barHtml };
}

export function renderApprovalDialogHtml(options: {
  readonly operation: "adopt" | "restore";
  readonly target: HomePageVersionSummary;
  readonly inspect: InspectResponse;
  readonly overview: HomePageOverview;
}): string {
  const { operation, target, inspect, overview } = options;
  const priorApprovedKeys = new Set<string>();
  if (operation === "restore" && target.approval) {
    for (const a of target.approval.approved_actions) priorApprovedKeys.add(homeActionIdKey(a));
  } else if (overview.selection.kind === "page") {
    const sel = overview.selection;
    const current = overview.versions.find(v => v.page_id === sel.page_id && v.version === sel.version);
    for (const a of current?.approval?.approved_actions ?? []) priorApprovedKeys.add(homeActionIdKey(a));
  }

  const noNewPerms =
    operation === "restore" &&
    inspect.actions.every(action => priorApprovedKeys.has(homeActionIdKey(action)));

  const actionRows = inspect.actions.length
    ? inspect.actions
        .map((action, index) => {
          const carried = priorApprovedKeys.has(homeActionIdKey(action));
          const consequence = action.effect ? uiText.text(EFFECT_TEXT[action.effect]) : "";
          const extra = [
            consequence,
            action.external ? uiText.text("workbench.home-pages.effect-external") : "",
            action.metered ? uiText.text("workbench.home-pages.effect-metered") : "",
            action.provider_title,
          ]
            .filter(Boolean)
            .join(" · ");
          const badge = !action.available
            ? renderBadge({ label: uiText.text("workbench.home-pages.action-unavailable"), tone: "warning" })
            : carried
              ? renderBadge({ label: uiText.text("workbench.home-pages.carried-permission"), tone: "neutral" })
              : renderBadge({ label: uiText.text("workbench.home-pages.new-permission"), tone: "warning" });
          const unavailableReason = localizeUnavailableReason(action);
          return `<li class="hp-grant-row"><label class="mw-check-row"><input type="checkbox" class="mw-check" data-hp-grant="${index}"${action.available ? " checked" : " disabled"}><span><strong>${escapeHtml(action.title)}</strong><small>${escapeHtml(extra)}${unavailableReason ? ` · ${escapeHtml(unavailableReason)}` : ""}</small></span></label>${badge}</li>`;
        })
        .join("")
    : `<li class="hp-grant-empty">${escapeHtml(uiText.text("workbench.home-pages.no-actions-needed"))}</li>`;

  const title =
    operation === "restore"
      ? uiText.text("workbench.home-pages.restore-dialog-title", { v: target.version })
      : uiText.text("workbench.home-pages.adopt-dialog-title", { v: target.version });
  const subtitle = noNewPerms
    ? uiText.text("workbench.home-pages.restore-no-new-perms")
    : uiText.text("workbench.home-pages.adopt-dialog-subtitle");

  return `<form method="dialog" class="mw-form" data-hp-adopt-form>
    <header class="mw-form__header"><div><h2 id="hp-adopt-title">${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div></header>
    <div class="mw-form__body">
      <ul class="hp-grant-list">${actionRows}</ul>
      <p class="hp-quiet-note">${icon("shield")}<span>${escapeHtml(uiText.text("workbench.home-pages.scope-promise"))}</span></p>
    </div>
    <footer class="mw-form__footer">
      ${renderButton({ label: uiText.text("common.control.cancel"), variant: "ghost", attrs: { "data-hp-act": "dialog-cancel" } })}
      ${renderButton({ label: uiText.text(operation === "restore" ? "workbench.home-pages.confirm-restore" : "workbench.home-pages.confirm-adopt"), variant: "primary", key: "↵", attrs: { "data-hp-act": "dialog-confirm" } })}
    </footer>
  </form>`;
}

export function relabelComparison(compareHost: HTMLElement, overview: HomePageOverview): void {
  // Re-label compare column headers, badges, ARIA labels, quiet notes & view toggle in place without tearing down live preview iframes.
  const sideNow = uiText.text("workbench.home-pages.side-now");
  const sideDraft = uiText.text("workbench.home-pages.side-draft");
  const group = compareHost.querySelector<HTMLElement>("[data-hp-compare-group]");
  if (group) group.setAttribute("aria-label", uiText.text("workbench.home-pages.compare-which"));
  const nowBtn = compareHost.querySelector<HTMLElement>('[data-hp-view="now"]');
  const draftBtn = compareHost.querySelector<HTMLElement>('[data-hp-view="draft"]');
  if (nowBtn) nowBtn.textContent = sideNow;
  if (draftBtn) draftBtn.textContent = sideDraft;
  const nowCol = compareHost.querySelector<HTMLElement>('[data-col="now"]');
  const draftCol = compareHost.querySelector<HTMLElement>('[data-col="draft"]');
  if (nowCol) nowCol.setAttribute("aria-label", sideNow);
  if (draftCol) draftCol.setAttribute("aria-label", sideDraft);
  const nowBadge = compareHost.querySelector<HTMLElement>("[data-hp-now-badge]");
  if (nowBadge) nowBadge.innerHTML = renderBadge({ label: uiText.text("workbench.home-pages.in-use"), tone: "success" });
  const draftBadge = compareHost.querySelector<HTMLElement>("[data-hp-draft-badge]");
  if (draftBadge) draftBadge.innerHTML = renderBadge({ label: uiText.text("workbench.home-pages.draft"), tone: "info" });
  const nowTitle = compareHost.querySelector<HTMLElement>("[data-hp-now-title]");
  if (nowTitle) {
    nowTitle.textContent = overview.selection.kind === "page"
      ? uiText.text("workbench.home-pages.now-version", { v: overview.selection.version })
      : uiText.text("workbench.home-pages.default-first-page");
  }
  const nowNote = compareHost.querySelector<HTMLElement>("[data-hp-now-note]");
  if (nowNote) {
    nowNote.textContent = nowNote.dataset.hpNowNote === "unavailable"
      ? uiText.text("workbench.home-pages.now-unavailable-in-compare")
      : uiText.text("workbench.home-pages.now-is-default");
  }
  const previewNote = compareHost.querySelector<HTMLElement>(".hp-preview-note");
  if (previewNote) previewNote.textContent = uiText.text("workbench.home-pages.preview-readonly-note");
}

/** Relabel an open merge editor in place on language switch without disturbing textarea edits, checkboxes, or select choice (IUI-08). */
export function relabelMergeEditor(compareHost: HTMLElement): void {
  const section = compareHost.querySelector<HTMLElement>("[data-hp-merge]");
  if (!section) return;
  const heading = section.querySelector<HTMLElement>(":scope > h3");
  if (heading) heading.textContent = uiText.text("workbench.home-pages.merge-edit");
  section.querySelectorAll<HTMLElement>("details > summary").forEach(summary => {
    summary.textContent = uiText.text("workbench.home-pages.draft");
  });
  section.querySelectorAll<HTMLButtonElement>("details > button").forEach(btn => {
    btn.textContent = uiText.text("workbench.home-pages.conflict-use-new");
  });
  for (const label of section.querySelectorAll<HTMLLabelElement>(":scope > label")) {
    if (label.querySelector(".mw-select") && label.firstChild?.nodeType === Node.TEXT_NODE) {
      label.firstChild.textContent = uiText.text("workbench.home-pages.merge-details");
    }
  }
  const saveBtn = section.querySelector<HTMLButtonElement>("[data-hp-merge-save]");
  if (saveBtn) saveBtn.textContent = uiText.text("workbench.home-pages.merge-save");
}

export function updateComparison(compareHost: HTMLElement, compareView: "now" | "draft", issuesHtml: string, barHtml: string): void {
  const issuesSlot = compareHost.querySelector<HTMLElement>("[data-hp-compare-issues]");
  const barSlot = compareHost.querySelector<HTMLElement>("[data-hp-compare-bar]");
  const grid = compareHost.querySelector<HTMLElement>("[data-hp-compare-grid]");
  if (issuesSlot) issuesSlot.innerHTML = issuesHtml;
  if (barSlot) barSlot.innerHTML = barHtml;
  if (grid) grid.dataset.view = compareView;
  compareHost.querySelectorAll<HTMLButtonElement>("[data-hp-view]").forEach(btn => {
    const on = btn.dataset.hpView === compareView;
    btn.classList.toggle("is-current", on);
    btn.setAttribute("aria-pressed", String(on));
  });
}

export function mirrorBasicPage(root: HTMLElement, nowStage: HTMLElement, signal: AbortSignal): MutationObserver | null {
  const current = root.querySelector("[data-home-groups]");
  nowStage.inert = true;
  if (current) {
    const mirror = () => {
      if (signal.aborted) return;
      nowStage.replaceChildren(...Array.from(current.children, section => section.cloneNode(true)));
      for (const node of nowStage.querySelectorAll("[id]")) node.removeAttribute("id");
    };
    mirror();
    const observer = new MutationObserver(mirror);
    observer.observe(current, { subtree: true, childList: true, characterData: true, attributes: true });
    return observer;
  }
  return null;
}

export function relabelApprovalDialog(dialog: HTMLDialogElement, dialogTarget: { operation: "adopt" | "restore"; version: HomePageVersionSummary; inspect: InspectResponse }, overview: HomePageOverview): void {
  const grants = new Map(Array.from(dialog.querySelectorAll<HTMLInputElement>("input[data-hp-grant]"), box => [box.dataset.hpGrant, box.checked]));
  dialog.innerHTML = renderApprovalDialogHtml({
    operation: dialogTarget.operation,
    target: dialogTarget.version,
    inspect: dialogTarget.inspect,
    overview,
  });
  for (const box of dialog.querySelectorAll<HTMLInputElement>("input[data-hp-grant]")) {
    box.checked = !box.disabled && grants.get(box.dataset.hpGrant) === true;
  }
}

export function checkedGrants(dialog: HTMLDialogElement, inspect: InspectResponse): ExactActionReference[] {
  const approved: ExactActionReference[] = [];
  dialog.querySelectorAll<HTMLInputElement>("input[data-hp-grant]").forEach(box => {
    if (!box.checked || box.disabled) return;
    const item = inspect.actions[Number(box.dataset.hpGrant)];
    if (item) approved.push({ capability_id: item.capability_id, version: item.version, provider_id: item.provider_id });
  });
  return approved;
}
