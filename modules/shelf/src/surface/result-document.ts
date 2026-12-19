import { createHash } from "node:crypto";
import type { ArtifactReference, FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShelfArtifactPreview } from "../contract.js";
import { shelfErrors } from "../index.js";

/** What Shelf reads from an artifact producer: the fixed version, its title, when it was saved, and the body as Markdown. */
export interface ResultDocument { reference: ArtifactReference; title: string; saved_at: string; markdown: string }

/** Convert a standard artifact preview (`FileContent`) into a copyable Markdown document. */
export function documentFromPreview(record: Pick<FixedVersionRecord, "artifact_id" | "version_uuid" | "created_at" | "metadata">, preview: FileContent): ResultDocument {
  const markdown = preview.encoding === "utf8" ? preview.data : Buffer.from(preview.data, "base64").toString("utf8");
  const title = preview.title || (typeof record.metadata.title === "string" ? record.metadata.title : record.artifact_id);
  return { reference: { version_uuid: record.version_uuid }, title, saved_at: record.created_at, markdown };
}

/** The answer must be the document's four fields; anything else is the producer's fault, not text to put on the shelf. */
export function checkedDocument(value: unknown, expected: ArtifactReference): ResultDocument {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const ref = row.reference && typeof row.reference === "object" ? row.reference as Record<string, unknown> : {};
  if (!isUuid(ref.version_uuid)
    || typeof row.title !== "string" || typeof row.saved_at !== "string" || typeof row.markdown !== "string") throw shelfErrors.invalid("Invalid artifact document response", { key: "common.error.invalid" });
  if (ref.version_uuid !== expected.version_uuid) {
    throw shelfErrors.invalid("Artifact document version does not match the request", { key: "common.error.invalid" });
  }
  return { reference: { version_uuid: ref.version_uuid }, title: row.title, saved_at: row.saved_at, markdown: row.markdown };
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * The copy Shelf would take: the document's body exactly as its producer handed it over (Shelf adds no heading or disclaimer of its own,
 * batch 113 BM-59..67), where it came from, and a fingerprint of all of it, so receiving can tell the version the person looked at from
 * one that changed since. Where it came from is kept as the item's `artifact_source`, shown beside the copy, not written into its text.
 */
export function shelfCopyOf(record: Pick<FixedVersionRecord, "producer_plugin_id" | "content_digest" | "version_uuid">, document: ResultDocument,
  project: { project_id: string; project_path: string }): ShelfArtifactPreview {
  if (document.reference.version_uuid !== record.version_uuid) throw shelfErrors.invalid("Artifact document version does not match the request", { key: "common.error.invalid" });
  const reference = { version_uuid: record.version_uuid };
  // The version's content is told by the digest its record keeps, whether its body is in the record or kept as an asset (batch 111-3b).
  const source = { project_id: project.project_id, project_path: project.project_path, reference,
    producer_plugin_id: record.producer_plugin_id, content_hash: sha256(record.content_digest) };
  const text = document.markdown;
  return { title: document.title, text, source, fingerprint: sha256(JSON.stringify({ title: document.title, text, source })) };
}
