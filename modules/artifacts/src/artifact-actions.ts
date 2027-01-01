import { ARTIFACT_FILE_IMPORT_ACTION, ARTIFACT_REFERENCE_SCHEMA, ARTIFACT_SUBJECT_KIND, artifactSubjectId, IMPORTED_DOCUMENT_SCHEMA_VERSION, importedDocumentFile, parseArtifactSubjectId, WORK_ASSET_VERSION_MAX_BYTES, type ArtifactReference, type ArtifactsApplicationApi, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ContextAccess, ContextEdge, ContextEdgeQuery, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ActionError, bindActionHandler, bindWorkflowContentHandlers, defineArtifactPreviewAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkflowContentActions, fileContentOf, searchRevisionOf, searchText, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type InferActionInput, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { OWNED_TEXT_REF_SCHEMA, type OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { arraySchema as array, bindDirectoryListHandler, bindFileEntriesHandler, bindSearchEntriesHandler, createActionDefinition, onlyTakesBack, nullableSchema as nullable, objectSchema as object, withResultItems, workflowStartPage, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { consumerTypes, externalImportInput, fileImportInput, id, projectReferenceInput, record, reference, text, version, type ArtifactExternalImport, type ArtifactFileImport, type ArtifactProjectReferenceInput } from "./action-schema.js";
import { artifactAnalysisContext, artifactVersionPath, exportArtifactVersion, importedFileOf, readArtifactBrowser, readArtifactSelection, readSubjectArtifactEmbeds, requireArtifactAnalysisRecord, type ArtifactBrowserView, type SubjectArtifactEmbed } from "./artifact-browser.js";
import { ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_TITLE, DOCUMENT_ARTIFACT_TYPE, linkKindOf, projectArtifactLink, type ArtifactLinkKind, type ArtifactLinkKinds } from "./artifact-provider.js";
import { artifactsErrors } from "./errors.js";
import { isLibraryKeptVersion, keptOriginalOf, type KeptOriginal } from "./library-bodies.js";
import { contentAssetOf, isOwnerKeptVersion } from "./registration.js";

export type { ArtifactExternalImport, ArtifactFileImport } from "./action-schema.js";

const selection = { selected: nullable(record), requested: nullable(reference), compatibility: nullable(object({ artifact: reference,
  consumable: { type: "boolean" }, reason: { enum: ["compatible_consumer", "consumer_missing", "artifact_unavailable", "artifact_archived"] } })) };
const browser = object({ versions: array(record), ...selection });
const imported = object({ version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid, artifact_id: id, version, title: text, reused: { type: "boolean" }, url: text, warnings: array(OWNED_TEXT_REF_SCHEMA), text_available: { type: "boolean" }, made_version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid },
  ["version_uuid", "artifact_id", "version", "title", "reused", "url", "warnings", "text_available"]);
const read = ["artifacts:read"], write = [...read, "artifacts:write"];
const subject = defineSubjectContextAction("artifacts.subject.read", ARTIFACT_SUBJECT_KIND, "pinned artifact", read);

export interface ArtifactImportResult {
  version_uuid: string; artifact_id: string; version: number; title: string; reused: boolean; url: string; warnings: OwnedTextRef[];
  /** Whether the saved or reused version contains readable text. Saving an original alone does not imply successful extraction. */
  text_available: boolean;
  /** The version this import made, which `artifacts.import.discard` takes back; absent when an identical one was reused. */
  made_version_uuid?: string;
}

const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S,
  output: ActionSchema, permissions = read, scheduling?: ActionDefinition["action"]["scheduling"]) =>
  createActionDefinition<InferActionInput<S>, O>(`artifacts.${name}`, operation, {
    title, description, ...(scheduling ? { scheduling } : {}), audiences: ["user", "agent", "workflow", "mcp"],
    permissions, subject_kinds: ["artifact"], input_schema: input, output_schema: output,
  });
/** It reads the one version its `reference` names. */
const ofVersion = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, input_subject: { id: "reference.version_uuid" } } });
const discardable = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, undo: { capability_id: "artifacts.import.discard", input: { version_uuid: "made_version_uuid" } } } });
const onlyPeople = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, audiences: ["user"] } });

