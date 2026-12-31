import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { documentExtensions, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { PAGES_FOLDER_KIND, PAGES_GENERATION_KIND, PAGES_SUBJECT_KIND, pageFields, pageOutput, pageSize, pagesDisplayTitle, pagesPresentationOverview, pagesPresentationValues } from "./store-support.js";
import { arraySchema as array, bindTitleDirectoryHandler, bindFileEntriesHandler, bindPresentationOverviewHandler, bindSearchEntriesHandler, callerProject, canonicalJsonValue, createActionDefinition, onlyTakesBack, objectSchema as object, subjectContextPage, withResultItems, sha256Json, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionShape, InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { randomUUID } from "node:crypto";
import { ACTION_CHANGE_TEXT_SCHEMA, DOCUMENT_GENERATION_MODE, DOCUMENT_GENERATION_PROTOCOL, FRAGMENT_ANY_OBJECT, actionAvailabilityForCaller, actionFieldValue, bindActionHandler, bindArtifactCompare, bindArtifactContinue, bindArtifactPreview, defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactPinAction, defineArtifactPreviewAction, defineArtifactReferrersAction, defineFileContentAction, defineFileEntriesAction, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineSearchEntriesAction, defineSubjectContextAction, fileContentOf, linksToArtifactVersion, objectOrMissing, retainActionAuthority, sameArtifactFields } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionAvailability, ActionChangeText, ActionCallContext, ArtifactPinInput, ArtifactPinResult, ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ActionSchema, KeptVersionReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { IMPORTED_DOCUMENT_READ_TYPES, IMPORTED_DOCUMENT_TYPE, importedDocumentFile } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { createPagesCommentHandlers, createPagesLandingHandlers, definePagesLandingActions, pagesCommentActions } from "./comment-actions.js";
import { withoutPictureData } from "./picture-refs.js";
import { assertPagesBodySize, pagesErrors } from "./document.js";
import { documentMarkdown, documentText } from "./markdown.js";
import { blocksFromMarkdown } from "./written-markdown.js";
import { cutHead, exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { PAGES_ARTIFACT_SCHEMA_VERSION, PAGES_ARTIFACT_TYPE_ID, PAGES_PLUGIN_ID } from "./contract.js";
import type { PagesBatchUndo, PagesBody, PagesFolder, PagesGenerationRecord, PagesRecord, PagesRemovedFolder } from "./contract.js";
import { readPagesText } from "./schema-attrs.js";
import type { PagesAiResult } from "./schema-attrs.js";
import { aiInput, body, createFolderInput, createInput, createPagesDocument, files, generateInput, id, importDocumentsInput, importInput, markdownInput, requestIdentity, snapshot, text, updateFolderInput, updateInput, version } from "./action-schema.js";
import type { CreatedPagesDocument, PagesCreate, PagesImportFile, PagesUpdate } from "./action-schema.js";
import { changedPlaces, comparePagesFixedVersions, fixedPagesContent, generatePagesFromMaterials, importOnboardingDocuments, pagesContentOf, pagesOnboardingDocuments, runPagesAi } from "./operations.js";
import type { PagesFixedVersion, PagesVersionChoice, PagesVersionDiffResult, PublishedPagesTemplates } from "./operations.js";
import { buildDocx, docxFilename, DOCX_MIME_TYPE } from "./docx.js";
import { convertImportContent } from "./import-content.js";
import type { PreparedPagesImport } from "./import-content.js";
import type { PagesStores } from "./store.js";
import type { PluginModelRequest, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pagesTemplateSummaries } from "./templates.js";
import type { PagesTemplateChoice, PagesTemplateChoices } from "./templates.js";
import { pagesNodeJSON, pagesSchema } from "./schema.js";
import { PAGES_FRAGMENT_CHOICES, preparePagesFragmentOffers } from "./fragment-offers.js";
import { PAGES_DOCUMENT_INTAKE, preparePagesFromFile, preparePagesIntakeOffers } from "./intake-offers.js";
import { bindPresentationValuesHandler } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";

const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
const pageProperties = { id, project_id: id, title: text, body, folder_id: text, starred: { type: "boolean" }, goal_id: text,
  fixed_ordinal: { type: "integer", minimum: 0 }, created_at: text, updated_at: text, version: { type: "integer", minimum: 1 } };
const page = object({ ...pageProperties, template_key: { ...text, description: "Only on a document kept as a template." } }, Object.keys(pageProperties));
const folder = object({ id, project_id: id, title: text, created_at: text, updated_at: text });
const removedFolder = object({ id, title: text, document_ids: array(id) });
const batchUndo = object({ change_id: id, created: array(object({ id, creation_token: creationToken })) }, ["created"]);
const revertBatch = { undo: { capability_id: "pages.batch.revert", input: { undo: "undo" } } } as const;
const discardNew = { undo: { capability_id: "pages.discard", input: { id: "document.id", creation_token: "creation_token" } } } as const;
const pagesLandingActions = definePagesLandingActions(page);
/** L5-16: the Markdown converter buffers the source and parsed document together. */
const MAX_MARKDOWN_CHARS = 1_000_000;
const prepared = object({ documents: array(object({ key: id, name: text, title: text, body, warnings: array(text) })), warnings: array(text) });
const fixedVersion = { type: "string", pattern: UUID_PATTERN } as const;
const versionChoice = object({ version_uuid: fixedVersion, ordinal: version });
const pageInput = object(pageFields, [] as const);
const versionsInput = object({ id, ...pageFields }, ["id"] as const);
const artifactDiffInput = object({ id, before_version: fixedVersion, after_version: fixedVersion },
  ["id", "before_version", "after_version"] as const);
const fixedVersionInput = object({ id, version_uuid: fixedVersion });
const nullableIndex = { type: ["integer", "null"], minimum: 1 };
const nullableText = { type: ["string", "null"] };
const count = { type: "integer", minimum: 0 };
const artifactDiffOutput = object({
  page_id: id, before_version: fixedVersion, after_version: fixedVersion, before_title: text, after_title: text,
  title_changed: { type: "boolean" }, identical: { type: "boolean" },
  summary: object({ equal: count, modified: count, added: count, removed: count }),
  paragraphs: array(object({ kind: { enum: ["equal", "modified", "added", "removed"] },
    block_kind: text, before_index: nullableIndex, after_index: nullableIndex, before_text: nullableText, after_text: nullableText })),
});
const generationFields = { request_id: id, project_id: id, request_hash: id, status: { enum: ["running", "failed", "completed"] }, document_id: { type: ["string", "null"] }, inputs: array(snapshot), instructions: text, title: text, error: { type: ["string", "null"] }, updated_at: text };
const generation = object({ ...generationFields, mode: DOCUMENT_GENERATION_MODE, truncated: { const: true } }, Object.keys(generationFields));
const read = ["pages:read"], write = ["pages:write"];
const pictureSource = { type: "string", pattern: "^picture:[0-9a-f]{64}$" } as const;
/** Parsing uploaded files (Word, ZIP, text) is the platform's material reader, asked from inside the importing action. */
const MATERIALS_READ = "materials:read";
const afterCommit = { invalidates: [] } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape,
  input: S, output: ActionSchema & { properties?: Record<string, unknown> }, permissions: readonly string[], execution?: ActionDefinition["action"]["execution"], scheduling?: ActionDefinition["action"]["scheduling"]) =>
  createActionDefinition<InferActionInput<S>, O>(`pages.${name}`, operation, { title, description, ...(execution ? { execution } : {}),
    audiences: ["user", "workflow", "agent", "mcp"],
    ...(operation === "query" ? {} : afterCommit), permissions, subject_kinds: [PAGES_SUBJECT_KIND], input_schema: input, output_schema: output,
    // An import makes several documents at once.
    ...(operation === "query" ? {} : output.properties?.document ? { result_subject: { id: "document.id", revision: "document.version" } } : output.properties?.documents ? { result_subject: false as const } : {}),
    ...(scheduling ? { scheduling } : {}) });
const withAction = <I, O>(definition: ActionDefinition<I, O>, extra: Partial<ActionDefinition["action"]>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, ...extra } });
/** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
const searchRefresh = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  withAction(definition, { search_source: { ...definition.action.search_source!, refresh: { revalidate_on_visible: true } } });
/**
 * 「存为文档」 for what the person has in hand (context-program §21.10): a creation entry on `pages.create`, which is already taken back by
 * `pages.discard` while no one has changed the document. The query below computes its whole input from the passage without a model;
 * it shows nothing on the bar by itself. Selecting inside Pages offers it too: pulling a passage out into a document of its own.
 */
