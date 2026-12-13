import type { JsonSchema } from "./json.js";
/**
 * Typed role protocols for plugin-to-plugin discovery (Audit #10, PEQ-09).
 * Providers tag their public actions with these input/output types; consumers discover providers through
 * `services.actions.directory` by role instead of pinning a provider ID or action ID.
 */

type TypedActionShape = { readonly input_type?: string; readonly output_type?: string };

/** Role 1: File-copy intake (e.g. saving a generated image or file copy into a receiver such as Shelf). */
export const FILE_COPY_INTAKE_INPUT_TYPE = "molis.file.intake.input.v1";
export const FILE_COPY_INTAKE_OUTPUT_TYPE = "molis.file.intake.output.v1";

export function isFileCopyIntakeAction(action: TypedActionShape): boolean {
  return action.input_type === FILE_COPY_INTAKE_INPUT_TYPE && action.output_type === FILE_COPY_INTAKE_OUTPUT_TYPE;
}

/** Role 2: Fixed-artifact / process-item Markdown document export (used alongside `isArtifactPreviewAction`). */
export const ARTIFACT_DOCUMENT_INPUT_TYPE = "molis.artifacts.document.request.v1";
export const ARTIFACT_DOCUMENT_OUTPUT_TYPE = "molis.artifacts.document.v1";

export function isArtifactDocumentAction(action: TypedActionShape): boolean {
  return action.input_type === ARTIFACT_DOCUMENT_INPUT_TYPE && action.output_type === ARTIFACT_DOCUMENT_OUTPUT_TYPE;
}

/** Role 3: Material-to-document generation (4 roles discovered together on one provider). */
export const DOCUMENT_GENERATION_ROLES = ["generate", "generations.get", "generations.list", "document.get"] as const;
export type DocumentGenerationRole = (typeof DOCUMENT_GENERATION_ROLES)[number];

/**
 * An unedited preset is a choice, never a localized instruction. A person's own nonblank text
 * takes precedence over the initial choice. Persist only the effective choice or the exact words.
 * The provider owns the wording. Retry restores the same choice and the original material snapshots.
 */
