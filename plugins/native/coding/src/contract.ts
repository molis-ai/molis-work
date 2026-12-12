import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { ARTIFACT_DOCUMENT_INPUT_TYPE, ARTIFACT_DOCUMENT_OUTPUT_TYPE, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA as versionReference, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";

/** The input of `coding.results.document`: which fixed Coding report or change set to turn into text. */
const documentInput = { type: "object", properties: { reference: versionReference }, required: ["reference"] } as const;
export type CodingResultDocumentInput = InferActionInput<typeof documentInput>;
/** One fixed Coding result as text a consumer can copy: the reader adds its own heading, source and fingerprint. */
export interface CodingResultDocument {
  reference: ArtifactReference;
  title: string;
  saved_at: string;
  /** A report's own Markdown, or a change set's files as Markdown (the original review text before and after each write). */
  markdown: string;
}

const documentAction = {
  title: "读取 Coding 固定成果的正文", title_text: { key: "coding.action.results-document.title" },
  description: "把本项目一份固定的 Coding 执行报告或固定变更转成可复制的 Markdown 正文；已归档、不属于本项目或不是 Coding 固定成果的拒绝；只读", description_text: { key: "coding.action.results-document.description" },
  kind: "query", effect: "read", scope: "project", audiences: ["plugin"], permissions: ["artifact:read"], subject_kinds: [],
  input_type: ARTIFACT_DOCUMENT_INPUT_TYPE, output_type: ARTIFACT_DOCUMENT_OUTPUT_TYPE,
  input_schema: documentInput,
  output_schema: { type: "object", properties: { reference: versionReference, title: { type: "string" }, saved_at: { type: "string" }, markdown: { type: "string" } },
    required: ["reference", "title", "saved_at", "markdown"] },
} as const;

/**
 * `coding.results.document`, defined once: Coding declares and answers it, and a plugin that takes a copy of one of Coding's fixed
 * results (Shelf's 接收项目成果) invokes it by its `capability_id` through
 * `services.actions`, never reaching Coding's implementation. Open to the plugin audience only, so it is neither an MCP tool nor a
 * step an agent or a workflow can pick; the caller needs `artifact:read`. Coding refuses a result that is not its own fixed report
 * or change set of this project, or is no longer current, with `coding.shelf_material_invalid`.
 */
export const codingResultDocument = createActionDefinition<InferActionInput<typeof documentInput>, CodingResultDocument>(
  "coding.results.document", "query", documentAction);
