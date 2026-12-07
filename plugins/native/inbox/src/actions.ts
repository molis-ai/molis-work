import { createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { DOCUMENT_GENERATION_PROTOCOL, retainActionAuthority, ActionError, defineSubjectOffersAction, type ActionCallContext, type ActionAvailability, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionReference, type ActionSchema, type SubjectOffersInput, type SubjectActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_NAME_PATTERN, type AttentionEntryRecord, type AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { allInboxPages, pageFields, pageSchema, recentPage } from "./pagination.js";
import { INBOX_NEXT_SCENE_ID } from "./scene-options.js";
/** Required Feed actions name Feed as their provider, so a same-named action of another plugin is never allowed in its place. */
import { FEED_PLUGIN_ID } from "./identity.js";
import type { InboxPagesDocument, InboxPagesGeneration } from "./pages-shapes.js";
import type { InboxBriefs } from "./content-actions.js";
import type { InboxJudgmentState, InboxJudgmentSummary } from "./route-handlers.js";
import type { InboxJudgment } from "./projection.js";
export type { InboxJudgment } from "./projection.js";

const empty = { type: "object", properties: {} };
const ids = { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1 } };
const functionKey = { type: ["string", "null"] };
const text = { type: "string" };
const nullableText = { type: ["string", "null"] };
const strings = { type: "array", items: text };
const revision = { type: "integer", minimum: 1 };
const entryProperties = { entry_key: text, owner_plugin_uuid: text, entry_id: text, project_id: text,
  // Both are the owner plugin's own words, declared in its Manifest (`attention.subjects`).
  subject_type: { type: "string", pattern: ATTENTION_NAME_PATTERN }, subject_id: text,
  reason: { type: "string", pattern: ATTENTION_NAME_PATTERN },
  status: { enum: ["open", "in_progress", "done", "dismissed"] }, revision,
  detail: { type: "object" }, created_at: text, updated_at: text, completed_at: nullableText };
const entrySchema = { type: "object", properties: entryProperties, required: Object.keys(entryProperties) };
const generationProperties = { request_id: text, project_id: text, request_hash: text,
  status: { enum: ["running", "failed", "completed"] }, document_id: nullableText,
  instructions: text, title: text, error: nullableText, updated_at: text, entry_keys: strings };
const generationSchema = { type: "object", properties: generationProperties, required: Object.keys(generationProperties) };
const documentProperties = { id: text, project_id: text, title: text,
  body: { type: "object", properties: { type: { const: "doc" }, content: { type: "array" } }, required: ["type"] },
  folder_id: text, starred: { type: "boolean" }, goal_id: text, artifact_id: text,
  artifact_version: { type: "integer", minimum: 0 }, created_at: text, updated_at: text, version: revision };
const documentSchema = { type: "object", properties: documentProperties, required: Object.keys(documentProperties) };
const judgmentProperties = { judgment_id: text, function_key: text, function_config_hash: nullableText,
  subject: { type: "object", properties: { kind: { enum: ["feed_item", "inbox_entry", "home_event", "source", "session", "mcp_invoke"] }, id: text, project_id: text }, required: ["kind", "id"] },
  scene_id: nullableText, outcome: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: strings,
  error_code: nullableText, created_at: text };
const judgmentSchema = { type: "object", properties: { ...judgmentProperties, based_on_earlier_version: { type: "boolean" } }, required: Object.keys(judgmentProperties) };

/** An entry as Inbox gives it: the owner's record, the project, and Inbox's key for it (`attentionEntryKey`), which its actions take. */
export type InboxActionEntry = AttentionEntryRecord & { project_id: string; entry_key: string };
export interface InboxStageSubject { readonly entry_key: string; readonly title: string | null; readonly source_label: string | null }
export interface InboxStageData {
  readonly entries: readonly InboxActionEntry[];
  readonly subjects: readonly InboxStageSubject[];
  readonly judgment?: InboxJudgmentSummary;
  readonly judgments: readonly InboxJudgment[];
}

/** Resolve only the names this stage needs; a missing subject never replaces the Inbox's original attention entry. */
export async function readInboxStageSubjects(entries: readonly InboxActionEntry[], ports: {
  briefs(ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs>;
  feedAvailability(): ActionAvailability;
  subject(entry: InboxActionEntry): Promise<{ title: string } | null>;
}): Promise<readonly InboxStageSubject[]> {
  const state = ports.feedAvailability();
  const missing = !state.available && ["actions.dependency_missing", "actions.plugin_disabled"].includes(state.code ?? "");
  const ids = { item_ids: [...new Set(entries.filter(entry => entry.subject_type === "feed_item").map(entry => entry.subject_id))],
    source_ids: [...new Set(entries.filter(entry => entry.subject_type === "source_fault").map(entry => entry.subject_id))] };
  let items: InboxBriefs["items"] = new Map(), sources: InboxBriefs["sources"] = new Map();
  if (!missing && (ids.item_ids.length || ids.source_ids.length)) {
    try { ({ items, sources } = await ports.briefs(ids)); }
    catch (error) { if (!(error instanceof ActionError) || !["actions.dependency_missing", "actions.plugin_disabled", "actions.missing"].includes(error.code)) throw error; }
  }
  const resolved = new Map<string, string | null>();
  for (const entry of entries) {
    if (entry.subject_type === "feed_item" || entry.subject_type === "source_fault") continue;
    const key = `${entry.subject_type}\n${entry.subject_id}`;
    if (resolved.has(key)) continue;
    try { resolved.set(key, (await ports.subject(entry))?.title ?? null); }
    catch (error) {
      if (error instanceof ActionError && ["goals.not_found", "actions.subject_unavailable", "actions.dependency_missing", "actions.plugin_disabled", "actions.missing", "actions.forbidden"].includes(error.code)) {
        resolved.set(key, null);
      } else throw error;
    }
  }
  return entries.map(entry => {
    if (entry.subject_type === "feed_item") {
      const item = items.get(entry.subject_id);
      return { entry_key: entry.entry_key, title: item?.title ?? null, source_label: item?.source_label || item?.source_kind || "Feed" };
    }
    if (entry.subject_type === "source_fault") {
      const source = sources.get(entry.subject_id);
      return { entry_key: entry.entry_key, title: source?.name ?? null, source_label: source?.name ?? null };
    }
    return { entry_key: entry.entry_key, title: resolved.get(`${entry.subject_type}\n${entry.subject_id}`) ?? null, source_label: "Molis Work" };
  });
}

export type InboxPagesResult = Omit<InboxPagesGeneration, "inputs"> & { entry_keys: string[] };
export interface InboxGeneratedPages { document: InboxPagesDocument; replayed: boolean; request_id: string; entry_keys: string[] }

function action<Input, Output>(id: string, version: number, title: string, description: string, operation: ActionShape,
  input: ActionSchema, output: ActionSchema, permissions: string[], requiredScene?: { scene_id: string; version: number }, requiredActions?: readonly ActionReference[], execution?: ActionDefinition["action"]["execution"], requiredRoles?: readonly { readonly input_type: string; readonly output_type: string }[]): ActionDefinition<Input, Output> {
  return createActionDefinition<Input, Output>(id, operation, { title, description, ...(execution ? { execution } : {}),
    audiences: ["user", "agent", "workflow", "mcp"],
    permissions, ...(requiredScene ? { required_scene: requiredScene } : {}), ...(requiredActions ? { required_actions: requiredActions } : {}),
    ...(requiredRoles?.length ? { required_roles: requiredRoles } : {}),
    subject_kinds: ["inbox_entry"], input_schema: input, output_schema: output,
    // Writing a document waits on a model through Pages and writes nothing of its own here.
    // The status change asks Feed whether the item may come back, and `services.attention` writes only from a waiting action.
    ...(["inbox.pages.generate", "inbox.judgment.evaluate", "inbox.entry.status"].includes(id) ? { scheduling: "concurrent" as const } : {}) }, version);
}

/**
 * A status change refreshes its entry through the platform once the command has succeeded, so the call asks nothing of its caller after
 * the write (an owner stopped at any earlier check is refused, RAC-808). A repeat that changes nothing refreshes the same entry again.
 */
function entryRefresh<Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", "search", "home", "mainline"], result_subject: { id: "entry.entry_key" } } };
}

/** These commands publish their affected subjects after the owner commits a change. */
export function invalidateAfterCommit<Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, invalidates: [] } };
}

