import { arraySchema, createActionDefinition, nullableSchema, objectSchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler as bind, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionAvailability, ActionExecutionContext, ActionDefinition, ActionHandlerBinding, ActionSchema, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { generateCogniaDraft, type CogniaAiPorts } from "./ai.js";
import type { CogniaStore, CogniaStores } from "./store.js";
import { COGNIA_LIMITS, COGNIA_PLUGIN_ID, type Domain, type Draft, type ImportFile, type Material, type Preview, type Receipt, type Source, type SourceKind } from "./types.js";
import * as s from "./action-schema.js";
import { cogniaSearchActions, createCogniaSearchHandlers } from "./search.js";

const read = ["cognia:read"], write = [...read, "cognia:write"];
function define<I, O>(name: string, version: number, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, permissions = operation === "query" ? read : write, concurrent = false, required_actions?: ActionDefinition["action"]["required_actions"], execution?: ActionDefinition["action"]["execution"], audiences: ActionDefinition["action"]["audiences"] = ["user", "workflow", "agent", "mcp"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`cognia.${name}`, operation, { title, description, ...(execution ? { execution } : {}), scope: "project", audiences, permissions, subject_kinds: ["cognia_material"], input_schema: input, output_schema: output, ...(concurrent ? { scheduling: "concurrent" } : {}), ...(required_actions ? { required_actions } : {}) }, version);
}
function affects<I, O>(definition: ActionDefinition<I, O>, kind: string, invalidates?: readonly InvalidateTopic[]): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, subject_kinds: [kind], ...(invalidates && { invalidates }) } };
}
type Summary = Omit<Material, "body" | "frontmatter"> & { excerpt: string };
type Filters = { query?: string; domain_id?: string; source_id?: string };
type ImportInput = { kind: SourceKind; name: string; files: ImportFile[]; locator?: string; source_id?: string; domain_id?: string | null };
type DirectoryInput = { grant_id: string; path: string; kind: SourceKind; locator?: string; source_id?: string; domain_id?: string | null };
type Scan = { locator: string; name: string; files: ImportFile[] };
type Edit = { title: string; body: string; domain_id?: string | null };
type MaterialRef = { id: string; revision: number };
type AiInput = { material_ids?: string[]; material_refs?: MaterialRef[]; question?: string; domain_id?: string };
type Workspace = Page<Summary> & { domains: Domain[]; sources: Source[]; ai_available: boolean; ai_runtime: string | null; ai_unavailable_reason: string | null; limits: typeof COGNIA_LIMITS };
const aiFields = { question: { ...s.id, maxLength: 2000 }, domain_id: s.text };
export const cogniaActions = {
  workspace: define<Filters & PageRequest, Workspace>("workspace.get", 1, "读取 Cognia 知识库", "按搜索词、领域和来源读取资料摘要（游标分页）、领域与来源", "query", objectSchema({ ...s.pageRequest, query: { ...s.text, maxLength: 500 }, domain_id: s.text, source_id: s.text }, []), objectSchema({ items: arraySchema(s.summary), next_cursor: nullableSchema(s.text), domains: arraySchema(s.domain), sources: arraySchema(s.source), ai_available: { type: "boolean" }, ai_runtime: nullableSchema(s.text), ai_unavailable_reason: nullableSchema(s.text), limits: objectSchema(Object.fromEntries(Object.keys(COGNIA_LIMITS).map(key => [key, s.integer]))) })),
  search: define<Filters & PageRequest & { query: string }, Page<Summary>>("material.search", 1, "搜索 Cognia 资料", "只读搜索已导入知识，分页返回匹配资料的固定版本与正文前 600 字符；不读取任意路径", "query", objectSchema({ ...s.pageRequest, query: { ...s.id, pattern: "\\S" }, domain_id: s.text, source_id: s.text }, ["query"]), objectSchema({ items: arraySchema(s.summary), next_cursor: nullableSchema(s.text) })),
  read: define<{ id: string; revision?: number }, ReturnType<CogniaStore["detail"]>>("material.get", 1, "读取 Cognia 资料", "读取当前或指定固定版本、原文、链接及来源引用；指定版本在当前资料删除后仍可读取", "query", s.readInput, s.detail),
  download: define<{ id: string; revision?: number }, { data: string; filename: string; mime: string }>("material.download", 1, "下载 Cognia 原始文件", "返回指定资料版本的原始字节 Base64、文件名及 MIME；内容是不可信资料", "query", s.readInput, objectSchema({ data: s.text, filename: s.text, mime: s.text })),
  createDomain: affects(define<{ name: string }, { domain: Domain }>("domain.create", 1, "新建知识领域", "创建领域；同名领域返回原有身份", "local_write", objectSchema({ name: { ...s.id, maxLength: 120 } }), objectSchema({ domain: s.domain })), "cognia_domain"),
  updateDomain: affects(define<{ id: string; name: string }, { domain: Domain }>("domain.update", 1, "重命名知识领域", "修改原领域名称，保留资料引用", "local_write", objectSchema({ id: s.id, name: { ...s.id, maxLength: 120 } }), objectSchema({ domain: s.domain })), "cognia_domain"),
  deleteDomain: affects(define<{ id: string }, { deleted: true }>("domain.delete", 1, "删除知识领域", "将原领域资料、来源和草稿转为未分类；保留资料版本，移除该领域待提交预览", "destructive", objectSchema({ id: s.id }), s.deleted), "cognia_domain"),
  updateSource: affects(define<{ id: string; name: string }, { source: Source }>("source.update", 1, "重命名导入来源", "修改导入来源显示名称；手工与知识库内置来源不可修改", "local_write", objectSchema({ id: s.id, name: { ...s.id, maxLength: 200 } }), objectSchema({ source: s.source })), "cognia_source"),
  deleteSource: affects(define<{ id: string }, { deleted: true }>("source.delete", 1, "删除导入来源", "删除来源及当前资料和预览；保留已引用的固定资料版本", "destructive", objectSchema({ id: s.id }), s.deleted), "cognia_source"),
  createMaterial: affects(define<Edit, { material: Material }>("material.create", 1, "新建手工资料", "在原知识库保存一份手工文本资料，建立第一个版本", "local_write", objectSchema(s.materialInput, ["title", "body"]), objectSchema({ material: s.material })), "cognia_material", ["self", "search"]),
  updateMaterial: affects(define<Edit & { id: string;etag:string }, { material: Material }>("material.update", 1, "修改知识资料", "按读取时的 etag 修改手工或知识库资料并新增版本；资料已变化时拒绝旧编辑", "local_write", objectSchema({ id: s.id,etag:{...s.id,pattern:'^[a-f0-9]{64}$'}, ...s.materialInput }, ["id", "etag", "title", "body"]), objectSchema({ material: s.material })), "cognia_material", ["self", "search"]),
  deleteMaterial: define<{ id: string }, { deleted: true }>("material.delete", 1, "删除当前资料", "删除当前资料，已保存的固定版本引用仍有效", "destructive", objectSchema({ id: s.id }), s.deleted),
  preview: affects(define<ImportInput, { preview: Preview }>("import.preview", 1, "预览文件导入", "校验上传的原始文件 Base64 并保存导入预览；locator 仅用于来源标识，不读取本机路径", "local_write", objectSchema({ ...s.importFields, files: s.files, locator: s.text }, ["kind", "name", "files"]), objectSchema({ preview: s.preview })), "cognia_preview"),
  scan: define<{ grant_id: string; path: string }, Scan>("directory.scan", 1, "读取已授权的本机资料目录", "读取人在 Host 里授权过的目录下的相对路径；跳过符号链接、隐藏及不支持的文件，遵守文件与批次大小限制", "query", objectSchema({ grant_id: { ...s.id, maxLength: 200 }, path: { ...s.id, maxLength: 2000 } }, ["grant_id", "path"]), objectSchema({ locator: s.text, name: s.text, files: s.files }), ["directory:read"], true, undefined, undefined, ["user"]),
  previewDirectory: affects(define<DirectoryInput, { preview: Preview }>("import.directory_preview", 1, "预览已授权目录导入", "通过 Host 的目录授权读取形成导入预览；locator 仅用于来源标识，不读取本机路径；确认后才写入知识库", "local_write", objectSchema({ grant_id: { ...s.id, maxLength: 200 }, path: { ...s.id, maxLength: 2000 }, kind: s.kind, locator: s.text, source_id: s.id, domain_id: nullableSchema(s.text) }, ["grant_id", "path", "kind"]), objectSchema({ preview: s.preview }), [...write, "directory:read"], true, [{ capability_id: "cognia.directory.scan", version: 1, provider_id: COGNIA_PLUGIN_ID }, { capability_id: "cognia.import.preview", version: 1, provider_id: COGNIA_PLUGIN_ID }], undefined, ["user"]), "cognia_preview"),
  commit: affects(define<{ preview_id: string }, { receipt: Receipt }>("import.commit", 1, "确认资料导入", "原子提交预览；相同预览重试返回原回执，冲突时不部分导入", "local_write", objectSchema({ preview_id: s.id }), objectSchema({ receipt: s.receipt })), "cognia_material", []),
  cancel: affects(define<{ preview_id: string }, { cancelled: true }>("import.cancel", 1, "取消导入预览", "移除尚未提交的预览，已确认的导入保持有效", "local_write", objectSchema({ preview_id: s.id }), objectSchema({ cancelled: { const: true } })), "cognia_preview"),
  synthesize: affects(define<AiInput, { draft: Draft }>("knowledge.synthesize", 1, "整理知识资料", "根据 1–5 份资料生成带引用的待审阅草稿；material_refs 明确固定版本，material_ids 读取执行时当前版本，二者择一。需明确采纳才写入知识库", "local_write", { ...objectSchema({ material_ids: { ...arraySchema(s.id), minItems: 1, maxItems: 5, uniqueItems: true }, material_refs: { ...arraySchema(objectSchema({ id: s.id, revision: s.revision })), minItems: 1, maxItems: 5, uniqueItems: true }, question: aiFields.question }, []), oneOf: [{ required: ["material_ids"] }, { required: ["material_refs"] }] }, objectSchema({ draft: s.draft }), [...write, "model:invoke"], true, undefined, { cost: "metered" }), "cognia_draft"),
  query: affects(define<AiInput & { question: string }, { draft: Draft }>("knowledge.query", 1, "根据知识库回答问题", "在选定领域检索相关资料并生成有固定版本引用的草稿；无证据时不调用模型", "local_write", objectSchema(aiFields, ["question"]), objectSchema({ draft: s.draft }), [...write, "model:invoke"], true, undefined, { cost: "metered" }), "cognia_draft"),
  drafts: define<PageRequest, Page<Omit<Draft, "body" | "references">>>("draft.list", 1, "列出审阅草稿", "按页读取待审阅草稿摘要", "query",
    objectSchema(s.pageRequest, []), objectSchema({ items: arraySchema(objectSchema(s.draftFields)), next_cursor: nullableSchema(s.text) })),
  draft: define<{ id: string }, { draft: Draft }>("draft.get", 1, "读取审阅草稿", "读取尚未归档的草稿及生成时的固定版本证据", "query", objectSchema({ id: s.id }), objectSchema({ draft: s.draft })),
  saveDraft: affects(define<{ id: string }, { material: Material }>("draft.save", 1, "采纳知识草稿", "将草稿保存为知识库资料；重复采纳返回原资料，不重复创建", "local_write", objectSchema({ id: s.id }), objectSchema({ material: s.material })), "cognia_material", []),
  archiveDraft: affects(define<{ id: string }, { deleted: true }>("draft.archive", 1, "归档审阅草稿", "移出待审阅列表，保留已采纳资料的来源引用", "local_write", objectSchema({ id: s.id }), s.deleted), "cognia_draft"),
  searchEntries: cogniaSearchActions.entries,
  subject: cogniaSearchActions.subject,
  files: cogniaSearchActions.files,
};
export const COGNIA_ACTIONS: readonly ActionDefinition[] = Object.values(cogniaActions);
export const COGNIA_ACTION_PERMISSIONS = [...new Set(COGNIA_ACTIONS.flatMap(definition => definition.action.permissions))];
export interface CogniaActionPorts extends CogniaStores {
  ui?: Pick<PluginUiClient, "invalidate">;
  model(): CogniaAiPorts;
  ai(caller: ActionExecutionContext): CogniaAiPorts;
  actions: BoundActionClient;
  scan(grantId: string, path: string, signal?: AbortSignal): Promise<Scan>;
}
export function createCogniaActionHandlers(ports: CogniaActionPorts): ActionHandlerBinding[] {
  const model = () => { try { return ports.model(); } catch { return {}; } };
  const available = (): ActionAvailability => { const ai = model(); return ai.completeText ? { available: true } : { available: false, code: "actions.connection_required", reason: ai.unavailableReason ?? "尚未配置可用的文字模型，请检查模型设置和服务连接" }; };
  const summarize = (material: Material, query?: string): Summary => { const { body, frontmatter: _, ...rest } = material; const term = query?.trim().split(/\s+/u)[0], index = term ? body.toLocaleLowerCase().indexOf(term.toLocaleLowerCase()) : -1; return { ...rest, excerpt: query === undefined ? body.slice(0, 600) : index < 0 ? "" : body.slice(Math.max(0, index - 60), index + 120) }; };
  // The transaction supplies the IDs it actually wrote. A rolled back import or a replay never reaches the index.
  async function indexChanges<T>(caller: ActionExecutionContext, run: (store: CogniaStore, changed: (id: string) => void) => T): Promise<T> {
    const subjects: { kind: string; id: string }[] = [];
    const result = await ports.write(caller, store => run(store, id => subjects.push({ kind: "cognia_material", id })));
    if (subjects.length) ports.ui?.invalidate({ topics: ["search"], subjects });
    return result;
  }
  async function adoptMaterials<T>(caller: ActionExecutionContext, run: (store: CogniaStore, changed: (m: Material) => void) => T, draftId?: string): Promise<T> {
    const indexed: { kind: string; id: string }[] = [], local: { kind: string; id: string }[] = [];
    const result = await ports.write(caller, store => run(store, material => {
      const subjects = material.role === "attachment" ? local : indexed;
      subjects.push({ kind: "cognia_material", id: material.id });
    }));
    if (indexed.length) ports.ui?.invalidate({ topics: ["self", "search"], subjects: indexed });
    if (draftId && indexed.length) local.push({ kind: "cognia_draft", id: draftId });
    if (local.length) ports.ui?.invalidate({ topics: ["self"], subjects: local });
    return result;
  }
  const materials = (store: CogniaStore, input: Filters & PageRequest, excerptQuery?: string): Page<Summary> => {
    const page = store.materialPage(input, input.query, input.domain_id, input.source_id);
    return { ...page, items: page.items.map(item => summarize(item, excerptQuery)) };
  };
  return [
    bind(cogniaActions.workspace, input => ports.read(store => {
      const ai = model();
      return { ...materials(store, input, input.query ?? ""), domains: store.domains(), sources: store.sources(),
        ai_available: !!ai.completeText, ai_runtime: ai.runtimeLabel ?? null, ai_unavailable_reason: ai.unavailableReason ?? null, limits: COGNIA_LIMITS };
    })),
    bind(cogniaActions.search, input => ports.read(store => materials(store, input))),
    bind(cogniaActions.read, input => ports.read(store => store.detail(input.id, input.revision))),
    bind(cogniaActions.download, input => ports.read(store => { const { material, bytes } = store.download(input.id, input.revision); return { data: bytes.toString("base64"), filename: material.path.split("/").at(-1) ?? "material", mime: material.mime }; })),
    bind(cogniaActions.createDomain, (input, caller) => ports.write(caller, store => ({ domain: store.createDomain(input.name) }))),
    bind(cogniaActions.updateDomain, (input, caller) => ports.write(caller, store => ({ domain: store.renameDomain(input.id, input.name) }))),
    bind(cogniaActions.deleteDomain, (input, caller) => indexChanges(caller, (store, changed) => { store.deleteDomain(input.id, m => { if (m.role !== "attachment") changed(m.id); }); return { deleted: true }; })),
    bind(cogniaActions.updateSource, (input, caller) => ports.write(caller, store => ({ source: store.renameSource(input.id, input.name) }))),
    bind(cogniaActions.deleteSource, (input, caller) => indexChanges(caller, (store, changed) => { store.deleteSource(input.id, changed); return { deleted: true }; })),
    bind(cogniaActions.createMaterial, (input, caller) => ports.write(caller, store => ({ material: store.createMaterial(input) }))),
    bind(cogniaActions.updateMaterial, (input, caller) => ports.write(caller, store => ({ material: store.updateMaterial(input.id, input,input.etag) }))),
    bind(cogniaActions.deleteMaterial, (input, caller) => indexChanges(caller, (store, changed) => { if (store.read(input.id).role !== "attachment") changed(input.id); store.deleteMaterial(input.id); return { deleted: true }; })),
    bind(cogniaActions.preview, (input, caller) => ports.write(caller, store => ({ preview: store.preview({ ...input, locator: input.locator ?? "upload" }) }))),
    bind(cogniaActions.scan, (input, caller) => ports.scan(input.grant_id, input.path, caller.signal)),
    bind(cogniaActions.previewDirectory, async (input, caller) => { const scanned = await invokeNested(ports.actions, cogniaActions.scan, { grant_id: input.grant_id, path: input.path }, caller); await caller.beforeEffect(); caller.assert_authority_current?.(); caller.signal?.throwIfAborted(); const name = directoryLocatorName(input.locator, scanned.name); return invokeNested(ports.actions, cogniaActions.preview, { ...scanned, name, ...(input.locator === undefined ? {} : { locator: input.locator }), kind: input.kind, source_id: input.source_id, domain_id: input.domain_id }, caller); }),
    bind(cogniaActions.commit, (input, caller) => adoptMaterials(caller, (store, changed) => ({ receipt: store.commit(input.preview_id, changed) }))),
    bind(cogniaActions.cancel, (input, caller) => ports.write(caller, store => { store.cancelPreview(input.preview_id); return { cancelled: true }; })),
    bind(cogniaActions.synthesize, async (input, caller) => ({ draft: await generateCogniaDraft(ports, { ...input, mode: "synthesize" }, { ...ports.ai(caller), beforeEffect: caller.beforeEffect }) }), { availability: available }),
    bind(cogniaActions.query, async (input, caller) => ({ draft: await generateCogniaDraft(ports, { ...input, mode: "query" }, { ...ports.ai(caller), beforeEffect: caller.beforeEffect }) }), { availability: available }),
    bind(cogniaActions.drafts, input => ports.read(store => store.draftPage(input))),
    bind(cogniaActions.draft, input => ports.read(store => ({ draft: store.draft(input.id) }))),
    bind(cogniaActions.saveDraft, (input, caller) => adoptMaterials(caller, (store, changed) => ({ material: store.saveDraft(input.id, changed) }), input.id)),
    bind(cogniaActions.archiveDraft, (input, caller) => ports.write(caller, store => { store.archiveDraft(input.id); return { deleted: true }; })),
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
  if (!authority) throw new ActionError("actions.unredeemed", "宿主未提供目录导入授权检查");
  await authority();
  return actions.invoke(definition, input, { ...caller,
    beforeEffect: async () => { await caller.beforeEffect(); await authority(); },
    assert_authority_current: () => { caller.assert_authority_current?.(); authority.assertCurrent(); },
  });
}
