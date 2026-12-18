import { ActionError, bindActionHandler, bindWorkflowContentHandlers, defineWorkflowContentActions, defineArtifactPreviewAction, fileContentOf, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, searchRevisionOf, searchText, type SearchEntry, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA, WORK_ASSET_VERSION_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference, ArtifactsApplicationApi, ArtifactsQueryApi } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ARTIFACT_FILE_IMPORT_ACTION, ARTIFACT_SUBJECT_KIND, artifactSubjectId, importedDocumentFile, parseArtifactSubjectId, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { readArtifactBrowser, readArtifactSelection, exportArtifactVersion, requireArtifactAnalysisRecord, artifactAnalysisContext, artifactVersionPath, importedFileOf, type ArtifactBrowserView } from "./artifact-browser.js";
import { contentAssetOf, isOwnerKeptVersion } from "./owner-versions.js";
import { readSubjectArtifactEmbeds, type SubjectArtifactEmbed } from "./artifact-subject-context.js";
import { linkKindOf, type ArtifactLinkKind, type ArtifactLinkKinds } from "./artifact-link-kinds.js";
import { DOCUMENT_ARTIFACT_TYPE } from "./artifact-document-type.js";
import { isLibraryKeptVersion, keptOriginalOf, type KeptOriginal } from "./library-bodies.js";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { OWNED_TEXT_REF_SCHEMA, type OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";

import { bindDirectoryListHandler, bindFileEntriesHandler, bindSearchEntriesHandler, workflowStartPage, arraySchema as array, createActionDefinition, nullableSchema as nullable, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { text, id, version, reference, consumerTypes, record } from "./plugin-action-schemas.js";
import { externalImportInput, fileImportInput, projectReferenceInput, type ArtifactExternalImport, type ArtifactFileImport, type ArtifactProjectReferenceInput } from "./action-schema.js";
export type { ArtifactExternalImport, ArtifactFileImport } from "./action-schema.js";

const selection = { selected: nullable(record), requested: nullable(reference), compatibility: nullable(object({ artifact: reference,
  consumable: { type: "boolean" }, reason: { enum: ["compatible_consumer", "consumer_missing", "artifact_unavailable", "artifact_archived"] } })) };
const browser = object({ versions: array(record), ...selection });
const imported = object({ version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid, artifact_id: id, version, title: text, reused: { type: "boolean" }, url: text, warnings: array(OWNED_TEXT_REF_SCHEMA), text_available: { type: "boolean" } });
const read = ["artifacts:read"], write = [...read, "artifacts:write"];
const subject = defineSubjectContextAction("artifacts.subject.read", ARTIFACT_SUBJECT_KIND, "pinned artifact", read);
export interface ArtifactImportResult { version_uuid: string; artifact_id: string; version: number; title: string; reused: boolean; url: string; warnings: OwnedTextRef[];
  /** Whether the saved or reused version contains readable text. Saving an original alone does not imply successful extraction. */
  text_available: boolean }
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S,
  output: ActionSchema, permissions = read, scheduling?: ActionDefinition['action']['scheduling']) =>
  createActionDefinition<InferActionInput<S>, O>(`artifacts.${name}`, operation, {
    title, description, ...(scheduling ? { scheduling } : {}), audiences: ["user", "agent", "workflow", "mcp"],
    permissions, subject_kinds: ["artifact"], input_schema: input, output_schema: output,
  });
const onlyPeople = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, audiences: ["user"] } });
/**
 * A plugin input port that takes this version's type (artifact-positioning, 2026-10-04), and what it reads now: this very
 * version, another fixed version, another plugin's output (`source_title`), or nothing.
 */
export interface ArtifactPluginInput { plugin_id: string; plugin_title: string; port: string; source: "this" | "another-version" | "plugin" | "none"; source_title: string | null }
const bindInput = object({ reference, plugin_id: id, port: id, restore: { type: "boolean" } }, ["reference", "plugin_id", "port"]);
const pluginInputsOutput = object({ inputs: array(object({ plugin_id: text, plugin_title: text, port: text,
  source: { enum: ["this", "another-version", "plugin", "none"] }, source_title: nullable(text) })) });
