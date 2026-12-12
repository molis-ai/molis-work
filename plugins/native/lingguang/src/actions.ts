import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { sparkPublication } from "./publication.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { objectSchema as object, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { randomUUID } from "node:crypto";
import type { PluginModelRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, bindActionHandler, FRAGMENT_ANY_OBJECT, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type FragmentActionOffer, type FragmentOffersInput, type ActionAvailability, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { createInput, id, listInput, sourceInput, text, updateInput, uploadInput, type MaterialSource, type MaterialUpload } from "./action-schema.js";
import { LINGGUANG_PLUGIN_ID, type LingguangSpark, type LingguangSparkSummary } from "./contract.js";
import type { LingguangConversationState, LingguangStores } from "./store.js";
import { createLingguangSearchHandlers, lingguangSearchActions } from "./search.js";
import { lingguangErrors } from "./error.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

const ids = { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: id } as const;
const spark = object({ id, project_id: id, title: text, body: text, source_kind: { const: "manual" }, status: { enum: ["inbox", "discarded"] }, created_at: text, updated_at: text });
const sparkSummary = object({ id, project_id: id, title: text, summary: text, source_kind: { const: "manual" }, status: { enum: ["inbox", "discarded"] }, created_at: text, updated_at: text });
const conversation = object({ id, project_id: id, spark_ids: { type: "array", items: id }, created_at: text, updated_at: text });
const message = object({ id, conversation_id: id, role: { enum: ["user", "assistant", "stub"] }, body: text, created_at: text });
const conversationState = object({ conversation, sparks: { type: "array", items: spark }, messages: { type: "array", items: message } });
const read = ["lingguang:read"], write = ["lingguang:write"];
const CONCURRENT = new Set(["conversation.message", "material.read", "source.read"]);
/** Text read from a file or a public page. Reading keeps no spark: the person keeps what they want from it. */
interface LingguangMaterial { text: string; title?: string; file_name?: string; source_url?: string; status?: number; partial?: boolean; issues?: string[] }
/** What the Host's reader returns; only the text and what it says about its coverage are kept. */
interface LingguangHostMaterial { text: string; title?: string; file_name?: string; source_url?: string; status?: number; coverage?: string | { status?: string; issues?: string[] } }
const material = object({ text, title: text, file_name: text, source_url: text, status: { type: "integer" }, partial: { type: "boolean" }, issues: { type: "array", items: text } }, ["text"]);
const sparkTopics = ["self", "search"] as const;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S,
  output: ActionSchema, permissions: readonly string[], execution?: ActionDefinition["action"]["execution"]) => {
  return createActionDefinition<InferActionInput<S>, O>(`lingguang.${name}`, operation, { title, description, ...(execution ? { execution } : {}),
    ...(operation === "query" ? {} : { invalidates: name.startsWith("conversation.") ? ["self"] : name === "material.read" || name === "source.read" ? [] : sparkTopics,
      ...(name === "create" || name === "update" ? { result_subject: { id: "spark.id", revision: "spark.updated_at" } } : {}) }),
    audiences: ["user", "workflow", "agent", "mcp"],
    permissions, subject_kinds: ["lingguang_spark"], input_schema: input, output_schema: output,
    // A reply waits on a model, and reading a file or page on its source: neither holds the project's queue.
    ...(CONCURRENT.has(name) ? { scheduling: "concurrent" as const } : {}) });
};
const declaring = <I, O>(definition: ActionDefinition<I, O>, extra: Partial<ActionDefinition["action"]>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, ...extra } });
/**
 * 「记下灵光」 for what the person has in hand (context-program §3.3, quick-create §7): a creation entry on `lingguang.create`.
 * The offers query below computes its whole input from the selection without a model; it shows nothing on the bar by itself.
 */
const LINGGUANG_INTAKE = { intake_id: "capture", item_kind: "lingguang_spark", title: "灵光", verb: "记下灵光", verb_text: { key: "lingguang.intake.capture.verb" }, material_field: "body",
  describe: "Capture a passing thought or tentative idea for later reflection. Use other destinations for a task to complete or a reference to keep.",
  examples: ["Maybe new teammates could start by reading earlier discussions.", "Could weekly reports be generated automatically?", "What if we moved reviews to Thursday?"], prepare: { capability_id: "lingguang.fragment.offers" },
  // The project home's starting point (contract-design §2.4), on the same entry.
  start: { title: "记下一点灵感", hint: "还没想清楚，也可以先留下。", title_text: { key: "lingguang.directory.start-title" }, hint_text: { key: "lingguang.directory.start-hint" } } } as const;

