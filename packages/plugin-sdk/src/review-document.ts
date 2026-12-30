import type { AgentReviewDocument, AgentReviewWords, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { AGENT_CHECK_MOMENTS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reviewTextChange, type ReviewTextChange } from "./text-diff.js";

/** A plugin's own words on its card: a key it owns, or its literal text (`OwnedTextRef`). */
export const isOwnedTextRef = (value: unknown): value is OwnedTextRef => typeof value === "object" && value !== null
  && (typeof (value as { literal?: unknown }).literal === "string" || typeof (value as { owner?: unknown }).owner === "string" && typeof (value as { key?: unknown }).key === "string");
const fileMode = (value: unknown) => value === "100644" || value === "100755";
/** The Host's words on its own card: pieces of data shown as they are, or its words read in the viewer's language. */
export const isReviewWords = (value: unknown): value is AgentReviewWords => Array.isArray(value) && value.every(word => typeof word === "string" || isOwnedTextRef(word));
const toolField = (field: unknown): field is AgentToolReviewField => typeof field === "object" && field !== null
  && typeof (field as { key?: unknown }).key === "string" && isReviewWords((field as { label_text?: unknown }).label_text)
  && (typeof (field as { value?: unknown }).value === "string" ? (field as { value_text?: unknown }).value_text === undefined || isReviewWords((field as { value_text?: unknown }).value_text)
    : (field as { value?: unknown }).value === undefined && isReviewWords((field as { value_text?: unknown }).value_text));
/** A card field: the plugin's label with either data shown as it is (`value`) or the plugin's own words for it (`value_text`). */
const reviewField = (field: unknown): field is PluginReviewField => typeof field === "object" && field !== null && isOwnedTextRef((field as { label_text?: unknown }).label_text)
  && (typeof (field as { value?: unknown }).value === "string" ? (field as { value_text?: unknown }).value_text === undefined
    : (field as { value?: unknown }).value === undefined && isOwnedTextRef((field as { value_text?: unknown }).value_text));

/**
 * C-08: whether a review document carries everything its card must show. The card and the approval owner both read this one answer:
 * a document that cannot be read cannot be approved. A stored document of any other shape is unreadable, never an error, so it can still be rejected.
 */
export function isReviewDocumentReadable(document: AgentReviewDocument, change?: ReviewTextChange | null): boolean {
  try { return readable(document, change); } catch { return false; }
}

function readable(document: AgentReviewDocument, change?: ReviewTextChange | null): boolean {
  switch (document.kind) {
    // A plugin's card, in one of the two shapes the platform draws (batch 109-2); its words are the plugin's own.
    case "file-changes": return isOwnedTextRef(document.title_text) && isOwnedTextRef(document.action_text)
      && [document.boundary_text, document.before_label_text, document.after_label_text].every(text => text === undefined || isOwnedTextRef(text))
      && (document.fields === undefined || Array.isArray(document.fields) && document.fields.every(reviewField))
      && Array.isArray(document.files) && document.files.length > 0 && document.files.every(file => typeof file.path === "string"
        && (file.before_text === null ? file.before_mode === null : typeof file.before_text === "string" && fileMode(file.before_mode))
        && (file.after_text === null ? file.after_mode === null : typeof file.after_text === "string" && fileMode(file.after_mode)));
    case "operation": return isOwnedTextRef(document.title_text) && isOwnedTextRef(document.action_text) && (document.boundary_text === undefined || isOwnedTextRef(document.boundary_text))
      && Array.isArray(document.fields) && document.fields.every(reviewField);
    case "text-edit": return (change === undefined ? reviewTextChange(document) : change) !== null
      && (document.concurrent_text === undefined || Array.isArray(document.concurrent_text) && document.concurrent_text.every(isReviewWords));
    case "command": return typeof document.command === "string" && Array.isArray(document.args)
      && (document.workspace_path === undefined || typeof document.workspace_path === "string")
      && document.args.every(arg => typeof arg === "string") && typeof document.cwd === "string" && Number.isFinite(document.timeout_ms)
      && (document.env_allowlist === undefined || Array.isArray(document.env_allowlist) && document.env_allowlist.every(name => typeof name === "string"))
      && (document.escalate === undefined || typeof document.escalate === "boolean")
      && (document.same_files === undefined || Number.isSafeInteger(document.same_files?.argument) && typeof document.same_files.directory === "string" && typeof document.same_files.suffix === "string")
      && (document.check === undefined || typeof document.check?.display_name === "string" && typeof document.check.command === "string" && AGENT_CHECK_MOMENTS.includes(document.check.when))
      && (document.grants === undefined || typeof document.grants.network === "boolean" && Array.isArray(document.grants.paths)
        && document.grants.paths.every(grant => typeof grant.path === "string" && (grant.access === "read" || grant.access === "write")));
    case "tool-operation": return isReviewWords(document.summary_text) && Array.isArray(document.fields) && document.fields.every(toolField)
      && (document.folders === undefined || Array.isArray(document.folders?.items) && document.folders.items.every(item => item && typeof item.workspace_id === "string" && typeof item.name === "string")
        && document.folders.items.some(item => item.workspace_id === document.folders!.chosen))
      && (document.plugin_review === undefined || Boolean(document.plugin_review && typeof document.plugin_review.kind === "string"
        && isReviewWords(document.plugin_review.title_text) && document.plugin_review.title_text.length > 0 && Array.isArray(document.plugin_review.fields)
        && document.plugin_review.fields.every(field => field && isReviewWords(field.label_text) && field.label_text.length > 0 && typeof field.value === "string")));
    case "mcp": return typeof document.server === "string" && typeof document.tool === "string" && typeof document.arguments_json === "string";
    case "step-continuation": return typeof document.next?.title === "string" && typeof document.next.cell_id === "string"
      && (document.finished === undefined || typeof document.finished.title === "string");
    case "rewind": return typeof document.checkpoint_id === "string" && Array.isArray(document.files) && document.files.length > 0
      && document.files.every(file => typeof file.path === "string" && (file.before_text === null || typeof file.before_text === "string")
        && (file.after_text === null || typeof file.after_text === "string")
        && (file.change === "create" ? file.before_text === null && typeof file.after_text === "string"
          : file.change === "delete" ? typeof file.before_text === "string" && file.after_text === null
          : file.change === "restore" && typeof file.before_text === "string" && typeof file.after_text === "string"));
    default: return false;
  }
}