export const DOCUMENT_GENERATION_MODE = {
  type: "string", enum: ["compose", "verify", "synthesize"],
  description: "Choose compose for a draft, verify for a verification checklist or synthesize to combine documents. Leave instructions empty for a preset.",
} as const;
export type DocumentGenerationMode = (typeof DOCUMENT_GENERATION_MODE.enum)[number];
export const DOCUMENT_GENERATION_REQUIREMENTS = [
  { properties: { instructions: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["instructions"] },
  { properties: { instructions: { const: "" } }, required: ["mode", "instructions"] },
] as const;

export const DOCUMENT_GENERATION_PROTOCOL: Record<DocumentGenerationRole, { readonly input_type: string; readonly output_type: string }> = {
  "generate": {
    input_type: "molis.docgen.generate.input.v1",
    output_type: "molis.docgen.generate.output.v1",
  },
  "generations.get": {
    input_type: "molis.docgen.get.input.v1",
    output_type: "molis.docgen.get.output.v1",
  },
  "generations.list": {
    input_type: "molis.docgen.list.input.v1",
    output_type: "molis.docgen.list.output.v1",
  },
  "document.get": {
    input_type: "molis.docgen.document.input.v1",
    output_type: "molis.docgen.document.output.v1",
  },
};

export function documentGenerationRoleOf(action: TypedActionShape): DocumentGenerationRole | null {
  return DOCUMENT_GENERATION_ROLES.find(role =>
    DOCUMENT_GENERATION_PROTOCOL[role].input_type === action.input_type
    && DOCUMENT_GENERATION_PROTOCOL[role].output_type === action.output_type) ?? null;
}

/** Role 4: Work-item promotion target (3 roles discovered together on one provider). */
export const WORK_ITEM_PROMOTION_ROLES = ["directory.read", "create", "inputs.confirm"] as const;
export type WorkItemPromotionRole = (typeof WORK_ITEM_PROMOTION_ROLES)[number];

export const WORK_ITEM_PROMOTION_PROTOCOL: Record<WorkItemPromotionRole, { readonly input_type: string; readonly output_type: string }> = {
  "directory.read": {
    input_type: "molis.work.promote.read.input.v1",
    output_type: "molis.work.promote.read.output.v1",
  },
  "create": {
    input_type: "molis.work.promote.create.input.v1",
    output_type: "molis.work.promote.create.output.v1",
  },
  "inputs.confirm": {
    input_type: "molis.work.promote.confirm.input.v1",
    output_type: "molis.work.promote.confirm.output.v1",
  },
};

export function workItemPromotionRoleOf(action: TypedActionShape): WorkItemPromotionRole | null {
  return WORK_ITEM_PROMOTION_ROLES.find(role =>
    WORK_ITEM_PROMOTION_PROTOCOL[role].input_type === action.input_type
    && WORK_ITEM_PROMOTION_PROTOCOL[role].output_type === action.output_type) ?? null;
}

/** Role 5: Cross-device work-progress continuity (3 roles discovered on one provider; viewer callers only need read roles). */
export const WORK_PROGRESS_CONTINUITY_ROLES = ["states.read", "progress.record", "progress.receipt"] as const;
export type WorkProgressContinuityRole = (typeof WORK_PROGRESS_CONTINUITY_ROLES)[number];

export const WORK_PROGRESS_CONTINUITY_PROTOCOL: Record<WorkProgressContinuityRole, { readonly input_type: string; readonly output_type: string }> = {
  "states.read": {
    input_type: "molis.work.continuity.states.input.v1",
    output_type: "molis.work.continuity.states.output.v1",
  },
  "progress.record": {
    input_type: "molis.work.continuity.record.input.v1",
    output_type: "molis.work.continuity.record.output.v1",
  },
  "progress.receipt": {
    input_type: "molis.work.continuity.receipt.input.v1",
    output_type: "molis.work.continuity.receipt.output.v1",
  },
};

/**
 * Role 6: Image generation (4 roles discovered together on one provider): the image services the person set up, starting one
 * picture, reading that job's state (never asking the service again), and reading a finished picture's bytes. The plugin studio
 * draws its proposals through whichever plugin declares all four, so the platform names no image plugin.
 */
export const IMAGE_GENERATION_ROLES = ["services.list", "generate", "generations.get", "image.read"] as const;
export type ImageGenerationRole = (typeof IMAGE_GENERATION_ROLES)[number];

export const IMAGE_GENERATION_PROTOCOL: Record<ImageGenerationRole, { readonly input_type: string; readonly output_type: string }> = {
  "services.list": {
    input_type: "molis.imagegen.services.input.v1",
    output_type: "molis.imagegen.services.output.v1",
  },
  "generate": {
    input_type: "molis.imagegen.generate.input.v1",
    output_type: "molis.imagegen.generate.output.v1",
  },
  "generations.get": {
    input_type: "molis.imagegen.get.input.v1",
    output_type: "molis.imagegen.get.output.v1",
  },
  "image.read": {
    input_type: "molis.imagegen.image.input.v1",
    output_type: "molis.imagegen.image.output.v1",
  },
};

// The transferable part of a generation job. Providers may keep additional private job and connection fields.
const imageId = { type: "string", minLength: 1, maxLength: 256 } as const;
const imageObject = (properties: Record<string, JsonSchema>): JsonSchema =>
  ({ type: "object", properties, required: Object.keys(properties) } as const);
const imageJob = imageObject({ job: imageObject({ id: imageId, connection_id: imageId, status: { type: "string", enum: ["running", "succeeded", "failed", "cancelled", "interrupted"] },
  images: { type: "array", items: imageObject({ id: imageId }) }, error: { type: "string" } }) });
export const IMAGE_GENERATION_SCHEMAS = {
  "services.list": { input: imageObject({}), output: imageObject({ connections: { type: "array", items: imageObject({ id: imageId, available: { type: "boolean" } }) } }) },
  generate: { input: imageObject({ request_id: { ...imageId, maxLength: 128 }, connection_id: imageId, prompt: { type: "string", minLength: 1 } }), output: imageJob },
  "generations.get": { input: imageObject({ id: imageId }), output: imageJob },
  "image.read": { input: imageObject({ id: imageId, image_id: imageId }), output: imageObject({ base64: { type: "string" }, mime_type: { type: "string" } }) },
} as const;