/** `seen_revision`: the entry revision the person acted on (the page sends the one it showed); without it, the revision read when the call writes. */
export interface InboxStatusInput { entry_key: string; status: AttentionStatus; seen_revision?: number }
export interface InboxPagesInput { request_id: string; entry_keys: string[]; title: string; instructions: string }
const stage = action<{ entry_keys?: readonly string[] }, InboxStageData>("inbox.stage.read", 1, "读取 Inbox 舞台", "读取当前事项、主体简介和仍有效的下一步建议；缺失主体保留原事项", "query", { type: "object", properties: { entry_keys: strings } },
  { type: "object", properties: { entries: { type: "array", items: entrySchema },
    subjects: { type: "array", items: { type: "object", properties: { entry_key: text, title: nullableText, source_label: nullableText }, required: ["entry_key", "title", "source_label"] } },
    judgment: { type: "object", required: ["name", "enabled", "available", "reason"] }, judgments: { type: "array", items: judgmentSchema } },
    required: ["entries", "subjects", "judgments"] }, ["inbox:read", "feed:read", "evidence:read"]);
export const inboxActions = {
  stage: { ...stage, action: { ...stage.action, audiences: ["user"] } },
  offers: defineSubjectOffersAction("inbox.actions.prepare", 1, ["inbox_entry"], "Inbox 可用动作", ["inbox:read"], [
    { offer_id: "inbox.done", title: "做完了", action: { capability_id: "inbox.entry.status", version: 1 } },
    { offer_id: "inbox.dismiss", title: "忽略", action: { capability_id: "inbox.entry.status", version: 1 } },
    { offer_id: "inbox.pages", title: "整理成文稿", action: { capability_id: "inbox.pages.generate", version: 1 } },
  ]),
  list: action<PageRequest, Page<InboxActionEntry>>("inbox.list", 1, "待处理事项", "按游标分页读取当前项目的 Inbox 事项与当前版本", "query",
    { type: "object", properties: pageFields }, pageSchema(entrySchema), ["inbox:read"]),
  setStatus: entryRefresh(action<InboxStatusInput, { entry: InboxActionEntry }>("inbox.entry.status", 1, "更新事项状态", "更新事项的状态，以最后一次操作为准", "local_write", {
    type: "object", properties: { entry_key: { type: "string", minLength: 1 }, status: { enum: ["open", "in_progress", "done", "dismissed"] }, seen_revision: { type: "integer", minimum: 1 } },
    required: ["entry_key", "status"],
  }, { type: "object", properties: { entry: entrySchema }, required: ["entry"] }, ["inbox:write", "attention:write"])),
  pagesResults: action<PageRequest & { entry_keys?: readonly string[] }, Page<InboxPagesResult>>("inbox.pages.results", 1, "生成的文稿", "按游标分页读取由 Inbox 材料生成的文稿和运行状态，可按材料筛选", "query",
    { type: "object", properties: { ...pageFields, entry_keys: strings } }, pageSchema(generationSchema), ["inbox:read", "pages:read"], undefined, undefined, undefined,
    [DOCUMENT_GENERATION_PROTOCOL["generations.list"]]),
  generatePages: invalidateAfterCommit(action<InboxPagesInput, InboxGeneratedPages>("inbox.pages.generate", 1, "整理成文稿", "根据所选事项生成文稿；重试同一任务时保持 request_id 不变", "local_write", {
    type: "object", properties: { request_id: { type: "string", pattern: "^[a-zA-Z0-9:_-]{8,128}$" }, entry_keys: ids,
      title: { type: "string", minLength: 1, maxLength: 80 }, instructions: { type: "string", minLength: 1, maxLength: 4000 } },
    required: ["request_id", "entry_keys", "title", "instructions"],
  }, { type: "object", properties: { document: documentSchema, replayed: { type: "boolean" }, request_id: text, entry_keys: strings },
    required: ["document", "replayed", "request_id", "entry_keys"] }, ["inbox:read", "pages:read", "pages:write", "model:invoke"], undefined,
    // The material is Feed's, read again before the document is written: a client granted the generation must be granted Feed's material read with it.
    [{ capability_id: "feed.items.material", version: 1, provider_id: FEED_PLUGIN_ID }], { cost: "metered" },
    Object.values(DOCUMENT_GENERATION_PROTOCOL))),
  readJudgment: action<Record<string, never>, InboxJudgmentState>("inbox.judgment.read", 1, "下一步判断规则", "查看当前绑定的判断规则，以及其他可以绑定的判断规则", "query", empty, {
    type: "object", properties: { summary: { type: "object", properties: { name: nullableText, enabled: { type: "boolean" }, available: { type: "boolean" }, reason: nullableText }, required: ["name", "enabled", "available", "reason"] }, function_key: functionKey, functions: { type: "array", items: { type: "object",
      properties: { function_key: { type: "string" }, name: { type: "string" } }, required: ["function_key", "name"] } } }, required: ["function_key", "functions"],
  }, ["inbox:read"]),
  recommendations: action<PageRequest, Page<InboxJudgment>>("inbox.judgment.recommendations", 1, "当前下一步建议", "按游标分页读取当前事项在现用绑定及授权下的判断；依据较早内容的会注明，旧记录保留在历史中", "query",
    { type: "object", properties: pageFields }, pageSchema(judgmentSchema), ["inbox:read", "feed:read"]),
  writeJudgment: invalidateAfterCommit(action<{ function_key: string | null }, { function_key: string | null }>("inbox.judgment.write", 1, "设置下一步判断", "绑定一条判断规则；传空值解除绑定", "local_write", {
    type: "object", properties: { function_key: functionKey }, required: ["function_key"],
  }, { type: "object", properties: { function_key: functionKey }, required: ["function_key"] }, ["inbox:write"])),
  evaluateJudgment: invalidateAfterCommit(action<{ entry_keys: string[] }, { judgments: readonly JudgmentRecord[] }>("inbox.judgment.evaluate", 1, "判断下一步", "对选择的事项执行已绑定规则并保存判断结果", "local_write", {
    type: "object", properties: { entry_keys: ids }, required: ["entry_keys"],
  }, { type: "object", properties: { judgments: { type: "array", items: judgmentSchema } }, required: ["judgments"] }, ["inbox:read", "model:invoke", "feed:read"], { scene_id: INBOX_NEXT_SCENE_ID, version: 1 },
    // The text the judgment reads is Feed's: a client granted the judgment must be granted Feed's content action with it.
    [{ capability_id: "feed.items.content", version: 1, provider_id: FEED_PLUGIN_ID }], { cost: "metered" })),
} as const;