/** System search: the newest available version of each Artifact, by title and the text inside its payload. */
const searchEntries = defineSearchEntriesAction("artifacts.search.entries", [{ kind: ARTIFACT_SUBJECT_KIND, title: "成果", surface: "artifacts", glyph: "package" }], "project artifacts", read);
/** The side panel's file tab (specs/archive/side-panel): the newest available version of each Artifact; previews read `subject`. */
const fileEntries = defineFileEntriesAction("artifacts.files.entries", [{ kind: ARTIFACT_SUBJECT_KIND, title: "成果", surface: "artifacts" }], "项目成果", read);
/**
 * The text of a payload that a person can read under a search hit. Producers keep ids, node types, encodings and
 * references in the same payload, so only these fields count, wherever they sit in it. A `cells` object is a table row
 * whose keys are column ids: its values are the text. `title` repeated by the payload is the hit's own title line.
 */
const SEARCHABLE_FIELDS: ReadonlySet<string> = new Set(["title", "name", "text", "content", "body", "filename", "description", "summary", "caption", "label", "heading", "notes", "markdown", "cells"]);
/** The fields read for one type: the platform's own, and the reading text its producer keeps under its own keys (`searchable_fields`, M12). */
function searchableFields(declared: readonly string[] | undefined): ReadonlySet<string> {
  return declared?.length ? new Set([...SEARCHABLE_FIELDS, ...declared]) : SEARCHABLE_FIELDS;
}
function payloadText(value: unknown, title: string, fields: ReadonlySet<string>, field = "", out: string[] = [], budget = { left: 4000 }): string[] {
  if (budget.left <= 0 || value == null) return out;
  if (typeof value === "string") {
    if (!fields.has(field)) return out;
    const text = searchText(value, budget.left);
    if (text && text !== title) { out.push(text); budget.left -= text.length; }
  }
  else if (Array.isArray(value)) for (const item of value) payloadText(item, title, fields, field, out, budget);
  else if (typeof value === "object") for (const [key, item] of Object.entries(value)) payloadText(item, title, fields, field === "cells" ? field : key, out, budget);
  return out;
}
export const artifactsActions = {
  /** An imported file as the 成果库 and side panel show it (artifact-positioning A4): its text, or its original bytes. */
  preview: defineArtifactPreviewAction("artifacts.documents.preview", "imported file", read),
  subject,
  searchEntries,
  fileEntries,
  directory: defineDirectoryListAction("artifacts.directory.list", read),
  browser: define<ArtifactBrowserView>()("browse", "浏览项目成果", "Read project artifact versions, including specified pinned revisions. Preserve each producer, body and availability status.", "query",
    object({ reference: nullable(reference), supported_types: consumerTypes }, []), browser),
  read: define<ArtifactReadView>()("read", "读取固定成果版本", "Read an artifact and compatibility by exact version ID. Never silently substitute the latest revision. Plugin-owned versions return metadata only unless with_content is true. bytes_up_to also returns, as base64, a body that is not JSON and the original an imported file keeps beside its body, when the version's bytes are no more than that (at most 96 MiB); otherwise it returns no body and withheld_bytes.", "query",
    object({ reference, supported_types: consumerTypes, with_content: { type: "boolean" }, bytes_up_to: { type: "integer", minimum: 0 } }, ["reference"]),
    object({ ...selection, content_base64: text, original_base64: text, withheld_bytes: { type: "integer", minimum: 0 } }, ["selected", "requested", "compatibility"])),
  export: define<{ filename: string; mime: string; content: string }>()("export", "导出成果版本", "Export the original artifact record as JSON. Leave versions and publication status unchanged.", "query", object({ reference }), object({ filename: text, mime: text, content: text })),
  importFile: { ...ARTIFACT_FILE_IMPORT_ACTION, ...define<ArtifactImportResult>()("import.file", "导入本地文件", "Save a local file as a personal artifact. Extract text from Markdown, TXT and HTML. Keep other files intact. Inline attachments are limited to 6 MB. Originals handed to the host have no such request limit. Reuse the original version for identical content.", "local_write",
    fileImportInput, imported, write, "concurrent") },
  importExternal: define<ArtifactImportResult>()("import.external", "导入外部文档", "Read a link through a document account connected to this Home and save a personal snapshot. No writeback or automatic sync.", "local_write",
    externalImportInput, imported, [...write, "connectors:document:read"], "concurrent"),
  importSources: define<{ sources: Record<string, boolean>; offered: ArtifactDocumentSourceOffer[]; connections: ConnectorConnectionView[] }>()("import.sources", "文档来源连接状态", "Check connection status for supported document import sources without returning credentials.", "query", object({}), object({ sources: { type: "object", additionalProperties: { type: "boolean" } }, offered: array(object({ source: text, service_id: text, plugin_id: id, label_ref: OWNED_TEXT_REF_SCHEMA, problem: object({ code: text, text_key: text, reason: text }) }, ["source", "service_id", "plugin_id", "label_ref"])), connections: array({ type: "object", additionalProperties: true }) })),
  subjectEmbeds: define<{ embeds: SubjectArtifactEmbed[] }>()("subject.embeds", "读取对象的成果引用", "Read explicit artifact ledger links for the plugin object, including input, output and pinned versions. Retain invalid references and never infer links.", "query", object({ subject_id: id, supported_types: consumerTypes }, ["subject_id"]),
    object({ embeds: array(object({ relationship: { enum: ["input", "output"] }, view: browser })) })),
  links: define<ArtifactReferences>()("links", "这一版被谁引用", "Group links by the plugin that declares each link type. List objects using this revision as input or output, including proposals, and count other references. Read only.",
    "query", object({ reference }), object({ plugins: array(object({ plugin_id: id, plugin_title: text, objects: array(object({ id, title: text,
      role: { enum: ["input", "output"] }, proposal: { type: "boolean" }, open: object({ surface: id, id }) })) })), other: { type: "integer", minimum: 0 } }),
    read),
  pluginInputs: define<{ inputs: ArtifactPluginInput[] }>()("plugin_inputs", "可以接这一版的插件输入",
    "List input ports of enabled plugins that accept this revision's type and what each currently reads. Do not change bindings.", "query", object({ reference }), pluginInputsOutput),
  // Changing what another plugin reads is the person's own choice (artifact-positioning, 2026-10-04).
  bindPluginInput: onlyPeople(define<{ inputs: ArtifactPluginInput[] }>()("plugin_inputs.bind",
    "把这一版交给插件的输入", "让一个插件的输入端口固定读这一版，直到改回原来的来源；restore 为真时改回原来的来源", "local_write",
    bindInput, pluginInputsOutput, write)),
  projectReference: define<{ filename: string; content_base64: string }>()("references.open", "打开项目结果引用", "Use the restricted reader to open a project:// or relative reference within the current workspace. A caller-supplied root directory is not accepted.", "query",
    projectReferenceInput, object({ filename: text, content_base64: text }), [...read, "workspace:read"]),
};
/**
 * A version in the 成果库 as the first station of a workflow run (artifact-positioning 五.1): any version starts a run with
 * its text; workflows never hand content to the 成果库.
 */
