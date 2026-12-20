import { ActionError, bindActionHandler, defineErrorCodes, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { codingResultDocument, type CodingResultDocument } from "./contract.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CODING_REPORT_TYPE, codingArtifacts, type CodingChangeSet } from "./artifacts.js";
import { codingChangeSetPreview } from "./changeset.js";
import { codingFixedVersions, codingReportPreview } from "./report.js";

/** The refusal of a result that is not a fixed Coding report or change set of this project, or is no longer current. */
const codingResultErrors = defineErrorCodes("coding", { shelf_material_invalid: "invalid" });

/** A Markdown fence long enough that the text inside cannot close it. */
const literal = (value: string) => {
  const fence = "`".repeat(Math.max(3, ...(value.match(/`+/g) ?? []).map(item => item.length + 1)));
  return `${fence}\n${value}\n${fence}`;
};
const DECISION_KEYS = {
  pending: "coding.result.change.decision.pending",
  approved: "coding.result.change.decision.approved",
  rejected: "coding.result.change.decision.rejected",
  cancelled: "coding.result.change.decision.cancelled",
} as const satisfies Record<CodingChangeSet["files"][number]["review"]["decision"], string>;
const DECISION_FALLBACK: Record<keyof typeof DECISION_KEYS, string> = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};
const EXECUTION_KEYS = {
  applied: "coding.result.change.execution.applied",
  failed: "coding.result.change.execution.failed",
  unknown: "coding.result.change.execution.unknown",
  "not-applied": "coding.result.change.execution.not-applied",
} as const satisfies Record<CodingChangeSet["files"][number]["review"]["execution"], string>;
const EXECUTION_FALLBACK: Record<keyof typeof EXECUTION_KEYS, string> = {
  applied: "Applied",
  failed: "Failed",
  unknown: "Outcome unknown",
  "not-applied": "Not applied",
};

/** The change set's files, each with the reviewed text before and after it and what became of the write. */
function codingChangeSetMarkdown(change: CodingChangeSet): string {
  return change.files.map((file, index) => {
    const review = file.review;
    const heading = tryUiText("coding.result.change.heading", { index: index + 1, path: file.path }) ?? `## Change ${index + 1} · ${file.path}`;
    const decision = tryUiText(DECISION_KEYS[review.decision]) ?? DECISION_FALLBACK[review.decision];
    const execution = tryUiText(EXECUTION_KEYS[review.execution]) ?? EXECUTION_FALLBACK[review.execution];
    const meta = tryUiText("coding.result.change.meta", { decision, execution }) ?? `Decision: ${decision}; execution status when saved: ${execution}`;
    const reviewLine = tryUiText("coding.result.change.review-id", { id: review.review_id }) ?? `Original review: ${review.review_id}`;
    const beforeLabel = review.before_text === null
      ? (tryUiText("coding.result.change.before-missing") ?? "Before (file did not exist):")
      : (tryUiText("coding.result.change.before") ?? "Before:");
    const afterSection = file.kind === "deleted"
      ? (tryUiText("coding.result.change.after-deleted") ?? "After: file deleted")
      : `${tryUiText("coding.result.change.after") ?? "After:"}\n${literal(review.after_text)}`;
    return `${heading}\n\n${meta}\n${reviewLine}\n\n${beforeLabel}\n${literal(review.before_text ?? "")}\n\n${afterSection}`;
  }).join("\n\n") + (change.files.length ? "" : (tryUiText("coding.result.change.none") ?? "No readable text-edit reviews in this turn; check the execution record below for commands and external actions."));
}

/** The 成果库's record of a report Coding keeps itself; an archived or unavailable one is null, refused below in Coding's words. */
function keptRecord(context: PluginStartContext, ref: ArtifactReference) {
  try { return codingArtifacts(context).read(ref); }
  catch (error) {
    const reason = error instanceof ActionError ? error.details?.reason : undefined;
    if (reason === "artifact_archived" || reason === "artifact_unavailable") return null;
    throw error;
  }
}

/**
 * The version is read as this plugin's own: a report from the fixed versions Coding keeps, a change set from its process items. An archived
 * one, one of another project or another kind is refused here in Coding's words.
 */
async function readCodingResultDocument(context: PluginStartContext, ref: ArtifactReference): Promise<CodingResultDocument> {
  const versions = codingFixedVersions(context);
  if (!context.services?.processItems) throw new ActionError("actions.unredeemed", "Process item service is missing", { text_key: "common.error.unavailable" });
  const kept = versions.get(ref.version_uuid), record = kept ? keptRecord(context, ref) : context.services.processItems.readOwn(ref);
  if (!record || record.project_id !== context.project_id || record.lifecycle_state !== "active") throw codingResultErrors.shelf_material_invalid("Result is inactive or outside the project", { key: "coding.error.result-inactive" });
  const report = kept ? codingReportPreview(record, await versions.readJson(kept.version_uuid, CODING_REPORT_TYPE)) : null, changes = codingChangeSetPreview(record);
  if (!report && !changes) throw codingResultErrors.shelf_material_invalid("Result is not a fixed report or change set", { key: "coding.error.result-unsupported" });
  const value = report ?? changes!;
  return { reference: value.reference, title: value.title, saved_at: value.saved_at, markdown: report ? report.body_markdown : codingChangeSetMarkdown(changes!.change) };
}

export const codingResultDocumentHandler = (context: PluginStartContext): ActionHandlerBinding =>
  bindActionHandler(codingResultDocument, ({ reference }) => readCodingResultDocument(context, reference));