export const INBOX_ACTIONS: readonly ActionDefinition[] = Object.values(inboxActions);
export const INBOX_ACTION_PERMISSIONS = ["inbox:read", "inbox:write", "pages:read", "pages:write", "model:invoke", "functions:invoke", "feed:read", "attention:write", "judgments:write", "evidence:read"] as const;

export interface InboxActionPorts {
  listEntries(request: PageRequest): Page<InboxActionEntry>;
  entry(key: string): InboxActionEntry | undefined;
  stageSubjects?(entries: readonly InboxActionEntry[], caller: ActionExecutionContext): Promise<readonly InboxStageSubject[]>;
  setStatus(entryKey: string, status: AttentionStatus, caller: ActionExecutionContext, seenRevision?: number): InboxActionEntry | Promise<InboxActionEntry>;
  pagesResults?(caller: ActionCallContext): readonly InboxPagesResult[] | Promise<readonly InboxPagesResult[]>;
  preparePages?(input: SubjectOffersInput, caller: ActionCallContext): Promise<InboxPagesInput | null>;
  generatePages?(input: InboxPagesInput, caller: ActionExecutionContext): Promise<InboxGeneratedPages>;
  readJudgment?(caller: ActionCallContext): InboxJudgmentState | Promise<InboxJudgmentState>;
  recommendations?(caller: ActionCallContext, entryKeys?: ReadonlySet<string>, prefetchedEntries?: ReadonlyMap<string, InboxActionEntry>): Promise<{ judgments: readonly InboxJudgment[] }>;
  writeJudgment?(key: string | null, caller: ActionCallContext): { function_key: string | null } | Promise<{ function_key: string | null }>;
  evaluateJudgment?(entryKeys: readonly string[], caller: ActionExecutionContext): Promise<{ judgments: readonly JudgmentRecord[] }>;
}