/** A plugin input port that takes this version's type and what it reads now. */
export interface ArtifactPluginInput { plugin_id: string; plugin_title: string; port: string; source: "this" | "another-version" | "plugin" | "none"; source_title: string | null }
const bindInput = object({ reference, plugin_id: id, port: id, restore: { type: "boolean" } }, ["reference", "plugin_id", "port"]);
const pluginInputsOutput = object({ inputs: array(object({ plugin_id: text, plugin_title: text, port: text,
  source: { enum: ["this", "another-version", "plugin", "none"] }, source_title: nullable(text) })) });
const searchEntries = defineSearchEntriesAction("artifacts.search.entries", [{ kind: ARTIFACT_SUBJECT_KIND, title: "Artifact", title_text: { key: "workbench.object-kind.artifact" }, surface: "artifacts", glyph: "package", watchable: true }], "project artifacts", read);
const fileEntries = defineFileEntriesAction("artifacts.files.entries", [{ kind: ARTIFACT_SUBJECT_KIND, title: "Artifacts", surface: "artifacts" }], "项目成果", read);

const SEARCHABLE_FIELDS: ReadonlySet<string> = new Set(["title", "name", "text", "content", "body", "filename", "description", "summary", "caption", "label", "heading", "notes", "markdown", "cells"]);
function searchableFields(declared: readonly string[] | undefined): ReadonlySet<string> {
  return declared?.length ? new Set([...SEARCHABLE_FIELDS, ...declared]) : SEARCHABLE_FIELDS;
}
function payloadText(value: unknown, title: string, fields: ReadonlySet<string>, field = "", out: string[] = [], budget = { left: 4000 }): string[] {
  if (budget.left <= 0 || value == null) return out;
  if (typeof value === "string") {
    if (!fields.has(field)) return out;
    const found = searchText(value, budget.left);
    if (found && found !== title) { out.push(found); budget.left -= found.length; }
  } else if (Array.isArray(value)) for (const item of value) payloadText(item, title, fields, field, out, budget);
  else if (typeof value === "object") for (const [key, item] of Object.entries(value)) payloadText(item, title, fields, field === "cells" ? field : key, out, budget);
  return out;
}