const artifactsContentActions = defineWorkflowContentActions({ id: "artifacts", title: "成果", icon: "package", receive: false,
  subject_kind: ARTIFACT_SUBJECT_KIND, read_permissions: read, write_permissions: read });
export const ARTIFACT_ACTIONS: readonly ActionDefinition[] = [...Object.values(artifactsActions), ...Object.values(artifactsContentActions)];
export const ARTIFACT_ACTION_PERMISSIONS = [...new Set(ARTIFACT_ACTIONS.flatMap(value => value.action.permissions))];
/** A document source a person can pick: what it is called, the service whose connections read it, and why it cannot be read when unavailable. */
export interface ArtifactDocumentSourceOffer {
  source: string;
  service_id: string;
  plugin_id: string;
  label_ref: OwnedTextRef;
  problem?: { code: string; text_key: string; reason: string };
}
/**
 * One version read by its UUID (`artifacts.read`), as browsing it shows it; with `bytes_up_to`, also the bytes a bundle carries as base64 (a body
 * that is not JSON, the original an imported file keeps beside its body), or, when they are more than that, how many there are and no body.
 */
export type ArtifactReadView = Omit<ArtifactBrowserView, "versions"> & { content_base64?: string; original_base64?: string; withheld_bytes?: number };
/** A body kept as an asset, as the Host's reader gives it: JSON when the asset is JSON; else its media type, and its bytes when they were asked for. */
export type KeptContent = { readonly json: unknown } | { readonly media_type: string; readonly bytes: Uint8Array | null };
export interface ArtifactActionPorts {
  projectId: string;
  artifacts: ArtifactsApplicationApi;
  ledger: ContextLedgerApi["query"];
  /** The kinds of link Plugins declare from their objects to a version (Manifest `artifacts.links`); absent or empty reads as no links. */
  linkKinds?: ArtifactLinkKinds;
  /**
   * Re-reads the versions owners keep themselves into the index (batch 111): before the 成果库 is listed, and when a version asked for by
   * UUID is not indexed yet (it came from another device, or the index missed a pin).
   */
  refreshKeptVersions?(): void;
  importDocument(input: ArtifactFileImport | ArtifactExternalImport, caller: ActionExecutionContext): Promise<ArtifactImportResult>;
  /** May read a registry that is built asynchronously (the Home's integrations), so the answer may be a promise. */
  importSources(): Record<string, boolean> | Promise<Record<string, boolean>>;
  /** The document sources that can be read from here, in the order they were declared, by the words they were declared with. */
  importOffered?(caller?: ActionExecutionContext): ArtifactDocumentSourceOffer[] | Promise<ArtifactDocumentSourceOffer[]>;
  importConnections?(): ConnectorConnectionView[] | Promise<ConnectorConnectionView[]>;
  openProjectReference(input: ArtifactProjectReferenceInput, caller?: ActionExecutionContext): Promise<{ filename: string; content_base64: string }>;
  /**
   * What the declaring Plugin calls its linking objects and where they open, asked as the caller (「被谁引用」, BL-646); an id it does
   * not name is absent from the answer. It resolves even when the Plugin refuses or fails (the port reports a failure itself and
   * answers with no names); a rejection is the port's own fault and fails the list.
   */
  linkSubjects?(pluginId: string, ids: readonly string[], caller: ActionExecutionContext): Promise<ReadonlyMap<string, ArtifactLinkSubjectView>>;
  /** A 成果 type's display name as its owner declares it (the side panel groups by it); null when undeclared. */
  typeTitle?(artifactTypeId: string, record: ArtifactVersionRecord): string | null;
  /** The payload keys the type's producer declares as reading text (`searchable_fields`, M12). */
  searchableFields?(artifactTypeId: string, record: ArtifactVersionRecord): readonly string[] | undefined;
  /** A version's text as its type's owner previews it, for a workflow run that starts from it; null when there is none. */
  previewText?(artifact: ArtifactVersionRecord, caller: ActionExecutionContext): Promise<string | null>;
  /**
   * The body of a version whose body is an asset (`contentAssetOf`): one its owner keeps itself (batch 111), or one the 成果库 keeps itself
   * (111-3b), read for this caller; refused as any read of it is. JSON when the asset is JSON; the bytes of one of another media type are read
   * only when `bytes` is asked for.
   */
  keptContent?(artifact: ArtifactVersionRecord, caller: ActionCallContext, read?: { readonly bytes: boolean }): Promise<KeptContent>;
  /** The original over the inline size an imported file's body names, kept beside the body (`libraryOriginalUuid`), read for this caller. */
  keptOriginal?(artifact: ArtifactVersionRecord, original: KeptOriginal, caller: ActionCallContext): Promise<Uint8Array>;
  /** Plugin input ports that take the version's type, read from the host's plugin wiring; absent where no plugins run. */
  pluginInputs?(artifact: ArtifactVersionRecord): Promise<ArtifactPluginInput[]>;
  /** Give the port this version, or with `restore` its former source; returns the ports as they are afterwards. */
  bindPluginInput?(artifact: ArtifactVersionRecord, input: Required<Omit<InferActionInput<typeof bindInput>, "reference">>, caller: ActionExecutionContext): Promise<ArtifactPluginInput[]>;
}
export interface ArtifactLinkSubjectView { title: string; open: { surface: string; id: string } }
/**
 * Who refers to one version (A4b, 「被谁引用」): by the Plugin that declares the link kind (BL-646), its objects that take the version
 * as input or output, or have it proposed as either; edges of no declared kind are counted as other.
 */
