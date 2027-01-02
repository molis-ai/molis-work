import { ActionError, defineErrorCodes, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { isSkippedFolder, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";

export const COGNIA_PLUGIN_ID = "1057ecf4-58a6-4c70-9d49-8f55c16483f6";

/** Shared by file selection, directory scanning and the host's checks on decoded bytes. */
export const COGNIA_LIMITS = { files: 1000, text_bytes: 2_000_000, attachment_bytes: 8_000_000, batch_bytes: 32_000_000 } as const;

export const SKIP_REASON = {
  hidden: "hidden",
  unsupported: "unsupported",
  tooLarge: "too_large",
  unreadable: "unreadable",
  missing: "missing",
  truncated: "truncated",
} as const;

export type ImportSkipReason = typeof SKIP_REASON[keyof typeof SKIP_REASON];

export { ownSource as isBuiltInSource } from "./filters.js";

export function ignoredPath(path: string): boolean {
  return path.split("/").some(part => isSkippedFolder(part, "linked"));
}

export function fileType(path: string) {
  const format = materialFormatOf(path);
  if (format?.extractor === "text") return { text: true, limit: COGNIA_LIMITS.text_bytes, mime: "text/plain; charset=utf-8" };
  return format?.linked_media && format.mime ? { text: false, limit: COGNIA_LIMITS.attachment_bytes, mime: format.mime } : null;
}

export type SourceKind = "obsidian" | "llm-wiki" | "markdown";
export const SOURCE_FORMAT: Record<SourceKind, string> = { obsidian: "Obsidian", markdown: "Markdown", "llm-wiki": "LLM Wiki" };
export interface Domain { id: string; name: string }
export interface Source { id: string; name: string; kind: SourceKind; locator: string; domain_id: string | null }
export interface ImportFile { path: string; data?: string; reason?: ImportSkipReason }
export interface Metadata { title: string; tags: string[]; aliases: string[]; frontmatter: string }
/** `edited`: an imported material the person changed here; importing its source again keeps their version. */
export interface Material extends Metadata { id: string; source_id: string; path: string; domain_id: string | null; role: "material" | "wiki" | "index" | "log" | "attachment"; revision: number; hash: string; bytes: number; updated_at: string; mime: string; body: string; edited?: true }
/** Imported attachments are edited at their source. Copies own their title and domain. */
export const canEditMaterial = (material: Material) => material.role !== "attachment" || material.source_id === "manual";
/** `changed`: the material no longer says what it said in the version cited (its bytes, not its title or domain). Read with the citation, never stored. */
export interface Reference { label: string; material_id: string; revision: number; title: string; path: string; body: string; changed?: true }
export interface AnswerFlags { json_invalid?: true; truncated?: true }
export function answerFlags({ json_invalid, truncated }: AnswerFlags): AnswerFlags {
  return { ...(json_invalid && { json_invalid }), ...(truncated && { truncated }) };
}
/** `uncited`: the model's answer cites none of its sources; kept for the person to review, and shown as not citing any. `replaces`: the conclusion it was written again for, which adopting it makes a new version of; `replaces_changed`: that conclusion was changed after this was written, so adopting it leaves the change to the version before. Read with the draft, never stored. */
export interface Draft extends AnswerFlags { id: string; title: string; body: string; domain_id: string | null; references: Reference[]; mode: "synthesize" | "query"; saved_id: string | null; created_at: string; uncited?: true; replaces?: string; replaces_changed?: true }
/** A draft in the list: `cited` is how many materials it cites. */
export type DraftSummary = Omit<Draft, "body" | "references"> & { cited: number };
/** One version of a material, as a person saw it. */
export interface MaterialVersion { material_id: string; revision: number }
/** A conclusion that cites text its materials no longer hold: `revision` is the version it cites, `current_revision` the one there now. */
export interface Recheck { id: string; title: string; updated_at: string; sources: (MaterialVersion & { title: string; current_revision: number })[] }
/** `kept`: the material was changed here, so the source's version did not replace it. */
export interface ImportEntry { path: string; status: "new" | "update" | "unchanged" | "kept" | "skipped"; reason?: ImportSkipReason; role?: Material["role"]; bytes?: number }
export interface Preview {
  id: string; source: Source; entries: ImportEntry[]; expires_at: number;
  /** For the person's preview only, at the time the source was resolved. */
  destination?: { existing_source: boolean; domain_name: string | null };
}
export interface Receipt { id: string; source_id: string; added: number; updated: number; unchanged: number; kept: number; skipped: number; material_ids: string[]; entries: ImportEntry[] }
export interface Link { target: string; label: string; status: "resolved" | "missing" | "ambiguous" | "external" | "unsafe"; material_id?: string }

/**
 * Cognia's own error codes, every one `cognia.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status (plugin SDK
 * `actionHttpStatus`), so Cognia keeps no status table of its own. Before, the code followed the status the caller picked (404, 409 and 499 had a
 * code of their own, every other status was `cognia.invalid`); now each status that the routes really answered has its own code.
 */
export const cogniaErrors = /* @__PURE__ */ defineErrorCodes("cognia", {
  cancelled: "cancelled",
  conflict: "conflict",
  invalid: "invalid",
  /** The model answered, but not with a result Cognia can use. */
  model_invalid: "upstream",
  not_found: "not_found",
  too_large: "too_large",
  directory_unavailable: "unavailable",
});

export function requireCognia(condition: unknown, message: string, text: ActionErrorText, raise = cogniaErrors.invalid): asserts condition {
  if (!condition) throw raise(message, text);
}

/** An import file Cognia skips: raised through its declared code, with the skip reason as a structured detail. */
export const importSkipped = (reason: ImportSkipReason, message: string, text: ActionErrorText) => cogniaErrors.invalid(message, text, { skip_reason: reason });
/** The skip reason an import refusal carries, read from its structured detail (never from its words). */
export function importSkipReason(error: unknown): ImportSkipReason | undefined {
  if (!(error instanceof ActionError) || error.code !== "cognia.invalid") return undefined;
  const reason = (error.details as { skip_reason?: unknown } | undefined)?.skip_reason;
  return typeof reason === "string" ? reason as ImportSkipReason : undefined;
}

export function requireImportFile(condition: unknown, reason: ImportSkipReason, message: string, text: ActionErrorText): asserts condition {
  if (!condition) throw importSkipped(reason, message, text);
}

/** A required text, taken whole apart from whitespace at the edges. */
export function stringField(value: string, message: string, text: ActionErrorText): string {
  requireCognia(value.trim().length > 0, message, text);
  return value.trim();
}