export const artifactsActions = {
  preview: defineArtifactPreviewAction("artifacts.documents.preview", "imported file", read),
  subject,
  searchEntries,
  fileEntries,
  directory: defineDirectoryListAction("artifacts.directory.list", read),
  browser: ofVersion(withResultItems(define<ArtifactBrowserView>()("browse", "浏览项目成果", "List version details for the project. When a version is selected, include its library-held JSON body if available.", "query",
    object({ reference: nullable(reference), supported_types: consumerTypes }, []), browser), { list: "versions", id: "version_uuid", title: "title" })),
  read: ofVersion(define<ArtifactReadView>()("read", "读取固定成果版本", "Read the exact version and check compatibility. Set with_content to include plugin-held JSON. Only users and MCP clients may set bytes_up_to (capped at 96 MiB) to request binary content and stored originals in base64 as well. If the version exceeds that limit, withheld_bytes reports its size and the body is omitted.", "query",
    object({ reference, supported_types: consumerTypes, with_content: { type: "boolean" }, bytes_up_to: { type: "integer", minimum: 0 } }, ["reference"]),
    object({ ...selection, content_base64: text, original_base64: text, withheld_bytes: { type: "integer", minimum: 0 } }, ["selected", "requested", "compatibility"]))),
  export: ofVersion(define<{ filename: string; mime: string; content: string }>()("export", "导出成果版本", "Export the original artifact record as JSON. Leave versions and publication status unchanged.", "query", object({ reference }), object({ filename: text, mime: text, content: text }))),
  importFile: { ...ARTIFACT_FILE_IMPORT_ACTION, ...discardable(define<ArtifactImportResult>()("import.file", "导入本地文件", "Save a local file as a personal artifact. Check text_available and warnings for extraction results. Audio and video are stored without transcription. Inline originals are limited to 6 MB. The host stores larger originals separately. Unchanged imports may reuse the latest active, available version from the same source.", "local_write",
    fileImportInput, imported, write, "concurrent")) },
  importExternal: discardable(define<ArtifactImportResult>()("import.external", "导入外部文档", "Read a link through a document account connected to this Home and save a personal snapshot. No writeback or automatic sync.", "local_write",
    externalImportInput, imported, [...write, "connectors:document:read", PLUGIN_CONNECTIONS_PERMISSION], "concurrent")),
  discardImport: onlyTakesBack(define<{ version_uuid: string }>()("import.discard", "撤销导入", "Take back an import with the made_version_uuid it returned: that version is archived and no longer offered. Refused when a newer version replaced it or something links to it.", "local_write",
    object({ version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid }), object({ version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid }), write)),
  importSources: define<{ sources: Record<string, boolean>; offered: ArtifactDocumentSourceOffer[]; connections: ConnectorConnectionView[] }>()("import.sources", "文档来源连接状态", "Check connection status for supported document import sources without returning credentials.", "query", object({}), object({ sources: { type: "object", additionalProperties: { type: "boolean" } }, offered: array(object({ source: text, service_id: text, plugin_id: id, label_ref: OWNED_TEXT_REF_SCHEMA, problem: object({ code: text, text_key: text, reason: text }) }, ["source", "service_id", "plugin_id", "label_ref"])), connections: array({ type: "object", additionalProperties: true }) })),
  subjectEmbeds: onlyPeople(define<{ embeds: SubjectArtifactEmbed[] }>()("subject.embeds", "读取对象的成果引用", "Read explicit artifact ledger links for the plugin object, including input, output and pinned versions. proposal marks a link the person has not confirmed. Retain invalid references and never infer links.", "query", object({ subject_id: id, supported_types: consumerTypes }, ["subject_id"]),
    object({ embeds: array(object({ relationship: { enum: ["input", "output"] }, proposal: { type: "boolean" }, view: browser })) }))),
  links: ofVersion(define<ArtifactReferences>()("links", "这一版被谁引用", "Group links by the plugin that declares each link type. List objects in this project using the version as input or output, including proposals, and count other references. If incomplete is true, some references could not be checked. Read only.",
    "query", object({ reference }), object({ plugins: array(object({ plugin_id: id, plugin_title: text, objects: array(object({ id, title: text,
      role: { enum: ["input", "output"] }, proposal: { type: "boolean" }, open: object({ surface: id, id }) })) })), other: { type: "integer", minimum: 0 }, incomplete: { const: true } }, ["plugins", "other"]),
    read)),
  pluginInputs: ofVersion(define<{ inputs: ArtifactPluginInput[] }>()("plugin_inputs", "可以接这一版的插件输入",
    "List input ports of enabled plugins that accept this revision's type and what each currently reads. Do not change bindings.", "query", object({ reference }), pluginInputsOutput)),
  bindPluginInput: onlyPeople(define<{ inputs: ArtifactPluginInput[] }>()("plugin_inputs.bind",
    "把这一版交给插件的输入", "Pin the plugin input to this version. Set restore to remove the pin. The input may then use a default source or have no source.", "local_write",
    bindInput, pluginInputsOutput, write)),
  projectReference: define<{ filename: string; content_base64: string }>()("references.open", "打开项目结果引用", "Use the restricted reader to open a project:// or relative reference within the current workspace. A caller-supplied root directory is not accepted.", "query",
    projectReferenceInput, object({ filename: text, content_base64: text }), [...read, "workspace:read"]),
};

/**
 * The 成果库 as a producer that is part of the Host: the imported-file type it writes and the preview action that type names.
 */