export interface ArtifactReferences {
  plugins: Array<{ plugin_id: string; plugin_title: string; objects: Array<{ id: string; title: string; role: "input" | "output"; proposal: boolean; open: { surface: string; id: string } }> }>;
  other: number;
}
/** A version people can still hand on: in the 成果库, readable and not archived. */
function requireUsable(ports: ArtifactActionPorts, reference: ArtifactReference): ArtifactVersionRecord {
  const artifact = ports.artifacts.query.getArtifactVersion(ports.projectId, reference);
  if (!artifact || artifact.availability !== "available" || artifact.lifecycle_state === "archived") throw new ActionError("actions.subject_unavailable", "Artifact version missing or unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
  return artifact;
}
/**
 * 「被谁引用」 by the Plugin that declares each link kind (BL-646). Each Plugin is asked about its own objects only, in batches of
 * the contract's limit; an object it does not name shows its id and opens on the surface its edges were written as. Not being named
 * is an answer, not an error: the caller may not read that Plugin's objects (the same as before, when a Goal it could not read showed
 * its id), or the object is gone. The Host's port reports any other failure of the Plugin before it answers with no names, so a port
 * that rejects broke that contract: the list fails with `artifacts.link_subjects_failed` (the rejection as its cause) instead of
 * showing ids as if the Plugin had answered (BL-986). A Plugin's `open` counts only on its own surface.
 */
async function referringPlugins(ports: ArtifactActionPorts, references: ReadonlyArray<{ edge: { source: { id: string } }; kind: ArtifactLinkKind }>,
  caller: ActionExecutionContext): Promise<ArtifactReferences["plugins"]> {
  const byPlugin = new Map<string, { title: string; rows: Array<(typeof references)[number]> }>();
  for (const row of references) {
    const group = byPlugin.get(row.kind.plugin_id) ?? { title: row.kind.plugin_title, rows: [] };
    byPlugin.set(row.kind.plugin_id, { ...group, rows: [...group.rows, row] });
  }
  const groups = await Promise.all([...byPlugin].map(async ([pluginId, group]) => {
    const ids = [...new Set(group.rows.map(row => row.edge.source.id))], named = new Map<string, ArtifactLinkSubjectView>();
    const batchSize = 200;
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      const answer = await ports.linkSubjects?.(pluginId, batch, caller).catch((error: unknown) => {
        throw new ActionError("artifacts.link_subjects_failed", "Failed to read artifact link labels", { text_key: "common.error.internal", kind: "internal", details: { plugin_id: pluginId }, cause: error });
      });
      for (const id of batch) { const subject = answer?.get(id); if (subject) named.set(id, subject); }
    }
    const objects = group.rows.map(({ edge, kind }) => {
      const subject = named.get(edge.source.id), own = { surface: kind.surface, id: edge.source.id };
      return { id: edge.source.id, title: subject?.title ?? edge.source.id, role: kind.role, proposal: kind.proposal, open: subject?.open.surface === kind.surface ? subject.open : own };
    });
    return { plugin_id: pluginId, plugin_title: group.title, objects: objects.sort((a, b) => a.title.localeCompare(b.title)) };
  }));
  return groups.sort((a, b) => a.plugin_title.localeCompare(b.plugin_title));
}

