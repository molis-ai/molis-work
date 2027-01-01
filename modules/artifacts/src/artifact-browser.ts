import type {
  ArtifactConsumptionCompatibility,
  ArtifactConsumerType,
  ArtifactReference,
  ArtifactsQueryApi,
  ArtifactVersionRecord,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ARTIFACT_SUBJECT_KIND, artifactSubjectId, importedDocumentFile } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ActionError, subjectContext, type ActionCallContext, type ActionSubject, type ActionSubjectContext, type SubjectContextRequest } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { DOCUMENT_ARTIFACT_TYPE, linkKindOf, type ArtifactLinkKinds } from "./artifact-provider.js";
import { artifactsErrors } from "./errors.js";
import { contentAssetOf } from "./registration.js";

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
  query: ArtifactsQueryApi,
  projectId: string,
  reference: ArtifactReference | null,
  supportedTypes: ArtifactConsumerType[] = [],
): Omit<ArtifactBrowserView, "versions"> {
  const selected = reference ? query.getArtifactVersion(projectId, reference) : null;
  return {
    selected,
    requested: reference,
    compatibility: selected ? query.consumptionCompatibility(projectId, { version_uuid: selected.version_uuid }, supportedTypes) : null,
  };
}

export interface SubjectArtifactEmbed {
  readonly relationship: "input" | "output";
  /** Only proposed: the person has yet to confirm the link. */
  readonly proposal: boolean;
  readonly view: ArtifactBrowserView;
}

/**
 * The 成果 versions an owner's object links to as input or output (`artifacts.links` kinds), for that object's page (M3), those
 * still waiting for the person included and marked: read from owner-authored relations only; locators, private sessions and object status are not Artifact facts.
 */
export function readSubjectArtifactEmbeds(input: {
  projectId: string;
  subjectId: string;
  ledger: ContextLedgerApi["query"];
  artifacts: ArtifactsQueryApi;
  supportedTypes?: ArtifactConsumerType[];
  linkKinds?: ArtifactLinkKinds;
}): SubjectArtifactEmbed[] {
  const scope = { kind: "personal" as const, id: input.projectId };
  const edges = [...input.linkKinds?.values() ?? []].flatMap(kind =>
    input.ledger.list({ actor_id: "plugin:artifacts", scope }, { type: kind.kind })
      .filter(edge => edge.source.module === "plugins" && edge.source.plugin_id === kind.plugin_id && edge.source.id === input.subjectId));
  return edges.flatMap((edge): SubjectArtifactEmbed[] => {
    const kind = linkKindOf(input.linkKinds, edge);
    if (!kind || edge.target.module !== "artifacts" || (edge.target.project_id != null && edge.target.project_id !== input.projectId)) return [];
    return [{ relationship: kind.role, proposal: kind.proposal, view: { versions: [], ...readArtifactSelection(input.artifacts, input.projectId, { version_uuid: edge.target.id }, input.supportedTypes) } }];
  });
}

/** Checks the exact record after the Action gate; personal 成果 belong to the Home's person, so reads are gated by Action. */
export function requireArtifactAnalysisRecord(
  record: ArtifactVersionRecord | null,
  access: { project_id: string; reference: ArtifactReference },
): ArtifactVersionRecord {
  if (!record || record.project_id !== access.project_id || record.version_uuid !== access.reference.version_uuid) {
    throw new ActionError("actions.subject_unavailable", "Artifact version not found in this project", { text_key: "common.artifact.artifact-version-not-found" });
  }
  if (record.lifecycle_state !== "active" || record.availability !== "available") {
    throw new ActionError("actions.subject_unavailable", "Artifact version archived or unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
  }
  if (contentAssetOf(record) === null) {
    throw new ActionError("actions.subject_unavailable", "Artifact has no body for analysis", { text_key: "workbench.artifacts.error.text-required" });
  }
  return record;
}

function importedDocumentText(record: ArtifactVersionRecord): string | null {
  if (record.artifact_type_id !== DOCUMENT_ARTIFACT_TYPE) return null;
  const payload = record.payload as { content?: unknown } | null;
  return typeof payload?.content === "string" ? payload.content.trim() ? payload.content : "" : "";
}

/** Provenance comes from immutable owner fields; opaque payload metadata cannot replace it. */
export function artifactAnalysisContext(
  record: ArtifactVersionRecord,
  attached: readonly ActionSubject[] | null = [],
  page?: { request: SubjectContextRequest; caller: ActionCallContext },
  kept?: string,
): ActionSubjectContext {
  const related = [...new Map((attached ?? []).map(subject => [JSON.stringify([subject.kind, subject.id]), { kind: subject.kind, id: subject.id }])).entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b)).map(([, subject]) => subject);
  const context = subjectContext({
    subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) },
    revision: JSON.stringify([record.version, record.content_digest, related]), title: record.title,
    content: kept ?? importedDocumentText(record) ?? JSON.stringify({
      version_uuid: record.version_uuid, artifact_id: record.artifact_id, version: record.version,
      artifact_type_id: record.artifact_type_id, schema_version: record.schema_version,
      producer: { plugin_id: record.producer_plugin_id },
      created_at: record.created_at, payload: record.payload, metadata: record.metadata,
    }),
    attached_to: related,
    ...(attached === null ? { attached_unread: true } : {}),
    open: { surface: "artifacts", id: artifactVersionPath(record) },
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
  return { kind: match[3] === "/file" ? "file" : match[1] ? "export" : "detail", reference: { version_uuid: match[2]! } };
}

/** Inline in the page only for raster images; everything else, SVG included, is a download. */
const INLINE_IMAGE = /^image\/(?:png|jpeg|gif|webp|avif)$/u;

/** An imported version's file: original bytes, extracted text, or a pointer to a stored original over 6 MB. */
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
