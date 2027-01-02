import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { bindTitleDirectoryHandler, bindSearchEntriesHandler, createActionDefinition, definePublishedKind, objectSchema as object, subjectContextPage, workflowStartPage, type ActionShape, withResultItems, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { planPromptMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelRequest, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionAvailabilityForCaller, ActionError, bindActionHandler, bindWorkflowContentHandlers, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkflowContentActions, FRAGMENT_ANY_OBJECT, searchText, type ActionAvailability, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type FragmentActionOffer, type FragmentOffersInput, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { safeExternalHref, t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { firstSparkLine } from "./first-line.js";
import { LINGGUANG_PLUGIN_ID, type LingguangSpark, type LingguangSparkDetail, type LingguangSparkSummary } from "./contract.js";
import { lingguangErrors, type LingguangConversationState, type LingguangStores } from "./store.js";

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1 } as const;
const sourceSchema = object({ kind: id, id, title: text }, ["kind", "id"]);
const fields = { title: text, body: text } as const;

const listInput = object({ cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } }, []);
const createInput = object({ ...fields, source: sourceSchema, request_id: { type: "string", minLength: 1 } }, []);
const updateInput = object({ id, ...fields,
  undo_title_from: { ...text, description: "Only for undoing a merge. Restore title if this was still the saved title. Keep any later rename." },
  read: object({ body: { ...text, description: "The body as you read it before editing." } }) }, ["id"]);
const uploadInput = object({ file_name: { type: "string", minLength: 1, maxLength: 240 }, data_base64: { type: "string", minLength: 1 } }, ["file_name", "data_base64"]);
type MaterialUpload = InferActionInput<typeof uploadInput>;
const sourceInput = object({ url: { type: "string", minLength: 1, maxLength: 2000 } }, ["url"]);
type MaterialSource = InferActionInput<typeof sourceInput>;

export const sparkPublication = definePublishedKind<Pick<LingguangSpark, "title" | "body">>({
  kind: "lingguang_spark", artifact_type_id: "lingguang.spark", title: "灵光", title_text: { key: "lingguang.spark.artifact" },
  read: ["lingguang:read"], write: ["lingguang:write"],
});

const read = ["lingguang:read"], write = ["lingguang:write"];
const searchKinds = [{ kind: "lingguang_spark", title: "Idea", title_text: { key: "lingguang.spark.artifact" }, surface: LINGGUANG_PLUGIN_ID, glyph: "idea", watchable: true } as const];
const subjectReader = defineSubjectContextAction("lingguang.subject.read", "lingguang_spark", "Lingguang idea", read);
const searchEntriesDef = defineSearchEntriesAction("lingguang.search.entries", searchKinds, "Lingguang ideas", read);
/** 灵光's part in the system search: sparks that are still kept. A discarded spark is no longer searchable or readable here. */
const lingguangSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...searchEntriesDef, action: { ...searchEntriesDef.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};
/** A spark's version as every reader, result and page names it: a change of text or of status moves its time on. */
const revisionOf = (spark: Pick<LingguangSpark, "updated_at">) => spark.updated_at;
const sparkTitle = (title: string) => title || t.text("lingguang.untitled");
const searchTitle = (title: string, raw: string) => title || searchText(raw, 80) || t.text("lingguang.untitled");

const ids = { type: "array", minItems: 1, uniqueItems: true, items: id } as const;
/** By spark, the time its discard gave it. */
const discarded = { type: "object", minProperties: 1, additionalProperties: text } as const;
const sparkMeta = { id, project_id: id, title: text, source_kind: { const: "manual" }, source: sourceSchema, status: { enum: ["inbox", "discarded"] }, created_at: text, updated_at: text } as const;
const sparkRequired = ["id", "project_id", "title", "source_kind", "status", "created_at", "updated_at"] as const;
const spark = object({ ...sparkMeta, body: text }, [...sparkRequired, "body"]);
const sparkSummary = object({ ...sparkMeta, summary: text }, [...sparkRequired, "summary"]);
const conversation = object({ id, project_id: id, spark_ids: { type: "array", items: id }, created_at: text, updated_at: text });
const messageFields = { id, conversation_id: id, role: { enum: ["user", "assistant"] }, body: text, created_at: text };
const message = object({ ...messageFields, truncated: { const: true } }, Object.keys(messageFields));
const conversationFields = { conversation, sparks: { type: "array", items: spark }, messages: { type: "array", items: message } };
const conversationState = object(conversationFields);
const turn = object({ ...conversationFields, truncated: { const: true } }, Object.keys(conversationFields));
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
      ...(name === "create" || name === "update" || name === "update.revert" ? { result_subject: { id: "spark.id", revision: "spark.updated_at" } }
        // It answers with a conversation about sparks, or with text read from elsewhere: neither is a spark. Discarding takes several at once.
        : name.startsWith("conversation.") || name === "material.read" || name === "source.read" || name === "discard" ? { result_subject: false as const } : {}) }),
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
  start: { title: "记下想法", hint: "还未成形的想法也可以先记下，稍后再整理。", title_text: { key: "lingguang.directory.start-title" }, hint_text: { key: "lingguang.directory.start-hint" } } } as const;