export const lingguangActions = {
  list: define<Page<LingguangSparkSummary>>()("list", "灵光列表", "List active sparks in this space by cursor. Each summary previews the first line. Use lingguang.get for the full text.", "query", listInput, object({ items: { type: "array", items: sparkSummary }, next_cursor: { type: ["string", "null"] } }), read),
  get: define<{ spark: LingguangSpark }>()("get", "读取灵光", "Read one spark in the current space, including a discarded spark.", "query", object({ id }), object({ spark }), read),
  // Noting a spark is taken back by discarding it (kept as a discarded record, not erased), only while it is as it was noted:
  // A replay keeps created_at even after edits, so it cannot bless a later revision for undo.
  create: declaring(define<{ spark: LingguangSpark }>()("create", "记下灵光", "Save an idea in this space. Retry with the same content and request_id to get the original spark. Different content under the same request_id is rejected.", "local_write",
    createInput, object({ spark }), write), { intake: LINGGUANG_INTAKE,
    undo: { capability_id: "lingguang.revert", input: { id: "spark.id", expected_updated_at: "spark.created_at" } } }),
  update: define<{ spark: LingguangSpark; previous: LingguangSpark }>()("update", "修改灵光", "Edit an active spark and return its previous contents. Later saves replace the supplied fields. expected_updated_at is optional and does not prevent overwrites.", "local_write",
    updateInput, object({ spark, previous: spark }), write),
  discard: define<{ ok: true }>()("discard", "丢弃灵光", "Remove selected sparks from the active list while retaining their contents. Supply expected_updated_at by spark ID to reject the whole batch if a checked spark changed.",
    "local_write", object({ ids, expected_updated_at: { type: "object", additionalProperties: text } }, ["ids"]), object({ ok: { const: true } }), write),
  revert: define<{ ok: true }>()("revert", "撤销记下灵光", "Remove a newly recorded spark from the list while retaining its contents. Pass the original created_at as expected_updated_at. The action refuses to remove the spark if this value differs from its current updated_at.", "local_write",
    object({ id, expected_updated_at: text }), object({ ok: { const: true } }), write),
  openConversation: define<LingguangConversationState>()("conversation.open", "打开灵光对话", "Start or reopen a conversation for the selected sparks, including its history, without calling a model.", "local_write", object({ spark_ids: ids }), conversationState, [...read, ...write]),
  getConversation: define<LingguangConversationState>()("conversation.get", "读取灵光对话", "Read a conversation, its associated sparks and its message history in this space.", "query", object({ id }), conversationState, read),
  message: define<LingguangConversationState>()("conversation.message", "继续灵光对话", "Use the configured text model to continue a conversation based on the selected sparks and previous messages. A failed or cancelled call leaves no partial turn.", "local_write",
    object({ id, body: { type: "string", minLength: 1, pattern: "\\S" } }), conversationState, [...read, ...write, "model:invoke"], { cost: "metered" }),
  searchEntries: lingguangSearchActions.entries,
  subject: lingguangSearchActions.subject,
  /**
   * Where a spark lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a spark across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("lingguang.placement.export", ["lingguang_spark"], "灵光", read),
  placementPut: declaring(defineObjectPutAction("lingguang.placement.put", ["lingguang_spark"], "灵光", [...read, ...write]), { invalidates: sparkTopics, result_subject: { id: "subject.id" } }),
  placementRemove: declaring(defineObjectRemoveAction("lingguang.placement.remove", ["lingguang_spark"], "灵光", [...read, ...write]), { invalidates: sparkTopics }),
  readFile: define<LingguangMaterial>()("material.read", "读取文件内容", "Extract text from an uploaded file, including text in images, without saving a spark. Audio and video are not transcribed.", "local_write",
    uploadInput, material, [...write, "materials:read"]),
  readSource: define<LingguangMaterial>()("source.read", "读取链接内容", "Read text from a web page, a document or video captions without saving a spark. The host checks access to the submitted URL.", "local_write",
    sourceInput, material, [...write, "materials:fetch"]),
  fragmentOffers: defineFragmentOffersAction("lingguang.fragment.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以记下", read, []),
};
/** The complete `lingguang.create` input for a fragment; pure. The same request id saves it once. */
export function prepareLingguangFragmentOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const text = input.fragment.targets.map(target => target.text.trim()).filter(Boolean).join("\n\n");
  if (!text) return [];
  // The whole first line is the title (decision 91); the page shortens it only in display.
  const title = text.split("\n")[0]!.trim();
  const from = input.fragment.object.title ? `\n\n出自：${input.fragment.object.title}` : "";
  const body = text + from;
  return [{ offer_id: "capture", title: "记下灵光", action: { capability_id: "lingguang.create" },
    input: { title, body, request_id: cutHead(input.request_id, 160) }, summary: `在灵光里记下一条：「${title}」`, editable: ["title", "body"] }];
}