const PAGES_INTAKE = { intake_id: PAGES_DOCUMENT_INTAKE, item_kind: PAGES_SUBJECT_KIND, title: "文档", title_text: { key: "pages.intake.document.title" }, verb: "存为文档", verb_text: { key: "pages.intake.document.verb" }, material_field: "markdown",
  describe: "Use for a self-contained document the person expects to edit later. Route tasks, brief reminders and tentative ideas elsewhere.",
  examples: ["把这段整理成一篇文档", "把这份会议纪要存成文档", "这个方案单独写成一篇"], prepare: { capability_id: "pages.intake.offers" },
  accepts: [{ kind: "text" }, { kind: "file", hint: "存成一篇文档，放进这里", hint_text: { key: "pages.intake.file.hint" }, prepare: { capability_id: "pages.file.offers" } }],
  // The project home's starting point (contract-design §2.4), on the same entry.
  start: { title: "写一份文档", hint: "把思路写下来，逐步整理成作品。", icon: "file", title_text: { key: "pages.directory.start-title" }, hint_text: { key: "pages.directory.start-hint" } } } as const;
export const pagesActions = {
  presentation: pagesPresentationValues,
  overview: pagesPresentationOverview,
  /** One document's current text, version and links, by the shared subject protocol (the Assistant, Home, references). */
  subject: withAction(defineSubjectContextAction("pages.subject.read", PAGES_SUBJECT_KIND, "document", read), { execution: { cost: "none" } }),
  folderSubject: withAction(defineSubjectContextAction("pages.folders.get", PAGES_FOLDER_KIND, "folder", read), { execution: { cost: "none" } }),
  generationSubject: withAction(defineSubjectContextAction("pages.generations.subject", PAGES_GENERATION_KIND, "document generation record", read), { execution: { cost: "none" } }),
  /** What can be done with part of a document; preparing reads and writes nothing (specs/archive/contextual-interaction §5.1). */
  fragmentOffers: defineFragmentOffersAction("pages.fragment.offers", [PAGES_SUBJECT_KIND], "文档片段可以做的事", read, PAGES_FRAGMENT_CHOICES),
  /** The input of 「存为文档」 for a passage from anywhere; no choices of its own, so it is only the `prepare` of `create`. */
  intakeOffers: defineFragmentOffersAction("pages.intake.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以存为文档", read, []),
  // Apart from the passage's query: reading a file goes through the platform's document reader, which the caller must be allowed.
  fileOffers: defineFragmentOffersAction("pages.file.offers", [FRAGMENT_ANY_OBJECT], "文件可以存为文档", [...read, MATERIALS_READ], []),
  /** System search: every document of the project by version; its text is read back through `subject`. */
  searchEntries: searchRefresh(defineSearchEntriesAction("pages.search.entries", [{ kind: PAGES_SUBJECT_KIND, title: "Document", title_text: { key: "pages.create.kind-title" }, surface: PAGES_PLUGIN_ID, glyph: "note", watchable: true }], "documents", read)),
  /** The workbench directory: loose documents, then each folder by name. */
  directoryList: defineDirectoryListAction("pages.directory.list", read),
  /** The side panel's file tab (specs/archive/side-panel): documents by folder; the preview reads the same `subject` text. */
  fileEntries: defineFileEntriesAction("pages.files.entries", [{ kind: PAGES_SUBJECT_KIND, title: "文档", surface: PAGES_PLUGIN_ID }], "Pages 文档", read),
  /** The document as Markdown, the same conversion Pages uses when it hands a page to another plugin. */
  fileContent: defineFileContentAction("pages.files.content", [{ kind: PAGES_SUBJECT_KIND, title: "文档", surface: PAGES_PLUGIN_ID }], "Pages 文档", read),
  /** A pinned version of a document as Markdown (artifact-positioning A4), for the 成果库 and the side panel. */
  artifactPreview: defineArtifactPreviewAction("pages.artifacts.preview", "文档", read),
  /** Pins a document's current revision on the spot: the page's own save, a Goal handing it in (A5), an agent or an outside client. */
  artifactPin: withAction(defineArtifactPinAction("pages.artifacts.pin", PAGES_SUBJECT_KIND, "文档", [...read, ...write, "artifact:write"]), { ...afterCommit, scheduling: "concurrent" }),
  /** Whether a pinned version still matches the pages object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("pages.artifacts.compare", "文档", [...read]),
  artifactDiff: define<PagesVersionDiffResult>()("artifacts.diff",
    "对比文档固定版本", "Compare two fixed versions of the same document block by block. Use version_uuid from the version list for each.",
    "query", artifactDiffInput, artifactDiffOutput, [...read, "artifact:read"]),
  /** 「从这一版继续」 (A4b): a new document from a version of a document, or from an imported text file Pages can read. */
  // Continuing from an imported file parses it, which is a material read inside the action itself.
  artifactContinue: withAction(defineArtifactContinueAction("pages.artifacts.continue", "文档", [...read, ...write, MATERIALS_READ], { item_kind: PAGES_SUBJECT_KIND,
    // Its own documents, and the imported files it can read (artifact-positioning A3, A4b; PG-079).
    artifact_types: [{ artifact_type_id: PAGES_ARTIFACT_TYPE_ID, schema_version: PAGES_ARTIFACT_SCHEMA_VERSION }, ...IMPORTED_DOCUMENT_READ_TYPES],
    file: { extensions: documentExtensions, stored_text: true } }), { ...afterCommit, scheduling: "concurrent" }),
  /** 「被谁引用」 (artifact-positioning 五.1): documents whose text links to a version in the 成果库. */
  artifactReferrers: defineArtifactReferrersAction("pages.artifacts.referrers", "文档", read),
  /**
   * Where a document lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a document across
   * with these three parts. A move keeps its id; a copy is an independent document.
   */
  placementExport: defineObjectExportAction("pages.placement.export", [PAGES_SUBJECT_KIND], "文档", read),
  placementPut: withAction(defineObjectPutAction("pages.placement.put", [PAGES_SUBJECT_KIND], "文档", [...read, ...write]), afterCommit),
  placementRemove: withAction(defineObjectRemoveAction("pages.placement.remove", [PAGES_SUBJECT_KIND], "文档", [...read, ...write]), afterCommit),
  list: withResultItems(define<Page<PagesRecord>>()("list", "文档列表", "List this project's documents by cursor with bodies, folders and versions.", "query", pageInput, pageOutput(page), read), { list: "items", id: "id", title: "title" }),
  folders: withResultItems(withAction(define<Page<PagesFolder>>()("folders.list", "文件夹列表", "List this project's document folders by name, one page at a time. Documents are excluded.", "query", pageInput, pageOutput(folder), read), { subject_kinds: [PAGES_FOLDER_KIND] }), { list: "items", id: "id", title: "title" }),
  templates: withResultItems(define<PagesTemplateChoices>()("templates", "文档模板", "List templates for creating documents, one page at a time: the ones saved in this space, the ones published to this project, then the built-in ones. Pass id to pages.create as template_id. unreadable counts published documents that could not be read now and may be templates.", "query", pageInput,
    object({ items: array(object({ id, title: text, summary: text, source: { enum: ["builtin", "saved", "published"] }, template_key: id, ordinal: count, is_default: { type: "boolean" } })), next_cursor: { type: ["string", "null"] }, unreadable: count, default_missing: { type: "boolean" } }), read), { list: "items", id: "id", title: "title" }),
  saveTemplate: withAction(define<CreatedPagesDocument>()("templates.save", "存为模板", "Keep what a document says now as a template in this space, under its own title. Comments and block notes are left out, and the document itself does not change. Edit or delete the template like any other document.", "local_write",
    object({ id, title: { ...text, minLength: 1, pattern: "\\S" }, request_id: { type: "string", minLength: 1, description: "Reuse it on a retry: the same request makes one template." } }, ["id", "title"]), object({ document: page, creation_token: creationToken }, ["document"]), write), discardNew),
  /** The person's own preference: it follows them to every space, so nobody else may set it (S-person-settings-private). */
  defaultTemplate: withAction(define<{ template_key: string | null }>()("templates.default", "设置默认模板", "Choose the template the person's new documents start from, or none for a blank page.", "local_write",
    object({ template_key: { type: ["string", "null"], minLength: 1, maxLength: 80 } }), object({ template_key: { type: ["string", "null"] } }), write), { audiences: ["user"], subject_kinds: [] }),
  versions: withResultItems(define<Page<PagesVersionChoice>>()("versions.list", "固定版本列表", "List fixed versions newest first, one page at a time. Use version_uuid for comparison. The ordinal is for display only.", "query", versionsInput, pageOutput(versionChoice), [...read, "artifact:read"]), { list: "items", id: "version_uuid" }),
  version: define<PagesFixedVersion & { version_uuid: string }>()("versions.get", "读取文档固定版本", "Read one fixed version of a document as it was fixed, with its title, body and number. Use version_uuid from the version list. The current draft is not read.", "query",
    fixedVersionInput, object({ version_uuid: fixedVersion, title: text, body, ordinal: version, fixed_at: text }), [...read, "artifact:read"]),
  docx: define<{ filename: string; mime_type: typeof DOCX_MIME_TYPE; content_base64: string; pictures_left_out: number }>()("versions.docx", "导出 Word 文件",
    "Export one fixed version as a Base64 Word file with its title, text, lists, tables and embedded pictures. Comments, block notes and internal marks are excluded. pictures_left_out counts web pictures, which stay links, and formats Word may not open.", "query",
    fixedVersionInput, object({ filename: text, mime_type: { const: DOCX_MIME_TYPE }, content_base64: text, pictures_left_out: count }), [...read, "artifact:read"]),
  get: withAction(define<{ document: PagesRecord }>()("get", "读取文档", "Read one document in this project, including its title, body, folder and version. Keep the returned version for later edits.", "query", object({ id }), object({ document: page }), read), DOCUMENT_GENERATION_PROTOCOL["document.get"]),
  /** Pictures are kept apart from the text (`pictures.ts`): the page adds one before it puts its reference in a body, and shows it by that reference. */
  addPicture: withAction(define<{ src: string }>()("pictures.add", "保存图片", "Keep one picture, given as a data address, in this space's document library and answer the reference a body shows it by. The same picture is kept once. One no document shows is deleted later.", "local_write",
    object({ src: { type: "string", minLength: 1 } }), object({ src: pictureSource }), write), { audiences: ["user"], subject_kinds: [] }),
  picture: withAction(define<{ media_type: string; base64: string }>()("pictures.get", "读取图片", "Read the bytes of one picture kept in this space's document library, by the reference a body shows it by.", "query",
    object({ src: pictureSource }), object({ media_type: text, base64: text }), read), { audiences: ["user", "workflow"], subject_kinds: [] }),
  missingPictures: withAction(define<{ missing: string[] }>()("pictures.missing", "查找缺少的图片", "Of these picture references, list the ones this space's document library does not have yet.", "query",
    object({ srcs: { ...array(pictureSource), maxItems: 20_000 } }), object({ missing: array(pictureSource) }), read), { audiences: ["user"], subject_kinds: [] }),
  // A new document can be taken back while no one has changed it using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
  // Only the call that made it receives `creation_token`: a retry under the same request id returns the document as it is now (maybe edited
  // since) and carries no `creation_token`, so the undo, which reads it, is not offered there.
  create: withAction(define<CreatedPagesDocument>()("create", "新建文档", "Create a document in this project from content or a built-in template. Pages can convert markdown. Only a fresh creation returns a one-use creation_token to undo it. A retry with the same request_id and input returns the original document without a token. Conflicting reuse is refused.", "local_write",
    createInput, object({ document: page, creation_token: creationToken }, ["document"]), write),
    { intake: PAGES_INTAKE, ...discardNew }),
  // Taking a document back requires the one-time creation_token returned by pages.create and removes the document only while unchanged (Decision 88 / Ruling 28 D1, C-08).
  discard: withAction(define<{ ok: true }>()("discard", "撤销新建文档", "Undo a new document with the one-use creation_token from its creation. Delete it only if unchanged since creation and free of comments. If edited, commented on, or the token is invalid or spent, keep it and explain why.", "local_write", object({ id, creation_token: creationToken }), object({ ok: { const: true } }), write),
    { removes_subject: true }),
  // An edit by an agent or a workflow keeps what it replaced (change_id), so the person can take it back while nothing changed since.
  update: withAction(define<{ document: PagesRecord; change_id?: string | null; changed_places?: number }>()("update", "修改文档", "Edit the current document. Pages can convert markdown. Assistant and workflow edits can be undone with pages.revert. For body edits, pass the version read as read_version and list the attrs.id of edited or added top-level blocks in edited_blocks. With concurrent changes, keep one-sided edits and other writers' new blocks. On a conflicting edit keep your block, then the other version with attrs.copy_of identifying its original. Omitting edited_blocks treats all differences from the current document as your edits. Omitting read_version replaces the entire body without merging. The supplied title is used as written.", "local_write", updateInput, { type: "object", properties: { document: page, change_id: { type: ["string", "null"] }, changed_places: { type: "integer", minimum: 0 } }, required: ["document"] }, write),
    { input_subject: { id: "id", expected_revision: "read_version" }, undo: { capability_id: "pages.revert", input: { change_id: "change_id" } },
      change_view: { capability_id: "pages.changes.read", input: { change_id: "change_id" }, places: "changed_places" } }),
  change: withAction(define<ActionChangeText>()("changes.read", "查看一次修改", "Read what one assistant or workflow edit changed in a document, as Markdown before and after it. It is kept as long as the edit can be undone.", "query", object({ change_id: id }), ACTION_CHANGE_TEXT_SCHEMA, read), { audiences: ["user"] }),
  revert: withAction(define<{ document: PagesRecord }>()("revert", "撤销对文档的修改", "Undo a specific assistant or workflow edit. If the document changed again, leave it intact and explain why.", "local_write", object({ change_id: id }), object({ document: page }), write), { }),
  delete: withAction(define<{ ok: true; removal_id: string; title: string }>()("delete", "删除文档", "Delete a document and its comments from this project. pages.restore puts it back within 30 days. Keep existing fixed artifact versions.", "local_write", object({ id }), object({ ok: { const: true }, removal_id: id, title: text }), write), { removes_subject: true, deletes: true,
    undo: { capability_id: "pages.restore", input: { removal_id: "removal_id" } } }),
  restore: define<{ document: PagesRecord }>()("restore", "恢复删除的文档", "Put back a deleted document with its comments, by the removal_id of its deletion.", "local_write", object({ removal_id: id }), object({ document: page }), write),
  revertBatch: withAction(define<{ ok: true }>()("batch.revert", "撤销导入或提取", "Take back what one import or extraction made, given its undo unchanged. All of it, or nothing when any of it was edited or commented on since.", "local_write", object({ undo: batchUndo }), object({ ok: { const: true } }), write), { result_subject: false }),
  discardUntouched: onlyTakesBack(withAction(define<{ ok: true }>()("content.discard", "撤销接收的文档", "Take back a document made by a workflow hand-in, while it is as it was made and free of comments.", "local_write", object({ id }), object({ ok: { const: true } }), write), { removes_subject: true })),
  createFolder: withAction(define<{ folder: PagesFolder }>()("folders.create", "新建文件夹", "Create and return a folder in this project with an optional name. No document content changes.", "local_write", createFolderInput, object({ folder }), write), { subject_kinds: [PAGES_FOLDER_KIND], invalidates: ["view:directory"], result_subject: { id: "folder.id", revision: "folder.updated_at" },
    undo: { capability_id: "pages.folders.delete", input: { id: "folder.id", expected_updated_at: "folder.updated_at" } } }),
  updateFolder: withAction(define<{ folder: PagesFolder; previous?: PagesRemovedFolder }>()("folders.update", "修改文件夹", "Rename a folder in this project without moving or changing its documents.", "local_write", updateFolderInput, object({ folder, previous: removedFolder }, ["folder"]), write), { subject_kinds: [PAGES_FOLDER_KIND], result_subject: { id: "folder.id", revision: "folder.updated_at" },
    undo: { capability_id: "pages.folders.restore", input: { folder: "previous", expected_updated_at: "folder.updated_at" } } }),
  deleteFolder: withAction(define<{ ok: true; removed: PagesRemovedFolder }>()("folders.delete", "删除文件夹", "Delete a folder and move its documents to the root. Keep all documents. It can be put back with pages.folders.restore. With expected_updated_at, only a folder unchanged since then and empty is deleted.", "local_write", object({ id, expected_updated_at: text }, ["id"]), object({ ok: { const: true }, removed: removedFolder }), write),
    { subject_kinds: [PAGES_FOLDER_KIND], undo: { capability_id: "pages.folders.restore", input: { folder: "removed" } } }),
  restoreFolder: withAction(define<{ folder: PagesFolder }>()("folders.restore", "恢复文件夹", "Put back a deleted folder, using exactly what pages.folders.delete returned as removed. Documents that are still at the root move back into it; ones filed elsewhere or deleted since stay as they are. To undo a rename, pass previous and the updated_at of that pages.folders.update.", "local_write", object({ folder: removedFolder, expected_updated_at: text }, ["folder"]), object({ folder }), write),
    { subject_kinds: [PAGES_FOLDER_KIND], result_subject: { id: "folder.id", revision: "folder.updated_at" } }),
  previewImport: define<PreparedPagesImport>()("import.preview", "预览导入", "Parse an uploaded document for preview without writing to the library.", "query", object({ files }), prepared, [...read, MATERIALS_READ], undefined, "concurrent"),
  import: withAction(define<{ documents: PagesRecord[]; warnings: string[]; undo?: PagesBatchUndo }>()("import", "导入文档", "Import the documents selected in the preview. Retry with the same request ID to preserve edits after import.", "local_write",
    importInput, object({ documents: array(page), warnings: array(text), undo: batchUndo }, ["documents", "warnings"]), [...write, MATERIALS_READ], undefined, "concurrent"), revertBatch),
  importDocuments: withAction(define<{ documents: PagesRecord[]; undo?: PagesBatchUndo }>()("documents.import", "保存材料文档", "Save parsed documents in a batch with the caller's stable request ID and digest of the confirmed intent. Retrying returns the originals and preserves later edits.", "local_write",
    importDocumentsInput, object({ documents: array(page), undo: batchUndo }, ["documents"]), write), revertBatch),
  /**
   * Markdown as a Pages body, and nothing else: no document is read or written. The person's first-run flow converts the text it
   * adopts with it, so it needs none of Pages' internals; it is offered to the person only (not to workflows, agents or MCP). The
   * result never passes one document's limit: a text that converts to more gets `pages.body_too_large`, not a cut or a huge body.
   */
  bodyFromMarkdown: withAction(define<{ body: PagesBody }>()("documents.body_from_markdown", "Markdown 转文档正文", "Convert Markdown text into a Pages document body without reading or modifying any document. Returns pages.body_too_large if the result exceeds the single-document limit.", "query",
    object({ markdown: markdownInput }), object({ body }), read), { audiences: ["user"], subject_kinds: [] }),
  generations: withResultItems(withAction(define<Page<PagesGenerationRecord>>()("generations.list", "文稿生成记录", "Page through generation jobs in this project with their input snapshots, status and document references.", "query", pageInput, pageOutput(generation), read), DOCUMENT_GENERATION_PROTOCOL["generations.list"]), { list: "items", id: "request_id", title: "title" }),
  generation: withAction(define<{ record: PagesGenerationRecord | null }>()("generations.get", "读取文稿生成任务", "Read the generation record for a stable request ID. Return null if it does not exist.", "query", object({ request_id: requestIdentity.request_id }), object({ record: { anyOf: [generation, { type: "null" }] } }), read), DOCUMENT_GENERATION_PROTOCOL["generations.get"]),
  generate: withAction(define<{ document: PagesRecord; replayed: boolean }>()("generate", "材料生成文稿", "Generate and save a draft from supplied material snapshots. A retry of the same request uses the original snapshots and preserves manual edits to the output.", "local_write",
    generateInput, object({ document: page, replayed: { type: "boolean" } }), [...read, ...write, "model:invoke"], { cost: "metered" }, "concurrent"), DOCUMENT_GENERATION_PROTOCOL.generate),
  // Only proposes text: nothing in the document changes until the person applies it through `update`.
  // execution.cost ("metered") and model:invoke keep it out of auto-run read queries (Decision 107 #26).
  ai: define<PagesAiResult>()("ai", "文档写作助手", "Use the configured text model to suggest text. This metered call leaves the document unchanged. A later write or the person's acceptance applies the change. Refuse if no model is available.", "query",
    aiInput, object({ text, command: text, style: text, not_shorter: { type: "boolean" }, items: array(text), json_invalid: { const: true }, truncated: { const: true } }, ["text", "command"]), [...read, "model:invoke"], { cost: "metered" }, "concurrent"),
  extract: withAction(define<{ document: PagesRecord; cards: number; created: PagesRecord[]; undo?: PagesBatchUndo }>()("extract", "提取任务与知识", "Extract task cards and knowledge pages from the document. Save all results in one transaction.", "local_write", object({ id }), object({ document: page, cards: { type: "integer", minimum: 0 }, created: array(page), undo: batchUndo }, ["document", "cards", "created"]), [...read, ...write]), revertBatch),
};
/** The body of a Markdown text: Pages' own reader, else one paragraph; never one a document could not hold. */
function bodyFromMarkdown(markdown: string): PagesBody {
  checkMarkdownSize(markdown);
  const blocks = blocksFromMarkdown(markdown);
  const body: PagesBody = { type: "doc", content: blocks ? blocks.map(pagesNodeJSON) : [{ type: "paragraph", content: [{ type: "text", text: markdown }] }] };
  assertPagesBodySize(body);
  return body;
}

