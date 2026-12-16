import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isImportedDocumentVersion, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { UiStageArtifact, UiStageArtifactContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { artifactsActions, type SubjectArtifactEmbed } from "@molis-ai/molis-work-module-artifacts";
import { say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { importedDocumentWarnings, type ReadArtifactDisplay } from "./artifact-display-words.js";
import { artifactProducerSources, declaredArtifactTypes } from "./artifact-type-registry.js";
import { localizeWebErrorMessage } from "./ui-error-words.js";
import { lookingForArea } from "./web-view.js";

function documentData(version: ArtifactVersionRecord) {
  if (!isImportedDocumentVersion(version) || version.availability !== "available" || version.content_kind !== "inline") return;
  const payload = version.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.content !== "string") return;
  const original = payload.original_file;
  return {
    content: payload.content,
    ...(typeof payload.source_url === "string" ? { source_url: payload.source_url } : {}),
    ...(original && typeof original === "object" && !Array.isArray(original) ? { original_file: {
      filename: typeof original.filename === "string" ? original.filename.trim() : version.title,
      mime: typeof original.mime === "string" ? original.mime : "",
    } } : {}),
    warnings: importedDocumentWarnings(version).map(warning => say.text(warning)),
  };
}

function output(view: SubjectArtifactEmbed["view"], typeTitle?: string): UiStageArtifact {
  const version_uuid = view.requested!.version_uuid;
  const selected = view.selected;
  if (!selected) return { version_uuid };
  const document = documentData(selected);
  const reason = view.compatibility?.reason;
  const notice = reason === "artifact_unavailable" ? t.text("workbench.browser-ui.version-s-content-unavailable-its-reference-source-information")
    : reason === "artifact_archived" ? t.text("workbench.browser-ui.version-archived-its-history-retained-but-not-offered")
    : document ? t.text("workbench.browser-ui.document-version-saved-import-later-changes-source-not")
    : reason === "consumer_missing" ? t.text("workbench.browser-ui.no-compatible-plugin-open-version-inspect-its-information")
    : t.text("workbench.browser-ui.pinned-version-later-changes-original-do-not-change");
  const { artifact_id, title, version, artifact_type_id, schema_version, producer_plugin_id, created_at, unavailable_reason } = selected;
  return { version_uuid, selected: { artifact_id, title, version, artifact_type_id, schema_version, producer_plugin_id, created_at,
    type_title: typeTitle ?? (artifact_type_id.split(".").filter(Boolean).at(-1) || artifact_type_id), personal: selected.scope === "personal", notice,
    ...(unavailable_reason ? { unavailable_reason } : {}), ...(document ? { document } : {}) } };
}

/** The bound action is read as the requesting stage. Only linked versions are exposed, never the result library. */
export async function stageArtifacts(subject_id: string, actions: BoundActionClient, readDisplay: ReadArtifactDisplay,
  projectId: string | undefined, home: string | undefined): Promise<UiStageArtifactContext> {
  try {
    const supported_types = declaredArtifactTypes(artifactProducerSources(projectId, home));
    const { embeds } = await lookingForArea(() => actions.invoke(artifactsActions.subjectEmbeds, { subject_id, supported_types }));
    const delivered = embeds.filter(entry => entry.relationship === "output" && entry.view.requested);
    const labels = await readDisplay(delivered.flatMap(({ view }) => view.selected ? [view.selected] : []));
    const items = delivered.map(({ view }) => output(view, view.selected ? labels(view.selected)?.title : undefined));
    const inputs: UiStageArtifactContext["inputs"] = embeds.filter(entry => entry.relationship === "input" && entry.view.requested).map(({ view }) => {
      const selected = view.selected;
      return { version_uuid: view.requested!.version_uuid, version: selected?.version ?? null, title: selected?.title ?? null,
        state: !selected ? "missing" : selected.availability !== "available" ? "unavailable" : selected.lifecycle_state === "archived" ? "archived" : "available",
        reason: selected?.unavailable_reason ?? null };
    });
    return { subject_id, outputs: items.length, items, inputs };
  } catch (error) {
    if (!(error instanceof ActionError) || !["actions.plugin_disabled", "actions.forbidden", "actions.missing"].includes(error.code)) throw error;
    return { subject_id, outputs: 0, items: [], inputs: [], unavailable: localizeWebErrorMessage(error, "common.error.unavailable") };
  }
}
