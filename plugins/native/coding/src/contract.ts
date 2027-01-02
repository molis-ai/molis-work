import { defineRoundMaterialsAction } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { ARTIFACT_DOCUMENT_INPUT_TYPE, ARTIFACT_DOCUMENT_OUTPUT_TYPE, type ActionDefinition, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA as versionReference, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";

export const CODING_PLUGIN_ID = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
/** The person's setting for having each piece of work looked over by another AI (`agent.conversation.second_look.setting`). Kept nowhere, it is on. */
export const SECOND_LOOK_SETTING = "second-look";
/** The Skill a round reads when it has changed a page: how it looks at that page itself. */
export const CHECK_PAGE_SKILL = "coding-check-page";

/** The input of `coding.results.document`: which fixed Coding report or change set to turn into text. */
const documentInput = { type: "object", properties: { reference: versionReference }, required: ["reference"] } as const;
/** One fixed Coding result as text a consumer can copy: the reader adds its own heading, source and fingerprint. */
export interface CodingResultDocument {
  reference: ArtifactReference;
  title: string;
  saved_at: string;
  /** A report's own Markdown, or a change set's files as Markdown (the original review text before and after each write). */
  markdown: string;
}

/**
 * `coding.results.document`, defined once: Coding declares and answers it, and a plugin that takes a copy of one of Coding's fixed
 * results (Shelf's 接收项目成果) invokes it by its `capability_id` through
 * `services.actions`, never reaching Coding's implementation. Open to the plugin audience only, so it is neither an MCP tool nor a
 * step an agent or a workflow can pick; the caller needs `artifact:read`. Coding refuses a result that is not its own fixed report
 * or change set of this project, or is no longer current, with `coding.shelf_material_invalid`.
 */
export const codingResultDocument: ActionDefinition<InferActionInput<typeof documentInput>, CodingResultDocument> = {
  capability_id: "coding.results.document", operation: "query",
  action: {
    title: "读取 Coding 固定成果的正文", title_text: { key: "coding.action.results-document.title" },
    description: "Read a fixed Coding report or changeset in this project as Markdown. Archived results and results from other owners or projects are unavailable.", description_text: { key: "coding.action.results-document.description" },
    kind: "query", effect: "read", scope: "project", audiences: ["plugin"], permissions: ["artifact:read"], subject_kinds: [],
    // What a conversation came to, and files as it left them.
    tells_of: ["sessions:history", "workspace:read"],
    input_type: ARTIFACT_DOCUMENT_INPUT_TYPE, output_type: ARTIFACT_DOCUMENT_OUTPUT_TYPE,
    input_schema: documentInput,
    output_schema: { type: "object", properties: { reference: versionReference, title: { type: "string" }, saved_at: { type: "string" }, markdown: { type: "string" } },
      required: ["reference", "title", "saved_at", "markdown"] },
  },
};

/** What Coding gives a round to read as it starts (`agent.conversation.materials_action`): only where the platform has the conversation go on, the Goal the person changed meanwhile. */
const roundMaterials = defineRoundMaterialsAction("coding.round.materials", []);
export const codingRoundMaterials: typeof roundMaterials = { ...roundMaterials, action: { ...roundMaterials.action,
  title: "Renew the Goal of a Coding turn", title_text: { key: "coding.action.round-materials.title" },
  description: "Where a Coding conversation goes on by itself, give the turn its Goal as the person changed it meanwhile. Asked by the platform as the turn starts. Read only.", description_text: { key: "coding.action.round-materials.description" } } };
