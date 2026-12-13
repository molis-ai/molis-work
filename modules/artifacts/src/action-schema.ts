import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { id, text } from "./plugin-action-schemas.js";

export const fileImportInput = object({ source: { const: "file" }, filename: { ...text, minLength: 1, maxLength: 255 }, content: { ...text, description: "Full UTF-8 text. Alternatively supply the text file to the host with this import." }, title: text,
  source_id: { ...text, minLength: 1, maxLength: 512 }, original_file: object({ filename: { ...text, minLength: 1, maxLength: 255 }, mime: { ...text, maxLength: 128 },
    data_base64: { ...text, maxLength: 8_000_000, description: "Original file as base64, up to 6 MB. Omit to use the file the host received for this import." } }, ["filename", "mime"]) },
  ["source", "filename"]);
/**
 * A local file: a text document by its `content`, any other file by its original (A3). The original's bytes come inline as
 * `data_base64` (at most 6 MB), or, left out, from the file the Host was given for this import (`ActionCallContext.original_file`,
 * any size; onboarding limits 2026-10-22).
 */
export type ArtifactFileImport = InferActionInput<typeof fileImportInput>;

export const externalImportInput = object({ source: { ...text, minLength: 1 }, url: { ...text, minLength: 1, maxLength: 4096 }, connection_id: id }, ["source", "url"]);
export type ArtifactExternalImport = InferActionInput<typeof externalImportInput>;

export const projectReferenceInput = object({ reference: id }, ["reference"]);
export type ArtifactProjectReferenceInput = InferActionInput<typeof projectReferenceInput>;
