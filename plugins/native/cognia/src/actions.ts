import { OWN_SOURCES, ownSource, UNFILED } from "./filters.js";
import { ActionError, actionAvailabilityForCaller, actionAvailabilityReason, bindActionHandler, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, modelReadsAction, searchText, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type BoundActionClient, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginModelAvailability } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineDirectoryListAction, type DirectoryListSection } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, bindDirectoryListHandler, bindFileEntriesHandler, bindSearchEntriesHandler, createActionDefinition, definePublishedKind, nullableSchema as nullable, objectSchema as object, subjectContextPage, type ActionShape, withResultItems, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { COGNIA_MODEL_REQUIRED, generateCogniaDraft, type CogniaAiPorts, type CogniaDraftResult } from "./ai.js";
import { excerptOf } from "./content.js";
import type { CogniaStore, CogniaStores } from "./store.js";
import { COGNIA_LIMITS, COGNIA_PLUGIN_ID, SKIP_REASON, SOURCE_FORMAT, cogniaErrors, requireCognia, type Domain, type Draft, type DraftSummary, type ImportFile, type Material, type MaterialVersion, type Preview, type Receipt, type Recheck, type Source, type SourceKind } from "./types.js";

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1, maxLength: 500 } as const;
const integer = { type: "integer", minimum: 0 };
const revision = { type: "integer", minimum: 1 } as const;
const domainSchema = object({ id, name: text });
const kindSchema = { enum: ["obsidian", "llm-wiki", "markdown"] } as const;
const role = { enum: ["material", "wiki", "index", "log", "attachment"] };
const sourceSchema = object({ id, name: text, kind: kindSchema, locator: text, domain_id: nullable(id) });
const materialFields = { id, source_id: id, path: text, title: text, tags: array(text), aliases: array(text), domain_id: nullable(id), role, revision, hash: text, bytes: integer, updated_at: text, mime: text };
const edited = { type: "boolean" };
const materialSchema = object({ ...materialFields, body: text, frontmatter: text, edited }, [...Object.keys(materialFields), "body", "frontmatter"]);
const summarySchema = object({ ...materialFields, excerpt: text, edited }, [...Object.keys(materialFields), "excerpt"]);
const reference = object({ label: id, material_id: id, revision, title: text, path: text, body: text, changed: { const: true } }, ["label", "material_id", "revision", "title", "path", "body"]);
const draftRequired = { id, title: text, domain_id: nullable(id), mode: { enum: ["synthesize", "query"] }, saved_id: nullable(id), created_at: text };
const uncited = { type: "boolean" };
const answerFlagSchema = { json_invalid: { const: true }, truncated: { const: true } } as const;
const draftSummarySchema = object({ ...draftRequired, cited: integer, uncited, replaces: id, replaces_changed: { const: true }, ...answerFlagSchema }, [...Object.keys(draftRequired), "cited"]);
const draftSchema = object({ ...draftRequired, body: text, references: array(reference), uncited, replaces: id, replaces_changed: { const: true }, ...answerFlagSchema }, [...Object.keys(draftRequired), "body", "references"]);
const link = object({ target: text, label: text, status: { enum: ["resolved", "missing", "ambiguous", "external", "unsafe"] }, material_id: id }, ["target", "label", "status"]);
const detailFields = { material: materialSchema, current_revision: nullable(revision), outgoing: array(link), incoming: array(materialSchema), references: array(reference) };
const detailSchema = object({ ...detailFields, ...answerFlagSchema }, Object.keys(detailFields));
const skipReason = { enum: Object.values(SKIP_REASON) } as const;
const fileSchema = object({ path: { ...id, maxLength: 1000 }, data: text, reason: skipReason }, ["path"]);
const filesSchema = { ...array(fileSchema), maxItems: 1000 } as const;
const entrySchema = object({ path: text, status: { enum: ["new", "update", "unchanged", "kept", "skipped"] }, reason: skipReason, role, bytes: integer }, ["path", "status"]);
const previewSchema = object({ id, source: sourceSchema, entries: array(entrySchema), expires_at: integer,
  destination: object({ existing_source: { type: "boolean" }, domain_name: nullable(text) }) }, ["id", "source", "entries", "expires_at"]);
