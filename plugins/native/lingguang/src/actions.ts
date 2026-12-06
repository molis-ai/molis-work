import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { nullableSchema, objectSchema as object, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { randomUUID } from "node:crypto";
import { LINGGUANG_CONVERSATION } from "./prompts.js";
import { ActionError, FRAGMENT_ANY_OBJECT, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type FragmentActionOffer, type FragmentOffersInput, type ActionAvailability, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LingguangSpark, LingguangSparkSummary } from "./contract.js";
import type { LingguangConversationState, LingguangStore, LingguangStores } from "./store.js";
import { createLingguangSearchHandlers, lingguangSearchActions, revisionOf } from "./search.js";
import { lingguangErrors } from "./error.js";
import { cutCharacters, cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

const text = { type: "string" };
const id = { type: "string", minLength: 1 };
const ids = { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: id };
const spark = object({ id, project_id: id, title: text, body: text, source_kind: { const: "manual" }, status: { enum: ["inbox", "discarded"] }, created_at: text, updated_at: text });
const sparkSummary = object({ id, project_id: id, title: text, summary: text, source_kind: { const: "manual" }, status: { enum: ["inbox", "discarded"] }, created_at: text, updated_at: text });
const conversation = object({ id, project_id: id, spark_ids: { type: "array", items: id }, created_at: text, updated_at: text });
const message = object({ id, conversation_id: id, role: { enum: ["user", "assistant", "stub"] }, body: text, created_at: text });
const conversationState = object({ conversation, sparks: { type: "array", items: spark }, messages: { type: "array", items: message } });
const fields = { title: { type: "string", maxLength: 80 }, body: { type: "string" } };
const read = ["lingguang:read"], write = ["lingguang:write"];
const CONCURRENT = new Set(["conversation.message", "material.read", "source.read"]);
type MaterialUpload = { file_name: string; data_base64: string };
type MaterialSource = { url: string };
/** Text read from a file or a public page. Reading keeps no spark: the person keeps what they want from it. */
interface LingguangMaterial { text: string; title?: string; file_name?: string; source_url?: string; partial?: boolean; issues?: string[] }
/** What the Host's reader returns; only the text and what it says about its coverage are kept. */
interface LingguangHostMaterial { text: string; title?: string; file_name?: string; source_url?: string; coverage?: string | { status?: string; issues?: string[] } }
const material = object({ text, title: text, file_name: text, source_url: text, partial: { type: "boolean" }, issues: { type: "array", items: text } }, ["text"]);
function define<I, O>(name: string, version: number, title: string, description: string, operation: ActionShape, input: ActionSchema,
  output: ActionSchema, permissions: readonly string[], execution?: ActionDefinition["action"]["execution"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`lingguang.${name}`, operation, { title, description, ...(execution ? { execution } : {}),
    audiences: ["user", "workflow", "agent", "mcp"],
    permissions, subject_kinds: ["lingguang_spark"], input_schema: input, output_schema: output,
    // A reply waits on a model, and reading a file or page on its source: neither holds the project's queue.
    ...(CONCURRENT.has(name) ? { scheduling: "concurrent" as const } : {}) }, version);
}
export const withActionMetadata = <I, O>(definition: ActionDefinition<I, O>, extra: Partial<ActionDefinition["action"]>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, ...extra } });
/**
 * 「记下灵光」 for what the person has in hand (context-program §3.3, quick-create §7): a creation entry on `lingguang.create`.
 * The offers query below computes its whole input from the selection without a model; it shows nothing on the bar by itself.
 */
const LINGGUANG_INTAKE = { intake_id: "capture", item_kind: "lingguang_spark", title: "灵光", verb: "记下灵光", material_field: "body",
  describe: "一个想法或一闪而过的念头，先记下、稍后再想；不是要去做的事，也不是要留存的资料",
  examples: ["也许可以让新人先看一遍历史讨论", "周报能不能自动生成", "试试把评审改到周四"], prepare: { capability_id: "lingguang.fragment.offers", version: 1 },
  // The project home's starting point (contract-design §2.4), on the same entry.
  start: { title: "记下一点灵感", hint: "还没想清楚，也可以先留下。", title_text: { key: "lingguang.directory.start-title" }, hint_text: { key: "lingguang.directory.start-hint" } } } as const;

