import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage, objectSchema as object, arraySchema as array, createActionDefinition, type InferActionInput, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createHash, randomUUID } from "node:crypto";
import { ActionError, DOCUMENT_GENERATION_PROTOCOL, retainActionAuthority, FRAGMENT_ANY_OBJECT, bindArtifactPreview, defineArtifactPreviewAction, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, defineArtifactReferrersAction, linksToArtifactVersion, bindArtifactCompare, objectOrMissing, sameArtifactFields, actionFieldValue, defineFileContentAction, defineFileEntriesAction, defineFragmentOffersAction, fileContentOf, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineSearchEntriesAction, defineSubjectContextAction, type ActionAvailability, type ActionCallContext, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { IMPORTED_DOCUMENT_READ_TYPES, IMPORTED_DOCUMENT_TYPE, importedDocumentFile } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { createPagesCommentHandlers, pagesCommentActions } from "./comment-actions.js";
import { createPagesLandingHandlers, definePagesLandingActions } from "./landing-actions.js";
import { MAX_BODY_CHARS, pagesBodyChars, parsePagesBody } from "./document.js";
import { blocksFromMarkdown } from "./paste-markdown.js";
import { pagesErrors } from "./error.js";
import { PAGES_ARTIFACT_TYPE_ID, PAGES_ARTIFACT_SCHEMA_VERSION, PAGES_PLUGIN_ID, type PagesBody, type PagesFolder, type PagesRecord, type PagesInputSnapshot, type PagesGenerationRecord } from "./contract.js";
import { PAGES_AI_COMMANDS, type PagesAiRequest, type PagesAiResult } from "./ai.js";
import { runPagesAi } from "./ai-run.js";
import type { PagesImportFile, PreparedPagesImport } from "./import-files.js";
import type { promotePagesDocument } from "./promote.js";
import { PAGES_IMPORT_MAX_DOCUMENTS, type PagesStores } from "./store.js";
import type { PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { generatePagesFromMaterials } from "./generate.js";
import { pagesTemplateSummaries } from "./templates.js";
import { convertImportContent } from "./import-content.js";
import { importOnboardingDocuments, pagesOnboardingDocuments } from "./onboarding-documents.js";
import { pagesSchema, nodeFromUnknown, pagesNodeJSON } from "./schema.js";
import { nodesToMarkdown } from "./to-markdown.js";
import { PAGES_FRAGMENT_CHOICES, preparePagesFragmentOffers } from "./fragment-offers.js";
import { PAGES_DOCUMENT_INTAKE, preparePagesIntakeOffers } from "./intake-offers.js";
import { createPagesDocument, type CreatedPagesDocument } from "./create-document.js";
import { bindPresentationValuesHandler } from "@molis-ai/molis-work-contracts/platform/presentation";
import { pagesPresentationValues, PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from "./presentation.js";
import { pagesDelegations } from "./delegation.js";
import { comparePagesFixedVersions, type PagesFixedVersion, type PagesVersionDiffResult } from "./version-diff.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageOutput, pageSize } from "./pagination.js";
import { PAGES_GENERATION_KIND } from "./refresh.js";
export { PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from "./presentation.js";

const text = { type: "string" };

/** The materials' JSON in the prompt, in characters as the Host counts them: 180,000 for the prompt's data, less the fixed 4,237
 * characters around it (`标题：` + an 80-character title + `\n用户要求：` + 4,000-character requirements + `\n\n` + the 146-character
 * `fencedMaterials` untrusted notice and nonce fence around the JSON), rounded down to leave room. The Host also leaves its own
 * 98 characters of slack above 180,000. */
const PAGES_MATERIALS_JSON_MAX_CHARS = 175_700;

/** The materials' JSON is part of the prompt the model port measures in characters: it would refuse this generation anyway when that
 * JSON pushes the prompt over its limit, so the same check is made here, before the request is taken and a generation record is written.
 * Units are never fewer than characters and never more than twice as many, so only the band in between needs its characters counted once. */
function materialsJsonFits(inputs: readonly PagesInputSnapshot[]) {
  const json = JSON.stringify(inputs);
  return json.length <= 2 * PAGES_MATERIALS_JSON_MAX_CHARS && (json.length <= PAGES_MATERIALS_JSON_MAX_CHARS || [...json].length <= PAGES_MATERIALS_JSON_MAX_CHARS);
}

/** The materials the prompt will actually carry: the request's own, unless an earlier record of the same request (same hash) keeps the
 * snapshot it started with; a completed record replays without any prompt, and a changed hash is refused by beginGeneration. Null means
 * there is no prompt length to check. */
function promptMaterialsOf(inputs: readonly PagesInputSnapshot[], prior: PagesGenerationRecord | null, requestHash: string): readonly PagesInputSnapshot[] | null {
  if (!prior) return inputs;
  if (prior.request_hash && prior.request_hash !== requestHash) return null;
  return prior.status === "completed" && prior.document_id ? null : prior.inputs;
}
const id = { type: "string", minLength: 1, pattern: "\\S" };
const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" };
const body = object({ type: { const: "doc" }, content: array({}) }, ["type"]);
const pageProperties = { id, project_id: id, title: text, body, folder_id: text, starred: { type: "boolean" }, goal_id: text,
  artifact_id: text, artifact_version: { type: "integer", minimum: 0 }, created_at: text, updated_at: text, version: { type: "integer", minimum: 1 } };
const page = object({ ...pageProperties, publication_pending: object({ version: { type: "integer", minimum: 1 }, source_version: { type: "integer", minimum: 1 }, goal_id: text }) }, Object.keys(pageProperties));
const folder = object({ id, project_id: id, title: text, created_at: text, updated_at: text });
const pagesLandingActions = definePagesLandingActions(page);
const fields = { title: { type: "string", maxLength: 80 }, body, folder_id: text, starred: { type: "boolean" }, goal_id: { type: "string", maxLength: 80 } };
// What an agent or a workflow writes: Markdown that Pages converts, or a body in Pages' own structure (checked before saving).
const writeFields = { ...fields,
  body: { ...body, description: "Pages 自己的文档结构（ProseMirror JSON，节点名用 Pages 的：paragraph、heading、bullet_list、ordered_list、list_item、table、table_row、table_header、table_cell 等）；由助理或流程写正文时优先用 markdown" },
  markdown: { type: "string", minLength: 1, maxLength: 1_000_000, description: "正文的 Markdown 写法（标题、列表、表格、引用、代码块都可以），由 Pages 转换成文档；与 body 只给一个" } };
const files = { ...array(object({ name: text, data: text })), minItems: 1, maxItems: 100 };
const prepared = object({ documents: array(object({ key: id, name: text, title: text, body, warnings: array(text) })), warnings: array(text) });
const version = { type: "integer", minimum: 1 };
const fixedVersion = { ...version, maximum: Number.MAX_SAFE_INTEGER, type: "integer" } as const;
const pageInput = object(pageFields, [] as const);
const versionsInput = object({ id: { ...id, type: "string" } as const, ...pageFields }, ["id"] as const);
const artifactDiffInput = object({ id: { ...id, type: "string" } as const, before_version: fixedVersion, after_version: fixedVersion },
  ["id", "before_version", "after_version"] as const);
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
const snapshot = object({ entry_id: id, item_id: id, revision: version, title: text, body: text, url: { type: ["string", "null"] }, source_label: text, captured_at: text, provenance: array({ type: "object" }) });
const generation = object({ request_id: id, project_id: id, request_hash: id, status: { enum: ["running", "failed", "completed"] }, document_id: { type: ["string", "null"] }, inputs: array(snapshot), instructions: text, title: text, error: { type: ["string", "null"] }, updated_at: text });
const requestIdentity = { request_id: { type: "string", minLength: 1, maxLength: 160 }, request_hash: { type: "string", minLength: 1, maxLength: 160 } };
const read = ["pages:read"], write = ["pages:write"];
/** Parsing uploaded files (Word, ZIP, text) is the platform's material reader, asked from inside the importing action. */
const MATERIALS_READ = "materials:read";
type Fields = { title?: string; body?: PagesBody; folder_id?: string; starred?: boolean; goal_id?: string };
type WrittenFields = Fields & { markdown?: string };
/** What Pages can start documents from: text it reads, and the Word, CSV and ZIP (e.g. Notion export) files it parses. */
export const PAGES_READABLE_EXTENSIONS = [".md", ".markdown", ".txt", ".html", ".htm", ".csv", ".docx", ".zip"];
export const PAGES_READABLE_FILE = new RegExp(`(?:${PAGES_READABLE_EXTENSIONS.map(extension => extension.replace(".", "\\.")).join("|")})$`, "iu");
const afterCommit = { invalidates: [] } as const;
function define<I, O>(name: string, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, permissions: readonly string[], execution?: ActionDefinition["action"]["execution"], scheduling?: ActionDefinition["action"]["scheduling"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`pages.${name}`, operation, { title, description, ...(execution ? { execution } : {}),
    audiences: ["user", "workflow", "agent", "mcp"],
    ...(operation === "query" ? {} : afterCommit), permissions, subject_kinds: [PAGES_SUBJECT_KIND], input_schema: input, output_schema: output,
    ...(operation !== "query" && (output as { properties?: Record<string, unknown> }).properties?.document ? { result_subject: { id: "document.id", revision: "document.version" } } : {}),
    ...(scheduling ? { scheduling } : {}) });
}
const withAction = <I, O>(definition: ActionDefinition<I, O>, extra: Partial<ActionDefinition["action"]>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, ...extra } });
/** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
const searchRefresh = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  withAction(definition, { search_source: { ...definition.action.search_source!, refresh: { revalidate_on_visible: true } } });
const readOnly = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => withAction(definition, { effect: "read" });
/**
 * 「存为文档」 for what the person has in hand (context-program §21.10): a creation entry on `pages.create`, which is already taken back by
 * `pages.discard` while no one has changed the document. The query below computes its whole input from the passage without a model;
 * it shows nothing on the bar by itself. Selecting inside Pages offers it too: pulling a passage out into a document of its own.
 */
const PAGES_INTAKE = { intake_id: PAGES_DOCUMENT_INTAKE, item_kind: PAGES_SUBJECT_KIND, title: "文档", verb: "存为文档", material_field: "markdown",
  describe: "能独立成篇、以后还要改的内容：一段完整的说明、方案或纪要；一句话的事、要跟进的事、一闪而过的想法不放这里",
  examples: ["把这段整理成一篇文档", "把这份会议纪要存成文档", "这个方案单独写成一篇"], prepare: { capability_id: "pages.intake.offers" },
  // The project home's starting point (contract-design §2.4), on the same entry.
  start: { title: "写一份文档", hint: "把思路写下来，逐步整理成作品。", icon: "file", title_text: { key: "pages.directory.start-title" }, hint_text: { key: "pages.directory.start-hint" } } } as const;
export const pagesActions = {
  presentation: pagesPresentationValues,
  /** One document's current text, version and links, by the shared subject protocol (the Assistant, Home, references). */
  subject: withAction(defineSubjectContextAction("pages.subject.read", PAGES_SUBJECT_KIND, "文档", read), { execution: { cost: "none" } }),
  folderSubject: withAction(defineSubjectContextAction("pages.folders.get", PAGES_FOLDER_KIND, "文件夹", read), { execution: { cost: "none" } }),
  generationSubject: withAction(defineSubjectContextAction("pages.generations.subject", PAGES_GENERATION_KIND, "文稿生成记录", read), { execution: { cost: "none" } }),
  /** What can be done with part of a document; preparing reads and writes nothing (specs/archive/contextual-interaction §5.1). */
  fragmentOffers: defineFragmentOffersAction("pages.fragment.offers", [PAGES_SUBJECT_KIND], "文档片段可以做的事", read, PAGES_FRAGMENT_CHOICES),
  /** The input of 「存为文档」 for a passage from anywhere; no choices of its own, so it is only the `prepare` of `create`. */
  intakeOffers: defineFragmentOffersAction("pages.intake.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以存为文档", read, []),
  /** System search: every document of the project by version; its text is read back through `subject`. */
  searchEntries: searchRefresh(defineSearchEntriesAction("pages.search.entries", [{ kind: PAGES_SUBJECT_KIND, title: "文档", surface: "pages", glyph: "note" }], "文档", read)),
  /** The side panel's file tab (specs/archive/side-panel): documents by folder; the preview reads the same `subject` text. */
  fileEntries: defineFileEntriesAction("pages.files.entries", [{ kind: PAGES_SUBJECT_KIND, title: "文档", surface: "pages" }], "Pages 文档", read),
  /** The document as Markdown, the same conversion Pages uses when it hands a page to another plugin. */
  fileContent: defineFileContentAction("pages.files.content", [{ kind: PAGES_SUBJECT_KIND, title: "文档", surface: "pages" }], "Pages 文档", read),
  /** A pinned version of a document as Markdown (artifact-positioning A4), for the 成果库 and the side panel. */
  artifactPreview: defineArtifactPreviewAction("pages.artifacts.preview", "文档", read),
  /** Pins a document's current revision on the spot, for a Goal handing it in (A5); the same publication as `promote`. */
  artifactPin: withAction(defineArtifactPinAction("pages.artifacts.pin", PAGES_SUBJECT_KIND, "文档", [...read, ...write, "artifact:write"]), { ...afterCommit, scheduling: "concurrent", delegation: "confirmation-only" }),
  /** Whether a pinned version still matches the pages object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("pages.artifacts.compare", "文档", [...read]),
  artifactDiff: define<InferActionInput<typeof artifactDiffInput>, PagesVersionDiffResult>("artifacts.diff",
    "对比文档固定版本", "逐段读取同一篇文档的两个固定版本，查看改动前后的文字",
    "query", artifactDiffInput, artifactDiffOutput, [...read, "artifact:read"]),
  /** 「从这一版继续」 (A4b): a new document from a version of a document, or from an imported text file Pages can read. */
  // Continuing from an imported file parses it, which is a material read inside the action itself.
  artifactContinue: withAction(defineArtifactContinueAction("pages.artifacts.continue", "文档", [...read, ...write, MATERIALS_READ], { item_kind: PAGES_SUBJECT_KIND,
    // Its own documents, and the imported files it can read (artifact-positioning A3, A4b; PG-079).
    artifact_types: [{ artifact_type_id: PAGES_ARTIFACT_TYPE_ID, schema_version: PAGES_ARTIFACT_SCHEMA_VERSION }, ...IMPORTED_DOCUMENT_READ_TYPES],
    file: { extensions: PAGES_READABLE_EXTENSIONS, stored_text: true } }), { ...afterCommit, scheduling: "concurrent" }),
  /** 「被谁引用」 (artifact-positioning 五.1): documents whose text links to a version in the 成果库. */
  artifactReferrers: defineArtifactReferrersAction("pages.artifacts.referrers", "文档", read),
  /**
   * Where a document lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a document across
   * with these three parts. A move keeps its id; a copy is an independent document.
   */
  placementExport: defineObjectExportAction("pages.placement.export", [PAGES_SUBJECT_KIND], "文档", read),
  placementPut: withAction(defineObjectPutAction("pages.placement.put", [PAGES_SUBJECT_KIND], "文档", [...read, ...write]), afterCommit),
  placementRemove: withAction(defineObjectRemoveAction("pages.placement.remove", [PAGES_SUBJECT_KIND], "文档", [...read, ...write]), afterCommit),
  list: define<InferActionInput<typeof pageInput>, Page<PagesRecord>>("list", "文档列表", "按游标分页读取当前项目的文档，含正文、所在文件夹与版本", "query", pageInput, pageOutput(page), read),
  folders: withAction(define<InferActionInput<typeof pageInput>, Page<PagesFolder>>("folders.list", "文件夹列表", "按名称分页读取当前项目的文档文件夹，不含其中的文档", "query", pageInput, pageOutput(folder), read), { subject_kinds: [PAGES_FOLDER_KIND] }),
  templates: define<InferActionInput<typeof pageInput>, Page<ReturnType<typeof pagesTemplateSummaries>[number]>>("templates", "文档模板", "分页查看可以用于创建文档的内置模板", "query", pageInput, pageOutput(object({ id, title: text, summary: text })), read),
  versions: define<InferActionInput<typeof versionsInput>, Page<number>>("versions.list", "固定版本列表", "从新到旧分页列出可读取的文档固定版本号", "query", versionsInput, pageOutput(fixedVersion), [...read, "artifact:read"]),
  get: withAction(define<{ id: string }, { document: PagesRecord }>("get", "读取文档", "读取当前项目里的一篇文档（标题、正文、所在文件夹和版本号）；只读。之后修改它时要带这里的 version", "query", object({ id }), object({ document: page }), read), DOCUMENT_GENERATION_PROTOCOL["document.get"]),
  // A new document can be taken back while no one has changed it using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
  // Only the call that made it receives `creation_token`: a retry under the same request id returns the document as it is now (maybe edited
  // since) and carries no `creation_token`, so the undo, which reads it, is not offered there.
  create: withAction(define<WrittenFields & { template_id?: string; request_id?: string }, CreatedPagesDocument>("create", "新建文档", "在当前项目创建正文或使用内置模板；正文可用 markdown 给出，由 Pages 转换；只有本次真正新建才返回一次性 creation_token 供撤销，带同一 request_id 重试同样的内容时返回第一次创建的那篇且不返回 creation_token，同一 request_id 换了内容会被拒绝", "local_write",
    object({ ...writeFields, template_id: text, request_id: { type: "string", minLength: 1, maxLength: 160 } }, []), object({ document: page, creation_token: creationToken }, ["document"]), write),
    { delegation: pagesDelegations.create, intake: PAGES_INTAKE, undo: { capability_id: "pages.discard", input: { id: "document.id", creation_token: "creation_token" } } }),
  // Taking a document back requires the one-time creation_token returned by pages.create and removes the document only while unchanged (Decision 88 / Ruling 28 D1, C-08).
  discard: withAction(define<{ id: string; creation_token: string }, { ok: true }>("discard", "撤销新建文档", "撤回刚新建的文档：必须携带本次新建返回的一次性 creation_token，且只在新建后没被改过时删除；改过、凭据无效或已使用就不删并说明", "local_write", object({ id, creation_token: creationToken }), object({ ok: { const: true } }), write),
    { delegation: pagesDelegations.discard }),
  // An edit by an agent or a workflow keeps what it replaced (change_id), so the person can take it back while nothing changed since.
  update: withAction(define<WrittenFields & { id: string; read_version?: number; edited_blocks?: string[] }, { document: PagesRecord; change_id?: string | null }>("update", "修改文档", "修改文档，落在文档此刻的内容上；助理或流程的修改可用 pages.revert 撤回；正文可用 markdown 给出，由 Pages 转换。改正文时带上读取时的 version（read_version），并在 edited_blocks 列出你改过或新加的顶层段落的 attrs.id：读过之后别处也改了正文时按段落合并，只一边改的段落取那一边，别处新加的段落留下；两边改的是同一段且改得不同，留你的，紧跟着放另一处改的那一段（attrs.copy_of 标出它复制自哪一段）。不带 edited_blocks 时凡和此刻不同的段落都算你改的。不带 read_version 视为有意整篇替换，照写不合并。标题照给出的写", "local_write", object({ id, ...writeFields, read_version: version, edited_blocks: { type: "array", items: { type: "string", minLength: 1, maxLength: 80 }, maxItems: 20_000 } }, ["id"]), { type: "object", properties: { document: page, change_id: { type: ["string", "null"] } }, required: ["document"] }, write),
    { delegation: pagesDelegations.update, input_subject: { id: "id", expected_revision: "read_version" }, undo: { capability_id: "pages.revert", input: { change_id: "change_id" } } }),
  revert: withAction(define<{ change_id: string }, { document: PagesRecord }>("revert", "撤销对文档的修改", "把一次由助理或流程做的修改撤回到修改前；之后又被改过就不撤并说明", "local_write", object({ change_id: id }), object({ document: page }), write), { delegation: "confirmation-only" }),
  delete: withAction(define<{ id: string }, { ok: true }>("delete", "删除文档", "永久删除当前项目的一篇文档，不能撤销；已存为固定版本的成果不会随之删除", "destructive", object({ id }), object({ ok: { const: true } }), write), { delegation: pagesDelegations.delete }),
  createFolder: withAction(define<{ title?: string }, { folder: PagesFolder }>("folders.create", "新建文件夹", "在当前项目创建一个文档文件夹（可带名称）并返回它；文件夹只用来整理文档，不改动任何文档内容", "local_write", object({ title: { type: "string", maxLength: 40 } }, []), object({ folder }), write), { subject_kinds: [PAGES_FOLDER_KIND], invalidates: ["view:directory"], result_subject: { id: "folder.id" } }),
  updateFolder: withAction(define<{ id: string; title?: string }, { folder: PagesFolder }>("folders.update", "修改文件夹", "修改当前项目里一个文档文件夹的名称；只改名称，不移动或改动里面的文档", "local_write", object({ id, title: { type: "string", maxLength: 40 } }, ["id"]), object({ folder }), write), { subject_kinds: [PAGES_FOLDER_KIND] }),
  deleteFolder: withAction(define<{ id: string }, { ok: true }>("folders.delete", "删除文件夹", "删除文件夹并将文档移回根目录，保留文档", "destructive", object({ id }), object({ ok: { const: true } }), write), { subject_kinds: [PAGES_FOLDER_KIND] }),
  previewImport: define<{ files: PagesImportFile[] }, PreparedPagesImport>("import.preview", "预览导入", "解析上传的文档，不写入文档库", "query", object({ files }), prepared, [...read, MATERIALS_READ], undefined, "concurrent"),
  import: define<{ files: PagesImportFile[]; selected_keys: string[]; request_id: string; folder_id?: string }, { documents: PagesRecord[]; warnings: string[] }>("import", "导入文档", "提交预览选中的文档；同一请求标识可重试，保留已经导入后的编辑", "local_write",
    object({ files, selected_keys: { ...array(id), minItems: 1, maxItems: PAGES_IMPORT_MAX_DOCUMENTS, uniqueItems: true }, request_id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" }, folder_id: text }, ["files", "selected_keys", "request_id"]), object({ documents: array(page), warnings: array(text) }), [...write, MATERIALS_READ], undefined, "concurrent"),
  importDocuments: define<{ request_id: string; request_hash: string; documents: { title: string; body: PagesBody }[]; folder_id?: string }, { documents: PagesRecord[] }>("documents.import", "保存材料文档", "批量保存已解析的文档；调用方提供已确认意图的稳定请求标识与摘要，重试返回原文档且不覆盖后续编辑", "local_write",
    object({ ...requestIdentity, documents: { ...array(object({ title: fields.title, body })), minItems: 1, maxItems: PAGES_IMPORT_MAX_DOCUMENTS }, folder_id: text }, ["request_id", "request_hash", "documents"]), object({ documents: array(page) }), write),
  /**
   * Markdown as a Pages body, and nothing else: no document is read or written. The person's first-run flow converts the text it
   * adopts with it, so it needs none of Pages' internals; it is offered to the person only (not to workflows, agents or MCP). The
   * result never passes one document's limit: a text that converts to more gets `pages.body_too_large`, not a cut or a huge body.
   */
  bodyFromMarkdown: withAction(define<{ markdown: string }, { body: PagesBody }>("documents.body_from_markdown", "Markdown 转文档正文", "把 Markdown 转成 Pages 的文档正文；只转换，不读取也不写入任何文档。转换结果超过一篇文档能存的大小时返回 pages.body_too_large", "query",
    object({ markdown: { type: "string", minLength: 1, maxLength: 1_000_000 } }), object({ body }), read), { audiences: ["user"], subject_kinds: [] }),
  generations: withAction(define<InferActionInput<typeof pageInput>, Page<PagesGenerationRecord>>("generations.list", "文稿生成记录", "分页查看当前项目生成任务的输入快照、状态和文档引用", "query", pageInput, pageOutput(generation), read), DOCUMENT_GENERATION_PROTOCOL["generations.list"]),
  generation: withAction(define<{ request_id: string }, { record: PagesGenerationRecord | null }>("generations.get", "读取文稿生成任务", "读取一个稳定请求对应的生成记录；不存在时返回空", "query", object({ request_id: requestIdentity.request_id }), object({ record: { anyOf: [generation, { type: "null" }] } }), read), DOCUMENT_GENERATION_PROTOCOL["generations.get"]),
  generate: withAction(define<{ request_id: string; request_hash: string; inputs: PagesInputSnapshot[]; title: string; instructions: string }, { document: PagesRecord; replayed: boolean }>("generate", "材料生成文稿", "按调用方提供的材料快照生成文稿并保存；同一请求重试使用原快照，保留已生成后的手工编辑", "local_write",
    object({ ...requestIdentity, inputs: { ...array(snapshot), minItems: 1, maxItems: 20 }, title: { ...fields.title, minLength: 1, pattern: "\\S" }, instructions: { type: "string", minLength: 1, maxLength: 4000, pattern: "\\S" } }), object({ document: page, replayed: { type: "boolean" } }), [...read, ...write, "model:invoke"], { cost: "metered" }, "concurrent"), DOCUMENT_GENERATION_PROTOCOL.generate),
  // Only proposes text: nothing in the document changes until the person applies it through `update`.
  ai: readOnly(define<PagesAiRequest & { id: string }, PagesAiResult>("ai", "文档写作助手", "使用文字模型生成候选正文；用户确认或后续动作负责写入，缺少模型时拒绝执行", "local_write",
    object({ id, command: { enum: PAGES_AI_COMMANDS.map(command => command.id) }, text: { type: "string", minLength: 1, maxLength: 180000, pattern: "\\S" }, style: { enum: ["concise", "expand", "formal", "casual"] } }, ["id", "command", "text"]),
    object({ text, command: text, style: text, not_shorter: { type: "boolean" } }, ["text", "command"]), [...read, "model:invoke"], { cost: "metered" }, "concurrent")),
  promote: withAction(define<{ id: string; goal_id?: string }, { document: PagesRecord; artifact: { artifact_id: string; version: number }; recovered: boolean }>("promote", "发布文档成果", "将文档此刻的内容固定为一个成果版本", "local_write", object({ id, goal_id: fields.goal_id }, ["id"]), object({ document: page, artifact: object({ artifact_id: id, version }), recovered: { type: "boolean" } }), [...read, ...write, "artifact:write"], undefined, "concurrent"), { delegation: pagesDelegations.promote }),
  extract: define<{ id: string }, { document: PagesRecord; cards: number; created: PagesRecord[] }>("extract", "提取任务与知识", "从文档提取任务卡和知识页，一次事务保存全部结果", "local_write", object({ id }), object({ document: page, cards: { type: "integer", minimum: 0 }, created: array(page) }), [...read, ...write]),
};
/** The body of a Markdown text: Pages' own reader, else one paragraph; never one a document could not hold. */
function bodyFromMarkdown(markdown: string): PagesBody {
  const blocks = blocksFromMarkdown(markdown);
  const body = { type: "doc", content: blocks ? blocks.map(pagesNodeJSON) : [{ type: "paragraph", content: [{ type: "text", text: markdown }] }] } as PagesBody;
  if (pagesBodyChars(body) > MAX_BODY_CHARS) throw pagesErrors.body_too_large("转换后的正文超过一篇文档能存的大小");
  return body;
}
export const PAGES_ACTIONS: readonly ActionDefinition[] = [...Object.values(pagesCommentActions), ...Object.values(pagesLandingActions), ...Object.values(pagesActions), pagesOnboardingDocuments];
export const PAGES_ACTION_PERMISSIONS = [...new Set(PAGES_ACTIONS.flatMap(definition => definition.action.permissions))];
export interface PagesActionPorts extends PagesStores {
  /** The full result, so the synchronous `validateResult()` can run inside the write transaction. */
  complete?(prompt: InstructedPrompt, options: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> }): Promise<PluginModelResult>;
  modelAvailability(): ActionAvailability;
  prepareImport(files: readonly PagesImportFile[], caller: ActionExecutionContext): Promise<PreparedPagesImport>;
  readFixedVersion?(id: string, version: number): PagesFixedVersion | null;
  promote?(id: string, goalId: string | undefined, caller: ActionExecutionContext): ReturnType<typeof promotePagesDocument>;
}

function diffFixedVersions(ports: PagesActionPorts, input: InferActionInput<typeof artifactDiffInput>): PagesVersionDiffResult {
  ports.read(store => store.get(input.id));
  if (input.before_version === input.after_version) throw pagesErrors.invalid("请选择两个不同的固定版本");
  const before = ports.readFixedVersion?.(input.id, input.before_version);
  const after = ports.readFixedVersion?.(input.id, input.after_version);
  if (!before || !after) throw pagesErrors.not_found("找不到指定的固定版本，请刷新后重试");
  try {
    return comparePagesFixedVersions({ page_id: input.id, before_version: input.before_version, after_version: input.after_version, before, after });
  } catch (error) {
    if (error instanceof RangeError) throw pagesErrors.invalid("这个固定版本的正文无法读取");
    throw error;
  }
}

/**
 * The file Pages reads to continue from an imported 成果 version. An original the 成果库 keeps in its store (over 6 MB) continues from
 * the text read out of it, as Markdown.
 */
function continuedFiles(file: ReturnType<typeof importedDocumentFile>): { name: string; data: string }[] {
  if (!file || !(file.stored ? file.text?.trim() : PAGES_READABLE_FILE.test(file.filename))) throw pagesErrors.unsupported("Pages 读不了这一版：支持 Markdown、TXT、HTML、CSV、Word 与 ZIP");
  return [file.stored ? { name: file.filename.replace(/\.[^.]*$/u, "") + ".md", data: Buffer.from(file.text!, "utf8").toString("base64") }
    : { name: file.filename, data: file.data_base64 ?? Buffer.from(file.text ?? "", "utf8").toString("base64") }];
}

export function createPagesActionHandlers(ports: PagesActionPorts): ActionHandlerBinding[] {
  const prepareImport = async (files: readonly PagesImportFile[], caller: ActionExecutionContext) => {
    await caller.beforeEffect(); caller.signal?.throwIfAborted();
    const prepared = await ports.prepareImport(files, caller);
    await caller.beforeEffect(); caller.signal?.throwIfAborted();
    return prepared;
  };
  const project = (caller: ActionCallContext) => {
    if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目");
    return caller.project_id;
  };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding => ({
    capability_id: definition.capability_id, handle: (caller, input) => handle(input as I, retainActionAuthority(caller, { capability_id: definition.capability_id, provider_id: PAGES_PLUGIN_ID }, caller.beforeEffect)), ...(availability ? { availability } : {}),
  });
  const promote = (id: string, caller: ActionExecutionContext, goalId?: string) => {
    project(caller);
    if (!ports.promote) throw pagesErrors.unavailable("当前环境不能发出成果");
    return ports.promote(id, goalId, caller);
  };
  const publishable = () => ports.promote ? { available: true as const } : { available: false as const, code: "pages.unavailable", kind: "conflict" as const, reason: "当前环境不能发出成果" };
  return [...createPagesCommentHandlers(ports), ...createPagesLandingHandlers(pagesLandingActions, ports),
    bindPresentationValuesHandler(pagesActions.presentation, (input) => ports.read(store => store.presentationValues(input))),
    // The whole document (整篇) is prepared from its stored text; preparing never writes.
    bind(pagesActions.fragmentOffers, (input) => ({ offers: preparePagesFragmentOffers(input, PAGES_SUBJECT_KIND, undefined, id => ports.read(store => {
      try { return String(actionFieldValue("body", store.get(id).body) ?? ""); } catch { return null; }
    })) })),
    bind(pagesActions.intakeOffers, input => ({ offers: preparePagesIntakeOffers(input) })),
    bind(pagesActions.subject, (input, caller) => ports.read(store => {
      let document: PagesRecord;
      try { document = store.get(input.subject_id); }
      catch (error) { throw (error as { code?: string }).code === "pages.not_found" ? pagesErrors.not_found("文档不存在或已删除") : error; }
      return subjectContextPage({ subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, revision: String(document.version), title: document.title || "未命名文档",
        content: actionFieldValue("body", document.body), attached_to: document.goal_id ? [{ kind: "goal", id: document.goal_id }] : [], open: { surface: "pages", id: document.id } }, input, caller);
    })),
    bind(pagesActions.folderSubject, (input, caller) => ports.read(store => {
      const folder = store.getFolder(input.subject_id);
      return subjectContextPage({ subject: { kind: PAGES_FOLDER_KIND, id: folder.id }, revision: folder.updated_at, title: folder.title, content: folder.title }, input, caller);
    })),
    bind(pagesActions.generationSubject, (input, caller) => ports.read(store => {
      const record = store.generation(input.subject_id);
      if (!record) throw pagesErrors.not_found("找不到这次文稿生成记录");
      return subjectContextPage({ subject: { kind: PAGES_GENERATION_KIND, id: record.request_id }, revision: record.updated_at,
        title: record.title, content: record.status }, input, caller);
    })),
    bindSearchEntriesHandler(pagesActions.searchEntries, () => ports.read(store => store.list().map(document => ({
      subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, revision: String(document.version), title: document.title || "未命名文档", summary: "",
      updated_at: document.updated_at, content: "context" as const, open: { surface: "pages", id: document.id } })))),
    bindFileEntriesHandler(pagesActions.fileEntries, () => ports.read(store => {
      const folders = new Map(store.listFolders().map(folder => [folder.id, folder.title]));
      return store.list().map(document => ({
        subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, revision: String(document.version), title: document.title || "未命名文档",
        folder: document.folder_id && folders.get(document.folder_id) ? [folders.get(document.folder_id)!] : [], media_type: "text/markdown",
        size: null, updated_at: document.updated_at, open: { surface: "pages", id: document.id } }));
    })),
    bindArtifactPreview(pagesActions.artifactPreview, PAGES_ARTIFACT_TYPE_ID, artifact => {
      const payload = (artifact.payload ?? {}) as { title?: unknown; body?: unknown };
      const nodes: Array<Parameters<typeof nodesToMarkdown>[0][number]> = [];
      nodeFromUnknown(payload.body).forEach(node => { nodes.push(node); });
      const title = typeof payload.title === "string" && payload.title ? payload.title : artifact.title;
      return { media_type: "text/markdown", text: `# ${title}\n\n${nodesToMarkdown(nodes).trim()}\n` };
    }),
    bind(pagesActions.fileContent, (input) => ports.read(store => {
      let document: PagesRecord;
      try { document = store.get(input.subject.id); }
      catch (error) { throw (error as { code?: string }).code === "pages.not_found" ? pagesErrors.not_found("文档不存在或已删除") : error; }
      const nodes: Array<Parameters<typeof nodesToMarkdown>[0][number]> = [];
      nodeFromUnknown(document.body).forEach(node => { nodes.push(node); });
      const title = document.title || "未命名文档";
      return fileContentOf({ subject: input.subject, revision: String(document.version), title, media_type: "text/markdown", text: `# ${title}\n\n${nodesToMarkdown(nodes).trim()}\n` });
    })),
    bind(pagesActions.placementExport, (input, caller) => {
      project(caller);
      return ports.read(store => store.exportRecord(input.subject.id));
    }),
    bind(pagesActions.placementPut, (input, caller) => {
      if (input.kind !== PAGES_SUBJECT_KIND) throw pagesErrors.invalid("这里只能放文档");
      return ports.write(caller, store => {
        const document = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, project_id: project(caller), revision: String(document.version) };
      });
    }),
    bind(pagesActions.placementRemove, (input, caller) => ports.write(caller, store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bind(pagesActions.list, input => ports.read(store => store.list(input))),
    bind(pagesActions.folders, input => ports.read(store => store.listFolders(input))),
    bind(pagesActions.templates, input => {
      const items = pagesTemplateSummaries().filter(row => input.cursor == null || row.id > input.cursor).sort((a, b) => a.id < b.id ? -1 : 1);
      const size = pageSize(input);
      return { items: items.slice(0, size), next_cursor: items.length > size ? items[size - 1]!.id : null };
    }),
    bind(pagesActions.versions, input => ports.read(store => store.versions(input.id, input, version => Boolean(ports.readFixedVersion?.(input.id, version))))),
    bind(pagesActions.get, (input) => ports.read(store => ({ document: store.get(input.id) }))),
    bind(pagesActions.create, ({ request_id, ...rest }, caller) => ports.write(caller, store => createPagesDocument(store, written(rest, caller, true), request_id))),
    bind(pagesActions.update, (input, caller) => ports.write(caller, store => {
      // The person's own editing (the Pages page, autosave) needs no taking back; what an agent or workflow changed does.
      if (caller.audience === "user") return { document: store.update(input.id, written(input, caller)), change_id: null };
      const before = store.get(input.id);
      const document = store.update(input.id, written(input, caller));
      return { document, change_id: before.version === document.version ? null : store.keepChange(before, document) };
    })),
    bind(pagesActions.revert, (input, caller) => ports.write(caller, store => ({ document: store.revertChange(input.change_id) }))),
    bind(pagesActions.delete, (input, caller) => ports.write(caller, store => {
      store.delete(input.id);
      return { ok: true };
    })),
    bind(pagesActions.discard, (input, caller) => ports.write(caller, store => {
      store.discard(input.id, input.creation_token);
      return { ok: true };
    })),
    bind(pagesActions.createFolder, (input, caller) => ports.write(caller, store => ({ folder: store.createFolder(input) }))),
    bind(pagesActions.updateFolder, (input, caller) => ports.write(caller, store => ({ folder: store.updateFolder(input.id, input) }))),
    bind(pagesActions.deleteFolder, (input, caller) => ports.write(caller, store => {
      store.deleteFolder(input.id);
      return { ok: true };
    })),
    bind(pagesActions.previewImport, (input, caller) => prepareImport(input.files, caller)),
    bind(pagesActions.import, async (input, caller) => {
      const prepared = await prepareImport(input.files, caller);
      const byKey = new Set(prepared.documents.map(document => document.key));
      if (input.selected_keys.some(key => !byKey.has(key))) throw pagesErrors.invalid("选择的文档不在这批文件中，请重新预览");
      const documents = prepared.documents.filter(document => input.selected_keys.includes(document.key));
      const folder_id = input.folder_id?.trim() ?? "";
      const request_hash = createHash("sha256").update(JSON.stringify({ files: input.files, selected_keys: [...input.selected_keys].sort(), folder_id })).digest("hex");
      return ports.write(caller, store => ({ documents: store.importDocuments({ request_id: input.request_id.toLowerCase(), request_hash, folder_id, documents }),
        warnings: [...new Set([...prepared.warnings, ...documents.flatMap(document => document.warnings)])] }));
    }),
    bindArtifactContinue(pagesActions.artifactContinue, [PAGES_ARTIFACT_TYPE_ID, IMPORTED_DOCUMENT_TYPE], async (artifact, caller) => {
      if (artifact.artifact_type_id === PAGES_ARTIFACT_TYPE_ID) {
        const payload = (artifact.payload ?? {}) as { title?: unknown; body?: unknown };
        const document = await ports.write(caller, store => store.create({ title: typeof payload.title === "string" ? payload.title : artifact.title, body: parsePagesBody(payload.body) }));
        return { surface: "pages", id: document.id, title: document.title };
      }
      // An imported file Pages can read is parsed the way Pages imports files.
      const files = continuedFiles(importedDocumentFile(artifact));
      const prepared = await prepareImport(files, caller);
      const documents = prepared.documents;
      if (!documents.length) throw pagesErrors.invalid("这一版没有可以继续的正文");
      const request_hash = createHash("sha256").update(JSON.stringify({ files, selected_keys: documents.map(document => document.key).sort(), folder_id: "" })).digest("hex");
      const [first] = await ports.write(caller, store => store.importDocuments({ request_id: randomUUID(), request_hash, folder_id: "", documents }));
      return { surface: "pages", id: first!.id, title: first!.title };
    }),
    bind(pagesActions.artifactReferrers, (input) => ports.read(store => ({ referrers: store.list()
      .filter(document => linksToArtifactVersion(document.body, input.reference))
      .map(document => ({ subject: { kind: PAGES_SUBJECT_KIND, id: document.id }, title: document.title || "未命名文档", open: { surface: "pages", id: document.id } })) }))),
    bind(pagesActions.bodyFromMarkdown, ({ markdown }) => ({ body: bodyFromMarkdown(markdown) })),
    bind(pagesActions.importDocuments, (input, caller) => ports.write(caller, store => ({ documents: store.importDocuments(input) }))),
    bind(pagesOnboardingDocuments, (input, caller) => importOnboardingDocuments(input, { convert: bodyFromMarkdown,
      importPart: async (request_id, request_hash, document) => (await ports.write(caller, store => store.importDocuments({ request_id, request_hash, documents: [document] })))[0]! })),
    bind(pagesActions.generations, input => ports.read(store => store.generations(input))),
    bind(pagesActions.generation, (input) => ports.read(store => ({ record: store.generation(input.request_id) }))),
    bind(pagesActions.generate, (input, caller) => {
      const units = input.inputs.reduce((sum, item) => sum + item.body.length, 0), promptMaterials = promptMaterialsOf(input.inputs, ports.read(store => store.generation(input.request_id)), input.request_hash);
      // A character is at most two UTF-16 units, so over 200,000 units is always over 100,000 characters: only the middle band is expanded and counted.
      if (units > 200_000 || (units > 100_000 && input.inputs.reduce((sum, item) => sum + [...item.body].length, 0) > 100_000) || (promptMaterials !== null && !materialsJsonFits(promptMaterials))) throw pagesErrors.invalid("材料过长，请减少所选条目");
      const record: PagesGenerationRecord = { ...input, project_id: project(caller), status: "running", document_id: null, error: null, updated_at: new Date().toISOString() };
      return generatePagesFromMaterials(ports, caller, record, ports.complete ? prompt => ports.complete!(prompt, { signal: caller.signal, beforeDispatch: caller.beforeEffect }) : undefined);
    }, () => ports.modelAvailability()),
    bind(pagesActions.ai, async (input, caller) => {
      ports.read(store => store.get(input.id));
      caller.signal?.throwIfAborted();
      const result = await runPagesAi(input, ports.complete ? async prompt => (await ports.complete!(prompt, { signal: caller.signal, beforeDispatch: caller.beforeEffect })).text : undefined);
      caller.signal?.throwIfAborted();
      // The result is a candidate the editor offers at the selection; a body edited meanwhile keeps both (decision 70).
      return result;
    }, () => ports.modelAvailability()),
    bind(pagesActions.promote, (input, caller) => promote(input.id, caller, input.goal_id), publishable),
    bind(pagesActions.artifactPin, async (input, caller) => { const { artifact, recovered } = await promote(input.subject_id, caller); return { artifact, recovered }; }, publishable),
    bind(pagesActions.artifactDiff, (input) => diffFixedVersions(ports, input)),
    bindArtifactCompare(pagesActions.artifactCompare, PAGES_ARTIFACT_TYPE_ID, (id) => objectOrMissing(() => ports.read(store => store.get(id))),
      // A document moved to another partition is not in this library: the 成果库 asks placement whether it moved (`artifact-library-http.ts`).
      (payload, object) => sameArtifactFields(payload, object, ["title", "body"])),
    bind(pagesActions.extract, (input, caller) => ports.write(caller, store => store.extract(input.id))),
  ];
}

/**
 * What an agent, a workflow or MCP writes is what the editor can show. Markdown is converted by Pages itself; a body
 * must fit Pages' schema, or nothing is saved and the caller hears which names to use. (A body the editor cannot parse
 * opened as an empty page, and the next keystroke there saved the empty page over it.) The person's own editor always
 * writes its own structure.
 */
function written<T extends WrittenFields>(input: T, caller: ActionCallContext, creating = false): Omit<T, "markdown"> {
  const { markdown, ...rest } = input;
  if (markdown !== undefined) {
    if (rest.body !== undefined) throw pagesErrors.invalid("markdown 与 body 只给一个");
    const converted = convertImportContent({ name: rest.title || "未命名文档", format: "markdown", content: markdown });
    // Only a new document takes its title from the Markdown; rewriting a body must not rename what the person titled.
    return { ...rest, ...(rest.title || !creating ? {} : { title: [...converted.title].slice(0, 80).join("") }), body: converted.body };
  }
  if (rest.body === undefined || caller.audience === "user" || !rest.body.content?.length) return rest;
  try { pagesSchema.nodeFromJSON(rest.body).check(); }
  catch (error) {
    const names = Object.keys(pagesSchema.nodes).filter(name => name !== "doc" && name !== "text").join("、");
    throw pagesErrors.invalid(`正文不是 Pages 能显示的结构（${error instanceof Error ? error.message : String(error)}），没有保存。节点用 Pages 自己的名字（${names}），或改用 markdown 字段给出正文，由 Pages 转换。`);
  }
  return rest;
}