function checkMarkdownSize(markdown: string): void {
  if (exceedsCharacters(markdown, MAX_MARKDOWN_CHARS)) {
    throw pagesErrors.body_too_large("Markdown exceeds the conversion limit", { key: "pages.error.markdown-too-large", args: { limit: MAX_MARKDOWN_CHARS } });
  }
}
export const PAGES_ACTIONS: readonly ActionDefinition[] = [...Object.values(pagesCommentActions), ...Object.values(pagesLandingActions), ...Object.values(pagesActions), pagesOnboardingDocuments];
export const PAGES_ACTION_PERMISSIONS = [...new Set(PAGES_ACTIONS.flatMap(definition => definition.action.permissions))];
export interface PagesActionPorts extends PagesStores {
  /** The full result, so the synchronous `validateResult()` can run inside the write transaction. */
  complete?(prompt: PromptCall, options: Pick<PluginModelRequest, "signal" | "retain_for_retry" | "output"> & { beforeDispatch?: () => Promise<void> }): Promise<PluginModelResult>;
  modelAvailability(): ActionAvailability;
  prepareImport(files: readonly PagesImportFile[], caller: ActionExecutionContext): Promise<PreparedPagesImport>;
  /** A fixed version of a document by its UUID, read back from Pages' own record (batch 111); null when there is none readable. */
  readFixedVersion?(id: string, versionUuid: string): Promise<PagesFixedVersion | null>;
  /** Readable versions, newest first. Only the label depends on the ordinal. */
  versionChoices?(id: string): PagesVersionChoice[];
  /** A version Pages keeps itself, read whole: what the 成果库's preview, compare and continue hand over by UUID. */
  kept?: KeptVersionReader;
  /** The templates published into this project; none in the personal space. */
  publishedTemplates?(): Promise<PublishedPagesTemplates>;
  /** The key of the template the person's new documents start from. Read and written only in the person's own calls. */
  readonly defaultTemplate?: { get(): string | null; set(key: string | null): void };
  pin?(id: string): Promise<ArtifactPinResult>;
}