export const ARTIFACTS_HOST_PRODUCER: {
  readonly plugin_id: string;
  readonly name: string;
  readonly produces: PluginManifest["artifacts"]["produces"];
  readonly actions: readonly ActionDefinition[];
} = {
  plugin_id: ARTIFACTS_PLUGIN_ID,
  name: ARTIFACTS_PROVIDER_TITLE,
  produces: [{ artifact_type_id: DOCUMENT_ARTIFACT_TYPE, schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION, title: "Imported file",
    preview: { capability_id: artifactsActions.preview.capability_id } }],
  actions: [artifactsActions.preview],
};

export interface ArtifactProjectReferencePorts {
  /** Host supplies the bounded, project-contained text reader. */
  readonly readProjectReference: (projectRoot: string, reference: string) => { readonly content: Uint8Array; readonly fileName: string };
}

/** Opens a `project://` reference in the project's current workspace; it does not register an Artifact version. */
export function openArtifactProjectReference(
  ports: ArtifactProjectReferencePorts,
  input: ArtifactProjectReferenceInput & { readonly projectRoot?: string },
): { readonly content: Uint8Array; readonly fileName: string } {
  if (!input.projectRoot) throw artifactsErrors.workspace_unconfirmed("No confirmed workspace for the project reference", { key: "workbench.artifacts.error.workspace-missing" });
  const opened = ports.readProjectReference(input.projectRoot, input.reference);
  return { content: opened.content, fileName: opened.fileName };
}

const artifactsContentActions = defineWorkflowContentActions({ id: "artifacts", title: "Artifacts", icon: "package", receive: false,
  subject_kind: ARTIFACT_SUBJECT_KIND, read_permissions: read, write_permissions: read });
export const ARTIFACT_ACTIONS: readonly ActionDefinition[] = [...Object.values(artifactsActions), ...Object.values(artifactsContentActions)];
export const ARTIFACT_ACTION_PERMISSIONS = [...new Set(ARTIFACT_ACTIONS.flatMap(value => value.action.permissions))];

export interface ArtifactDocumentSourceOffer {
  source: string; service_id: string; plugin_id: string; label_ref: OwnedTextRef;
  problem?: { code: string; text_key: string; reason: string };
}

export type ArtifactReadView = Omit<ArtifactBrowserView, "versions"> & { content_base64?: string; original_base64?: string; withheld_bytes?: number };
export type KeptContent = { readonly json: unknown } | { readonly media_type: string; readonly bytes: Uint8Array | null };

export interface ArtifactActionPorts {
  projectId: string;
  artifacts: ArtifactsApplicationApi;
  ledger: Pick<ContextLedgerApi["query"], "get" | "history"> & {
    list(access: ContextAccess, query?: ContextEdgeQuery, onIncomplete?: () => void): ContextEdge[];
  };
  linkKinds?: ArtifactLinkKinds;
  refreshKeptVersions?(): void;
  importDocument(input: ArtifactFileImport | ArtifactExternalImport, caller: ActionExecutionContext): Promise<ArtifactImportResult>;
  importSources(): Record<string, boolean> | Promise<Record<string, boolean>>;
  importOffered?(caller?: ActionExecutionContext): ArtifactDocumentSourceOffer[] | Promise<ArtifactDocumentSourceOffer[]>;
  importConnections?(): ConnectorConnectionView[] | Promise<ConnectorConnectionView[]>;
  openProjectReference(input: ArtifactProjectReferenceInput, caller?: ActionExecutionContext): Promise<{ filename: string; content_base64: string }>;
  linkSubjects?(pluginId: string, ids: readonly string[], caller: ActionExecutionContext): Promise<ReadonlyMap<string, ArtifactLinkSubjectView>>;
  typeTitle?(artifactTypeId: string, record: ArtifactVersionRecord): string | null;
  searchableFields?(artifactTypeId: string, record: ArtifactVersionRecord): readonly string[] | undefined;
  previewText?(artifact: ArtifactVersionRecord, caller: ActionExecutionContext): Promise<string | null>;
  keptContent?(artifact: ArtifactVersionRecord, caller: ActionCallContext, read?: { readonly bytes: boolean }): Promise<KeptContent>;
  keptOriginal?(artifact: ArtifactVersionRecord, original: KeptOriginal, caller: ActionCallContext): Promise<Uint8Array>;
  pluginInputs?(artifact: ArtifactVersionRecord): Promise<ArtifactPluginInput[]>;
  bindPluginInput?(artifact: ArtifactVersionRecord, input: Required<Omit<InferActionInput<typeof bindInput>, "reference">>, caller: ActionExecutionContext): Promise<ArtifactPluginInput[]>;
}