/** The newest active, readable version of each 成果, in the project's own order. */
function newestReadable(ports: ArtifactActionPorts): ArtifactVersionRecord[] {
  ports.refreshKeptVersions?.();
  const latest = new Map<string, ArtifactVersionRecord>();
  for (const record of ports.artifacts.query.listArtifacts(ports.projectId)) {
    if (record.lifecycle_state !== "active" || record.availability !== "available") continue;
    const current = latest.get(record.artifact_id);
    if (!current || record.version > current.version) latest.set(record.artifact_id, record);
  }
  return [...latest.values()];
}

export function createArtifactActionHandlers(ports: ArtifactActionPorts): ActionHandlerBinding[] {
  return [
    // The version is handed in as its record. One whose body the 成果库 keeps itself (batch 111-3b) comes with that body, or without it (a
    // plugin's record from `services.artifacts.read`): then this version's body is read here, for the caller, as any read of it is.
    bindActionHandler(artifactsActions.preview, async (input, caller) => {
      const given = input.artifact;
      if (given?.artifact_type_id !== DOCUMENT_ARTIFACT_TYPE) throw new ActionError("actions.input_invalid", "Version type does not match the previewer", { text_key: "workbench.artifacts.error.preview-type" });
      const artifact = given.payload === null && isLibraryKeptVersion(given)
        ? await withLibraryBody(ports, ports.artifacts.query.getArtifactVersion(ports.projectId, { version_uuid: given.version_uuid }), caller) : given;
      const file = importedFileOf(artifact);
      if (!artifact || !file) throw new ActionError("artifacts.unavailable", "Artifact file unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
      // An original kept as its own asset (over 6 MB) previews by the text read out of it; its bytes are its file route's.
      const content = file.stored ? { title: file.filename, media_type: "text/plain", text: file.text }
        : { title: file.filename, media_type: file.mime.split(";")[0]!.trim(), ...(/^text\//u.test(file.mime) ? { text: file.bytes.toString("utf8") } : { bytes: new Uint8Array(file.bytes) }) };
      return fileContentOf({ subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(artifact) }, revision: String(artifact.version), ...content });
    }),
    bindActionHandler(artifactsActions.subject, async (input, caller) => {
      const reference = parseArtifactSubjectId(input.subject_id);
      if (!reference) throw new ActionError("actions.input_invalid", "Artifact subject lacks a valid version UUID", { text_key: "common.error.invalid" });
      const artifact = await withLibraryBody(ports, requireArtifactAnalysisRecord(ports.artifacts.query.getArtifactVersion(ports.projectId, reference),
        { project_id: ports.projectId, reference }), caller);
      // A body that is not in the record (an owner's, or one the 成果库 keeps as bytes) is read as its owner shows it (a document as Markdown),
      // else as its JSON content; bytes have no text here.
      const kept = contentAssetOf(artifact) !== null && artifact.payload === null
        ? await ports.previewText?.(artifact, caller) ?? JSON.stringify(jsonBody(await bodyOf(ports, artifact, caller))) : undefined;
      const scope = { kind: "personal" as const, id: ports.projectId };
      // Edges in this project's ledger name this project or no project (Goals' input bindings name none).
      const currentProject = (project: string | null | undefined) => project == null || project === ports.projectId;
      const edges = ports.ledger.list({ actor_id: caller.actor_id, scope });
      const attached = edges.filter(edge => { const kind = linkKindOf(ports.linkKinds, edge); return kind !== null && !kind.proposal
        && edge.target.module === "artifacts" && edge.target.id === reference.version_uuid
        && currentProject(edge.target.project_id) && currentProject(edge.source.project_id) && edge.source.object_type !== undefined; })
        .map(edge => ({ kind: edge.source.object_type!, id: edge.source.id }));
      return artifactAnalysisContext(artifact, attached, { request: input, caller }, kept);
    }),
    bindSearchEntriesHandler(artifactsActions.searchEntries, async caller => {
      return Promise.all(newestReadable(ports).map(async (record): Promise<SearchEntry> => {
        // A version whose body cannot be handed over now (its owner's, or the 成果库's own in the store) is still found by its title.
        const content = contentAssetOf(record) ? await bodyOf(ports, record, caller).then(body => "json" in body ? body.json : null).catch(() => null) : record.payload;
        const summary = cutHead(payloadText(content, searchText(record.title), searchableFields(ports.searchableFields?.(record.artifact_type_id, record))).join("\n"), 4000);
        // The summary is searched text read out of the payload by rules this build owns, so the revision covers it: an index made by an
        // earlier build, with other rules, reads the entry again instead of keeping its old summary until the next version.
        return { subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) }, revision: searchRevisionOf([`${record.version}:${record.content_digest}`, summary]),
          // An imported document is read as its text, so its text is indexed and organized (specs/project-knowledge PMAT-14); other types keep their summary.
          title: record.title, summary, updated_at: record.created_at, content: record.artifact_type_id === DOCUMENT_ARTIFACT_TYPE ? "context" : "summary",
          open: { surface: "artifacts", id: artifactVersionPath(record) } };
      }));
    }),
    bindFileEntriesHandler(artifactsActions.fileEntries, () => {
      return newestReadable(ports).map(record => ({ subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) },
        revision: `${record.version}:${record.content_digest}`, title: record.title, folder: [ports.typeTitle?.(record.artifact_type_id, record) ?? record.artifact_type_id],
        media_type: record.media_type, size: record.size_bytes ?? null, updated_at: record.created_at, open: { surface: "artifacts", id: artifactVersionPath(record) } }));
    }),
    // The workbench directory: the newest readable version of each 成果, in the project's order; the page itself groups them by type.
    bindDirectoryListHandler(artifactsActions.directory, () => [{ rows: newestReadable(ports).map(record => ({ id: artifactVersionPath(record), title: record.title })) }]),
    // The one version asked for comes with its body when the 成果库 keeps it in the store, as an inline one does; the list never does.
    bindActionHandler(artifactsActions.browser, async (input, caller) => {
      ports.refreshKeptVersions?.();
      const view = readArtifactBrowser(ports.artifacts.query, ports.projectId, input.reference ?? null, input.supported_types);
      return { ...view, selected: await withLibraryBody(ports, view.selected, caller) };
    }),
    bindActionHandler(artifactsActions.read, async (input, caller) => {
      const selection = readArtifactSelection(ports.artifacts.query, ports.projectId, input.reference, input.supported_types);
      // Bodies as base64 are for a work-assets bundle (the person's export, carried by the continuity client over MCP): an Agent or a workflow
      // reads content as content, never a bundle's worth of base64 in its context.
      if (input.bytes_up_to !== undefined && (caller.audience === "agent" || caller.audience === "workflow")) {
        throw new ActionError("actions.forbidden", "Bundle bytes are read by people and MCP clients only", { text_key: "common.error.forbidden" });
      }
      if (input.bytes_up_to !== undefined) return { ...selection, ...await withKeptBytes(ports, selection.selected, caller, Math.min(input.bytes_up_to, WORK_ASSET_VERSION_MAX_BYTES)) };
      return { ...selection, selected: await (input.with_content ? withKeptContent : withLibraryBody)(ports, selection.selected, caller) };
    }),
    bindActionHandler(artifactsActions.export, async (input, caller) => ({ filename: `artifact-v${exportedVersionNumber(ports.artifacts.query, ports.projectId, input.reference)}.json`, mime: "application/json", content: exportArtifactVersion(await withKeptContent(ports, ports.artifacts.query.getArtifactVersion(ports.projectId, input.reference), caller)) })),
    bindActionHandler(artifactsActions.importFile, (input, caller) => ports.importDocument(input, caller)),
    bindActionHandler(artifactsActions.importExternal, (input, caller) => ports.importDocument(input, caller)),
    bindActionHandler(artifactsActions.importSources, async (_input, caller) => ({ sources: await ports.importSources(), offered: (await ports.importOffered?.(caller)) ?? [], connections: (await ports.importConnections?.()) ?? [] })),
    bindActionHandler(artifactsActions.subjectEmbeds, async (input, caller) => ({ embeds: await Promise.all(readSubjectArtifactEmbeds({ projectId: ports.projectId,
      subjectId: input.subject_id, artifacts: ports.artifacts.query, ledger: ports.ledger, linkKinds: ports.linkKinds, supportedTypes: input.supported_types })
      .map(embed => embed.relationship === "output" ? withDeliveredBody(ports, embed, caller) : embed)) })),
    bindActionHandler(artifactsActions.projectReference, (input, caller) => ports.openProjectReference(input, caller)),
    bindActionHandler(artifactsActions.pluginInputs, async input => ({ inputs: await ports.pluginInputs?.(requireUsable(ports, input.reference)) ?? [] })),
    bindActionHandler(artifactsActions.bindPluginInput, async (input, caller) => {
      const artifact = requireUsable(ports, input.reference);
      if (!ports.bindPluginInput) throw new ActionError("artifacts.unavailable", "No running plugin can bind the artifact input", { text_key: "workbench.artifacts.error.input-unavailable" });
      return { inputs: await ports.bindPluginInput(artifact, { plugin_id: input.plugin_id, port: input.port, restore: input.restore === true }, caller) };
    }),
    bindActionHandler(artifactsActions.links, async (input, caller) => {
      const edges = ports.ledger.list({ actor_id: caller.actor_id, scope: { kind: "personal", id: ports.projectId } }).filter(edge => edge.state === "active"
        && edge.target.module === "artifacts" && edge.target.id === input.reference.version_uuid);
      const references = edges.flatMap(edge => { const kind = linkKindOf(ports.linkKinds, edge); return kind === null ? [] : [{ edge, kind }]; });
      return { plugins: await referringPlugins(ports, references, caller), other: edges.length - references.length } satisfies ArtifactReferences;
    }),
    ...bindWorkflowContentHandlers(artifactsContentActions, {
      list: (request, caller) => {
        ports.refreshKeptVersions?.();
        return workflowStartPage(ports.artifacts.query.listArtifacts(ports.projectId, { availability: "available", lifecycle_state: "active" })
          .map(record => ({ item_id: artifactSubjectId(record), title: `${record.title} · v${record.version}`, caption: ports.typeTitle?.(record.artifact_type_id, record) ?? record.artifact_type_id, at: record.created_at })), request, 100, caller);
      },
      read: async ({ item_id }, caller) => {
        const reference = parseArtifactSubjectId(item_id);
        const record = reference ? ports.artifacts.query.getArtifactVersion(ports.projectId, reference) : null;
        if (!record || record.availability !== "available") throw new ActionError("actions.subject_unavailable", "Artifact version missing or unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
        const version = await withLibraryBody(ports, record, caller);
        const text = await ports.previewText?.(version, caller) ?? importedDocumentFile(version)?.text ?? null;
        return { title: record.title, body: text ?? record.title, url: artifactVersionPath(record), source: "成果库" };
      },
    }),
  ];
}