export const lingguangActions = {
  list: withResultItems(define<Page<LingguangSparkSummary>>()("list", "灵光列表", "List active sparks in this space by cursor. Each summary previews the first line. Use lingguang.get for the full text.", "query", listInput, object({ items: { type: "array", items: sparkSummary }, next_cursor: { type: ["string", "null"] } }), read), { list: "items", id: "id", title: "title" }),
  get: define<LingguangSparkDetail>()("get", "读取灵光", "Read one spark in the current space, including a discarded spark, and the version and message count of its own brainstorm if present.", "query",
    object({ id }), object({ spark, discussion: object({ id, updated_at: text, count: { type: "integer", minimum: 0 } }) }, ["spark"]), read),
  // Noting a spark is taken back by discarding it (kept as a discarded record, not erased), only while it is as it was noted:
  // A replay keeps created_at even after edits, so it cannot bless a later revision for undo.
  create: declaring(define<{ spark: LingguangSpark }>()("create", "记下灵光", "Save an idea in this space. Retrying the same request_id and content returns the idea if it is still here. After a move it returns not found. Different content under the same request_id is rejected.", "local_write",
    createInput, object({ spark }), write), { intake: LINGGUANG_INTAKE,
    undo: { capability_id: "lingguang.revert", input: { id: "spark.id", expected_updated_at: "spark.created_at" } } }),
  update: declaring(define<{ spark: LingguangSpark; previous: LingguangSpark }>()("update", "修改灵光", "Edit an active spark and return its previous contents. Pass read with the original body to merge edits and keep both versions of lines changed in both places. Otherwise the supplied fields replace what is stored. Only when undoing a merge, pass undo_title_from to keep any later rename.", "local_write",
    updateInput, object({ spark, previous: spark }), write), { undo: { capability_id: "lingguang.update.revert", input: { previous: "previous", expected_updated_at: "spark.updated_at" } } }),
  revertUpdate: define<{ spark: LingguangSpark }>()("update.revert", "撤销修改灵光", "Give an edited spark its previous title and body back. Refused when it changed after that edit.", "local_write",
    object({ previous: spark, expected_updated_at: text }), object({ spark }), write),
  discard: declaring(define<{ ok: true; discarded?: Record<string, string> }>()("discard", "丢弃灵光", "Remove selected sparks from the active list while retaining their contents. Supply expected_updated_at by spark ID to reject the whole batch if a checked spark changed.",
    "local_write", object({ ids, expected_updated_at: { type: "object", additionalProperties: text } }, ["ids"]), object({ ok: { const: true }, discarded }, ["ok"]), write), { undo: { capability_id: "lingguang.restore", input: { discarded: "discarded" } } }),
  restore: declaring(define<{ ok: true }>()("restore", "恢复丢弃的灵光", "Put discarded sparks back in the list, given the discarded map of lingguang.discard unchanged. All of them or none: refused when any changed since.", "local_write",
    object({ discarded }), object({ ok: { const: true } }), write), { result_subject: false }),
  revert: define<{ ok: true }>()("revert", "撤销记下灵光", "Remove a newly recorded spark from the list while retaining its contents. Pass the original created_at as expected_updated_at. The action refuses to remove the spark if this value differs from its current updated_at. Without it, only a spark that is still as it was noted is removed.", "local_write",
    object({ id, expected_updated_at: text }, ["id"]), object({ ok: { const: true } }), write),
  openConversation: declaring(define<LingguangConversationState>()("conversation.open", "打开灵光对话", "Start or reopen a conversation for the selected sparks, including its history, without calling a model.", "local_write", object({ spark_ids: ids }), conversationState, [...read, ...write]), { nothing_to_undo: true }),
  getConversation: define<LingguangConversationState>()("conversation.get", "读取灵光对话", "Read a conversation, its associated sparks and its message history in this space.", "query", object({ id }), conversationState, read),
  message: define<LingguangConversationState & { truncated?: true }>()("conversation.message", "继续灵光对话", "Use the configured text model to continue a conversation based on the selected sparks and previous messages. A failed or cancelled call leaves no partial turn.", "local_write",
    object({ id, body: { type: "string", minLength: 1, pattern: "\\S" } }), turn, [...read, ...write, "model:invoke"], { cost: "metered" }),
  searchEntries: lingguangSearchActions.entries,
  directoryList: defineDirectoryListAction("lingguang.directory.list", read),
  subject: lingguangSearchActions.subject,
  /**
   * Where a spark lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a spark across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("lingguang.placement.export", ["lingguang_spark"], "灵光", read),
  placementPut: declaring(defineObjectPutAction("lingguang.placement.put", ["lingguang_spark"], "灵光", [...read, ...write]), { invalidates: sparkTopics, result_subject: { id: "subject.id" } }),
  placementRemove: declaring(defineObjectRemoveAction("lingguang.placement.remove", ["lingguang_spark"], "灵光", [...read, ...write]), { invalidates: sparkTopics }),
  readFile: declaring(define<LingguangMaterial>()("material.read", "读取文件内容", "Extract text from an uploaded file, including text in images, without saving a spark. Audio and video are not transcribed.", "local_write",
    uploadInput, material, [...write, "materials:read"]), { nothing_to_undo: true }),
  readSource: define<LingguangMaterial>()("source.read", "读取链接内容", "Read text from a web page, a document or video captions without saving a spark. The host checks access to the submitted URL.", "local_write",
    sourceInput, material, [...write, "materials:fetch"]),
  fragmentOffers: defineFragmentOffersAction("lingguang.fragment.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以记下", read, []),
};

/** The complete `lingguang.create` input for a fragment; pure. The same request id saves it once. */
export function prepareLingguangFragmentOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const body = input.fragment.targets.map(target => target.text).join("\n").trim();
  if (!body) return [];
  // Decision 91: keep the person's text verbatim in `body`; record provenance in the structured `source` field instead of mutating `body`.
  const title = firstSparkLine(body);
  const sourceTitle = input.fragment.object.title?.trim();
  // `project`: written on the space's own page by hand, so there is no object it came from.
  const source = input.fragment.object.kind && input.fragment.object.kind !== "project" && input.fragment.object.id
    ? { kind: input.fragment.object.kind, id: input.fragment.object.id, ...(sourceTitle ? { title: sourceTitle } : {}) }
    : undefined;
  // A caller without a UI locale still gets the selected title, without a second copy of the UI wording.
  const offerTitle = tryUiText("lingguang.intake.capture.verb") ?? title;
  const summary = tryUiText("lingguang.offer.capture-summary", { title }) ?? title;
  return [{ offer_id: "capture", title: offerTitle, action: { capability_id: "lingguang.create" },
    input: { title, body, ...(source ? { source } : {}), request_id: input.request_id }, summary, editable: ["title", "body"] }];
}