async function templateChoices(ports: PagesActionPorts, caller: ActionCallContext): Promise<{ all: PagesTemplateChoice[] } & Pick<PagesTemplateChoices, "unreadable" | "default_missing">> {
  // An agent or a workflow is given the templates but not the person's preference.
  const chosen = caller.audience === "user" ? ports.defaultTemplate?.get() ?? null : null;
  const choice = (row: Omit<PagesTemplateChoice, "is_default">): PagesTemplateChoice => ({ ...row, is_default: row.template_key === chosen });
  const lead = (body: PagesBody) => cutHead(String(actionFieldValue("body", body) ?? "").replace(/\s+/gu, " ").trim(), 80);
  const { templates: published, unreadable } = await ports.publishedTemplates?.() ?? { templates: [], unreadable: 0 };
  const all = [
    ...ports.read(store => store.templates()).map(item => choice({ id: item.id, title: pagesDisplayTitle(item), summary: lead(item.body), source: "saved", template_key: item.template_key!, ordinal: item.fixed_ordinal })),
    ...published.map(item => choice({ id: item.version_uuid, title: pagesDisplayTitle({ id: item.version_uuid, title: item.title }), summary: lead(item.body), source: "published", template_key: item.template_key, ordinal: item.ordinal })),
    ...pagesTemplateSummaries().map(item => choice({ ...item, source: "builtin", template_key: item.id, ordinal: 0 })),
  ];
  return { all, unreadable, default_missing: chosen !== null && !all.some(row => row.is_default) };
}

