import { actionErrorFromAvailability, modelReadsAction, DOCUMENT_GENERATION_MODE } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindActionHandler, createActionDefinition, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { DOCUMENT_GENERATION_PROTOCOL, retainActionAuthority, ActionError, defineSubjectOffersAction, type ActionCallContext, type ActionAvailability, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionReference, type ActionSchema, type SubjectOffersInput, type SubjectActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_NAME_PATTERN, type AttentionEntryRecord, type AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ids, pagesInput, statusInput, text, type InboxPagesInput } from "./action-schema.js";
import { allInboxPages, pageFields, pageSchema, recentPage } from "./pagination.js";
import { INBOX_NEXT_SCENE_ID } from "./scene-options.js";
/** Required Feed actions name Feed as their provider, so a same-named action of another plugin is never allowed in its place. */
import { FEED_PLUGIN_ID } from "./identity.js";
import type { InboxPagesDocument, InboxPagesGeneration } from "./pages-shapes.js";
import type { InboxBriefs } from "./content-actions.js";
import type { InboxJudgmentState, InboxJudgmentSummary } from "./route-handlers.js";
import { inboxStageEntries, type InboxJudgment } from "./projection.js";
import type { UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
export type { InboxJudgment } from "./projection.js";

const empty = { type: "object", properties: {} } as const;
const functionKey = { type: ["string", "null"] } as const;
const nullableText = { type: ["string", "null"] };
const strings = { type: "array", items: text } as const;
const revision = { type: "integer", minimum: 1 };
const entryProperties = { entry_key: text, owner_plugin_uuid: text, entry_id: text, project_id: text,
  // Both are the owner plugin's own words, declared in its Manifest (`attention.subjects`).
  subject_type: { type: "string", pattern: ATTENTION_NAME_PATTERN }, subject_id: text,
  reason: { type: "string", pattern: ATTENTION_NAME_PATTERN },
  status: { enum: ["open", "in_progress", "done", "dismissed"] }, revision,
  detail: { type: "object" }, created_at: text, updated_at: text, completed_at: nullableText };
const entrySchema = { type: "object", properties: { ...entryProperties, object_kind: text }, required: Object.keys(entryProperties) };
const generationProperties = { request_id: text, project_id: text, request_hash: text,
  status: { enum: ["running", "failed", "completed"] }, document_id: nullableText,
  instructions: text, title: text, error: nullableText, updated_at: text, entry_keys: strings };
const generationSchema = { type: "object", properties: { ...generationProperties, mode: DOCUMENT_GENERATION_MODE, truncated: { const: true } }, required: Object.keys(generationProperties) };
const documentProperties = { id: text, project_id: text, title: text,
  body: { type: "object", properties: { type: { const: "doc" }, content: { type: "array" } }, required: ["type"] },
  folder_id: text, starred: { type: "boolean" }, goal_id: text,
  fixed_ordinal: { type: "integer", minimum: 0 }, created_at: text, updated_at: text, version: revision };
const documentSchema = { type: "object", properties: documentProperties, required: Object.keys(documentProperties) };
const judgmentProperties = { judgment_id: text, function_key: text, function_config_hash: nullableText,
  subject: { type: "object", properties: { kind: { enum: ["feed_item", "inbox_entry", "home_event", "source", "session", "mcp_invoke"] }, id: text, project_id: text }, required: ["kind", "id"] },
  scene_id: nullableText, outcome: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: strings,
  error_code: nullableText, created_at: text };
const judgmentSchema = { type: "object", properties: { ...judgmentProperties, based_on_earlier_version: { type: "boolean" } }, required: Object.keys(judgmentProperties) };

/** An entry as Inbox gives it: the owner's record, the project, and Inbox's key for it (`attentionEntryKey`), which its actions take. */
export type InboxActionEntry = AttentionEntryRecord & { project_id: string; entry_key: string; object_kind?: string };
export interface InboxStageSubject { readonly entry_key: string; readonly title: string | null; readonly source_label: string | null; readonly open?: { surface: string; id: string } }
export interface InboxStageData extends Pick<UiStageProjection, "frame_assets"> {
  readonly entries: readonly InboxActionEntry[];
  readonly partial?: boolean;
  readonly subjects: readonly InboxStageSubject[];
  readonly judgment?: InboxJudgmentSummary;
  readonly judgments: readonly InboxJudgment[];
}

/** Resolve only the names this stage needs; a missing subject never replaces the Inbox's original attention entry. */
export async function readInboxStageSubjects(entries: readonly InboxActionEntry[], ports: {
  briefs(ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs>;
  feedAvailability(): ActionAvailability;
  subject(entry: InboxActionEntry): Promise<{ title: string; open?: { surface: string; id: string } } | null>;
}): Promise<readonly InboxStageSubject[]> {
  const state = ports.feedAvailability();
  const missing = !state.available && ["actions.dependency_missing", "actions.plugin_disabled"].includes(state.code ?? "");
  const ids = { item_ids: [...new Set(entries.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item").map(entry => entry.subject_id))],
    source_ids: [...new Set(entries.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault").map(entry => entry.subject_id))] };
  let items: InboxBriefs["items"] = new Map(), sources: InboxBriefs["sources"] = new Map();
  if (!missing && (ids.item_ids.length || ids.source_ids.length)) {
    try { ({ items, sources } = await ports.briefs(ids)); }
    catch (error) { if (!(error instanceof ActionError) || !["actions.dependency_missing", "actions.plugin_disabled", "actions.missing"].includes(error.code)) throw error; }
  }
  const keyOf = (entry: InboxActionEntry) => JSON.stringify([entry.owner_plugin_uuid, entry.subject_type, entry.subject_id]);
  const resolved = new Map<string, Awaited<ReturnType<typeof ports.subject>>>();
  for (const entry of entries) {
    if (entry.owner_plugin_uuid === FEED_PLUGIN_ID && (entry.subject_type === "feed_item" || entry.subject_type === "source_fault")) continue;
    const key = keyOf(entry);
    if (resolved.has(key)) continue;
    try { resolved.set(key, await ports.subject(entry)); }
    catch (error) {
      if (error instanceof ActionError && ["goals.not_found", "actions.subject_unavailable", "actions.dependency_missing", "actions.plugin_disabled", "actions.missing", "actions.forbidden"].includes(error.code)) {
        resolved.set(key, null);
      } else throw error;
    }
  }
  return entries.map(entry => {
    if (entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item") {
      const item = items.get(entry.subject_id);
      return { entry_key: entry.entry_key, title: item?.title ?? null, source_label: item?.source_label || item?.source_kind || (tryUiText("inbox.ui.other-source") ?? "Other source") };
    }
    if (entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault") {
      const source = sources.get(entry.subject_id);
      return { entry_key: entry.entry_key, title: source?.name ?? null, source_label: source?.name ?? null };
    }
    const related = resolved.get(keyOf(entry));
    return { entry_key: entry.entry_key, title: related?.title ?? null, source_label: "Molis Work", ...(related?.open && { open: related.open }) };
  });
}

export type InboxPagesResult = Omit<InboxPagesGeneration, "inputs"> & { entry_keys: string[] };
export interface InboxGeneratedPages { document: InboxPagesDocument; replayed: boolean; request_id: string; entry_keys: string[] }

const define = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, operation: ActionShape,
  input: S, output: ActionSchema, permissions: string[], requiredScene?: { scene_id: string; version: number }, requiredActions?: readonly ActionReference[], execution?: ActionDefinition["action"]["execution"], requiredRoles?: readonly { readonly input_type: string; readonly output_type: string }[]) =>
  createActionDefinition<InferActionInput<S>, O>(id, operation, { title, description, ...(execution ? { execution } : {}),
    audiences: ["user", "agent", "workflow", "mcp"],
    permissions, ...(requiredScene ? { required_scene: requiredScene } : {}), ...(requiredActions ? { required_actions: requiredActions } : {}),
    ...(requiredRoles?.length ? { required_roles: requiredRoles } : {}),
    subject_kinds: ["inbox_entry"], input_schema: input, output_schema: output,
    // Writing a document waits on a model through Pages and writes nothing of its own here.
    // The status change asks Feed whether the item may come back, and `services.attention` writes only from a waiting action.
    ...(["inbox.pages.generate", "inbox.judgment.evaluate", "inbox.entry.status"].includes(id) ? { scheduling: "concurrent" as const } : {}) });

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

const stage = define<InboxStageData>()("inbox.stage.read", "读取 Inbox 舞台", "Reads current items, source summaries, and valid next-step suggestions. Keeps the item record even if its original source is gone.", "query", { type: "object", properties: { entry_keys: strings } },
  { type: "object", properties: { entries: { type: "array", items: entrySchema },
    partial: { type: "boolean" },
    frame_assets: { type: "object", required: ["items"] },
    subjects: { type: "array", items: { type: "object", properties: { entry_key: text, title: nullableText, source_label: nullableText,
      open: { type: "object", properties: { surface: text, id: text }, required: ["surface", "id"] } }, required: ["entry_key", "title", "source_label"] } },
    judgment: { type: "object", required: ["name", "enabled", "available", "reason"] }, judgments: { type: "array", items: judgmentSchema } },
    required: ["entries", "subjects", "judgments"] }, ["inbox:read", "feed:read", "evidence:read"]);
export const inboxActions = {
  stage: { ...stage, action: { ...stage.action, audiences: ["user"] } },
  offers: defineSubjectOffersAction("inbox.actions.prepare", ["inbox_entry"], "Inbox available actions", ["inbox:read"], [
    { offer_id: "inbox.done", title: "Mark as handled", action: { capability_id: "inbox.entry.status" } },
    { offer_id: "inbox.dismiss", title: "Dismiss", action: { capability_id: "inbox.entry.status" } },
    { offer_id: "inbox.pages", title: "Compose a document", action: { capability_id: "inbox.pages.generate" } },
  ]),
  list: define<Page<InboxActionEntry> & { partial?: boolean }>()("inbox.list", "待处理事项", "List a page of Inbox items and their current versions in this project. A partial result does not cover all sources.", "query",
    { type: "object", properties: pageFields }, { ...pageSchema(entrySchema), properties: { ...pageSchema(entrySchema).properties, partial: { type: "boolean" } } }, ["inbox:read"]),
  setStatus: entryRefresh(define<{ entry: InboxActionEntry }>()("inbox.entry.status", "更新事项状态", "Record the status for seen_revision or, if omitted, the current revision. The latest local action wins. Later source revisions can resurface the item.", "local_write", statusInput, { type: "object", properties: { entry: entrySchema }, required: ["entry"] }, ["inbox:write", "attention:write"])),
  pagesResults: define<Page<InboxPagesResult>>()("inbox.pages.results", "生成的文稿", "Lists a page of Inbox drafts and their progress. Filter by source item to see its drafts.", "query",
    { type: "object", properties: { ...pageFields, entry_keys: strings } }, pageSchema(generationSchema), ["inbox:read", "pages:read"], undefined, undefined, undefined,
    [DOCUMENT_GENERATION_PROTOCOL["generations.list"]]),
  generatePages: invalidateAfterCommit(define<InboxGeneratedPages>()("inbox.pages.generate", "整理成文稿", "Generate and save a document from the selected items. Reuse request_id when retrying the same task. This does not mark the items done.", "local_write", pagesInput, { type: "object", properties: { document: documentSchema, replayed: { type: "boolean" }, request_id: text, entry_keys: strings },
    required: ["document", "replayed", "request_id", "entry_keys"] }, ["inbox:read", "pages:read", "pages:write", "model:invoke"], undefined,
    // The material is Feed's, read again before the document is written: a client granted the generation must be granted Feed's material read with it.
    [{ capability_id: "feed.items.material", provider_id: FEED_PLUGIN_ID }], { cost: "metered" },
    Object.values(DOCUMENT_GENERATION_PROTOCOL))),
  readJudgment: define<InboxJudgmentState>()("inbox.judgment.read", "下一步判断规则", "Reads the active judgment rule and other judgment rules you can bind.", "query", empty, {
    type: "object", properties: { summary: { type: "object", properties: { name: nullableText, enabled: { type: "boolean" }, available: { type: "boolean" }, reason: nullableText }, required: ["name", "enabled", "available", "reason"] }, function_key: functionKey, functions: { type: "array", items: { type: "object",
      properties: { function_key: { type: "string" }, name: { type: "string" } }, required: ["function_key", "name"] } } }, required: ["function_key", "functions"],
  }, ["inbox:read"]),
  recommendations: define<Page<InboxJudgment>>()("inbox.judgment.recommendations", "当前下一步建议", "Page through current suggestions under the active rule and permissions. Older source revisions are marked and earlier records remain in history.", "query",
    { type: "object", properties: pageFields }, pageSchema(judgmentSchema), ["inbox:read", "feed:read"]),
  writeJudgment: invalidateAfterCommit(define<{ function_key: string | null }>()("inbox.judgment.write", "设置下一步判断", "Bind a judgment rule or pass null to remove the binding.", "local_write", {
    type: "object", properties: { function_key: functionKey }, required: ["function_key"],
  }, { type: "object", properties: { function_key: functionKey }, required: ["function_key"] }, ["inbox:write"])),
  evaluateJudgment: invalidateAfterCommit(define<{ judgments: readonly JudgmentRecord[] }>()("inbox.judgment.evaluate", "判断下一步", "Run the bound rule for selected entries and save its suggestions without performing the suggested actions.", "local_write", {
    type: "object", properties: { entry_keys: ids }, required: ["entry_keys"],
  }, { type: "object", properties: { judgments: { type: "array", items: judgmentSchema } }, required: ["judgments"] }, ["inbox:read", "model:invoke", "feed:read"], { scene_id: INBOX_NEXT_SCENE_ID, version: 1 },
    // The text the judgment reads is Feed's: a client granted the judgment must be granted Feed's content action with it.
    [{ capability_id: "feed.items.content", provider_id: FEED_PLUGIN_ID }], { cost: "metered" })),
} as const;

export const INBOX_ACTIONS: readonly ActionDefinition[] = Object.values(inboxActions);
export const INBOX_ACTION_PERMISSIONS = ["inbox:read", "inbox:write", "pages:read", "pages:write", "model:invoke", "functions:invoke", "feed:read", "attention:write", "judgments:write", "evidence:read"] as const;

export interface InboxActionPorts {
  listEntries(request: PageRequest): Page<InboxActionEntry> & { partial?: boolean };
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
  const unavailable = { available: false as const, code: "actions.connection_required", reason: "This Inbox action needs a connected personal service", text_key: "inbox.error.service-required" };
  const whenEnabled = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, enabled: boolean) =>
    bindActionHandler(definition, (input, caller) => {
      if (!enabled) throw actionErrorFromAvailability(unavailable);
      return handle(input, caller);
    }, enabled ? undefined : { availability: () => unavailable });
  return [
    whenEnabled(inboxActions.stage, async ({ entry_keys }, caller) => {
      let partial = false;
      const entries = entry_keys ? [...new Set(entry_keys)].flatMap(key => ports.entry(key) ?? []) : allInboxPages(request => {
        const page = ports.listEntries(request);
        partial ||= page.partial === true;
        return page;
      });
      const subjects = await ports.stageSubjects!(entries, caller);
      const available = new Set(subjects.filter(subject => subject.title !== null).map(subject => subject.entry_key));
      const entriesByKey = new Map(entries.map(entry => [entry.entry_key, entry]));
      const [state, { judgments }] = await Promise.all([entry_keys ? undefined : ports.readJudgment!(caller), ports.recommendations!(caller, available, entriesByKey)]);
      await caller.beforeEffect();
      const data = { entries, subjects, ...(partial ? { partial: true } : {}), ...(state?.summary ? { judgment: state.summary } : {}), judgments };
      if (entry_keys) return data;
      const items = inboxStageEntries(data, "", t.text).map(entry => ({
        kind: "inbox", id: entry.entry_key, reference: { kind: "inbox_entry", id: entry.entry_key },
        title: entry.title, caption: entry.reason_label, readingSurface: "", readingObject: "",
        reading: { reason: entry.reason_label, relation: entry.relation_label, next: entry.next_action, status: entry.status_label },
      }));
      return { ...data, frame_assets: { items } };
    }, !!ports.stageSubjects && !!ports.readJudgment && !!ports.recommendations),
    bindActionHandler(inboxActions.offers, async (input, caller) => {
      if (input.subject.kind !== "inbox_entry") throw new ActionError("actions.subject_mismatch", "Inbox offers require an Inbox entry", { text_key: "common.error.invalid" });
      const entry = ports.entry(input.subject.id);
      if (!entry) throw new ActionError("actions.subject_unavailable", "Inbox entry not found", { text_key: "inbox.error.entry-not-found" });
      if (entry.status !== "open" && entry.status !== "in_progress") return { offers: [] };
      const model = modelReadsAction(caller);
      const offers: SubjectActionOffer[] = ([
        ["done", model ? "Mark as handled" : (tryUiText("inbox.ui.mark-handled") ?? "Mark as handled")],
        ["dismissed", model ? "Dismiss" : (tryUiText("inbox.ui.ignore") ?? "Dismiss")],
      ] as const).map(([status, title]) => ({
        offer_id: status === "done" ? "inbox.done" : "inbox.dismiss", title,
        action: { capability_id: inboxActions.setStatus.capability_id },
        input: { entry_key: entry.entry_key, status },
      }));
      if (entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item" && ports.preparePages && ports.generatePages) {
        const pages = await ports.preparePages(input, caller);
        if (pages) offers.push({ offer_id: "inbox.pages", title: model ? "Compose a document" : (tryUiText("inbox.ui.create-document") ?? "Compose a document"),
          action: { capability_id: inboxActions.generatePages.capability_id }, input: pages });
      }
      return { offers };
    }),
    bindActionHandler(inboxActions.list, input => ports.listEntries(input)),
    bindActionHandler(inboxActions.setStatus, async (input, caller) => ({ entry: await ports.setStatus(input.entry_key, input.status, caller, input.seen_revision) })),
    whenEnabled(inboxActions.pagesResults, async (input, caller) => {
      const rows = await ports.pagesResults!(caller);
      const keys = input.entry_keys && new Set(input.entry_keys);
      return recentPage(keys ? rows.filter(row => row.entry_keys.some(key => keys.has(key))) : rows, input, row => row.updated_at, row => row.request_id);
    }, !!ports.pagesResults),
    whenEnabled(inboxActions.generatePages, (input, caller) => ports.generatePages!(input, caller), !!ports.generatePages),
    whenEnabled(inboxActions.readJudgment, (_input, caller) => ports.readJudgment!(caller), !!ports.readJudgment),
    whenEnabled(inboxActions.recommendations, async (input, caller) => recentPage((await ports.recommendations!(caller)).judgments, input, row => row.created_at, row => row.judgment_id), !!ports.recommendations),
    whenEnabled(inboxActions.writeJudgment, (input, caller) => ports.writeJudgment!(input.function_key?.trim() || null, caller), !!ports.writeJudgment),
    whenEnabled(inboxActions.evaluateJudgment, (input, caller) => ports.evaluateJudgment!(input.entry_keys, retainActionAuthority(caller, inboxActions.evaluateJudgment, caller.beforeEffect)), !!ports.evaluateJudgment),
  ];
}