export const LINGGUANG_ACTIONS: readonly ActionDefinition[] = [...Object.values(lingguangActions), ...sparkPublication.actions];
export const LINGGUANG_ACTION_PERMISSIONS = [...new Set(LINGGUANG_ACTIONS.flatMap(definition => definition.action.permissions))];

export interface LingguangActionPorts extends LingguangStores {
  fixedVersions?: PluginFixedVersionsClient;
  /** Reading files and public pages, where this machine can. */
  readFile?(input: MaterialUpload, caller: ActionExecutionContext): Promise<LingguangHostMaterial>;
  readSource?(input: MaterialSource, caller: ActionExecutionContext): Promise<LingguangHostMaterial>;
  completeText?(prompt: PromptCall, options: Pick<PluginModelRequest, "signal" | "onText" | "text_materials"> & { beforeDispatch?: () => Promise<void> }): Promise<PluginModelResult>;
  modelAvailability(): ActionAvailability;
}

const bindReading = <I>(definition: ActionDefinition<I, LingguangMaterial>, port?: (input: I, caller: ActionExecutionContext) => Promise<LingguangHostMaterial>) =>
  bindActionHandler(definition, async (input, caller) => {
    caller.on_progress?.({ stage: "extracting", progress: 0 });
    return keptMaterial(await port!(input, caller));
  }, { availability: () => port ? { available: true } : { available: false, code: "actions.service_unavailable", reason: "The material reader is unavailable", text_key: "lingguang.error.reading-unavailable" } });