export const lingguangActions = {
  list: define<PageRequest, Page<LingguangSparkSummary>>("list", 1, "灵光列表", "按页读取当前项目尚未丢弃的灵光摘要；完整正文用 get 读", "query",
    object({ cursor: nullableSchema(text), page_size: { type: "integer", minimum: 1 } }, []), object({ items: { type: "array", items: sparkSummary }, next_cursor: nullableSchema(text) }), read),
  get: define<{ id: string }, { spark: LingguangSpark }>("get", 1, "读取灵光", "读取当前项目的一条灵光，包括已丢弃记录", "query", object({ id }), object({ spark }), read),
  // Noting a spark is taken back by discarding it (kept as a discarded record, not erased), only while it is as it was noted:
  // A replay keeps created_at even after edits, so it cannot bless a later revision for undo.
  create: withActionMetadata(define<{ title?: string; body?: string; request_id?: string }, { spark: LingguangSpark }>("create", 1, "记下灵光", "在当前项目保存一条灵光；带同一 request_id 重试同样的内容时返回第一次保存的那条，同一 request_id 换了内容会被拒绝", "local_write",
    object({ ...fields, request_id: { type: "string", minLength: 1, maxLength: 160 } }, []), object({ spark }), write), { invalidates: [], intake: LINGGUANG_INTAKE,
    undo: { capability_id: "lingguang.revert", version: 1, input: { id: "spark.id", expected_updated_at: "spark.created_at" } } }),
  update: withActionMetadata(define<{ id: string; title?: string; body?: string; expected_updated_at?: string }, { spark: LingguangSpark }>("update", 1, "修改灵光", "修改当前项目灵光；提供读取时的 updated_at 可防止覆盖其他编辑", "local_write",
    object({ id, ...fields, expected_updated_at: text }, ["id"]), object({ spark }), write), { invalidates: ["self", "search"] }),
  discard: withActionMetadata(define<{ ids: string[]; expected_updated_at?: Record<string, string> }, { ok: true }>("discard", 1, "丢弃灵光", "全部对象校验通过后将所选灵光移出列表，保留原数据；按灵光 id 提供读取时的 updated_at 可防止丢掉别处刚写了字的那条，其中任何一条已变化则整批不丢",
    "local_write", object({ ids, expected_updated_at: { type: "object", additionalProperties: text } }, ["ids"]), object({ ok: { const: true } }), write), { invalidates: [] }),
  revert: withActionMetadata(define<{ id: string; expected_updated_at: string }, { ok: true }>("revert", 1, "撤销记下灵光", "撤销刚记下的一条灵光：移出列表、保留原数据；记下之后在别处改过就拒绝，不丢也不改", "local_write",
    object({ id, expected_updated_at: text }), object({ ok: { const: true } }), write), { invalidates: [] }),
  openConversation: withActionMetadata(define<{ spark_ids: string[] }, LingguangConversationState>("conversation.open", 1, "打开灵光对话", "为所选灵光打开或恢复原有对话与历史，不调用模型", "local_write", object({ spark_ids: ids }), conversationState, [...read, ...write]), { subject_kinds: ["lingguang_conversation"], result_subject: { id: "conversation.id" } }),
  getConversation: define<{ id: string }, LingguangConversationState>("conversation.get", 1, "读取灵光对话", "读取当前项目的一场对话、关联灵光和历史消息", "query", object({ id }), conversationState, read),
  message: withActionMetadata(define<{ id: string; body: string }, LingguangConversationState>("conversation.message", 1, "继续灵光对话", "结合所选灵光和历史生成回复；需要文字模型，失败保留原会话且不生成占位回复", "local_write",
    object({ id, body: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" } }), conversationState, [...read, ...write, "model:invoke"], { cost: "metered" }), { subject_kinds: ["lingguang_conversation"], result_subject: { id: "conversation.id" } }),
  searchEntries: lingguangSearchActions.entries,
  subject: lingguangSearchActions.subject,
  /**
   * Where a spark lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a spark across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("lingguang.placement.export", 1, ["lingguang_spark"], "灵光", read),
  placementPut: withActionMetadata(defineObjectPutAction("lingguang.placement.put", 1, ["lingguang_spark"], "灵光", [...read, ...write]), { invalidates: [] }),
  placementRemove: withActionMetadata(defineObjectRemoveAction("lingguang.placement.remove", 1, ["lingguang_spark"], "灵光", [...read, ...write]), { invalidates: [] }),
  readFile: define<MaterialUpload, LingguangMaterial>("material.read", 1, "读取文件内容", "提取上传文件的文字（含图片里的文字），不保存灵光；音视频不转写", "local_write",
    object({ file_name: { type: "string", minLength: 1, maxLength: 240 }, data_base64: { type: "string", minLength: 1 } }, ["file_name", "data_base64"]), material, [...write, "materials:read"]),
  readSource: define<MaterialSource, LingguangMaterial>("source.read", 1, "读取链接内容", "读取公开网页或视频字幕的文字，不保存灵光；遵守原来源的边界", "local_write",
    object({ url: { type: "string", minLength: 1, maxLength: 2000 } }, ["url"]), material, [...write, "materials:fetch"]),
  fragmentOffers: defineFragmentOffersAction("lingguang.fragment.offers", 1, [FRAGMENT_ANY_OBJECT], "选中的内容可以记下", read, []),
};
/** The complete `lingguang.create` input for a fragment; pure. The same request id saves it once. */
export function prepareLingguangFragmentOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const text = input.fragment.targets.map(target => target.text.trim()).filter(Boolean).join("\n\n");
  if (!text) return [];
  const first = text.split("\n")[0]!.trim();
  const title = [...first].length > 40 ? [...first].slice(0, 39).join("") + "…" : first;
  const from = input.fragment.object.title ? `\n\n出自：${input.fragment.object.title}` : "";
  const body = text + from;
  return [{ offer_id: "capture", title: "记下灵光", action: { capability_id: "lingguang.create", version: 1 },
    input: { title, body, request_id: cutHead(input.request_id, 160) }, summary: `在灵光里记下一条：「${title}」`, editable: ["title", "body"] }];
}

export const LINGGUANG_ACTIONS: readonly ActionDefinition[] = Object.values(lingguangActions);
export const LINGGUANG_ACTION_PERMISSIONS = [...new Set(LINGGUANG_ACTIONS.flatMap(definition => definition.action.permissions))];
export interface LingguangActionPorts extends LingguangStores {
  ui?: Pick<PluginUiClient, "invalidate">;
  /** Reading files and public pages, where this machine can. */
  readFile?(input: MaterialUpload, caller: ActionExecutionContext): Promise<LingguangHostMaterial>;
  readSource?(input: MaterialSource, caller: ActionExecutionContext): Promise<LingguangHostMaterial>;
  completeText?(prompt: InstructedPrompt, options: { signal?: AbortSignal; beforeDispatch?: () => Promise<void>; onText?: (delta: string) => void }): Promise<string>;
  modelAvailability(): ActionAvailability;
}

export function createLingguangActionHandlers(ports: LingguangActionPorts): ActionHandlerBinding[] {
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding => ({
    capability_id: definition.capability_id, version: definition.version, handle: (caller, input) => handle(input as I, caller), ...(availability ? { availability } : {}),
  });
  async function writeSparks<T>(caller: ActionExecutionContext, run: (store: LingguangStore, changed: (id: string) => void) => T): Promise<T> {
    const subjects: { kind: string; id: string }[] = [];
    const value = await ports.write(caller, store => run(store, id => subjects.push({ kind: "lingguang_spark", id })));
    if (subjects.length) ports.ui?.invalidate({ topics: ["self", "search"], subjects });
    return value;
  }
  return [
    bind(lingguangActions.placementExport, input => ports.read(store => store.exportRecord(input.subject.id))),
    bind(lingguangActions.placementPut, (input, caller) => {
      if (input.kind !== "lingguang_spark") throw lingguangErrors.invalid("这里只能放灵光");
      return writeSparks(caller, (store, changed) => {
        const spark = store.putRecord(input.record, input.request_id, input.target_id, changed);
        return { subject: { kind: "lingguang_spark", id: spark.id }, project_id: spark.project_id, revision: revisionOf(spark) };
      });
    }),
    bind(lingguangActions.placementRemove, (input, caller) => writeSparks(caller, (store, changed) => {
      const removed = store.removeCarried(input.subject.id, input.revision);
      if (removed) changed(input.subject.id);
      return { subject: input.subject, removed };
    })),
    bind(lingguangActions.list, input => ports.read(store => store.listPage(input))),
    bind(lingguangActions.get, (input) => ports.read(store => ({ spark: store.get(input.id) }))),
    bind(lingguangActions.fragmentOffers, input => ({ offers: prepareLingguangFragmentOffers(input) })),
    bind(lingguangActions.readFile, async (input, caller) => {
      caller.on_progress?.({ stage: "extracting", progress: 0 });
      return keptMaterial(await ports.readFile!(input, caller));
    }, () => reading(ports.readFile)),
    bind(lingguangActions.readSource, async (input, caller) => {
      caller.on_progress?.({ stage: "extracting", progress: 0 });
      return keptMaterial(await ports.readSource!(input, caller));
    }, () => reading(ports.readSource)),
    bind(lingguangActions.create, (input, caller) => writeSparks(caller, (store, changed) => ({ spark: store.create(input, changed) }))),
    bind(lingguangActions.update, (input, caller) => ports.write(caller, store => ({ spark: store.update(input.id, input) }))),
    bind(lingguangActions.discard, (input, caller) => writeSparks(caller, (store, changed) => { store.discard(input.ids, input.expected_updated_at, changed); return { ok: true }; })),
    bind(lingguangActions.revert, (input, caller) => writeSparks(caller, (store, changed) => { store.discard([input.id], { [input.id]: input.expected_updated_at }, changed); return { ok: true }; })),
    bind(lingguangActions.openConversation, (input, caller) => ports.write(caller, store => store.openConversation(input.spark_ids))),
    bind(lingguangActions.getConversation, (input) => ports.read(store => store.conversation(input.id))),
    bind(lingguangActions.message, async (input, caller) => {
      const snapshot = ports.read(store => store.conversation(input.id));
      if (snapshot.sparks.some(spark => spark.status !== "inbox")) throw lingguangErrors.invalid("关联灵光已丢弃，不能继续这场对话");
      if (!ports.completeText) throw new ActionError("actions.connection_required", "请先配置文字模型，再继续对话");
      const prompt = conversationPrompt(snapshot, input.body);
      caller.signal?.throwIfAborted();
      caller.on_progress?.({ stage: "waiting", progress: 0 });
      // What the model writes reaches the page as a preview; only the checked reply below is saved.
      const reply = (await ports.completeText(prompt, { signal: caller.signal, beforeDispatch: caller.beforeEffect,
        ...(caller.on_progress ? { onText: (delta: string) => caller.on_progress!({ stage: "writing", progress: 0, text_delta: delta }) } : {}) })).trim();
      caller.signal?.throwIfAborted();
      if (!reply) throw lingguangErrors.empty_reply("模型没有返回正文，输入已保留，可重试");
      return ports.write(caller, store => store.addReply(input.id, input.body, reply, snapshot));
    }, () => ports.modelAvailability()),
    ...createLingguangSearchHandlers(ports.read),
  ];
}

const reading = (port: unknown): ActionAvailability => port ? { available: true } : { available: false, code: "actions.connection_required", reason: "这里不能读取文件或链接" };
/** What a spark keeps of a reading: all of it, and it says when the reading itself is not all of the source (decision 70). */
function keptMaterial(read: LingguangHostMaterial): LingguangMaterial {
  const coverage = typeof read.coverage === "string" ? { status: read.coverage, issues: [] as string[] } : { status: read.coverage?.status, issues: read.coverage?.issues ?? [] };
  return { text: read.text, ...(read.title ? { title: cutCharacters(read.title, 200) } : {}), ...(read.file_name ? { file_name: read.file_name } : {}),
    ...(read.source_url ? { source_url: read.source_url } : {}), ...(coverage.status && coverage.status !== "sufficient" ? { partial: true } : {}), ...(coverage.issues.length ? { issues: coverage.issues } : {}) };
}
const SPARK_IN_PROMPT = 12_000;
/** A spark's opening part for the conversation, said so when the rest is left out: up to SPARK_IN_PROMPT UTF-16 units, as the whole prompt is counted, and never half a character. */
function sparkOpening(body: string): string {
  if (body.length <= SPARK_IN_PROMPT) return body;
  let end = 0;
  for (const character of body) {
    if (end + character.length > SPARK_IN_PROMPT) break;
    end += character.length;
  }
  return body.slice(0, end) + "\n（以下省略）";
}
function conversationPrompt(state: LingguangConversationState, body: string): InstructedPrompt {
  // The person may rewrite the instruction, so the untrusted-materials notice belongs to the fixed fence below, not to the instruction (S-13).
  // A spark read from a file or page can be long: the conversation gets its opening part, said so.
  const material = { sparks: state.sparks.map(({ title, body }) => ({ title, body: sparkOpening(body) })),
    history: state.messages.filter(message => message.role !== "stub").map(({ role, body }) => ({ role, body })), message: body };
  const data = fencedMaterials(material, "MATERIALS_" + randomUUID());
  if (data.length > 180_000) throw lingguangErrors.context_too_large("这场对话的材料过长，请减少所选灵光后开启对话");
  return instructed(LINGGUANG_CONVERSATION, data);
}
