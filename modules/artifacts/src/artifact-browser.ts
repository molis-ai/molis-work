import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { contentAssetOf } from "./owner-versions.js";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import type {
  ArtifactConsumptionCompatibility, ArtifactConsumerType, ArtifactReference,
  ArtifactsQueryApi, ArtifactVersionRecord,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACT_SUBJECT_KIND, artifactSubjectId, importedDocumentFile } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { type ActionCallContext, ActionError, subjectContext, type SubjectContextRequest, type ActionSubject, type ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { artifactsErrors } from "./artifact-errors.js";
import { DOCUMENT_ARTIFACT_TYPE } from "./artifact-document-type.js";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";

export interface ArtifactBrowserView {
  readonly versions: readonly ArtifactVersionRecord[];
  readonly selected: ArtifactVersionRecord | null;
  readonly requested: ArtifactReference | null;
  readonly compatibility: ArtifactConsumptionCompatibility | null;
}

export function readArtifactBrowser(
  query: ArtifactsQueryApi,
  projectId: string,
  reference: ArtifactReference | null = null,
  supportedTypes: ArtifactConsumerType[] = [],
): ArtifactBrowserView {
  return { versions: query.listArtifacts(projectId), ...readArtifactSelection(query, projectId, reference, supportedTypes) };
}

/** Shared exact selection for pages and embeds; embeds never load the Project directory. */
export function readArtifactSelection(
  query: ArtifactsQueryApi, projectId: string, reference: ArtifactReference | null,
  supportedTypes: ArtifactConsumerType[] = [],
): Omit<ArtifactBrowserView, "versions"> {
  const selected = reference ? query.getArtifactVersion(projectId, reference) : null;
  return {
    selected,
    requested: reference,
    compatibility: selected ? query.consumptionCompatibility(projectId, { version_uuid: selected.version_uuid }, supportedTypes) : null,
  };
}

/**
 * Called only after the original Action gate; this checks the exact record, not grants. A personal 成果 belongs to the
 * Home's person whoever produced it, so who is reading it is the Action gate's question, not the record's.
 */
export function requireArtifactAnalysisRecord(
  record: ArtifactVersionRecord | null,
  access: { project_id: string; reference: ArtifactReference },
): ArtifactVersionRecord {
  if (!record || record.project_id !== access.project_id || record.version_uuid !== access.reference.version_uuid) throw new ActionError("actions.subject_unavailable", "Artifact version not found in this project", { text_key: "common.artifact.artifact-version-not-found" });
  if (record.lifecycle_state !== "active" || record.availability !== "available") {
    throw new ActionError("actions.subject_unavailable", "Artifact version archived or unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
  }
  // A body kept as an asset (its owner's, or the 成果库's own) is read by the caller; any other has to be in the record.
  if (contentAssetOf(record) === null && (record.content_kind !== "inline" || record.payload === null)) {
    throw new ActionError("actions.subject_unavailable", "Artifact has no inline content for analysis", { text_key: "workbench.artifacts.error.text-required" });
  }
  return record;
}

/**
 * An imported document is read as its text (specs/project-knowledge PMAT-14): what was read out of the file, a PDF's or a Word
 * document's included, never the original's bytes. One no text was read out of is empty, so it is listed by its name and sent
 * to no model (PMAT-44). Other types are read as their whole record.
 */
function importedDocumentText(record: ArtifactVersionRecord): string | null {
  if (record.artifact_type_id !== DOCUMENT_ARTIFACT_TYPE) return null;
  const payload = record.payload as { content?: unknown } | null;
  return typeof payload?.content === "string" ? payload.content.trim() ? payload.content : "" : "";
}

/** Provenance comes from immutable owner fields. Opaque payload metadata cannot replace it. */
/**
 * `attached`: the objects a link kind's owner attached this version to (a Goal's input), each by its kind. `kept`: the text of a version its
 * owner keeps itself, which the record does not hold.
 */
export function artifactAnalysisContext(record: ArtifactVersionRecord, attached: readonly ActionSubject[] = [], page?: { request: SubjectContextRequest; caller: ActionCallContext }, kept?: string): ActionSubjectContext {
  const related = [...new Map(attached.map(subject => [JSON.stringify([subject.kind, subject.id]), { kind: subject.kind, id: subject.id }])).entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b)).map(([, subject]) => subject);
  const context = subjectContext({
    subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) },
    revision: JSON.stringify([record.version, record.content_digest, related]), title: record.title,
    content: kept ?? importedDocumentText(record) ?? JSON.stringify({ version_uuid: record.version_uuid, artifact_id: record.artifact_id, version: record.version,
      artifact_type_id: record.artifact_type_id, schema_version: record.schema_version,
      producer: { plugin_id: record.producer_plugin_id,
        binding_signature: record.producer_binding_signature },
      created_at: record.created_at, payload: record.payload, metadata: record.metadata }),
    attached_to: related,
  });
  return page ? subjectContextPage(context, page.request, page.caller) : context;
}