export const LINGGUANG_ACTIONS: readonly ActionDefinition[] = [...Object.values(lingguangActions), ...sparkPublication.actions];
export const LINGGUANG_ACTION_PERMISSIONS = [...new Set(LINGGUANG_ACTIONS.flatMap(definition => definition.action.permissions))];
export interface LingguangActionPorts extends LingguangStores {
  fixedVersions?: PluginFixedVersionsClient;
  /** Reading files and public pages, where this machine can. */
  readFile?(input: MaterialUpload, caller: ActionExecutionContext): Promise<LingguangHostMaterial>;
  readSource?(input: MaterialSource, caller: ActionExecutionContext): Promise<LingguangHostMaterial>;
  completeText?(prompt: PromptCall, options: Pick<PluginModelRequest, "signal" | "onText" | "text_materials"> & { beforeDispatch?: () => Promise<void> }): Promise<string>;
  modelAvailability(): ActionAvailability;
}

export function createLingguangActionHandlers(ports: LingguangActionPorts): ActionHandlerBinding[] {
  // Only the spark is published. A conversation may discuss other, private sparks.
  const publication = sparkPublication.bind(ports.fixedVersions!, {
    snapshot: id => ports.read(store => {
      const { title, body } = store.get(id);
      return { title, body };
    }),
    preview: spark => ({ media_type: "text/plain", text: spark.body }),
    save: ({ title, body }, caller, copyId) => ports.write(caller, store => {
      const spark = store.create({ title, body, request_id: "publish:" + copyId });
      return { surface: LINGGUANG_PLUGIN_ID, id: spark.id, title: spark.title };
    }),
  });
  return [
    ...publication,
    bindActionHandler(lingguangActions.placementExport, input => ports.read(store => store.exportRecord(input.subject.id))),
    bindActionHandler(lingguangActions.placementPut, (input, caller) => {
      if (input.kind !== "lingguang_spark") throw lingguangErrors.invalid("这里只能放灵光");
      return ports.write(caller, store => {
        const spark = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "lingguang_spark", id: spark.id }, project_id: spark.project_id, revision: store.exportRecord(spark.id).revision };
      });
    }),
    bindActionHandler(lingguangActions.placementRemove, (input, caller) => ports.write(caller, store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bindActionHandler(lingguangActions.list, input => ports.read(store => store.listPage(input))),
    bindActionHandler(lingguangActions.get, (input) => ports.read(store => ({ spark: store.get(input.id) }))),
    bindActionHandler(lingguangActions.fragmentOffers, input => ({ offers: prepareLingguangFragmentOffers(input) })),
    bindActionHandler(lingguangActions.readFile, async (input, caller) => {
      caller.on_progress?.({ stage: "extracting", progress: 0 });
      return keptMaterial(await ports.readFile!(input, caller));
    }, { availability: () => reading(ports.readFile) }),
    bindActionHandler(lingguangActions.readSource, async (input, caller) => {
      caller.on_progress?.({ stage: "extracting", progress: 0 });
      return keptMaterial(await ports.readSource!(input, caller));
    }, { availability: () => reading(ports.readSource) }),
    bindActionHandler(lingguangActions.create, (input, caller) => ports.write(caller, store => ({ spark: store.create(input) }))),
    bindActionHandler(lingguangActions.update, (input, caller) => ports.write(caller, store => {
      const previous = store.get(input.id);
      const spark = store.update(input.id, input);
      return { spark, previous };
    })),
    bindActionHandler(lingguangActions.discard, (input, caller) => ports.write(caller, store => { store.discard(input.ids, input.expected_updated_at); return { ok: true }; })),
    bindActionHandler(lingguangActions.revert, (input, caller) => ports.write(caller, store => { store.discard([input.id], { [input.id]: input.expected_updated_at }); return { ok: true }; })),
    bindActionHandler(lingguangActions.openConversation, (input, caller) => ports.write(caller, store => store.openConversation(input.spark_ids))),
    bindActionHandler(lingguangActions.getConversation, (input) => ports.read(store => store.conversation(input.id))),
    bindActionHandler(lingguangActions.message, async (input, caller) => {
      const snapshot = ports.read(store => store.conversation(input.id));
      if (snapshot.sparks.some(spark => spark.status !== "inbox")) throw lingguangErrors.invalid("关联灵光已丢弃，不能继续这场对话");
      if (!ports.completeText) throw new ActionError("actions.connection_required", "请先配置文字模型，再继续对话");
      const { data, text_materials } = conversationData(snapshot, input.body);
      caller.signal?.throwIfAborted();
      caller.on_progress?.({ stage: "waiting", progress: 0 });
      // What the model writes reaches the page as a preview; the whole reply is saved once it is back, after whatever the
      // conversation holds by then. Cancelling (the signal, or `beforeEffect` in `ports.write`) still saves nothing (C-09).
      const reply = (await ports.completeText({ prompt_id: "lingguang.conversation", data }, {
        text_materials, signal: caller.signal, beforeDispatch: caller.beforeEffect,
        ...(caller.on_progress ? { onText: (delta: string) => caller.on_progress!({ stage: "writing", progress: 0, text_delta: delta }) } : {}) })).trim();
      caller.signal?.throwIfAborted();
      if (!reply) throw lingguangErrors.empty_reply("模型没有返回正文，输入已保留，可重试");
      return ports.write(caller, store => store.addReply(input.id, input.body, reply));
    }, { availability: () => ports.modelAvailability() }),
    ...createLingguangSearchHandlers(ports.read),
  ];
}