/** Business ports are supplied once at activation; every consumer calls these registered handlers. */
export function createInboxActionHandlers(ports: InboxActionPorts): ActionHandlerBinding[] {
  const unavailable = { available: false as const, code: "actions.connection_required", reason: "此能力需要已配置的个人服务" };
  const bind = <Input, Output>(definition: ActionDefinition<Input, Output>, handle: (input: Input, caller: ActionExecutionContext) => Output | Promise<Output>, enabled = true): ActionHandlerBinding => ({
    capability_id: definition.capability_id, version: definition.version,
    ...(enabled ? {} : { availability: () => unavailable }),
    handle: (_caller, input) => { if (!enabled) throw new ActionError(unavailable.code, unavailable.reason); return handle(input as Input, _caller); },
  });
  return [
    bind(inboxActions.stage, async ({ entry_keys }, caller) => {
      const entries = entry_keys ? [...new Set(entry_keys)].flatMap(key => ports.entry(key) ?? []) : allInboxPages(ports.listEntries);
      const subjects = await ports.stageSubjects!(entries, caller);
      const available = new Set(subjects.filter(subject => subject.title !== null).map(subject => subject.entry_key));
      const entriesByKey = new Map(entries.map(entry => [entry.entry_key, entry]));
      const [state, { judgments }] = await Promise.all([entry_keys ? undefined : ports.readJudgment!(caller), ports.recommendations!(caller, available, entriesByKey)]);
      await caller.beforeEffect();
      return { entries, subjects, ...(state?.summary ? { judgment: state.summary } : {}), judgments };
    }, !!ports.stageSubjects && !!ports.readJudgment && !!ports.recommendations),
    bind(inboxActions.offers, async (input, caller) => {
      if (input.subject.kind !== "inbox_entry") throw new ActionError("actions.subject_mismatch", "此查询只接受 Inbox 事项");
      const entry = ports.entry(input.subject.id);
      if (!entry) throw new ActionError("actions.subject_unavailable", "Inbox 事项已不存在");
      if (entry.status !== "open" && entry.status !== "in_progress") return { offers: [] };
      const offers: SubjectActionOffer[] = ([['done', '做完了'], ['dismissed', '忽略']] as const).map(([status, title]) => ({
        offer_id: status === "done" ? "inbox.done" : "inbox.dismiss", title,
        action: { capability_id: inboxActions.setStatus.capability_id, version: inboxActions.setStatus.version },
        input: { entry_key: entry.entry_key, status },
      }));
      if (entry.subject_type === "feed_item" && ports.preparePages && ports.generatePages) {
        const pages = await ports.preparePages(input, caller);
        if (pages) offers.push({ offer_id: "inbox.pages", title: "整理成文稿",
          action: { capability_id: inboxActions.generatePages.capability_id, version: inboxActions.generatePages.version }, input: pages });
      }
      return { offers };
    }),
    bind(inboxActions.list, input => ports.listEntries(input)),
    bind(inboxActions.setStatus, async (input, caller) => ({ entry: await ports.setStatus(input.entry_key, input.status, caller, input.seen_revision) })),
    bind(inboxActions.pagesResults, async (input, caller) => {
      const rows = await ports.pagesResults!(caller);
      const keys = input.entry_keys && new Set(input.entry_keys);
      return recentPage(keys ? rows.filter(row => row.entry_keys.some(key => keys.has(key))) : rows, input, row => row.updated_at, row => row.request_id);
    }, !!ports.pagesResults),
    bind(inboxActions.generatePages, (input, caller) => ports.generatePages!(input, caller), !!ports.generatePages),
    bind(inboxActions.readJudgment, (_input, caller) => ports.readJudgment!(caller), !!ports.readJudgment),
    bind(inboxActions.recommendations, async (input, caller) => recentPage((await ports.recommendations!(caller)).judgments, input, row => row.created_at, row => row.judgment_id), !!ports.recommendations),
    bind(inboxActions.writeJudgment, (input, caller) => ports.writeJudgment!(input.function_key?.trim() || null, caller), !!ports.writeJudgment),
    bind(inboxActions.evaluateJudgment, (input, caller) => ports.evaluateJudgment!(input.entry_keys, retainActionAuthority(caller, inboxActions.evaluateJudgment, caller.beforeEffect)), !!ports.evaluateJudgment),
  ];
}
