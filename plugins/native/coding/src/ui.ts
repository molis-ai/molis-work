import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingUsageSummary } from "./usage.js";
import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentRunUsage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodingIdentityView } from "./identity.js";
import type { CodingUiPrimitives } from "./session-rows.js";

export const CODING_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.ui.v1";
export const CODING_SETTINGS_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.settings.v1";

export const codingUiDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Coding",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [],
};

export const codingUiContribution: UiPageContribution = { descriptor: codingUiDescriptor };

export const codingSettingsDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_SETTINGS_UI_CONTRIBUTION_ID,
  kind: "settings-page",
  label: "Coding",
  surfaces: [
    { surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" },
  ],
  slots: [],
};

export const codingSettingsContribution: UiPageContribution = { descriptor: codingSettingsDescriptor };

export interface CodingPendingReview {
  review_id: string;
  /** What kind of effect is waiting. Shown as-is, never softened. */
  kind: "text-edit" | "command" | "tool-operation" | "mcp" | "rewind";
  /** One safe line describing the effect, prepared by the Host. */
  summary: string;
}

export interface CodingReviewCardModel {
  readonly pending: readonly CodingPendingReview[];
  /** Where the Host's review surface lives. Coding links there; it never decides. */
  readonly review_href: string;
  readonly primitives: CodingUiPrimitives;
}

const REVIEW_KIND_LABEL: Record<CodingPendingReview["kind"], string> = {
  "text-edit": "coding.review.text-edit",
  command: "coding.review.command",
  "tool-operation": "coding.review.tool-operation",
  mcp: "coding.review.mcp",
  rewind: "coding.review.rewind",
};

/**
 * The card that appears in a session when the Run is waiting on approval.
 *
 * It is a summary and a way out, and deliberately nothing else: no approve
 * button, no "allow all", no remembered decision. Approving is the user's
 * action in the Host's own surface, and putting a shortcut here would let
 * Coding release its own side effects — which is the one thing the design says
 * it must not do. An empty list renders nothing rather than a reassuring
 * "no pending approvals", which would be noise in the middle of a conversation.
 */
export function renderPendingReviewCard(model: CodingReviewCardModel): string {
  const { primitives: p } = model;
  if (model.pending.length === 0) return "";
  const items = model.pending.slice(0, 3).map((review) => `<li>
    <span class="coding-review-kind">${p.escape(uiText.text(REVIEW_KIND_LABEL[review.kind]))}</span>
    <span class="coding-review-summary">${p.escape(review.summary)}</span>
  </li>`).join("");
  const more = model.pending.length > 3
    ? `<li class="coding-review-more">${p.escape(uiText.text("coding.review.more", { count: model.pending.length - 3 }))}</li>`
    : "";
  return `<aside class="coding-review-card" data-coding-review-card>
    <div class="mw-status" data-tone="attention" data-mw-state="approval">${p.escape(uiText.text("coding.review.waiting", { count: model.pending.length }))}</div>
    <ul class="coding-review-list">${items}${more}</ul>
    <a class="mw-button mw-button--primary" href="${p.escape(model.review_href)}" data-coding-review-open>${p.escape(uiText.text("coding.review.open"))}</a>
    <p class="coding-review-note">${p.escape(uiText.text("coding.review.note"))}</p>
  </aside>`;
}

export interface CodingReportModel {
  readonly title: string;
  /** Already-rendered Markdown. Coding does not parse it itself. */
  readonly body_html: string;
  readonly run_id: string;
  readonly primitives: CodingUiPrimitives;
}

/**
 * A report produced by one run.
 *
 * The body arrives already rendered by the shared Markdown path, so this only
 * frames it and says where it came from. A report with no provenance is just
 * text someone has to take on faith.
 */
export function renderCodingReport(model: CodingReportModel): string {
  const { primitives: p } = model;
  return `<article class="coding-report" data-coding-report="${p.escape(model.run_id)}">
    <header class="coding-report-head">
      <h1>${p.escape(model.title)}</h1>
      <p class="coding-report-source">${p.escape(uiText.text("coding.report.source", { run: model.run_id }))}</p>
    </header>
    <div class="coding-report-body mw-prose">${model.body_html}</div>
  </article>`;
}

export interface CodingIdentityModel {
  readonly identity: CodingIdentityView;
  readonly primitives: CodingUiPrimitives;
}

/**
 * What this run was frozen with.
 *
 * Every layer is rendered, empty ones included, with the reason they are empty
 * — "this project has stated no conventions" is something the user can act on,
 * while a missing section reads as nothing to see.
 *
 * There is no control here. Editing a frozen run's instructions would edit the
 * thing the Host froze in order to decide what the run may do; changing them is
 * changing the role, for the next run.
 */
export function renderCodingIdentity(model: CodingIdentityModel): string {
  const { primitives: p, identity } = model;
  const layers = identity.layers.map((layer) => {
    const body = layer.absent_reason !== undefined
      ? `<p class="coding-identity-absent">${p.escape(layer.absent_reason)}</p>`
      : `<ul class="coding-identity-entries">${layer.entries.map((entry) =>
        `<li data-prompt="${p.escape(entry.prompt_id)}">`
        + `<span class="coding-identity-id">${p.escape(entry.prompt_id)}</span>`
        + (entry.body === undefined ? "" : `<pre class="coding-identity-body">${p.escape(entry.body)}</pre>`)
        + `</li>`).join("")}</ul>`;
    return `<section class="coding-identity-layer" data-layer="${p.escape(layer.layer)}">`
      + `<h3>${p.escape(layer.title)}<span class="coding-identity-owner">${p.escape(layer.owner)}</span></h3>`
      + `${body}</section>`;
  }).join("");
  const tools = identity.host_tools.length === 0
    ? `<span class="coding-identity-tools" data-empty="true">${p.escape(uiText.text("coding.identity.no-tools"))}</span>`
    : `<span class="coding-identity-tools">${identity.host_tools.map((tool) => p.escape(tool)).join(" · ")}</span>`;
  return `<article class="coding-identity" data-role="${p.escape(identity.role_id)}" data-editable="false">
    <header class="coding-identity-head">
      <h2>${p.escape(identity.role_name)}</h2>
      <span class="coding-identity-execution">${p.escape(identity.execution)}</span>
      ${tools}
    </header>
    ${layers}
  </article>`;
}

export interface CodingUsageModel {
  readonly usage: AgentRunUsage;
  readonly primitives: CodingUiPrimitives;
}

/**
 * What this run cost.
 *
 * When the Runtime did not report usage, this says so. Showing 0 would read as
 * "this run was free", which is a different claim from "we do not know".
 */
export function renderCodingUsage(model: CodingUsageModel): string {
  const { primitives: p, usage } = model;
  const hasKnown = usage.coverage
    ? Object.values(usage.coverage).some(value => value !== "unknown")
    : usage.unavailable_reason === undefined;
  const state = !hasKnown ? "unknown" : usage.unavailable_reason ? "partial" : "known";
  return `<div class="coding-usage" data-coding-usage="${state}">
    ${hasKnown ? "" : `<span class="mw-status" data-tone="idle">${p.icon("help-circle")}${p.escape(uiText.text("coding.usage.unknown"))}</span>`}
    <span class="coding-usage-why">${p.escape(codingUsageSummary(usage, uiText.text))}</span>
  </div>`;
}