const reading = (port: unknown): ActionAvailability => port ? { available: true } : { available: false, code: "actions.connection_required", reason: "这里不能读取文件或链接" };
/** What a spark keeps of a reading: all of it, and it says when the reading itself is not all of the source (decision 70). */
function keptMaterial(read: LingguangHostMaterial): LingguangMaterial {
  const coverage = typeof read.coverage === "string" ? { status: read.coverage, issues: [] as string[] } : { status: read.coverage?.status, issues: read.coverage?.issues ?? [] };
  return { text: read.text, ...(read.title ? { title: read.title } : {}), ...(read.file_name ? { file_name: read.file_name } : {}),
    ...(read.source_url ? { source_url: read.source_url } : {}), ...(read.status !== undefined ? { status: read.status } : {}), ...(coverage.status && coverage.status !== "sufficient" ? { partial: true } : {}), ...(coverage.issues.length ? { issues: coverage.issues } : {}) };
}
/** Keep every selected idea, turn and current message in the same snapshot, even when the Host must page it. */
function conversationData(state: LingguangConversationState, message: string) {
  const source = "lingguang-conversation";
  const text = fencedMaterials({ source, sparks: state.sparks.map(({ title, body }) => ({ title, body })),
    history: state.messages.filter(row => row.role !== "stub").map(({ role, body }) => ({ role, body })), message }, "MATERIALS_" + randomUUID());
  if (text.length <= AGENT_TEXT_MATERIAL_CHARS) return { data: text };
  return { data: fencedMaterials({ source, material_id: source }, "MATERIALS_" + randomUUID()),
    text_materials: [{ material_id: source, title: "Selected sparks and conversation", text, delivery: "on-demand" as const }] };
}