export type ArtifactBrowserRoute =
  | { readonly kind: "index"; readonly reference: null }
  | { readonly kind: "detail" | "export" | "file"; readonly reference: ArtifactReference };

/** Routes name one exact version by its UUID, never an implicit latest. */
export function matchArtifactBrowserRoute(pathname: string): ArtifactBrowserRoute | null {
  if (pathname === "/artifacts") return { kind: "index", reference: null };
  const match = pathname.match(/^\/(api\/)?artifacts\/versions\/([^/]+)(\/export|\/file)?$/);
  if (!match || (Boolean(match[1]) !== Boolean(match[3]))) return null;
  if (!isUuid(match[2])) throw artifactsErrors.reference_invalid("Invalid artifact version UUID", { key: "common.error.invalid" });
  // `/file` hands back an imported file's original bytes (A3); `/export` the version's JSON record.
  return { kind: match[3] === "/file" ? "file" : match[1] ? "export" : "detail", reference: { version_uuid: match[2]! } };
}

/** Inline in the page only for raster images; everything else, SVG included, is a download. */
const INLINE_IMAGE = /^image\/(?:png|jpeg|gif|webp|avif)$/u;

/**
 * An imported version's file (specs/artifact-positioning A3): the original bytes when the body holds them, else the text it was read
 * into; an original kept as the 成果库's own asset (`stored`, over 6 MB) has no bytes here, its reader is the Host's
 * (`openLibraryOriginal`), and `text` is what was read out of it. Null when the version is not an available imported document, or its
 * body was not read.
 */
export function importedFileOf(artifact: ArtifactVersionRecord | null): { filename: string; mime: string; inline: boolean } & (
  { bytes: Buffer; stored?: undefined } | { stored: { sha256: string; size_bytes: number }; text: string }) | null {
  const file = importedDocumentFile(artifact);
  if (!file) return null;
  const inline = (file.data_base64 !== undefined || file.stored !== undefined) && INLINE_IMAGE.test(file.mime);
  if (file.stored) return { filename: file.filename, mime: file.mime, inline, stored: file.stored, text: file.text ?? "" };
  const bytes = file.data_base64 !== undefined ? Buffer.from(file.data_base64, "base64") : Buffer.from(file.text ?? "", "utf8");
  return { filename: file.filename, mime: file.mime, bytes, inline };
}


export function artifactVersionPath(reference: ArtifactReference): string {
  return `/artifacts/versions/${reference.version_uuid}`;
}

/** Read-only local interchange; no publication, registration or state change. */
export function exportArtifactVersion(artifact: ArtifactVersionRecord | null): string {
  if (!artifact) throw artifactsErrors.version_not_found("Artifact version not found in this project", { key: "common.artifact.artifact-version-not-found" });
  return `${JSON.stringify(artifact, null, 2)}\n`;
}
