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
    compatibility: selected ? query.consumptionCompatibility(projectId,
      { artifact_id: selected.artifact_id, version: selected.version }, supportedTypes) : null,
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
  if (!record || record.project_id !== access.project_id || record.artifact_id !== access.reference.artifact_id
    || record.version !== access.reference.version) throw new ActionError("actions.subject_unavailable", "当前项目中找不到这个成果版本");
  if (record.lifecycle_state !== "active" || record.availability !== "available") {
    throw new ActionError("actions.subject_unavailable", "这个成果版本已归档或不可用");
  }
  if (record.content_kind !== "inline" || record.payload === null) {
    throw new ActionError("actions.subject_unavailable", "这个成果版本没有可供分析的正文，请选择文本成果");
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
/** `attached`: the objects a link kind's owner attached this version to (a Goal's input), each by its kind. */
export function artifactAnalysisContext(record: ArtifactVersionRecord, attached: readonly ActionSubject[] = [], page?: { request: SubjectContextRequest; caller: ActionCallContext }): ActionSubjectContext {
  const related = [...new Map(attached.map(subject => [JSON.stringify([subject.kind, subject.id]), { kind: subject.kind, id: subject.id }])).entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b)).map(([, subject]) => subject);
  const context = subjectContext({
    subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) },
    revision: JSON.stringify([record.version, record.content_digest, related]), title: record.title,
    content: importedDocumentText(record) ?? JSON.stringify({ artifact_id: record.artifact_id, version: record.version,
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

/** Routes require an exact producer-supplied version, never an implicit latest. */
export function matchArtifactBrowserRoute(pathname: string): ArtifactBrowserRoute | null {
  if (pathname === "/artifacts") return { kind: "index", reference: null };
  const match = pathname.match(/^\/(api\/)?artifacts\/([^/]+)\/versions\/([^/]+)(\/export|\/file)?$/);
  if (!match || (Boolean(match[1]) !== Boolean(match[4]))) return null;
  if (!/^[1-9]\d*$/.test(match[3]!) || !Number.isSafeInteger(Number(match[3]))) {
    throw artifactsErrors.reference_invalid("成果版本必须是正整数");
  }
  let id: string;
  try { id = decodeURIComponent(match[2]!); }
  catch { throw artifactsErrors.reference_invalid("成果 ID 编码无效"); }
  // `/file` hands back an imported file's original bytes (A3); `/export` the version's JSON record.
  return { kind: match[4] === "/file" ? "file" : match[1] ? "export" : "detail", reference: { artifact_id: id, version: Number(match[3]) } };
}

/** Inline in the page only for raster images; everything else, SVG included, is a download. */
const INLINE_IMAGE = /^image\/(?:png|jpeg|gif|webp|avif)$/u;

/**
 * An imported version's file (specs/artifact-positioning A3): the original bytes when one was kept inline, else the text it was
 * read into; an original kept in the 成果库's store (`stored`, over 6 MB) has no bytes here, its reader is the Host's
 * (`openArtifactOriginal`), and `text` is what was read out of it. Null when the version is not an available imported document.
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
  return `/artifacts/${encodeURIComponent(reference.artifact_id)}/versions/${reference.version}`;
}

/** Read-only local interchange; no publication, registration or state change. */
export function exportArtifactVersion(query: ArtifactsQueryApi, projectId: string, reference: ArtifactReference): string {
  const artifact = query.getArtifactVersion(projectId, reference);
  if (!artifact) throw artifactsErrors.version_not_found("当前项目中找不到这个成果版本");
  return `${JSON.stringify(artifact, null, 2)}\n`;
}