/** The number a version shows on its line, for the exported file's name; the export itself refuses a version that is not here. */
function exportedVersionNumber(query: ArtifactsQueryApi, projectId: string, reference: ArtifactReference): number | string {
  return query.getArtifactVersion(projectId, reference)?.version ?? reference.version_uuid;
}

/** The body of a version that keeps it as an asset, read for this caller. A body that cannot be read is an error, never empty content. */
async function bodyOf(ports: ArtifactActionPorts, record: ArtifactVersionRecord, caller: ActionCallContext, bytes = false): Promise<KeptContent> {
  if (!ports.keptContent || record.availability !== "available") throw bodyUnavailable(record);
  return ports.keptContent(record, caller, { bytes });
}

const bodyUnavailable = (record: ArtifactVersionRecord) => new ActionError("actions.subject_unavailable", "Artifact body unavailable",
  { text_key: isOwnerKeptVersion(record) ? "workbench.artifacts.error.owner-unavailable" : "workbench.artifacts.error.version-unavailable" });

/** A body's JSON. A body that is not JSON (a picture) has no text to read out of it here. */
function jsonBody(body: KeptContent): unknown {
  if ("json" in body) return body.json;
  throw new ActionError("actions.subject_unavailable", "Artifact body is not JSON", { text_key: "workbench.artifacts.error.text-required" });
}