export function createLingguangActionHandlers(ports: LingguangActionPorts): ActionHandlerBinding[] {
  // Only the spark is published. A conversation may discuss other, private sparks.
  // Always bound, as the manifest declares these actions: the port is only reached when one of them runs.
  const publication = sparkPublication.bind(ports.fixedVersions!, {
    snapshot: id => ports.read(store => {
      const { title, body } = store.get(id);
      return { title, body };
    }),
    preview: spark => ({ media_type: "text/plain", text: spark.body }),
    save: ({ title, body }, _caller, copyId) => ports.write(store => {
      const spark = store.create({ title, body, request_id: "publish:" + copyId });
      return { surface: LINGGUANG_PLUGIN_ID, id: spark.id, title: spark.title || tryUiText("lingguang.untitled") || "" };
    }),
  });
  return [
    ...publication,
    bindActionHandler(lingguangActions.placementExport, input => ports.read(store => store.exportRecord(input.subject.id))),
    bindActionHandler(lingguangActions.placementPut, (input) => {
      if (input.kind !== "lingguang_spark") throw lingguangErrors.invalid("Lingguang placement only accepts sparks", { key: "lingguang.error.sparks-only" });
      return ports.write(store => {
        const spark = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "lingguang_spark", id: spark.id }, project_id: spark.project_id, revision: store.exportRecord(spark.id).revision };
      });
    }),
    bindActionHandler(lingguangActions.placementRemove, (input) => ports.write(store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bindActionHandler(lingguangActions.list, input => ports.read(store => store.listPage(input))),
    bindActionHandler(lingguangActions.get, input => ports.read(store => store.detail(input.id))),
    bindActionHandler(lingguangActions.fragmentOffers, input => ({ offers: prepareLingguangFragmentOffers(input) })),
    bindReading(lingguangActions.readFile, ports.readFile),
    bindReading(lingguangActions.readSource, ports.readSource),
    bindActionHandler(lingguangActions.create, (input) => ports.write(store => ({ spark: store.create(input) }))),
    bindActionHandler(lingguangActions.update, (input) => ports.write(store => {
      const previous = store.get(input.id);
      const spark = store.update(input.id, input);
      return { spark, previous };
    })),
    bindActionHandler(lingguangActions.discard, (input) => ports.write(store => {
      const gone = store.discard(input.ids, input.expected_updated_at);
      return { ok: true, ...(Object.keys(gone).length ? { discarded: gone } : {}) };
    })),
    bindActionHandler(lingguangActions.restore, (input) => ports.write(store => { store.restore(input.discarded); return { ok: true }; })),
    bindActionHandler(lingguangActions.revertUpdate, (input) => ports.write(store => ({ spark: store.revertUpdate(input.previous, input.expected_updated_at) }))),
    bindActionHandler(lingguangActions.revert, (input) => ports.write(store => { store.discard([input.id], { [input.id]: input.expected_updated_at ?? store.get(input.id).created_at }); return { ok: true }; })),
    bindActionHandler(lingguangActions.openConversation, (input) => ports.write(store => store.openConversation(input.spark_ids))),
    bindActionHandler(lingguangActions.getConversation, input => ports.read(store => store.conversation(input.id))),
    bindActionHandler(lingguangActions.message, async (input, caller) => {
      const snapshot = ports.read(store => store.conversation(input.id));
      if (snapshot.sparks.some(spark => spark.status !== "inbox")) throw lingguangErrors.invalid("The conversation includes a discarded spark", { key: "lingguang.error.discarded-chat" });
      if (!ports.completeText) throw new ActionError("actions.model_required", "A Lingguang conversation needs a text model", { text_key: "common.error.model-required" });
      const { materials, text_materials } = conversationMaterials(snapshot);
      const conversationPrompt = {
        prompt_id: "lingguang.conversation",
        data: JSON.stringify({ message: input.body }),
        materials,
      } satisfies PromptCall;
      caller.signal?.throwIfAborted();
      caller.on_progress?.({ stage: "waiting", progress: 0 });
      // What the model writes reaches the page as a preview; the whole reply is saved once it is back, after whatever the
      // conversation holds by then. Cancelling (the signal, or `beforeEffect` in `ports.write`) still saves nothing (C-09).
      const reply = await ports.completeText(conversationPrompt, {
        text_materials, signal: caller.signal, beforeDispatch: caller.beforeEffect,
        ...(caller.on_progress ? { onText: (delta: string) => caller.on_progress!({ stage: "writing", progress: 0, text_delta: delta }) } : {}) });
      caller.signal?.throwIfAborted();
      if (!reply.text.trim()) throw lingguangErrors.empty_reply("The model returned an empty reply", { key: "lingguang.error.empty-reply" });
      return ports.write(store => {
        reply.validateResult();
        const saved = store.addReply(input.id, input.body, reply.text, reply.truncated);
        return reply.truncated ? { ...saved, truncated: true as const } : saved;
      });
    }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
    bindTitleDirectoryHandler(lingguangActions.directoryList, () => ports.read(store => [{
      rows: store.list().map(spark => ({ id: spark.id, title: sparkTitle(spark.title), kind: sparkPublication.push.kind })),
    }]), { add: { label: { key: "lingguang.intake.capture.verb" }, target: "intake", id: "capture" } }),
    bindSearchEntriesHandler(lingguangSearchActions.entries, () => ports.read(store => store.list().map(spark => ({
      subject: { kind: "lingguang_spark", id: spark.id }, revision: revisionOf(spark), title: searchTitle(spark.title, spark.summary), summary: "",
      updated_at: spark.updated_at, content: "context" as const, open: { surface: LINGGUANG_PLUGIN_ID, id: spark.id } })))),
    // The body is read a page at a time (the platform's `subjectContext` paging), never whole.
    bindActionHandler(lingguangSearchActions.subject, (input, caller) => ports.read(store => {
      let current: LingguangSpark;
      try { current = store.get(input.subject_id); }
      catch (error) {
        if (errorCode(error) === "lingguang.not_found") throw lingguangErrors.not_found("Spark not found", { key: "lingguang.error.gone" });
        throw error;
      }
      if (current.status === "discarded") throw lingguangErrors.not_found("The spark was discarded", { key: "lingguang.error.gone" });
      return subjectContextPage({ subject: { kind: "lingguang_spark", id: current.id }, revision: revisionOf(current), title: searchTitle(current.title, current.body),
        content: current.body, open: { surface: LINGGUANG_PLUGIN_ID, id: current.id } }, input, caller);
    })),
  ];
}

const content = defineWorkflowContentActions({ id: "lingguang", title: "灵光", icon: "idea", create: true, subject_kind: "lingguang_spark",
  read_permissions: read, write_permissions: write });

// The protocol answers with the id alone, so only a spark still as it was made is taken back.
const noted = { invalidates: sparkTopics, result_subject: { id: "subject.id" }, undo: { capability_id: "lingguang.revert", input: { id: "subject.id" } } } as const;
export const lingguangContentActions = { ...content,
  create: { ...content.create!, action: { ...content.create!.action, ...noted } },
  receive: { ...content.receive, action: { ...content.receive.action, ...noted } },
};

/** The content protocol over Lingguang's own library: whoever may ask one of these needs no other action of Lingguang for it (decision 119 ⑦). */
export function createLingguangContentHandlers({ read, write }: Pick<LingguangStores, "read" | "write">) {
  const ref = (item: { id: string; title: string }) => ({ subject: { kind: "lingguang_spark", id: item.id }, title: sparkTitle(item.title) });
  return bindWorkflowContentHandlers(lingguangContentActions, {
    // Every kept spark, paged in the workflow station's own order and position.
    list: (request, caller) => workflowStartPage(read(store => store.list()).map(item => ({ item_id: item.id, title: sparkTitle(item.title), caption: t.text("lingguang.directory.name"), at: item.updated_at })), request, 100, caller),
    read: ({ item_id }) => {
      const item = read(store => store.get(item_id));
      return { title: sparkTitle(item.title), body: item.body, source: t.text("lingguang.directory.name") };
    },
    create: async ({ title, request_id }) => ref(await write(store => store.create({ title, body: "", ...(request_id ? { request_id } : {}) }))),
    // One delivery is one spark: a retried handoff returns the spark it created the first time.
    receive: async ({ title, body, url, request_id }) => ref(await write(store => store.create({ title,
      // Only an address a person can open: the platform's own marks which object it came from, which the placement service records.
      body: safeExternalHref(url) ? `${body}\n\n${t.text("lingguang.content.source-url", { value: url! })}` : body, request_id }))),
  });
}

/** What a spark keeps of a reading: all of it, and it says when the reading itself is not all of the source (decision 70). */
function keptMaterial(read: LingguangHostMaterial): LingguangMaterial {
  const coverage = typeof read.coverage === "string" ? { status: read.coverage, issues: [] as string[] } : { status: read.coverage?.status, issues: read.coverage?.issues ?? [] };
  return { text: read.text, ...(read.title ? { title: read.title } : {}), ...(read.file_name ? { file_name: read.file_name } : {}),
    ...(read.source_url ? { source_url: read.source_url } : {}), ...(read.status !== undefined ? { status: read.status } : {}), ...(coverage.status && coverage.status !== "sufficient" ? { partial: true } : {}), ...(coverage.issues.length ? { issues: coverage.issues } : {}) };
}
/** The current message is the task. Only selected ideas and previous turns belong to this evidence snapshot. */
function conversationMaterials(state: LingguangConversationState) {
  return planPromptMaterials({
    source: "lingguang-conversation",
    sparks: state.sparks.map(({ title, body }) => ({ title, body })),
    history: state.messages.map(({ role, body }) => ({ role, body })),
  }, "Selected sparks and conversation", AGENT_TEXT_MATERIAL_CHARS);
}