const receiptSchema = object({ id, source_id: id, added: integer, updated: integer, unchanged: integer, kept: integer, skipped: integer, material_ids: array(id), entries: array(entrySchema) });
const materialInput = { title: { ...text, minLength: 1, pattern: "\\S" }, body: { ...text, description: `Full material text, up to ${COGNIA_LIMITS.text_bytes} bytes in UTF-8.` }, domain_id: nullable(text) } as const;
const importFields = { kind: kindSchema, name: { ...text, minLength: 1 }, source_id: id, domain_id: nullable(text) } as const;
const readInput = object({ id, revision }, ["id"]);
const deleted = object({ deleted: { const: true }, title: text });
const pageFields = { page_size: { type: "integer", minimum: 1 }, cursor: { type: ["string", "null"] } } as const;
const filterFields = { domain_id: text, source_id: text } as const;
const workspaceInput = object({ ...pageFields, query: text, ...filterFields }, []);
export type Filters = InferActionInput<typeof workspaceInput>;
const searchInput = object({ ...pageFields, query: { ...id, pattern: "\\S" }, ...filterFields }, ["query"]);
const createMaterialInput = object(materialInput, ["title", "body"]);
export type CreateMaterialInput = InferActionInput<typeof createMaterialInput>;
const updateMaterialInput = object({ id, ...materialInput,
  read: { ...object({ title: text, body: text, domain_id: nullable(text),
    undo_merge: { const: true, description: "Only when undoing a merge. Supply the merged result as read to preserve later renames." } },
    ["title", "body", "domain_id"]), description: "The title, body and domain as you read them before editing." } }, ["id", "title", "body"]);
export type UpdateMaterialInput = InferActionInput<typeof updateMaterialInput>;
const previewInput = object({ ...importFields, files: filesSchema, locator: text }, ["kind", "name", "files"]);
export type ImportInput = InferActionInput<typeof previewInput>;
const aiFields = { question: { ...text, minLength: 1 }, domain_id: text } as const;
const synthesizeInput = { ...object({
  material_ids: { ...array(id), minItems: 1, uniqueItems: true },
  material_refs: { ...array(object({ id, revision })), minItems: 1, uniqueItems: true },
  replaces: { ...id, description: "A conclusion to write again from the materials it cites as they are now, with the question it answered. Its review draft becomes the conclusion's next version when adopted." },
  question: aiFields.question,
}, []), oneOf: [{ required: ["material_ids"] }, { required: ["material_refs"] }, { required: ["replaces"] }] } as const;
const queryInput = object(aiFields, ["question"]);
const materialVersion = { material_id: id, revision } as const;
const recheckSchema = object({ id, title: text, updated_at: text, sources: array(object({ ...materialVersion, title: text, current_revision: revision })) });
export type DraftInput = (InferActionInput<typeof synthesizeInput> & { mode: "synthesize" }) | (InferActionInput<typeof queryInput> & { mode: "query" });

const read = ["cognia:read"], write = [...read, "cognia:write"];
const pubPermissions = { read, write };
const domainPub = definePublishedKind<{ title: string }>({ ...pubPermissions, kind: "cognia_domain", artifact_type_id: "cognia.domain", title: "知识领域", title_text: { key: "cognia.domain.artifact" } });
const sourcePub = definePublishedKind<{ title: string; kind: SourceKind }>({ ...pubPermissions, kind: "cognia_source", artifact_type_id: "cognia.source", title: "来源", title_text: { key: "cognia.source.artifact" } });
const materialPub = definePublishedKind<{ title: string; body: string; attachment?: { data: string; extension: string; mime: string } }>({ ...pubPermissions, kind: "cognia_material", artifact_type_id: "cognia.material", title: "资料", title_text: { key: "cognia.material.artifact" } });
export const cogniaPublications = [domainPub, sourcePub, materialPub];

const savedRef = (id: string, title: string) => ({ surface: COGNIA_PLUGIN_ID, id, title });