/**
 * The record with its body, for a version the 成果库 keeps in the store itself (batch 111-3b): it reads as an inline one does. Bodies are read
 * here, at the one version asked for, never by the repository or a list. Any other version, and one that is unavailable, is answered as it is.
 */
async function withLibraryBody<R extends ArtifactVersionRecord | null>(ports: ArtifactActionPorts, record: R, caller: ActionCallContext): Promise<R> {
  if (!record || record.availability !== "available" || !isLibraryKeptVersion(record)) return record;
  // A body kept as bytes (restored from a bundle) is answered as an owner's of another media type is: the record, its bytes left where they are.
  const body = await bodyOf(ports, record, caller);
  return "json" in body ? { ...record, payload: body.json as ArtifactVersionRecord["payload"] } : record;
}

/**
 * A version an object delivered is shown with its text (an imported document linked to a Goal), so one whose body the 成果库 keeps itself comes
 * with it, read for the caller; an input shows only its title and state. A body that cannot be read now is said to be: that one embed's version
 * is unavailable, and the others are still shown.
 */
async function withDeliveredBody(ports: ArtifactActionPorts, embed: SubjectArtifactEmbed, caller: ActionCallContext): Promise<SubjectArtifactEmbed> {
  try { return { ...embed, view: { ...embed.view, selected: await withLibraryBody(ports, embed.view.selected, caller) } }; }
  catch (error) {
    caller.signal?.throwIfAborted();
    const compatibility = embed.view.compatibility;
    if (!compatibility || !(error instanceof ActionError)) throw error;
    return { ...embed, view: { ...embed.view, compatibility: { ...compatibility, consumable: false, reason: "artifact_unavailable" } } };
  }
}