/** A template published into this project is read before the write; every other one is found by the store inside it. */
async function withPublishedTemplate<T extends { template_id?: string; title?: string; body?: PagesBody }>(ports: PagesActionPorts, input: T): Promise<T> {
  const wanted = input.template_id;
  if (!wanted || ports.read(store => store.hasTemplate(wanted))) return input;
  const template = (await ports.publishedTemplates?.())?.templates.find(item => item.version_uuid === wanted);
  if (!template) return input;
  const { template_id: _used, ...rest } = input;
  return { ...rest, title: input.title ?? template.title, body: input.body ?? template.body } as T;
}

async function fixedVersionOf(ports: PagesActionPorts, input: { readonly id: string; readonly version_uuid: string }): Promise<PagesFixedVersion> {
  ports.read(store => store.get(input.id));
  const found = await ports.readFixedVersion?.(input.id, input.version_uuid);
  if (!found) throw pagesErrors.not_found("Fixed version not found", { key: "pages.version.missing" });
  return found;
}

async function exportDocx(ports: PagesActionPorts, input: { readonly id: string; readonly version_uuid: string }) {
  const found = await fixedVersionOf(ports, input), title = pagesDisplayTitle({ id: input.version_uuid, title: found.title });
  try {
    const file = buildDocx({ title, body: found.body, fixed_at: found.fixed_at });
    return { filename: docxFilename(title, found.ordinal), mime_type: DOCX_MIME_TYPE, content_base64: Buffer.from(file.bytes).toString("base64"), pictures_left_out: file.pictures_left_out } as const;
  } catch (error) {
    // Content this version of Pages cannot read is said, never left out of the file without a word.
    if (error instanceof RangeError) throw pagesErrors.unsupported("Fixed version has content Pages cannot write to Word", { key: "pages.note.unsupported-op" });
    throw error;
  }
}