function publicationHandlers(fixed: PluginFixedVersionsClient, stores: CogniaStores) {
  return [
    ...domainPub.bind(fixed, {
      snapshot: id => stores.read(store => {
        const record = store.domains().find(item => item.id === id);
        requireCognia(record, "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
        return { title: record.name };
      }),
      preview: value => ({ media_type: "text/plain", text: value.title }),
      save: (value, _caller, id) => stores.write(store => savedRef(id, store.createDomain(value.title, id).name)),
    }),
    ...sourcePub.bind(fixed, {
      snapshot: id => stores.read(store => { const record = store.userSource(id); return { title: record.name, kind: record.kind }; }),
      preview: value => ({ media_type: "text/plain", text: value.title + "\n" + SOURCE_FORMAT[value.kind] }),
      save: (value, _caller, id) => stores.write(store => savedRef(id, store.copySource(id, value.title, value.kind).name)),
    }),
    ...materialPub.bind(fixed, {
      snapshot: id => stores.read(store => {
        const { title, body, role, mime, path } = store.read(id);
        if (role !== "attachment") return { title, body };
        const data = store.download(id).bytes.toString("base64");
        return { title, body, attachment: { data, extension: path.slice(path.lastIndexOf(".")), mime } };
      }),
      preview: ({ body, attachment }) => attachment
        ? { media_type: attachment.mime, bytes: Buffer.from(attachment.data, "base64") }
        : { media_type: "text/markdown", text: body },
      save: ({ title, body, attachment }, _caller, id) => stores.write(store => savedRef(id, store.createMaterial({ title, body }, id, attachment).title)),
    }),
  ];
}

const searchKinds = [{ kind: "cognia_material", title: "Material", title_text: { key: "cognia.material.artifact" }, surface: COGNIA_PLUGIN_ID, watchable: true } as const];
const searchEntriesBase = defineSearchEntriesAction("cognia.search.entries", searchKinds, "Cognia materials", read, "project");
const subjectReaderBase = defineSubjectContextAction("cognia.subject.read", "cognia_material", "Cognia material", read, "project");
const cogniaSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...searchEntriesBase, action: { ...searchEntriesBase.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReaderBase, action: { ...subjectReaderBase.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): the person's knowledge by folder; previews read `subject`. */
  files: defineFileEntriesAction("cognia.files.entries", searchKinds, "Cognia materials", read, "project"),
};
/** A material's version as every reader, result and page names it. */
const revisionOf = (material: Material) => `${material.revision}:${material.hash}`;
const versioned = (material: Material) => ({ material, version: revisionOf(material) });
const titleOf = (material: Material) => material.title || material.path.split("/").at(-1) || material.id;
const searchEntryOf = (material: Material) => ({
  subject: { kind: "cognia_material", id: material.id }, revision: revisionOf(material), title: titleOf(material),
  updated_at: material.updated_at, open: { surface: COGNIA_PLUGIN_ID, id: material.id },
});
const textMaterials = (store: CogniaStore) => store.materials().filter(material => material.role !== "attachment");

function createCogniaSearchHandlers(withStore: <T>(run: (store: CogniaStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(cogniaSearchActions.entries, () => withStore(store => textMaterials(store).map(material => ({
      ...searchEntryOf(material), summary: searchText([...material.tags, ...material.aliases, material.path].join(" "), 600), content: "context" as const,
    })))),
    bindFileEntriesHandler(cogniaSearchActions.files, () => withStore(store => textMaterials(store).map(material => ({
      ...searchEntryOf(material), folder: material.path.split("/").slice(0, -1).filter(Boolean).slice(0, 32), media_type: "text/markdown", size: null,
    })))),
    bindActionHandler(cogniaSearchActions.subject, (input, caller) => withStore(store => {
      let material: Material;
      try { material = store.read(input.subject_id); }
      catch (error) {
        if (errorCode(error) === "cognia.not_found") throw cogniaErrors.not_found("Material not found", { key: "cognia.error.material-not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: "cognia_material", id: material.id }, revision: revisionOf(material), title: titleOf(material),
        content: material.role === "attachment" ? "" : material.body, open: { surface: COGNIA_PLUGIN_ID, id: material.id } }, input, caller);
    })),
  ];
}

const libraryTopics = ["view:cognia", "search"] as const;
const libraryOnly = ["view:cognia"] as const;
function writeTopics(name: string) {
  if (["import.preview", "import.directory_preview", "import.cancel"].includes(name)) return [];
  if (["material.create", "material.update", "material.delete", "draft.save", "import.commit", "source.delete", "domain.delete", "restore"].includes(name)) return libraryTopics;
  return libraryOnly;
}
/** Commands about a domain, a source, an import or a draft: none of these is a material, whatever id they are given or answer with. */
const ABOUT_NO_MATERIAL = new Set(["domain.create", "domain.update", "domain.delete", "source.update", "source.delete", "import.preview", "import.directory_preview", "import.commit", "import.cancel",
  "knowledge.synthesize", "knowledge.query", "draft.archive", "recheck.settle", "restore"]);
/** Commands that keep what they replaced: their answer names it as `undo_id`, absent when nothing changed. */
const UNDOABLE = new Set(["domain.create", "domain.update", "domain.delete", "source.update", "source.delete", "material.create", "material.update", "material.delete", "import.commit", "draft.save", "draft.archive"]);
/** An import preview is worked out from the files and can be made again; until it is committed the library is as it was. */
const NOTHING_TO_UNDO = new Set(["import.preview", "import.cancel"]);
const undoable = (output: ActionSchema): ActionSchema => ({ ...output, properties: { ...output.properties as ActionSchema, undo_id: id } });
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, permissions = operation === "query" ? read : write, concurrent = false, required_actions?: ActionDefinition["action"]["required_actions"], execution?: ActionDefinition["action"]["execution"], audiences: ActionDefinition["action"]["audiences"] = ["user", "workflow", "agent", "mcp"]) =>
  createActionDefinition<InferActionInput<S>, O>(`cognia.${name}`, operation, { title, description,
    ...(operation === "query" ? {} : { invalidates: writeTopics(name) }),
    ...(UNDOABLE.has(name) ? { undo: { capability_id: "cognia.restore", input: { undo_id: "undo_id" } }, ...(name === "domain.delete" || name === "source.delete" || name === "material.delete" ? { deletes: true as const } : {}) } : NOTHING_TO_UNDO.has(name) ? { nothing_to_undo: true as const } : {}),
    ...(name === "material.create" || name === "material.update" || name === "draft.save" ? { result_subject: { id: "material.id", revision: "version" } } : ABOUT_NO_MATERIAL.has(name) ? { result_subject: false as const } : {}),
    ...(operation === "query" && (input.properties as Readonly<Record<string, unknown>> | undefined)?.material_id ? { input_subject: { id: "material_id" } } : {}),
    ...(execution ? { execution } : {}), scope: "project", audiences, permissions, subject_kinds: ["cognia_material"], input_schema: input, output_schema: UNDOABLE.has(name) ? undoable(output) : output, ...(concurrent ? { scheduling: "concurrent" } : {}), ...(required_actions ? { required_actions } : {}) });

type Summary = Omit<Material, "body" | "frontmatter"> & { excerpt: string };
type Scan = { locator: string; name: string; files: ImportFile[] };
type Workspace = Page<Summary> & { context_complete: boolean; domains: readonly Domain[]; sources: readonly Source[]; drafts: readonly DraftSummary[]; ai_available: boolean; ai_runtime: string | null; ai_unavailable_reason: string | null; limits: typeof COGNIA_LIMITS };
const draftOutcome = object({ draft: draftSchema, raw_text: text, ...answerFlagSchema }, ["draft"]);

export const cogniaActions = {
  workspace: define<Workspace>()("workspace.get", "读取 Cognia 知识库", "Page through material summaries, domains, sources and review drafts. Keyword, domain and source filters apply to materials.", "query", workspaceInput, object({ items: array(summarySchema), next_cursor: pageFields.cursor, context_complete: { type: "boolean" }, domains: array(domainSchema), sources: array(sourceSchema), drafts: array(draftSummarySchema), ai_available: { type: "boolean" }, ai_runtime: nullable(text), ai_unavailable_reason: nullable(text), limits: object(Object.fromEntries(Object.keys(COGNIA_LIMITS).map(key => [key, integer]))) })),
  search: withResultItems(define<Page<Summary>>()("material.search", "搜索 Cognia 资料", "Search library materials by keyword, domain and source. Return a page of matching revisions and the first 600 characters of each body. No filesystem access.", "query", searchInput, object({ items: array(summarySchema), next_cursor: pageFields.cursor })), { list: "items", id: "id", title: "title" }),
  read: define<ReturnType<CogniaStore["detail"]>>()("material.get", "读取 Cognia 资料", "Read a material, its links and citations at the current or specified revision. A fixed revision remains readable after deletion.", "query", readInput, detailSchema),
  download: define<{ data: string; filename: string; mime: string }>()("material.download", "下载 Cognia 原始文件", "Read the original bytes of a material version as Base64 with its filename and MIME type. Treat the content as untrusted data.", "query", readInput, object({ data: text, filename: text, mime: text })),
  createDomain: define<{ domain: Domain }>()("domain.create", "新建知识领域", "Create a knowledge domain or return the existing one with the same name.", "local_write", object({ name: { ...text, minLength: 1 } }), object({ domain: domainSchema })),
  updateDomain: define<{ domain: Domain }>()("domain.update", "重命名知识领域", "Rename a knowledge domain and preserve its material references.", "local_write", object({ id, name: { ...text, minLength: 1 } }), object({ domain: domainSchema })),
  deleteDomain: define<{ deleted: true; title: string }>()("domain.delete", "删除知识领域", "Delete a domain, unclassify its materials, sources and drafts, and discard its pending import previews. Preserve fixed versions. cognia.restore takes this back within 30 days, without the previews.", "local_write", object({ id }), deleted),
  updateSource: define<{ source: Source }>()("source.update", "重命名导入来源", "Rename an import source. The built-in manual and knowledge sources cannot be renamed.", "local_write", object({ id, name: { ...text, minLength: 1 } }), object({ source: sourceSchema })),
  deleteSource: define<{ deleted: true; title: string }>()("source.delete", "删除导入来源", "Delete an import source, its current materials and pending previews. Preserve fixed versions used by citations. cognia.restore takes this back within 30 days, without the previews.", "local_write", object({ id }), deleted),
  createMaterial: define<{ material: Material; version: string }>()("material.create", "新建手工资料", "Create the first version of a manually entered text material in the library.", "local_write", createMaterialInput, object({ material: materialSchema, version: text })),
  updateMaterial: define<{ material: Material; previous: Material; version: string }>()("material.update", "修改知识资料", "Save the supplied text and return the previous version. With read, changes saved since then are merged. Where both sides changed the same lines, both are kept. An unchanged title or domain stays as stored. Set read.undo_merge only to undo a merge while keeping later renames. An undo that changes nothing returns the current version. Without read, the last write wins. Reimport preserves local edits.", "local_write", updateMaterialInput, object({ material: materialSchema, previous: materialSchema, version: text })),
  deleteMaterial: define<{ deleted: true; title: string }>()("material.delete", "删除当前资料", "Delete a current material. Existing references to fixed versions remain valid. cognia.restore takes this back within 30 days.", "local_write", object({ id }), deleted),
  preview: define<{ preview: Preview }>()("import.preview", "预览文件导入", "Validate uploaded Base64 files and save an import preview. The locator identifies the source and cannot grant access to a local path.", "local_write", previewInput, object({ preview: previewSchema })),
  scan: define<Scan>()("directory.scan", "读取已授权的本机资料目录", "Read files under a folder grant using a relative path. Skip symlinks, hidden entries and unsupported files, observing file and batch size limits.", "query", object({ grant_id: { ...id, maxLength: 200 }, path: { ...id, maxLength: 2000 } }, ["grant_id", "path"]), object({ locator: text, name: text, files: filesSchema }), ["directory:read"], true, undefined, undefined, ["user"]),
  previewDirectory: define<{ preview: Preview }>()("import.directory_preview", "预览已授权目录导入", "Read a relative path within an authorized folder and save an import preview. The locator only identifies the source. Import requires confirmation.", "local_write", object({ grant_id: { ...id, maxLength: 200 }, path: { ...id, maxLength: 2000 }, kind: kindSchema, locator: text, source_id: id, domain_id: nullable(text) }, ["grant_id", "path", "kind"]), object({ preview: previewSchema }), [...write, "directory:read"], true, [{ capability_id: "cognia.directory.scan", provider_id: COGNIA_PLUGIN_ID }, { capability_id: "cognia.import.preview", provider_id: COGNIA_PLUGIN_ID }], undefined, ["user"]),
  commit: define<{ receipt: Receipt }>()("import.commit", "确认资料导入", "Commit an import preview atomically. A retry returns the original receipt. A conflict prevents the entire import.", "local_write", object({ preview_id: id }), object({ receipt: receiptSchema })),
  cancel: define<{ cancelled: true }>()("import.cancel", "取消导入预览", "Discard an uncommitted preview. Already committed imports remain intact.", "local_write", object({ preview_id: id }), object({ cancelled: { const: true } })),
  synthesize: define<CogniaDraftResult>()("knowledge.synthesize", "整理知识资料", "Use a text model to organize the selected materials into a review draft. Pass either material_refs for fixed revisions or material_ids for current ones, or replaces alone to write a conclusion again with the question it answered. Keep uncited drafts for review. Saving to the library requires explicit adoption.", "local_write", synthesizeInput, draftOutcome, [...write, "model:invoke"], true, undefined, { cost: "metered" }),
  query: define<CogniaDraftResult>()("knowledge.query", "根据知识库回答问题", "Use a text model to select materials from the chosen domain and draft an answer from their fixed revisions. Stop after selection if none qualify. Keep answers without valid citations as uncited review drafts.", "local_write", queryInput, draftOutcome, [...write, "model:invoke"], true, undefined, { cost: "metered" }),
  draft: define<{ draft: Draft }>()("draft.get", "读取审阅草稿", "Read an unarchived review draft with its cited fixed versions, if any.", "query", object({ id }), object({ draft: draftSchema })),
  saveDraft: define<{ material: Material; version: string }>()("draft.save", "采纳知识草稿", "Adopt a reviewed draft as a library material, or as the next version of the conclusion it replaces. Repeating the save returns the existing material.", "local_write", object({ id }), object({ material: materialSchema, version: text })),
  archiveDraft: define<{ deleted: true }>()("draft.archive", "归档审阅草稿", "Remove a draft from the review list. Preserve adopted materials and their citations.", "local_write", object({ id }), deleted),
  restore: define<{ restored: true }>()("restore", "撤销对知识库的改动", "Take back one change of the library with the undo_id it returned: what it made goes, what it changed or deleted comes back. Refused as a whole when anything it touched changed since.", "local_write", object({ undo_id: id }), object({ restored: { const: true } })),
  rechecks: withResultItems(define<Page<Recheck>>()("recheck.list", "列出待核对的结论", "List conclusions whose cited materials have different text now, with the version each cites and the current one. Read both versions with material.get to see what changed. Nothing is changed.", "query",
    object({ material_id: id, ...pageFields }, []), object({ items: array(recheckSchema), next_cursor: pageFields.cursor })), { list: "items", id: "id", title: "title" }),
  settleRecheck: define<{ settled: boolean }>()("recheck.settle", "标记结论不受影响", "Record that the person looked at these material versions and the conclusion stands, or take that back. Text changed after them asks again.", "local_write",
    object({ id, seen: { ...array(object(materialVersion)), minItems: 1 }, settled: { type: "boolean" } }), object({ settled: { type: "boolean" } }), write, false, undefined, undefined, ["user"]),
  searchEntries: cogniaSearchActions.entries,
  directoryList: defineDirectoryListAction("cognia.directory.list", read),
  subject: cogniaSearchActions.subject,
  files: cogniaSearchActions.files,
};

export const COGNIA_ACTIONS: readonly ActionDefinition[] = [...Object.values(cogniaActions), ...cogniaPublications.flatMap(p => p.actions)];
export const COGNIA_ACTION_PERMISSIONS = [...new Set(COGNIA_ACTIONS.flatMap(definition => definition.action.permissions))];

export interface CogniaActionPorts extends CogniaStores {
  fixedVersions: PluginFixedVersionsClient;
  model(): CogniaAiPorts;
  ai(caller: ActionExecutionContext): CogniaAiPorts;
  actions: BoundActionClient;
  scan(grantId: string, path: string, signal?: AbortSignal): Promise<Scan>;
}

export function createCogniaActionHandlers(ports: CogniaActionPorts): ActionHandlerBinding[] {
  const model = (): PluginModelAvailability => {
    try {
      const ai = ports.model();
      return ai.availability ?? (ai.complete ? { available: true } : COGNIA_MODEL_REQUIRED);
    } catch { return COGNIA_MODEL_REQUIRED; }
  };
  const available = (caller: ActionCallContext) => actionAvailabilityForCaller(caller, model());
  const change = <T extends object>(run: (store: CogniaStore) => T) => ports.write(store => store.undoable(() => run(store)));
  const summarize = (material: Material, query?: string): Summary => { const { body, frontmatter: _, ...rest } = material; return { ...rest, excerpt: query === undefined ? cutCharacters(body, 600) : excerptOf(material, query) }; };
  return [
    ...publicationHandlers(ports.fixedVersions, ports),
    bindActionHandler(cogniaActions.workspace, (input, caller) => ports.read(store => {
      const ai = model(), page = store.workspacePage(input, input);
      // The page shows this field directly. A query without a page language must not display the diagnostic.
      const reason = !ai.available && ai.text_key && !modelReadsAction(caller)
        ? tryUiText(ai.text_key, ai.text_args) ?? null : actionAvailabilityReason(caller, ai);
      return { ...page, items: page.items.map(m => summarize(m, input.query ?? "")), ai_available: ai.available,
        ai_runtime: ai.runtime_label ?? null, ai_unavailable_reason: reason, limits: COGNIA_LIMITS };
    })),
    bindActionHandler(cogniaActions.search, input => ports.read(store => {
      const page = store.materialPage(input, input);
      return { ...page, items: page.items.map(m => summarize(m)) };
    })),
    bindActionHandler(cogniaActions.read, input => ports.read(store => store.detail(input.id, input.revision))),
    bindActionHandler(cogniaActions.download, input => ports.read(store => { const { material, bytes } = store.download(input.id, input.revision); return { data: bytes.toString("base64"), filename: material.path.split("/").at(-1) ?? "material", mime: material.mime }; })),
    bindActionHandler(cogniaActions.createDomain, (input) => change(store => ({ domain: store.createDomain(input.name) }))),
    bindActionHandler(cogniaActions.updateDomain, (input) => change(store => ({ domain: store.renameDomain(input.id, input.name) }))),
    bindActionHandler(cogniaActions.deleteDomain, (input) => change(store => { const title = store.domains().find(({ id }) => id === input.id)?.name ?? ""; store.deleteDomain(input.id); return { deleted: true as const, title }; })),
    bindActionHandler(cogniaActions.updateSource, (input) => change(store => ({ source: store.renameSource(input.id, input.name) }))),
    bindActionHandler(cogniaActions.deleteSource, (input) => change(store => { const { name: title } = store.userSource(input.id); store.deleteSource(input.id); return { deleted: true as const, title }; })),
    bindActionHandler(cogniaActions.createMaterial, (input) => change(store => versioned(store.createMaterial(input)))),
    bindActionHandler(cogniaActions.updateMaterial, (input) => change(store => {
      const previous = store.read(input.id);
      return { ...versioned(store.updateMaterial(input.id, input)), previous };
    })),
    bindActionHandler(cogniaActions.deleteMaterial, (input) => change(store => { const { title } = store.read(input.id); store.deleteMaterial(input.id); return { deleted: true as const, title }; })),
    bindActionHandler(cogniaActions.preview, (input, caller) => ports.write(store => ({
      preview: store.preview({ ...input, locator: input.locator ?? "upload" }, caller.audience === "user" && isDirectHuman(caller)),
    }))),
    bindActionHandler(cogniaActions.scan, (input, caller) => ports.scan(input.grant_id, input.path, caller.signal)),
    bindActionHandler(cogniaActions.previewDirectory, async (input, caller) => {
      const scanned = await invokeNested(ports.actions, cogniaActions.scan, { grant_id: input.grant_id, path: input.path }, caller);
      const name = directoryLocatorName(input.locator, scanned.name);
      return invokeNested(ports.actions, cogniaActions.preview, { ...scanned, name, ...(input.locator === undefined ? {} : { locator: input.locator }), kind: input.kind, source_id: input.source_id, domain_id: input.domain_id }, caller);
    }),
    bindActionHandler(cogniaActions.commit, (input) => change(store => ({ receipt: store.commit(input.preview_id) }))),
    bindActionHandler(cogniaActions.cancel, (input) => ports.write(store => { store.cancelPreview(input.preview_id); return { cancelled: true }; })),
    bindActionHandler(cogniaActions.synthesize, (input, caller) => generateCogniaDraft(ports, { ...input, mode: "synthesize" }, ports.ai(caller)), { availability: available }),
    bindActionHandler(cogniaActions.query, (input, caller) => generateCogniaDraft(ports, { ...input, mode: "query" }, ports.ai(caller)), { availability: available }),
    bindActionHandler(cogniaActions.draft, input => ports.read(store => {
      const draft = store.draft(input.id);
      return { draft: { ...draft, references: store.citedNow(draft.references) } };
    })),
    bindActionHandler(cogniaActions.saveDraft, (input) => change(store => versioned(store.saveDraft(input.id)))),
    bindActionHandler(cogniaActions.archiveDraft, (input) => change(store => { store.archiveDraft(input.id); return { deleted: true as const }; })),
    bindActionHandler(cogniaActions.restore, (input) => ports.write(store => { store.restore(input.undo_id); return { restored: true }; })),
    bindActionHandler(cogniaActions.rechecks, input => ports.read(store => store.rechecks(input, input))),
    bindActionHandler(cogniaActions.settleRecheck, ({ id: conclusion, seen, settled }) => ports.write(store => { store.settleRecheck(conclusion, seen as MaterialVersion[], settled); return { settled }; })),
    bindDirectoryListHandler(cogniaActions.directoryList, (_caller, input) => ports.read(store => {
      const domains = store.domains(), sources = store.sources();
      const domain = input.filters?.find(field => field.id === "domain")?.value;
      const source = input.filters?.find(field => field.id === "source")?.value;
      const sections = new Map<string | null, DirectoryListSection>();
      for (const item of domains) sections.set(item.id, { title: item.name, rows: [] });
      sections.set(null, { title_text: { key: "cognia.domain.unfiled" }, rows: [] });
      for (const { id, title, domain_id } of store.materials(input.search, domain === UNFILED || domains.some(item => item.id === domain) ? domain : "",
        sources.some(item => item.id === source) ? source : "")) sections.get(domain_id)!.rows.push({ id, title, kind: "cognia_material" });
      return { sections: [...sections.values()], tools: { page: "directory", search: { key: "cognia.directory.search" }, filters: [
        { id: "domain", label: { key: "cognia.field.domain" }, choices: [
          { value: "all", label: { key: "cognia.filter.all-domains" } },
          ...domains.map(item => ({ value: item.id, label: { literal: item.name } })),
          { value: UNFILED, label: { key: "cognia.domain.unfiled" } },
        ] },
        { id: "source", label: { key: "cognia.field.source" }, choices: [
          { value: "all", label: { key: "cognia.filter.all-sources" } },
          ...sources.map(({ id, name }) => ({ value: id, label: ownSource(id) ? { key: OWN_SOURCES[id] } : { literal: name } })),
        ] },
      ] } };
    })),
    ...createCogniaSearchHandlers(ports.read),
  ];
}

/** The folder name of a stable `local:<root>` locator; the scan's fallback otherwise. Only the web page passes a locator, from the grant's root. */
function directoryLocatorName(locator: string | undefined, fallback: string): string {
  if (!locator?.startsWith("local:")) return fallback;
  const root = locator.slice("local:".length).replace(/[\\/]+$/u, "");
  return root.split(/[\\/]/u).filter(Boolean).at(-1) ?? fallback;
}

async function invokeNested<I, O>(actions: BoundActionClient, definition: ActionDefinition<I, O>, input: I, caller: ActionExecutionContext): Promise<O> {
  const authority = caller.retainAuthority?.([definition]);
  if (!authority) throw new ActionError("actions.unredeemed", "Directory import needs an authority check", { text_key: "common.error.unavailable" });
  await authority();
  return actions.invoke(definition, input, { ...caller,
    beforeEffect: async () => { await caller.beforeEffect(); await authority(); },
    assert_authority_current: () => { caller.assert_authority_current?.(); authority.assertCurrent(); },
  });
}