/** The same, and for a version its owner keeps itself, its JSON content as well; one of another media type is answered as it is. */
async function withKeptContent<R extends ArtifactVersionRecord | null>(ports: ArtifactActionPorts, record: R, caller: ActionCallContext): Promise<R> {
  if (!record || !isOwnerKeptVersion(record) || record.availability !== "available" || record.media_type !== "application/json") return withLibraryBody(ports, record, caller);
  return { ...record, payload: jsonBody(await bodyOf(ports, record, caller)) as ArtifactVersionRecord["payload"] };
}

/**
 * The version as a work-assets bundle takes it (`bytes_up_to`): with its JSON body, and as base64 a body that is not JSON and the original an
 * imported file keeps beside its body, when the version's bytes (its body's size, and that original's) are no more than `limit`. Otherwise no body
 * comes back at all, only how many bytes it takes; an inline body counts the same. A version with no body to give (unavailable) is answered as it is.
 */
async function withKeptBytes(ports: ArtifactActionPorts, record: ArtifactVersionRecord | null, caller: ActionCallContext, limit: number):
  Promise<Pick<ArtifactReadView, "selected" | "content_base64" | "original_base64" | "withheld_bytes">> {
  const kept = record !== null && record.availability === "available" && contentAssetOf(record) !== null;
  if (!record || (!kept && record.payload === null)) return { selected: record };
  const withheld = (bytes: number) => ({ selected: { ...record, payload: null }, withheld_bytes: bytes });
  if (record.size_bytes > limit) return withheld(record.size_bytes);
  if (!kept) return { selected: record };
  const body = await bodyOf(ports, record, caller, true);
  if (!("json" in body)) {
    if (!body.bytes) throw bodyUnavailable(record);
    return { selected: record, content_base64: Buffer.from(body.bytes).toString("base64") };
  }
  const selected = { ...record, payload: body.json as ArtifactVersionRecord["payload"] };
  const original = isLibraryKeptVersion(record) && record.artifact_type_id === DOCUMENT_ARTIFACT_TYPE ? keptOriginalOf(body.json, () => bodyUnavailable(record)) : null;
  if (!original) return { selected };
  if (record.size_bytes + original.size_bytes > limit) return withheld(record.size_bytes + original.size_bytes);
  if (!ports.keptOriginal) throw bodyUnavailable(record);
  return { selected, original_base64: Buffer.from(await ports.keptOriginal(record, original, caller)).toString("base64") };
}