export interface ArtifactLinkSubjectView { title: string; open: { surface: string; id: string } }
export interface ArtifactReferences {
  /** A source could not be read. The references returned here are only the ones already confirmed. */
  incomplete?: true;
  plugins: Array<{ plugin_id: string; plugin_title: string; objects: Array<{ id: string; title: string; role: "input" | "output"; proposal: boolean; open: { surface: string; id: string } }> }>;
  other: number;
}

function requireUsable(ports: ArtifactActionPorts, reference: ArtifactReference): ArtifactVersionRecord {
  const artifact = ports.artifacts.query.getArtifactVersion(ports.projectId, reference);
  if (!artifact || artifact.availability !== "available" || artifact.lifecycle_state === "archived") {
    throw new ActionError("actions.subject_unavailable", "Artifact version missing or unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
  }
  return artifact;
}

async function referringPlugins(
  ports: ArtifactActionPorts,
  references: ReadonlyArray<{ edge: { source: { id: string } }; kind: ArtifactLinkKind }>,
  caller: ActionExecutionContext,
): Promise<ArtifactReferences["plugins"]> {
  const byPlugin = new Map<string, { title: string; rows: Array<(typeof references)[number]> }>();
  for (const row of references) {
    const group = byPlugin.get(row.kind.plugin_id);
    if (group) group.rows.push(row);
    else byPlugin.set(row.kind.plugin_id, { title: row.kind.plugin_title, rows: [row] });
  }
  const groups = await Promise.all([...byPlugin].map(async ([pluginId, group]) => {
    const ids = [...new Set(group.rows.map(row => row.edge.source.id))], named = new Map<string, ArtifactLinkSubjectView>();
    for (let start = 0; start < ids.length; start += 200) {
      const batch = ids.slice(start, start + 200);
      const answer = await ports.linkSubjects?.(pluginId, batch, caller).catch((error: unknown) => {
        throw new ActionError("artifacts.link_subjects_failed", "Failed to read artifact link labels", { text_key: "common.error.internal", kind: "internal", details: { plugin_id: pluginId }, cause: error });
      });
      for (const itemId of batch) { const found = answer?.get(itemId); if (found) named.set(itemId, found); }
    }
    const objects = group.rows.map(({ edge, kind }) => {
      const found = named.get(edge.source.id), own = { surface: kind.surface, id: edge.source.id };
      return { id: edge.source.id, title: found?.title ?? edge.source.id, role: kind.role, proposal: kind.proposal, open: found?.open.surface === kind.surface ? found.open : own };
    });
    return { plugin_id: pluginId, plugin_title: group.title, objects: objects.sort((a, b) => a.title.localeCompare(b.title)) };
  }));
  return groups.sort((a, b) => a.plugin_title.localeCompare(b.plugin_title));
}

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
    bindActionHandler(artifactsActions.preview, async (input, caller) => {
      const given = input.artifact;
      if (given?.artifact_type_id !== DOCUMENT_ARTIFACT_TYPE) throw new ActionError("actions.input_invalid", "Version type does not match the previewer", { text_key: "workbench.artifacts.error.preview-type" });
      const artifact = given.payload === null && isLibraryKeptVersion(given)
        ? await withLibraryBody(ports, ports.artifacts.query.getArtifactVersion(ports.projectId, { version_uuid: given.version_uuid }), caller) : given;
      const file = importedFileOf(artifact);
      if (!artifact || !file) throw new ActionError("artifacts.unavailable", "Artifact file unavailable", { text_key: "workbench.artifacts.error.version-unavailable" });
      const content = file.stored ? { title: file.filename, media_type: "text/plain", text: file.text }
        : { title: file.filename, media_type: file.mime.split(";")[0]!.trim(), ...(/^text\//u.test(file.mime) ? { text: file.bytes.toString("utf8") } : { bytes: new Uint8Array(file.bytes) }) };
      return fileContentOf({ subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(artifact) }, revision: String(artifact.version), ...content });
    }),
    bindActionHandler(artifactsActions.subject, async (input, caller) => {
      const reference = parseArtifactSubjectId(input.subject_id);
      if (!reference) throw new ActionError("actions.input_invalid", "Artifact subject lacks a valid version UUID", { text_key: "common.error.invalid" });
      const artifact = await withLibraryBody(ports, requireArtifactAnalysisRecord(ports.artifacts.query.getArtifactVersion(ports.projectId, reference),
        { project_id: ports.projectId, reference }), caller);
      const kept = contentAssetOf(artifact) !== null && artifact.payload === null
        ? await ports.previewText?.(artifact, caller) ?? JSON.stringify(jsonBody(await bodyOf(ports, artifact, caller))) : undefined;
      const scope = { kind: "personal" as const, id: ports.projectId };
      let edges: ReturnType<typeof ports.ledger.list> | null;
      // The version itself is still there to read when what links to it is not.
      try { edges = ports.ledger.list({ actor_id: caller.actor_id, scope }); }
      catch (error) { if (!(error instanceof ActionError) || error.code !== "artifacts.links_unread") throw error; edges = null; }
      const attached = edges?.filter(edge => { const kind = linkKindOf(ports.linkKinds, edge); return kind !== null && !kind.proposal
        && projectArtifactLink(edge, ports.projectId) && edge.target.id === reference.version_uuid && edge.source.object_type !== undefined; })
        .map(edge => ({ kind: edge.source.object_type!, id: edge.source.id }));
      return artifactAnalysisContext(artifact, attached ?? null, { request: input, caller }, kept);
    }),
    bindSearchEntriesHandler(artifactsActions.searchEntries, async caller => {
      return Promise.all(newestReadable(ports).map(async (record): Promise<SearchEntry> => {
        const content = contentAssetOf(record) ? await bodyOf(ports, record, caller).then(body => "json" in body ? body.json : null).catch(() => null) : null;
        const summary = cutHead(payloadText(content, searchText(record.title), searchableFields(ports.searchableFields?.(record.artifact_type_id, record))).join("\n"), 4000);
        return { subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) }, revision: searchRevisionOf([`${record.version}:${record.content_digest}`, summary]),
          title: record.title, summary, updated_at: record.created_at, content: record.artifact_type_id === DOCUMENT_ARTIFACT_TYPE ? "context" : "summary",
          open: { surface: "artifacts", id: artifactVersionPath(record) } };
      }));
    }),
    bindFileEntriesHandler(artifactsActions.fileEntries, () => {
      return newestReadable(ports).map(record => ({ subject: { kind: ARTIFACT_SUBJECT_KIND, id: artifactSubjectId(record) },
        revision: `${record.version}:${record.content_digest}`, title: record.title, folder: [ports.typeTitle?.(record.artifact_type_id, record) ?? record.artifact_type_id],
        media_type: record.media_type, size: record.size_bytes ?? null, updated_at: record.created_at, open: { surface: "artifacts", id: artifactVersionPath(record) } }));
    }),
    bindDirectoryListHandler(artifactsActions.directory, () => [{ rows: newestReadable(ports).map(record => ({ id: artifactVersionPath(record), title: record.title })) }]),
    bindActionHandler(artifactsActions.browser, async (input, caller) => {
      ports.refreshKeptVersions?.();
      const view = readArtifactBrowser(ports.artifacts.query, ports.projectId, input.reference ?? null, input.supported_types);
      return { ...view, selected: await withLibraryBody(ports, view.selected, caller) };
    }),
    bindActionHandler(artifactsActions.read, async (input, caller) => {
      const selection = readArtifactSelection(ports.artifacts.query, ports.projectId, input.reference, input.supported_types);
      if (input.bytes_up_to !== undefined && (caller.audience === "agent" || caller.audience === "workflow")) {
        throw new ActionError("actions.forbidden", "Bundle bytes are read by people and MCP clients only", { text_key: "common.error.forbidden" });
      }
      if (input.bytes_up_to !== undefined) return { ...selection, ...await withKeptBytes(ports, selection.selected, caller, Math.min(input.bytes_up_to, WORK_ASSET_VERSION_MAX_BYTES)) };
      return { ...selection, selected: await (input.with_content ? withKeptContent : withLibraryBody)(ports, selection.selected, caller) };
    }),
    bindActionHandler(artifactsActions.export, async (input, caller) => {
      const record = ports.artifacts.query.getArtifactVersion(ports.projectId, input.reference);
      return { filename: `artifact-v${record?.version ?? input.reference.version_uuid}.json`, mime: "application/json", content: exportArtifactVersion(await withKeptContent(ports, record, caller)) };
    }),
    bindActionHandler(artifactsActions.importFile, (input, caller) => ports.importDocument(input, caller)),
    bindActionHandler(artifactsActions.importExternal, (input, caller) => ports.importDocument(input, caller)),
    bindActionHandler(artifactsActions.discardImport, ({ version_uuid }, caller) => {
      const artifact = requireUsable(ports, { version_uuid });
      if (artifact.artifact_type_id !== DOCUMENT_ARTIFACT_TYPE) throw new ActionError("actions.input_invalid", "The version was not imported", { text_key: "common.error.invalid" });
      const linked = ports.ledger.list({ actor_id: caller.actor_id, scope: { kind: "personal", id: ports.projectId } })
        .some(edge => edge.state === "active" && edge.target.module === "artifacts" && edge.target.id === version_uuid);
      if (linked || ports.artifacts.query.latestArtifactVersion(ports.projectId, artifact.artifact_id)?.version_uuid !== version_uuid) {
        throw artifactsErrors.import_changed("The imported version was replaced or is linked", { key: "workbench.artifacts.error.import-changed" });
      }
      // Every personal version of the library is its owner's, whichever AI imported it for them.
      ports.artifacts.commands.archiveVersion({ project_id: ports.projectId, actor_id: artifact.owner_actor_id, version_uuid });
      return { version_uuid };
    }),
    bindActionHandler(artifactsActions.importSources, async (_input, caller) => ({ sources: await ports.importSources(), offered: (await ports.importOffered?.(caller)) ?? [], connections: (await ports.importConnections?.()) ?? [] })),
    bindActionHandler(artifactsActions.subjectEmbeds, async (input, caller) => ({ embeds: await Promise.all(readSubjectArtifactEmbeds({ projectId: ports.projectId,
      subjectId: input.subject_id, artifacts: ports.artifacts.query, ledger: ports.ledger, linkKinds: ports.linkKinds, supportedTypes: input.supported_types })
      .map(embed => embed.relationship === "output" && !embed.proposal ? withDeliveredBody(ports, embed, caller) : embed)) })),
    bindActionHandler(artifactsActions.projectReference, (input, caller) => ports.openProjectReference(input, caller)),
    bindActionHandler(artifactsActions.pluginInputs, async input => ({ inputs: await ports.pluginInputs?.(requireUsable(ports, input.reference)) ?? [] })),
    bindActionHandler(artifactsActions.bindPluginInput, async (input, caller) => {
      const artifact = requireUsable(ports, input.reference);
      if (!ports.bindPluginInput) throw new ActionError("artifacts.unavailable", "No running plugin can bind the artifact input", { text_key: "workbench.artifacts.error.input-unavailable" });
      return { inputs: await ports.bindPluginInput(artifact, { plugin_id: input.plugin_id, port: input.port, restore: input.restore === true }, caller) };
    }),
    bindActionHandler(artifactsActions.links, async (input, caller) => {
      let incomplete = false;
      const edges = ports.ledger.list({ actor_id: caller.actor_id, scope: { kind: "personal", id: ports.projectId } },
        undefined, () => { incomplete = true; }).filter(edge =>
        projectArtifactLink(edge, ports.projectId) && edge.target.id === input.reference.version_uuid);
      const references = edges.flatMap(edge => { const kind = linkKindOf(ports.linkKinds, edge); return kind === null ? [] : [{ edge, kind }]; });
      return { plugins: await referringPlugins(ports, references, caller), other: edges.length - references.length, ...(incomplete ? { incomplete: true as const } : {}) } satisfies ArtifactReferences;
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
        return { title: record.title, body: text ?? record.title, url: artifactVersionPath(record), source: tryUiText("workbench.artifacts.source-library") ?? "Artifacts" };
      },
    }),
  ];
}

