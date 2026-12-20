import { renderFullChange } from "./agent-review-diff.js";
import { ASSISTANT_NEXT_STEP_REVIEW, type AssistantPendingReview } from "@molis-ai/molis-work-contracts/services/assistant";
import type { OwnedTextRef, UiSayTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantReviewDisplay, AssistantReviewField, AssistantReviewWords, FormattedReviewField } from "@molis-ai/molis-work-ui-host";
import { assistantCodeHtml, type AssistantTextPorts } from "./assistant-text-parts.js";

// R8 display catalog keyed by the review owner's document kind.
const REVIEW_KIND = {
  command: ["workbench.assistant-review.run-command", "terminal"],
  "text-edit": ["workbench.assistant-review.edit-file", "code"],
  "file-changes": ["workbench.assistant-review.edit-file", "code"],
  mcp: ["workbench.assistant-review.call-external-tool", "external"],
  operation: ["workbench.assistant-review.change-data", "edit"],
  "tool-operation": ["workbench.assistant-review.change-data", "edit"],
  rewind: ["workbench.assistant-review.change-data", "edit"],
} satisfies Record<Exclude<AssistantPendingReview["kind"], typeof ASSISTANT_NEXT_STEP_REVIEW | "step-continuation">, readonly [string, string]>;

const escaped = (original: string) => escapeHtml(original).replaceAll("\r", "&#13;");
const fixedWord = (ref: OwnedTextRef, words: string) => '<span data-assistant-review-copy="' + escaped(JSON.stringify(ref)) + '" translate="no">' + escaped(words) + '</span>';

/** The review owns the exact source words and the display role of each field. The browser only retitles fixed spans. */
export function renderAssistantReviewHtml(review: AssistantPendingReview, ports: AssistantTextPorts, read: UiSayTool["text"], display?: AssistantReviewDisplay): string {
  const copy = (words: AssistantReviewWords) => words.map(word => typeof word === "string" ? '<span translate="no">' + escaped(word) + '</span>' : fixedWord(word, read(word))).join("");
  const say = (key: string) => fixedWord({ owner: "workbench", key }, ports.say(key));
  // 「接着做下一步？」 (PWA-156): nothing is held but the step itself, so it asks to go on, not to run something. The platform's step
  // continuation (`step-continuation`, any Agent's "ask before each next step") uses the same card with its batch-continuation hint.
  if (review.kind === ASSISTANT_NEXT_STEP_REVIEW || review.kind === "step-continuation") return `<div class="assistant-card-head"><span class="assistant-card-kicker is-attention"><span class="assistant-state-ring" data-mw-state="approval" aria-hidden="true"></span>${say("workbench.assistant-step-gate.kicker")}</span></div><p class="assistant-card-title">${copy([review.summary])}</p>`
    + review.fields.map(field => `<p class="assistant-muted">${copy([field.value])}</p>`).join("")
    + `<div class="assistant-card-actions"><button class="mw-btn mw-btn--primary mw-btn--sm" type="button" data-assistant-decision="approve">${say("workbench.assistant-step-gate.go-on-short")}</button><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-assistant-decision="reject">${say("workbench.assistant-step-gate.not-now-short")}</button></div><p class="assistant-card-hint">${say(review.kind === "step-continuation" ? "workbench.agent-review.step-continue-hint" : "workbench.assistant-step-gate.hint")}</p>`;
  const [kind, kindIcon] = REVIEW_KIND[review.kind];
  const fields: readonly AssistantReviewField[] = display?.fields ?? review.fields.map(field => field.format ? { label: [field.label], value: field.value, format: field.format } : { label: [field.label], value: [field.value] });
  let html = `<div class="assistant-card-head"><span class="assistant-card-kicker is-attention"><span class="assistant-state-ring" data-mw-state="approval" aria-hidden="true"></span>${say("workbench.assistant-review.confirm-before-running")}</span><span class="assistant-card-badge"><span data-assistant-review-glyph="${kindIcon}"></span>${say(kind)}</span></div><p class="assistant-card-title">${copy(display?.summary ?? [review.summary])}</p>`;
  const plain = fields.filter(field => !field.format);
  if (plain.length) html += `<dl class="assistant-fields">${plain.map(field => `<dt>${copy(field.label)}</dt><dd>${copy(field.value)}</dd>`).join("")}</dl>`;
  const pages = review.kind === "text-edit" ? fields.flatMap(field => field.format === "diff" ? [{ label: readReviewWords(field.label, read), value: field.value }] : []) : [];
  if (pages.length) {
    html += assistantCodeHtml(pages[0]!.value, "diff", ports, true);
    if (pages.length > 1) html += renderFullChange(pages, "full-change", escaped);
  }
  for (const field of fields) {
    if (!field.format || field.format === "exact" || (pages.length && field.format === "diff")) continue;
    html += `<div class="assistant-field-code"><p class="assistant-field-label">${copy(field.label)}</p>`;
    if (field.value) html += assistantCodeHtml(field.value, field.format, ports, true);
    html += "</div>";
  }
  const exact = fields.filter((field): field is FormattedReviewField => field.format === "exact");
  if (exact.length) html += `<details class="assistant-exact"><summary>${say("workbench.assistant-review.exact-arguments-capability")}</summary>${exact.map(field => `<p class="assistant-muted">${copy(field.label)}</p><pre><span translate="no">${escaped(field.value)}</span></pre>`).join("")}</details>`;
  const { approve, reject } = review.decisions;
  const choices = (approve.available ? `<button class="mw-btn mw-btn--primary mw-btn--sm" type="button" data-assistant-decision="approve">${say("workbench.assistant-review.allow-run")}</button>` : "")
    + (review.remember_tool && approve.available ? `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-assistant-decision="approve" data-assistant-remember>${say("workbench.assistant-review.allow-remember-tool")}</button>` : "")
    + (reject.available ? `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-assistant-decision="reject">${say("workbench.agent-review.reject")}</button>` : "")
    + (review.permission_available && approve.available ? `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-assistant-permission-open="${escaped(review.review_id)}">${say("workbench.authorization.choose")}</button>` : "");
  const hint = approve.available ? say("workbench.assistant-review.decision-hint") : fixedWord(approve.reason, read(approve.reason));
  return html + `<div class="assistant-card-actions">${choices}</div><p class="assistant-card-hint">${hint}</p>`;
}
