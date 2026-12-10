import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, type Filters } from "./pagination.js";
import { arraySchema, createActionDefinition, nullableSchema, objectSchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler as bind, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionAvailability, ActionExecutionContext, ActionDefinition, ActionHandlerBinding, ActionSchema, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { generateCogniaDraft, type CogniaAiPorts } from "./ai.js";
import type { CogniaStore, CogniaStores } from "./store.js";
import { COGNIA_LIMITS, COGNIA_PLUGIN_ID, cogniaErrors, requireCognia, type Domain, type Draft, type ImportFile, type Material, type Preview, type Receipt, type Source, type SourceKind } from "./types.js";
import * as s from "./action-schema.js";
import { cogniaSearchActions, createCogniaSearchHandlers } from "./search.js";

const read = ["cognia:read"], write = [...read, "cognia:write"];
const libraryTopics = ["view:cognia", "search"] as const;
const libraryOnly = ["view:cognia"] as const;
function writeTopics(name: string) {
  if (["import.preview", "import.directory_preview", "import.cancel"].includes(name)) return [];
  if (["material.create", "material.update", "material.delete", "draft.save", "import.commit", "source.delete", "domain.delete"].includes(name)) return libraryTopics;
  return libraryOnly;
}
function define<I, O>(name: string, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, permissions = operation === "query" ? read : write, concurrent = false, required_actions?: ActionDefinition["action"]["required_actions"], execution?: ActionDefinition["action"]["execution"], audiences: ActionDefinition["action"]["audiences"] = ["user", "workflow", "agent", "mcp"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`cognia.${name}`, operation, { title, description,
    ...(operation === "query" ? {} : { invalidates: writeTopics(name) }),
    ...(name === "material.create" || name === "material.update" || name === "draft.save" ? { result_subject: { id: "material.id", revision: "material.revision" } } : {}),
    ...(execution ? { execution } : {}), scope: "project", audiences, permissions, subject_kinds: ["cognia_material"], input_schema: input, output_schema: output, ...(concurrent ? { scheduling: "concurrent" } : {}), ...(required_actions ? { required_actions } : {}) });
}
type Summary = Omit<Material, "body" | "frontmatter"> & { excerpt: string };

type ImportInput = { kind: SourceKind; name: string; files: ImportFile[]; locator?: string; source_id?: string; domain_id?: string | null };
type DirectoryInput = { grant_id: string; path: string; kind: SourceKind; locator?: string; source_id?: string; domain_id?: string | null };
type Scan = { locator: string; name: string; files: ImportFile[] };
type Edit = { title: string; body: string; domain_id?: string | null };
type MaterialRef = { id: string; revision: number };
type AiInput = { material_ids?: string[]; material_refs?: MaterialRef[]; question?: string; domain_id?: string };
type Workspace = Page<Summary> & { context_complete: boolean; domains: readonly Domain[]; sources: readonly Source[]; drafts: readonly Omit<Draft, "body" | "references">[]; ai_available: boolean; ai_runtime: string | null; ai_unavailable_reason: string | null; limits: typeof COGNIA_LIMITS };
const aiFields = { question: { ...s.text, minLength: 1 }, domain_id: s.text };
export const cogniaActions = {
  workspace: define<Filters & PageRequest, Workspace>("workspace.get", "读取 Cognia 知识库", "按搜索词、领域和来源读取资料摘要、领域、来源及待审阅草稿", "query", objectSchema({ ...pageFields, query: { ...s.text, maxLength: 500 }, domain_id: s.text, source_id: s.text }, []), objectSchema({ items: arraySchema(s.summary), next_cursor: pageFields.cursor, context_complete: { type: "boolean" }, domains: arraySchema(s.domain), sources: arraySchema(s.source), drafts: arraySchema(s.draftSummary), ai_available: { type: "boolean" }, ai_runtime: nullableSchema(s.text), ai_unavailable_reason: nullableSchema(s.text), limits: objectSchema(Object.fromEntries(Object.keys(COGNIA_LIMITS).map(key => [key, s.integer]))) })),
  search: define<Filters & PageRequest & { query: string }, Page<Summary>>("material.search", "搜索 Cognia 资料", "只读搜索已导入知识，按游标返回匹配资料的固定版本与正文前 600 字符；不读取任意路径", "query", objectSchema({ ...pageFields, query: { ...s.id, pattern: "\\S" }, domain_id: s.text, source_id: s.text }, ["query"]), objectSchema({ items: arraySchema(s.summary), next_cursor: pageFields.cursor })),
  read: define<{ id: string; revision?: number }, ReturnType<CogniaStore["detail"]>>("material.get", "读取 Cognia 资料", "读取当前或指定固定版本、原文、链接及来源引用；指定版本在当前资料删除后仍可读取", "query", s.readInput, s.detail),
  download: define<{ id: string; revision?: number }, { data: string; filename: string; mime: string }>("material.download", "下载 Cognia 原始文件", "返回指定资料版本的原始字节 Base64、文件名及 MIME；内容是不可信资料", "query", s.readInput, objectSchema({ data: s.text, filename: s.text, mime: s.text })),
  createDomain: define<{ name: string }, { domain: Domain }>("domain.create", "新建知识领域", "创建领域；同名领域返回原有身份", "local_write", objectSchema({ name: { ...s.text, minLength: 1 } }), objectSchema({ domain: s.domain })),
  updateDomain: define<{ id: string; name: string }, { domain: Domain }>("domain.update", "重命名知识领域", "修改原领域名称，保留资料引用", "local_write", objectSchema({ id: s.id, name: { ...s.text, minLength: 1 } }), objectSchema({ domain: s.domain })),
  deleteDomain: define<{ id: string }, { deleted: true }>("domain.delete", "删除知识领域", "将原领域资料、来源和草稿转为未分类；保留资料版本，移除该领域待提交预览", "destructive", objectSchema({ id: s.id }), s.deleted),
  updateSource: define<{ id: string; name: string }, { source: Source }>("source.update", "重命名导入来源", "修改导入来源显示名称；手工与知识库内置来源不可修改", "local_write", objectSchema({ id: s.id, name: { ...s.text, minLength: 1 } }), objectSchema({ source: s.source })),
  deleteSource: define<{ id: string }, { deleted: true }>("source.delete", "删除导入来源", "删除来源及当前资料和预览；保留已引用的固定资料版本", "destructive", objectSchema({ id: s.id }), s.deleted),
  createMaterial: define<Edit, { material: Material }>("material.create", "新建手工资料", "在原知识库保存一份手工文本资料，建立第一个版本", "local_write", objectSchema(s.materialInput, ["title", "body"]), objectSchema({ material: s.material })),
  updateMaterial: define<Edit & { id: string; etag?: string }, { material: Material; previous: Material }>("material.update", "修改知识资料", "修改资料并新增版本（默认以最后写入为准并返回修改前版本供撤销，etag 仅作可选观察基线）；导入的资料改后标为本机已改，再次导入时保留本机版本", "local_write", objectSchema({ id: s.id, etag: { ...s.id, pattern: '^[a-f0-9]{64}$' }, ...s.materialInput }, ["id", "title", "body"]), objectSchema({ material: s.material, previous: s.material })),
  deleteMaterial: define<{ id: string }, { deleted: true }>("material.delete", "删除当前资料", "删除当前资料，已保存的固定版本引用仍有效", "destructive", objectSchema({ id: s.id }), s.deleted),
  preview: define<ImportInput, { preview: Preview }>("import.preview", "预览文件导入", "校验上传的原始文件 Base64 并保存导入预览；locator 仅用于来源标识，不读取本机路径", "local_write", objectSchema({ ...s.importFields, files: s.files, locator: s.text }, ["kind", "name", "files"]), objectSchema({ preview: s.preview })),
  scan: define<{ grant_id: string; path: string }, Scan>("directory.scan", "读取已授权的本机资料目录", "读取人在 Host 里授权过的目录下的相对路径；跳过符号链接、隐藏及不支持的文件，遵守文件与批次大小限制", "query", objectSchema({ grant_id: { ...s.id, maxLength: 200 }, path: { ...s.id, maxLength: 2000 } }, ["grant_id", "path"]), objectSchema({ locator: s.text, name: s.text, files: s.files }), ["directory:read"], true, undefined, undefined, ["user"]),
  previewDirectory: define<DirectoryInput, { preview: Preview }>("import.directory_preview", "预览已授权目录导入", "通过 Host 的目录授权读取形成导入预览；locator 仅用于来源标识，不读取本机路径；确认后才写入知识库", "local_write", objectSchema({ grant_id: { ...s.id, maxLength: 200 }, path: { ...s.id, maxLength: 2000 }, kind: s.kind, locator: s.text, source_id: s.id, domain_id: nullableSchema(s.text) }, ["grant_id", "path", "kind"]), objectSchema({ preview: s.preview }), [...write, "directory:read"], true, [{ capability_id: "cognia.directory.scan", provider_id: COGNIA_PLUGIN_ID }, { capability_id: "cognia.import.preview", provider_id: COGNIA_PLUGIN_ID }], undefined, ["user"]),
  commit: define<{ preview_id: string }, { receipt: Receipt }>("import.commit", "确认资料导入", "原子提交预览；相同预览重试返回原回执，冲突时不部分导入", "local_write", objectSchema({ preview_id: s.id }), objectSchema({ receipt: s.receipt })),
  cancel: define<{ preview_id: string }, { cancelled: true }>("import.cancel", "取消导入预览", "移除尚未提交的预览，已确认的导入保持有效", "local_write", objectSchema({ preview_id: s.id }), objectSchema({ cancelled: { const: true } })),
  synthesize: define<AiInput, { draft: Draft }>("knowledge.synthesize", "整理知识资料", "根据 1–5 份资料生成带引用的待审阅草稿；material_refs 明确固定版本，material_ids 读取执行时当前版本，二者择一。需明确采纳才写入知识库", "local_write", { ...objectSchema({ material_ids: { ...arraySchema(s.id), minItems: 1, maxItems: 5, uniqueItems: true }, material_refs: { ...arraySchema(objectSchema({ id: s.id, revision: s.revision })), minItems: 1, maxItems: 5, uniqueItems: true }, question: aiFields.question }, []), oneOf: [{ required: ["material_ids"] }, { required: ["material_refs"] }] }, objectSchema({ draft: s.draft }), [...write, "model:invoke"], true, undefined, { cost: "metered" }),
  query: define<AiInput & { question: string }, { draft: Draft }>("knowledge.query", "根据知识库回答问题", "由模型从选定领域的资料目录里挑出相关资料，再生成有固定版本引用的草稿；挑不出资料时不生成回答", "local_write", objectSchema(aiFields, ["question"]), objectSchema({ draft: s.draft }), [...write, "model:invoke"], true, undefined, { cost: "metered" }),
  draft: define<{ id: string }, { draft: Draft }>("draft.get", "读取审阅草稿", "读取尚未归档的草稿及生成时的固定版本证据", "query", objectSchema({ id: s.id }), objectSchema({ draft: s.draft })),
  saveDraft: define<{ id: string }, { material: Material }>("draft.save", "采纳知识草稿", "将草稿保存为知识库资料；重复采纳返回原资料，不重复创建", "local_write", objectSchema({ id: s.id }), objectSchema({ material: s.material })),
  archiveDraft: define<{ id: string }, { deleted: true }>("draft.archive", "归档审阅草稿", "移出待审阅列表，保留已采纳资料的来源引用", "local_write", objectSchema({ id: s.id }), s.deleted),
  searchEntries: cogniaSearchActions.entries,
  subject: cogniaSearchActions.subject,
  files: cogniaSearchActions.files,
};
export const COGNIA_ACTIONS: readonly ActionDefinition[] = Object.values(cogniaActions);
export const COGNIA_ACTION_PERMISSIONS = [...new Set(COGNIA_ACTIONS.flatMap(definition => definition.action.permissions))];
export interface CogniaActionPorts extends CogniaStores {
  model(): CogniaAiPorts;
  ai(caller: ActionExecutionContext): CogniaAiPorts;
  actions: BoundActionClient;
  scan(grantId: string, path: string, signal?: AbortSignal): Promise<Scan>;
}
export function createCogniaActionHandlers(ports: CogniaActionPorts): ActionHandlerBinding[] {
  const model = () => { try { return ports.model(); } catch { return {}; } };
  const available = (): ActionAvailability => { const ai = model(); return ai.completeText ? { available: true } : { available: false, code: "actions.connection_required", reason: ai.unavailableReason ?? "尚未配置可用的文字模型，请检查模型设置和服务连接" }; };
  const summarize = (material: Material, query?: string): Summary => { const { body, frontmatter: _, ...rest } = material; const term = query?.trim().split(/\s+/u)[0], index = term ? body.toLocaleLowerCase().indexOf(term.toLocaleLowerCase()) : -1; return { ...rest, excerpt: query === undefined ? body.slice(0, 600) : index < 0 ? "" : body.slice(Math.max(0, index - 60), index + 120) }; };
  return [
    bind(cogniaActions.workspace, input => ports.read(store => {
      const ai = model(), page = store.workspacePage(input, input);
      return { ...page, items: page.items.map(m => summarize(m, input.query ?? "")), ai_available: !!ai.completeText,
        ai_runtime: ai.runtimeLabel ?? null, ai_unavailable_reason: ai.unavailableReason ?? null, limits: COGNIA_LIMITS };
    })),
    bind(cogniaActions.search, input => ports.read(store => {
      const page = store.materialPage(input, input);
      return { ...page, items: page.items.map(m => summarize(m)) };
    })),
    bind(cogniaActions.read, input => ports.read(store => store.detail(input.id, input.revision))),
    bind(cogniaActions.download, input => ports.read(store => { const { material, bytes } = store.download(input.id, input.revision); return { data: bytes.toString("base64"), filename: material.path.split("/").at(-1) ?? "material", mime: material.mime }; })),
    bind(cogniaActions.createDomain, (input, caller) => ports.write(caller, store => ({ domain: store.createDomain(input.name) }))),
    bind(cogniaActions.updateDomain, (input, caller) => ports.write(caller, store => ({ domain: store.renameDomain(input.id, input.name) }))),
    bind(cogniaActions.deleteDomain, (input, caller) => ports.write(caller, store => { store.deleteDomain(input.id); return { deleted: true }; })),
    bind(cogniaActions.updateSource, (input, caller) => ports.write(caller, store => ({ source: store.renameSource(input.id, input.name) }))),
    bind(cogniaActions.deleteSource, (input, caller) => ports.write(caller, store => { store.deleteSource(input.id); return { deleted: true }; })),
    bind(cogniaActions.createMaterial, (input, caller) => ports.write(caller, store => ({ material: store.createMaterial(input) }))),
    bind(cogniaActions.updateMaterial, (input, caller) => ports.write(caller, store => {
      const previous = store.read(input.id);
      const material = store.updateMaterial(input.id, input, input.etag);
      return { material, previous };
    })),
    bind(cogniaActions.deleteMaterial, (input, caller) => ports.write(caller, store => { store.deleteMaterial(input.id); return { deleted: true }; })),
    bind(cogniaActions.preview, (input, caller) => ports.write(caller, store => ({ preview: store.preview({ ...input, locator: input.locator ?? "upload" }) }))),
    bind(cogniaActions.scan, (input, caller) => ports.scan(input.grant_id, input.path, caller.signal)),
    bind(cogniaActions.previewDirectory, async (input, caller) => { const scanned = await invokeNested(ports.actions, cogniaActions.scan, { grant_id: input.grant_id, path: input.path }, caller); await caller.beforeEffect(); caller.assert_authority_current?.(); caller.signal?.throwIfAborted(); const name = directoryLocatorName(input.locator, scanned.name); return invokeNested(ports.actions, cogniaActions.preview, { ...scanned, name, ...(input.locator === undefined ? {} : { locator: input.locator }), kind: input.kind, source_id: input.source_id, domain_id: input.domain_id }, caller); }),
    bind(cogniaActions.commit, (input, caller) => ports.write(caller, store => ({ receipt: store.commit(input.preview_id) }))),
    bind(cogniaActions.cancel, (input, caller) => ports.write(caller, store => { store.cancelPreview(input.preview_id); return { cancelled: true }; })),
    bind(cogniaActions.synthesize, async (input, caller) => ({ draft: await generateCogniaDraft(ports, { ...input, mode: "synthesize" }, { ...ports.ai(caller), beforeEffect: caller.beforeEffect }) }), { availability: available }),
    bind(cogniaActions.query, async (input, caller) => ({ draft: await generateCogniaDraft(ports, { ...input, mode: "query" }, { ...ports.ai(caller), beforeEffect: caller.beforeEffect }) }), { availability: available }),
    bind(cogniaActions.draft, input => ports.read(store => { const draft = store.drafts().find(d => d.id === input.id); requireCognia(draft, "草稿不存在", cogniaErrors.not_found); return { draft }; })),
    bind(cogniaActions.saveDraft, (input, caller) => ports.write(caller, store => ({ material: store.saveDraft(input.id) }))),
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