async function diffFixedVersions(ports: PagesActionPorts, input: InferActionInput<typeof artifactDiffInput>): Promise<PagesVersionDiffResult> {
  ports.read(store => store.get(input.id));
  if (input.before_version === input.after_version) throw pagesErrors.invalid("Comparing a fixed version with itself", { key: "pages.version.different" });
  const before = await ports.readFixedVersion?.(input.id, input.before_version);
  const after = await ports.readFixedVersion?.(input.id, input.after_version);
  if (!before || !after) throw pagesErrors.not_found("Fixed version for comparison not found", { key: "pages.version.missing" });
  try {
    return comparePagesFixedVersions({ page_id: input.id, before_version: input.before_version, after_version: input.after_version, before, after });
  } catch (error) {
    if (error instanceof RangeError) throw pagesErrors.invalid("Cannot parse fixed version for comparison", { key: "common.error.invalid" });
    throw error;
  }
}

/**
 * The file Pages reads to continue from an imported 成果 version. An original the 成果库 keeps in its store (over 6 MB) continues from
 * the text read out of it, as Markdown.
 */
function continuedFiles(file: ReturnType<typeof importedDocumentFile>): PagesImportFile[] {
  if (!file || !(file.stored ? file.text?.trim() : materialFormatOf(file.filename)?.document)) {
    throw pagesErrors.unsupported("No readable document in the imported version", {
      key: "pages.error.version-unsupported", args: { formats: listArg(documentExtensions) },
    });
  }
  return [file.stored ? { name: file.filename.replace(/\.[^.]*$/u, "") + ".md", data: Buffer.from(file.text!, "utf8").toString("base64") }
    : { name: file.filename, data: file.data_base64 ?? Buffer.from(file.text ?? "", "utf8").toString("base64") }];
}