async function bodyOf(ports: ArtifactActionPorts, record: ArtifactVersionRecord, caller: ActionCallContext, bytes = false): Promise<KeptContent> {
  if (!ports.keptContent || record.availability !== "available") throw bodyUnavailable(record);
  return ports.keptContent(record, caller, { bytes });
}

const bodyUnavailable = (record: ArtifactVersionRecord) => new ActionError("actions.subject_unavailable", "Artifact body unavailable",
  { text_key: isOwnerKeptVersion(record) ? "workbench.artifacts.error.owner-unavailable" : "workbench.artifacts.error.version-unavailable" });

function jsonBody(body: KeptContent): unknown {
  if ("json" in body) return body.json;
  throw new ActionError("actions.subject_unavailable", "Artifact body is not JSON", { text_key: "workbench.artifacts.error.text-required" });
}

async function withLibraryBody<R extends ArtifactVersionRecord | null>(ports: ArtifactActionPorts, record: R, caller: ActionCallContext): Promise<R> {
  if (!record || record.availability !== "available" || !isLibraryKeptVersion(record)) return record;
  const body = await bodyOf(ports, record, caller);
  return "json" in body ? { ...record, payload: body.json as ArtifactVersionRecord["payload"] } : record;
}

async function withDeliveredBody(ports: ArtifactActionPorts, embed: SubjectArtifactEmbed, caller: ActionCallContext): Promise<SubjectArtifactEmbed> {
  try { return { ...embed, view: { ...embed.view, selected: await withLibraryBody(ports, embed.view.selected, caller) } }; }
  catch (error) {
    caller.signal?.throwIfAborted();
    const compatibility = embed.view.compatibility;
    if (!compatibility || !(error instanceof ActionError)) throw error;
    return { ...embed, view: { ...embed.view, compatibility: { ...compatibility, consumable: false, reason: "artifact_unavailable" } } };
  }
}

async function withKeptContent<R extends ArtifactVersionRecord | null>(ports: ArtifactActionPorts, record: R, caller: ActionCallContext): Promise<R> {
  if (!record || !isOwnerKeptVersion(record) || record.availability !== "available" || record.media_type !== "application/json") return withLibraryBody(ports, record, caller);
  return { ...record, payload: jsonBody(await bodyOf(ports, record, caller)) as ArtifactVersionRecord["payload"] };
}

async function withKeptBytes(ports: ArtifactActionPorts, record: ArtifactVersionRecord | null, caller: ActionCallContext, limit: number):
  Promise<Pick<ArtifactReadView, "selected" | "content_base64" | "original_base64" | "withheld_bytes">> {
  if (!record || record.availability !== "available" || contentAssetOf(record) === null) return { selected: record };
  const withheld = (bytes: number) => ({ selected: { ...record, payload: null }, withheld_bytes: bytes });
  if (record.size_bytes > limit) return withheld(record.size_bytes);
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
