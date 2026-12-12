import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { id, text } from "./plugin-action-schemas.js";

export const fileImportInput = object({ source: { const: "file" }, filename: { ...text, minLength: 1, maxLength: 255 }, content: { ...text, description: "文本文件的 UTF-8 全文；也可把文本文件随导入交给宿主" }, title: text,
  source_id: { ...text, minLength: 1, maxLength: 512 }, original_file: object({ filename: { ...text, minLength: 1, maxLength: 255 }, mime: { ...text, maxLength: 128 },
    data_base64: { ...text, maxLength: 8_000_000, description: "原文件的 base64，最多 6 MB；不写时用宿主为这次导入收下的文件" } }, ["filename", "mime"]) },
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