export function createPagesActionHandlers(ports: PagesActionPorts): ActionHandlerBinding[] {
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]) =>
    bindActionHandler(definition, (input, caller) => handle(input, retainActionAuthority(caller, { capability_id: definition.capability_id, provider_id: PAGES_PLUGIN_ID }, caller.beforeEffect)),
      availability ? { availability } : undefined);
  const pin = (input: ArtifactPinInput, caller: ActionExecutionContext) => {
    callerProject(caller);
    if (!ports.pin) throw pagesErrors.unavailable("Fixed version publishing is unavailable", { key: "pages.error.publish-unavailable" });
    return ports.pin(input.subject_id);
  };
  const publishable = () => ports.pin ? { available: true as const } : {
    available: false as const, code: "pages.unavailable", kind: "conflict" as const,
    reason: "Fixed version publishing is unavailable", text_key: "pages.error.publish-unavailable",
  };
  return [...createPagesCommentHandlers(ports), ...createPagesLandingHandlers(pagesLandingActions, ports),
    bindPresentationValuesHandler(pagesActions.presentation, (input) => ports.read(store => store.presentationValues(input))),
    bindPresentationOverviewHandler(pagesActions.overview, 50, () => ports.read(store => store.presentationOverview())),
    // The whole document (整篇) is prepared from its stored text; preparing never writes.
    bind(pagesActions.fragmentOffers, (input) => ({ offers: preparePagesFragmentOffers(input, PAGES_SUBJECT_KIND, undefined, id => ports.read(store => {
      try { return documentText(store.get(id).body); }
      catch (error) {
        if ((error as { code?: string }).code === "pages.not_found") return null;
        throw error;
      }
    })) })),
    bind(pagesActions.intakeOffers, input => ({ offers: preparePagesIntakeOffers(input) })),
    bind(pagesActions.fileOffers, async (input, caller) => ({ offers: await preparePagesFromFile(input, file => ports.prepareImport([file], caller)) })),
    bind(pagesActions.subject, (input, caller) => ports.read(store => {
      let document: PagesRecord;
      try { document = store.get(input.subject_id); }
      catch (error) { throw errorCode(error) === "pages.not_found" ? pagesErrors.not_found("Document not found", { key: "pages.error.not-found" }) : error; }
      return subjectContextPage({ subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, revision: String(document.version), title: pagesDisplayTitle(document),
        content: documentText(document.body), attached_to: document.goal_id ? [{ kind: "goal", id: document.goal_id }] : [], open: { surface: PAGES_PLUGIN_ID, id: document.id } }, input, caller);
    })),
    bind(pagesActions.folderSubject, (input, caller) => ports.read(store => {
      const folder = store.getFolder(input.subject_id);
      return subjectContextPage({ subject: { kind: PAGES_FOLDER_KIND, id: folder.id }, revision: folder.updated_at, title: pagesDisplayTitle(folder, PAGES_FOLDER_KIND), content: folder.title }, input, caller);
    })),
    bind(pagesActions.generationSubject, (input, caller) => ports.read(store => {
      const record = store.generation(input.subject_id);
      if (!record) throw pagesErrors.not_found("Generation record not found", { key: "pages.error.generation-not-found" });
      return subjectContextPage({ subject: { kind: PAGES_GENERATION_KIND, id: record.request_id }, revision: record.updated_at,
        title: pagesDisplayTitle({ id: record.request_id, title: record.title }), content: record.status === "completed" ? readPagesText("pages.generate.completed", record.status)
          : record.status === "running" ? readPagesText("pages.generate.running", record.status) : readPagesText("pages.generate.failed", record.status) }, input, caller);
    })),
    bindSearchEntriesHandler(pagesActions.searchEntries, () => ports.read(store => store.list().map(document => ({
      subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, revision: String(document.version), title: pagesDisplayTitle(document), summary: "",
      updated_at: document.updated_at, content: "context" as const, open: { surface: PAGES_PLUGIN_ID, id: document.id } })))),
    bindTitleDirectoryHandler(pagesActions.directoryList, () => ports.read(store => {
      const all = store.list(), documents = all.filter(item => !item.template_key), templates = all.filter(item => item.template_key);
      const folders = store.listFolders(), named = new Set(folders.map(folder => folder.id));
      const row = (item: PagesRecord) => ({ id: item.id, title: pagesDisplayTitle(item), kind: PAGES_SUBJECT_KIND });
      const rows = (folder: string | null) => documents.filter(item => (item.folder_id && named.has(item.folder_id) ? item.folder_id : null) === folder).map(row);
      return [{ rows: rows(null) }, ...folders.map(folder => ({ title: pagesDisplayTitle(folder, PAGES_FOLDER_KIND), rows: rows(folder.id) })),
        ...(templates.length ? [{ title: readPagesText("pages.template.group", "Templates"), rows: templates.map(row) }] : [])];
    }), { add: { label: { key: "pages.intake.document.verb" }, target: "intake", id: "document" } }),
    bindFileEntriesHandler(pagesActions.fileEntries, () => ports.read(store => {
      const folders = new Map(store.listFolders().map(folder => [folder.id, pagesDisplayTitle(folder, PAGES_FOLDER_KIND)]));
      return store.list().map(document => ({
        subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, revision: String(document.version), title: pagesDisplayTitle(document),
        folder: document.folder_id && folders.get(document.folder_id) ? [folders.get(document.folder_id)!] : [], media_type: "text/markdown",
        size: null, updated_at: document.updated_at, open: { surface: PAGES_PLUGIN_ID, id: document.id } }));
    })),
    bindArtifactPreview(pagesActions.artifactPreview, PAGES_ARTIFACT_TYPE_ID, (artifact, value) => {
      const content = pagesContentOf(value);
      const title = pagesDisplayTitle({ id: artifact.version_uuid, title: content.title });
      return { media_type: "text/markdown", text: `# ${title}\n\n${documentMarkdown(content.body)}\n` };
    }, ports.kept),
    bind(pagesActions.fileContent, (input) => ports.read(store => {
      let document: PagesRecord;
      try { document = store.get(input.subject.id); }
      catch (error) { throw errorCode(error) === "pages.not_found" ? pagesErrors.not_found("Document not found", { key: "pages.error.not-found" }) : error; }
      const title = pagesDisplayTitle(document);
      return fileContentOf({ subject: input.subject, revision: String(document.version), title, media_type: "text/markdown", text: `# ${title}\n\n${documentMarkdown(document.body)}\n` });
    })),
    bind(pagesActions.placementExport, (input, caller) => {
      callerProject(caller);
      return ports.read(store => store.exportRecord(input.subject.id));
    }),
    bind(pagesActions.placementPut, (input, caller) => {
      if (input.kind !== PAGES_SUBJECT_KIND) throw pagesErrors.invalid("Placement requires a document", { key: "pages.error.document-only" });
      return ports.write(store => {
        const document = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, project_id: callerProject(caller), revision: store.placementState(document.id, document.version).revision };
      });
    }),
    bind(pagesActions.placementRemove, (input) => ports.write(store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bind(pagesActions.list, input => ports.read(store => store.list(input))),
    bind(pagesActions.folders, input => ports.read(store => store.listFolders(input))),
    bind(pagesActions.templates, async (input, caller) => {
      const { all, ...facts } = await templateChoices(ports, caller), size = pageSize(input);
      const start = input.cursor == null ? 0 : all.findIndex(row => row.id === input.cursor) + 1;
      if (input.cursor != null && start === 0) throw pagesErrors.invalid("Invalid template cursor", { key: "common.error.invalid" });
      const items = all.slice(start, start + size);
      return { items, next_cursor: start + size < all.length ? items.at(-1)!.id : null, ...facts };
    }),
    bind(pagesActions.saveTemplate, ({ request_id, ...asked }) => ports.write(store => {
      try { return createPagesDocument(store, store.templateDraft(asked.id, asked.title), request_id, asked); }
      catch (error) {
        if (error instanceof RangeError) throw pagesErrors.unsupported("Document has content Pages cannot keep in a template", { key: "pages.note.unsupported-op" });
        throw error;
      }
    })),
    bind(pagesActions.defaultTemplate, async ({ template_key }, caller) => {
      if (!ports.defaultTemplate) throw pagesErrors.unavailable("Person settings are unavailable", { key: "common.error.unavailable" });
      if (template_key !== null && !(await templateChoices(ports, caller)).all.some(row => row.template_key === template_key)) {
        throw pagesErrors.not_found("Template not found", { key: "pages.error.template-not-found" });
      }
      await caller.beforeEffect();
      ports.defaultTemplate.set(template_key);
      return { template_key };
    }),
    bind(pagesActions.versions, input => ports.read(store => store.versions(input.id, input, ports.versionChoices?.(input.id) ?? []))),
    bind(pagesActions.version, async input => ({ version_uuid: input.version_uuid, ...await fixedVersionOf(ports, input) })),
    bind(pagesActions.docx, input => exportDocx(ports, input)),
    bind(pagesActions.get, (input) => ports.read(store => ({ document: store.get(input.id) }))),
    bind(pagesActions.addPicture, ({ src }) => ports.write(store => ({ src: store.keepPicture(src) }))),
    bind(pagesActions.picture, ({ src }) => ports.read(store => store.pictureContent(src))),
    bind(pagesActions.missingPictures, ({ srcs }) => ports.read(store => ({ missing: store.missingPictures(srcs) }))),
    bind(pagesActions.create, async ({ request_id, ...rest }, caller) => {
      const asked = written(rest, caller, true), fields = await withPublishedTemplate(ports, asked);
      return ports.write(store => createPagesDocument(store, fields, request_id, rest));
    }),
    bind(pagesActions.update, (input, caller) => ports.write(store => {
      // The person's own editing (the Pages page, autosave) needs no taking back; what an agent or workflow changed does.
      if (caller.audience === "user") return { document: store.update(input.id, written(input, caller)), change_id: null };
      const before = store.get(input.id);
      const document = store.update(input.id, written(input, caller));
      return before.version === document.version ? { document, change_id: null } : { document, change_id: store.keepChange(before, document), changed_places: changedPlaces(before, document) };
    })),
    bind(pagesActions.change, ({ change_id }) => ports.read(store => { const { title, before, after } = store.readChange(change_id); return { changes: [{ name: title, before, after }] }; })),
    bind(pagesActions.revert, (input) => ports.write(store => ({ document: store.revertChange(input.change_id) }))),
    bind(pagesActions.delete, (input) => ports.write(store => { const { title } = store.get(input.id); return { ok: true, removal_id: store.delete(input.id), title }; })),
    bind(pagesActions.restore, (input) => ports.write(store => ({ document: store.restore(input.removal_id) }))),
    bind(pagesActions.revertBatch, (input) => ports.write(store => { store.revertBatch(input.undo); return { ok: true }; })),
    bind(pagesActions.discardUntouched, (input) => ports.write(store => { store.discardUntouched(input.id); return { ok: true }; })),
    bind(pagesActions.discard, (input) => ports.write(store => {
      store.discard(input.id, input.creation_token);
      return { ok: true };
    })),
    bind(pagesActions.createFolder, (input) => ports.write(store => ({ folder: store.createFolder(input) }))),
    bind(pagesActions.updateFolder, (input) => ports.write(store => {
      const { id, title } = store.getFolder(input.id), folder = store.updateFolder(input.id, input);
      return { folder, ...(folder.title === title ? {} : { previous: { id, title, document_ids: [] } }) };
    })),
    bind(pagesActions.deleteFolder, (input) => ports.write(store => ({ ok: true as const, removed: store.deleteFolder(input.id, input.expected_updated_at) }))),
    bind(pagesActions.restoreFolder, (input) => ports.write(store => ({ folder: store.restoreFolder(input.folder, input.expected_updated_at) }))),
    bind(pagesActions.previewImport, async (input, caller) => {
      const { documents, warnings } = await ports.prepareImport(input.files, caller);
      return { documents: documents.map(document => ({ ...document, body: withoutPictureData(document.body) })), warnings };
    }),
    bind(pagesActions.import, async (input, caller) => {
      const prepared = await ports.prepareImport(input.files, caller);
      const byKey = new Set(prepared.documents.map(document => document.key));
      if (input.selected_keys.some(key => !byKey.has(key))) throw pagesErrors.invalid("Import selection is missing from the batch", { key: "pages.error.import-selection-missing" });
      const documents = prepared.documents.filter(document => input.selected_keys.includes(document.key));
      const folder_id = input.folder_id?.trim() ?? "";
      const request_hash = sha256Json({ files: canonicalJsonValue(input.files), selected_keys: [...input.selected_keys].sort(), folder_id });
      return ports.write(store => ({ ...store.importUndoable({ request_id: input.request_id.toLowerCase(), request_hash, folder_id, documents }),
        warnings: [...new Set([...prepared.warnings, ...documents.flatMap(document => document.warnings)])] }));
    }),
    bindArtifactContinue(pagesActions.artifactContinue, [PAGES_ARTIFACT_TYPE_ID, IMPORTED_DOCUMENT_TYPE], async (artifact, caller, value, request_id) => {
      if (artifact.artifact_type_id === PAGES_ARTIFACT_TYPE_ID) {
        const content = pagesContentOf(value);
        const document = await ports.write(store => createPagesDocument(store, { title: content.title, body: content.body }, request_id).document);
        return { surface: PAGES_PLUGIN_ID, id: document.id, title: document.title };
      }
      // An imported file Pages can read is parsed the way Pages imports files.
      const files = continuedFiles(importedDocumentFile(artifact));
      const prepared = await ports.prepareImport(files, caller);
      const documents = prepared.documents;
      if (!documents.length) throw pagesErrors.invalid("Version has no content to continue from", { key: "pages.error.version-empty" });
      const request_hash = sha256Json({ files: canonicalJsonValue(files), selected_keys: documents.map(document => document.key).sort(), folder_id: "" });
      const [first] = await ports.write(store => store.importDocuments({ request_id: request_id ? request_id.toLowerCase() : randomUUID(), request_hash, folder_id: "", documents }));
      return { surface: PAGES_PLUGIN_ID, id: first!.id, title: first!.title };
    }, ports.kept),
    bind(pagesActions.artifactReferrers, (input) => ports.read(store => ({ referrers: store.list()
      .filter(document => linksToArtifactVersion(document.body, input.reference))
      .map(document => ({ subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, title: pagesDisplayTitle(document), open: { surface: PAGES_PLUGIN_ID, id: document.id } })) }))),
    bind(pagesActions.bodyFromMarkdown, ({ markdown }) => ({ body: bodyFromMarkdown(markdown) })),
    bind(pagesActions.importDocuments, (input) => ports.write(store => store.importUndoable(input))),
    bind(pagesOnboardingDocuments, (input) => importOnboardingDocuments(input, { convert: bodyFromMarkdown,
      importPart: async (request_id, request_hash, document) => (await ports.write(store => store.importDocuments({ request_id, request_hash, documents: [document] })))[0]! })),
    bind(pagesActions.generations, input => ports.read(store => store.generations(input))),
    bind(pagesActions.generation, (input) => ports.read(store => ({ record: store.generation(input.request_id) }))),
    bind(pagesActions.generate, (input, caller) => {
      // A card can carry the original preset while the person supplies their own requirements.
      const { mode, ...draft } = input;
      const record: PagesGenerationRecord = { ...draft, ...(!draft.instructions && mode ? { mode } : {}), project_id: callerProject(caller), status: "running", document_id: null, error: null, updated_at: new Date().toISOString() };
      return generatePagesFromMaterials(ports, caller, record, ports.complete ? prompt => ports.complete!(prompt,
        { signal: caller.signal, beforeDispatch: caller.beforeEffect, retain_for_retry: true }) : undefined);
    }, caller => actionAvailabilityForCaller(caller, ports.modelAvailability())),
    bind(pagesActions.ai, async (input, caller) => {
      ports.read(store => store.get(input.id));
      caller.signal?.throwIfAborted();
      const result = await runPagesAi(input, ports.complete ? async (prompt, output) => {
        const reply = await ports.complete!(prompt, { signal: caller.signal, beforeDispatch: caller.beforeEffect, ...(output ? { output } : {}) });
        caller.signal?.throwIfAborted();
        await caller.beforeEffect();
        reply.validateResult();
        return reply;
      } : undefined);
      caller.signal?.throwIfAborted();
      // The result is a candidate the editor offers at the selection; a body edited meanwhile keeps both (decision 70).
      return result;
    }, caller => actionAvailabilityForCaller(caller, ports.modelAvailability())),
    bind(pagesActions.artifactPin, pin, publishable),
    bind(pagesActions.artifactDiff, (input) => diffFixedVersions(ports, input)),
    bindArtifactCompare(pagesActions.artifactCompare, PAGES_ARTIFACT_TYPE_ID,
      // A document moved to another partition is not in this library: the 成果库 asks placement whether it moved (`artifact-library-http.ts`).
      // Strip `room_checkpoint` the same way `pinPagesDocument` does so collab documents never falsely report "source changed".
      (id) => objectOrMissing(() => ports.read(store => fixedPagesContent(store.whole(id, { partial: true })))),
      (payload, object) => sameArtifactFields(payload, object, ["title", "body", "template_key"]), undefined, ports.kept),
    bind(pagesActions.extract, (input) => ports.write(store => store.extract(input.id))),
  ];
}

