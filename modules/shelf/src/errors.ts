import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import type { PluginOwnerFilesReader } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { BoundedInferenceReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShelfJobFailure } from "./contract.js";

/**
 * Shelf's own error codes, every one `shelf.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status (plugin SDK
 * `actionHttpStatus`), so Shelf keeps no status table of its own. Every status is the one the Shelf route answered for the code before: a
 * material that is not on the shelf 404, a shortcut that is not there 409, a refusal to write over what changed 409, and every
 * other refusal of a request 400.
 *
 * Two codes say "not there". `item_not_found` is what the store and its routes raise for a material, a task or a clipboard entry that is not on the
 * shelf. `not_found` is the answer of the subject and file readers (`shelf.subject.read`, `shelf.files.content`) for a copy that was deleted:
 * the placement service reads a reader code that ends in `.not_found` as "the object was deleted" and lets the person clean the row up, so the
 * readers keep that ending.
 */
export const shelfErrors = defineErrorCodes("shelf", {
  busy: "invalid",
  cancelled: "invalid",
  conflict: "conflict",
  empty_file: "invalid",
  empty_selection: "invalid",
  extraction_unavailable: "invalid",
  forbidden: "forbidden",
  hash_changed: "invalid",
  image_unsupported: "invalid",
  invalid: "invalid",
  invalid_file: "invalid",
  item_not_found: "not_found",
  job_failed: "invalid",
  materials_unusable: "invalid",
  missing_output: "invalid",
  no_ocr: "invalid",
  no_text: "invalid",
  not_found: "not_found",
  not_result: "invalid",
  not_text: "invalid",
  origin_changed: "invalid",
  path_invalid: "invalid",
  recipe_unavailable: "conflict",
  source_conflict: "invalid",
  sync_unavailable: "unavailable",
  too_large: "invalid",
  unavailable: "invalid",
});

/** A file over the size the platform takes whole. */
export const shelfFileTooLarge = () => shelfErrors.too_large("File exceeds the size limit",
  { key: "workbench.shelf.error.file-too-large", args: { limit: MATERIAL_FILE_MAX_BYTES / 1024 / 1024 } });

/** A Shelf failure may carry the receipt of the model run behind it; the job record keeps it. */
export type ShelfFailure = ActionError & { execution?: BoundedInferenceReceipt };

/** Read the words when the result or background job is opened, in that request's language. */
export function jobFailureText(failure: ShelfJobFailure): string | null {
  return (failure.text_key && tryUiText(failure.text_key, failure.text_args))
    || tryUiText("shelf.panes.the-job-failed") || null;
}

/** Whether a failure is Shelf's own (read by its code, not its class: another copy of the contracts makes another class). */
export function isShelfFailure(error: unknown): error is ShelfFailure {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.startsWith("shelf.");
}

/**
 * A copy on the shelf, opened through the files client to be read in parts. A copy whose file is gone is a refusal with a plain sentence (the
 * row is on the shelf, the file is not), not the system's text with the path in it; any other failure to read stays what it is.
 */
export function openShelfCopy(files: PluginOwnerFilesReader, relative: string): BlobSource {
  const blob = files.open(relative);
  if (!blob) throw shelfErrors.missing_output("Shelf copy is missing", { key: "workbench.shelf.error.copy-missing" });
  return blob;
}

/** The same copy, read whole. */
export function readShelfCopy(files: PluginOwnerFilesReader, relative: string): Buffer {
  const bytes = files.read(relative);
  if (!bytes) throw shelfErrors.missing_output("Shelf copy is missing", { key: "workbench.shelf.error.copy-missing" });
  return Buffer.from(bytes);
}
