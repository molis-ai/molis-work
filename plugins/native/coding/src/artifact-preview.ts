import { ActionError, bindArtifactPreview, defineArtifactPreviewAction, type KeptVersionReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_REPORT_TYPE } from "./artifacts.js";
import { codingReportPreview } from "./report.js";

/**
 * A saved run report as its Markdown body (specs/artifact-positioning A4); the run itself stays in Coding. A report whose
 * identity does not match its own session and round is not previewed.
 */
const rawCodingArtifactPreview = defineArtifactPreviewAction("coding.artifacts.preview", "Coding 执行报告", ["artifact:read"]);
export const codingArtifactPreview = { ...rawCodingArtifactPreview, action: { ...rawCodingArtifactPreview.action, title_text: { key: "coding.action.artifacts-preview.title" }, description: "Preview the Markdown body of a saved Coding run report.", description_text: { key: "coding.action.artifacts-preview.description" } } };
export const codingArtifactPreviewHandler = (kept: KeptVersionReader) => bindArtifactPreview(codingArtifactPreview, CODING_REPORT_TYPE, (artifact, content) => {
  const report = codingReportPreview(artifact, content);
  if (!report) throw new ActionError("actions.input_invalid", "Report does not match its session and run", { text_key: "coding.error.report-preview" });
  return { media_type: "text/markdown", text: report.body_markdown };
}, kept);