/**
 * What an agent, a workflow or MCP writes is what the editor can show. Markdown is converted by Pages itself; a body
 * must fit Pages' schema, or nothing is saved and the caller hears which names to use. (A body the editor cannot parse
 * opened as an empty page, and the next keystroke there saved the empty page over it.) The person's own editor always
 * writes its own structure.
 */
function written<T extends PagesCreate | PagesUpdate>(input: T, caller: ActionCallContext, creating = false) {
  const { markdown, ...rest } = input;
  if (markdown !== undefined) {
    if (rest.body !== undefined) throw pagesErrors.invalid("Received both markdown and body", { key: "pages.error.body-sources" });
    checkMarkdownSize(markdown);
    const converted = convertImportContent({ name: rest.title ?? "", format: "markdown", content: markdown }, { mode: "document" });
    // Only a new document takes its title from the Markdown; rewriting a body must not rename what the person titled.
    return { ...rest, ...(rest.title !== undefined || !creating ? {} : { title: converted.title }), body: converted.body };
  }
  if (rest.body === undefined || caller.audience === "user" || !rest.body.content?.length) return rest;
  try { pagesSchema.nodeFromJSON(rest.body).check(); }
  catch {
    const names = Object.keys(pagesSchema.nodes).filter(name => name !== "doc" && name !== "text");
    throw pagesErrors.invalid(`Invalid body. Use markdown or these nodes: ${names.join(", ")}`, { key: "pages.error.body-format" });
  }
  return rest;
}

export { PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from "./store-support.js";
