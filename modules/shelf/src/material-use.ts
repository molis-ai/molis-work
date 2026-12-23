import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { readTextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShelfMaterialUse, ShelfUseReason } from "./contract.js";
import { shelfErrors } from "./errors.js";

/** One line of `ShelfMaterialUse` as the catalog and a synced copy keep it: the reason as a key, worded when somebody reads it. */
export type StoredMaterialUse = Omit<ShelfMaterialUse, "reason"> & { readonly reason?: ShelfUseReason };

/** Whether a dictionary key says why a material was not used, or not whole. A newer version may add one this version has no words for. */
const isUseKey = (value: unknown): value is string => typeof value === "string" && /^shelf\.use\.[a-z0-9-]{1,60}$/u.test(value);

/**
 * The extractor's refusals that are about the one file it was given. Every other one (no extractor on this machine, a call made wrong) is
 * about the run, and stops it.
 */
const ABOUT_THE_FILE: Readonly<Record<string, string>> = {
  "material.empty": "shelf.use.no-text",
  "material.empty_pdf": "shelf.use.no-text",
  "material.locked_office": "shelf.use.locked",
  "material.locked_pdf": "shelf.use.locked",
  "material.office_too_old": "shelf.use.unsupported",
  "material.unsupported": "shelf.use.unsupported",
  "material.file_too_large": "shelf.use.too-large",
  "material.image_too_large": "shelf.use.too-large",
  "material.output_too_large": "shelf.use.too-large",
  "material.too_large": "shelf.use.too-large",
  "material.encoding": "shelf.use.unreadable",
  "material.extraction_failed": "shelf.use.unreadable",
  "material.invalid_data": "shelf.use.unreadable",
  "material.invalid_document": "shelf.use.unreadable",
  "material.invalid_file": "shelf.use.unreadable",
  "material.invalid_image": "shelf.use.unreadable",
  "material.invalid_pdf": "shelf.use.unreadable",
  "material.invalid_result": "shelf.use.unreadable",
  "material.timeout": "shelf.use.unreadable",
};

/** Why this failure leaves one material out, or null when it is the run's and has to stop it (a cancel, a withdrawal, a missing copy). */
export function unusableReason(error: unknown): ShelfUseReason | null {
  const failure = (error ?? {}) as { code?: unknown; text_key?: unknown; text_args?: ShelfUseReason["text_args"] }, { code } = failure;
  if (isUseKey(failure.text_key)) return { text_key: failure.text_key, ...(failure.text_args ? { text_args: failure.text_args } : {}) };
  return typeof code === "string" && Object.hasOwn(ABOUT_THE_FILE, code) ? { text_key: ABOUT_THE_FILE[code]! } : null;
}

/** What to say of a material that was read, but not whole. */
export function partialReason({ extractor, coverage: { status, truncated, processed_pages, total_pages } }: Pick<MaterialExtraction, "extractor" | "coverage">): ShelfUseReason | undefined {
  // A page's file is always "partial" to the reader, which takes its visible text and leaves the markup: that is all there is to read.
  if (!truncated && (status === "sufficient" || (status === "partial" && extractor.startsWith("html-")))) return undefined;
  return processed_pages < total_pages ? { text_key: "shelf.use.partial-pages", text_args: { processed: processed_pages, total: total_pages } }
    : { text_key: "shelf.use.partial" };
}

export const noText = (message: string) => shelfErrors.no_text(message, { key: "shelf.use.no-text" });

/** A run goes on without the materials it could not use, as long as the action still has as many as it takes. */
export function assertEnoughUsed(lines: readonly StoredMaterialUse[], needed: number): void {
  const picks = lines.filter(line => !line.inside), used = picks.filter(line => line.used).length;
  if (used >= needed) return;
  // Another model could read them, so the refusal is the platform's own, which leads to the model settings.
  if (!used && lines.some(line => line.reason?.text_key === "shelf.use.no-vision")) {
    throw new ActionError("actions.model_required", "The selected model does not read pictures", { text_key: "workbench.host-complete-text.model-cannot-read-images" });
  }
  const [only] = picks;
  if (picks.length === 1 && only?.reason) throw shelfErrors.materials_unusable("The selected material cannot be used", { key: only.reason.text_key, args: only.reason.text_args });
  if (!used) throw shelfErrors.materials_unusable("None of the selected materials can be used", { key: "shelf.use.none" });
  throw shelfErrors.materials_unusable(`Only ${used} of the ${needed} materials this action needs can be used`, { key: "shelf.use.not-enough", args: { used, needed } });
}

/** A reason this version has no words for (a newer device wrote it) still says that something was missing. */
const plainReason = (used: boolean) => used ? tryUiText("shelf.use.partial") ?? "Only part of it was read" : tryUiText("shelf.use.unreadable") ?? "Its content could not be read";

/** The lines as a page, an Agent or an MCP client reads them, in that request's language. */
export function wordedUse(lines: readonly StoredMaterialUse[]): ShelfMaterialUse[] {
  return lines.map(({ reason, ...line }) => ({ ...line, reason: reason ? tryUiText(reason.text_key, reason.text_args) ?? plainReason(line.used) : null }));
}

/** From the catalog on disk or another device: the shape only, so one bad line refuses its row and not what a newer version says. */
export function validMaterialUse(value: unknown): value is StoredMaterialUse[] | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 10000 && value.every(line => isRecord(line)
    && typeof line.item_id === "string" && /^[A-Za-z0-9_-]{1,120}$/u.test(line.item_id)
    && typeof line.source === "string" && typeof line.used === "boolean"
    && (line.inside === undefined || line.inside === true)
    && (line.reason === undefined || (isRecord(line.reason) && isUseKey(line.reason.text_key)
      && (line.reason.text_args === undefined || (isRecord(line.reason.text_args)
        && Object.keys(readTextArgs(line.reason.text_args) ?? {}).length === Object.keys(line.reason.text_args).length))))));
}
