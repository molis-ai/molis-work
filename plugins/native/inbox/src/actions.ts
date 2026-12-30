import { actionErrorFromAvailability, defineErrorCodes, DOCUMENT_GENERATION_MODE, DOCUMENT_GENERATION_PROTOCOL, DOCUMENT_GENERATION_REQUIREMENTS, modelReadsAction, retainActionAuthority, ActionError, defineJudgmentSlotActions, defineSubjectOffersAction, type JudgmentSlotChange, type JudgmentSlots, type ActionCallContext, type ActionAvailability, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionReference, type ActionSchema, type BoundActionClient, type DocumentGenerationMode,  type InferActionInput, type SubjectOffersInput, type SubjectActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, bindActionHandler, collectPagesSync, compareCodeUnits, createActionDefinition, sha256Json, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { ATTENTION_NAME_PATTERN, type AttentionEntryRecord, type AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { PAGE_REQUEST_PROPERTIES, pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
/** Required Feed actions name Feed as their provider, so a same-named action of another plugin is never allowed in its place. */
import { FEED_PLUGIN_ID, INBOX_NEXT_USE_ID } from "./identity.js";
import type { InboxBriefs } from "./content-actions.js";
import type { InboxSlotChange } from "./judgments.js";
import { inboxStageEntries, isActiveInboxStatus, isInboxFeedItem, isInboxSourceFault, type InboxJudgment } from "./projection.js";
export type { InboxJudgment } from "./projection.js";

/** Inbox's own error codes, every one `inbox.<reason>`. */
export const inboxErrors = defineErrorCodes("inbox", {
  entry_not_found: "not_found",
  invalid: "invalid",
  /** What a change made has changed again since, so the change is not undone. */
  conflict: "conflict",
});

export function isFeedMissingError(error: unknown): boolean {
  return error instanceof ActionError && (error.code === "actions.dependency_missing" || error.code === "actions.plugin_disabled");
}

export function entryOrUndefined<T>(read: () => T): T | undefined {
  try { return read(); }
  catch (error) {
    if (error instanceof ActionError && error.code === "inbox.entry_not_found") return undefined;
    throw error;
  }
}

export const text = { type: "string" } as const;
export const ids = { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1 } } as const;

/** `seen_revision`: the entry revision the person acted on (the page sends the one it showed); without it, the revision read when the call writes. */
export const statusInput = {
  type: "object", properties: { entry_key: { type: "string", minLength: 1 }, status: { enum: ["open", "in_progress", "done", "dismissed"] }, seen_revision: { type: "integer", minimum: 1 } },
  required: ["entry_key", "status"],
} as const;
export type InboxStatusInput = InferActionInput<typeof statusInput>;

export const pagesInput = {
  type: "object", properties: { request_id: { type: "string", pattern: "^[a-zA-Z0-9:_-]{8,128}$" }, entry_keys: ids,
    title: text, instructions: text, mode: DOCUMENT_GENERATION_MODE },
  anyOf: DOCUMENT_GENERATION_REQUIREMENTS,
  required: ["request_id", "entry_keys", "title", "instructions"],
} as const;
export type InboxPagesInput = InferActionInput<typeof pagesInput>;

export const INBOX_PAGE_SIZE = 50;
export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageSchema = (item: ActionSchema) => ({ type: "object", properties: {
  items: { type: "array", items: item }, next_cursor: pageFields.cursor,
}, required: ["items", "next_cursor"] });

export function allInboxPages<T>(read: (request: PageRequest) => Page<T>, signal?: AbortSignal, size?: number): T[] {
  return collectPagesSync(cursor => read({ cursor: cursor ?? null, ...(size !== undefined && { page_size: size }) }), signal ? { signal } : undefined);
}

/** Pages and the judgment ledger return collections. Their cursors retain the sort values, even after a receipt disappears. */
export function recentPage<T>(records: readonly T[], request: PageRequest, at: (item: T) => string, id: (item: T) => string): Page<T> {
  const size = pageSize(request.page_size, INBOX_PAGE_SIZE);
  let after: readonly [string, string] | undefined;
  if (request.cursor != null) {
    let key: unknown;
    try { key = JSON.parse(request.cursor); } catch { /* Invalid cursor below. */ }
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "string" || typeof key[1] !== "string") throw inboxErrors.invalid("Page cursor is not valid", { key: "common.error.invalid" });
    after = [key[0], key[1]];
  }
  const sorted = records.filter(item => !after || at(item) < after[0] || at(item) === after[0] && id(item) > after[1])
    .sort((a, b) => compareCodeUnits(at(b), at(a)) || compareCodeUnits(id(a), id(b)));
  const items = sorted.slice(0, size);
  const last = items.at(-1);
  return { items, next_cursor: last && items.length < sorted.length ? JSON.stringify([at(last), id(last)]) : null };
}

// What Inbox declares of a document-generation provider discovered by role (`DOCUMENT_GENERATION_ROLES`, Audit #10).
// Inbox does not pin a provider ID or import Pages' contract or package (PG-111).

/** Exact material adopted for one draft; its source stays with its owner. */
export interface InboxPagesInputSnapshot {
  readonly entry_plugin_uuid: string;
  readonly entry_id: string;
  readonly item_id: string;
  readonly revision: number;
  readonly title: string;
  readonly body: string;
  readonly url: string | null;
  readonly source_label: string;
  readonly captured_at: string;
  readonly provenance: readonly Record<string, unknown>[];
}

export interface InboxPagesGeneration {
  readonly request_id: string;
  readonly project_id: string;
  readonly request_hash: string;
  readonly status: "running" | "failed" | "completed";
  readonly document_id: string | null;
  readonly inputs: readonly InboxPagesInputSnapshot[];
  readonly mode?: DocumentGenerationMode;
  readonly instructions: string;
  readonly title: string;
  readonly error: string | null;
  readonly updated_at: string;
  /** Pages says the model's answer stopped at its output limit. */
  readonly truncated?: true;
}

/** A Pages document as `pages.get` returns it; the body is ProseMirror JSON that Inbox passes on without reading into it. */
export interface InboxPagesDocument {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly body: { readonly type: "doc"; readonly content?: readonly unknown[] };
  readonly folder_id: string;
  readonly starred: boolean;
  readonly goal_id: string;
  readonly fixed_ordinal: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
}

export type InboxPluginHttpMethod = "GET" | "POST";

export interface InboxPluginRouteRequest {
  readonly method: InboxPluginHttpMethod;
  readonly pathname: string;
  readonly query: URLSearchParams;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface InboxPluginRouteResponse {
  readonly status: number;
  readonly body?: unknown;
}

export interface InboxPluginRouteContext {
  readonly params: Readonly<Record<string, string>>;
  readonly request: InboxPluginRouteRequest;
}

export type InboxPluginRouteHandler = (
  context: InboxPluginRouteContext,
) => InboxPluginRouteResponse | Promise<InboxPluginRouteResponse>;

export interface InboxJudgmentChoice { readonly function_key: string; readonly name: string }
export interface InboxJudgmentSummary {
  readonly name: string | null;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly reason: string | null;
}
export interface InboxJudgmentState { readonly summary?: InboxJudgmentSummary; readonly function_key: string | null; readonly functions: readonly InboxJudgmentChoice[] }
export interface InboxRouteHandlerPorts {
  actions: BoundActionClient;
}

interface InboxPagesPorts {
  resultsChanged(entryKeys: readonly string[]): void;
  generation(requestId: string, caller: ActionCallContext): Promise<InboxPagesGeneration | null>;
  generations(caller: ActionCallContext): Promise<InboxPagesGeneration[]>;
  readDocument(id: string, caller: ActionCallContext): Promise<InboxPagesDocument>;
  generate(input: Pick<InboxPagesGeneration, "request_id" | "request_hash" | "inputs" | "title" | "instructions" | "mode">, caller: ActionCallContext): Promise<{ document: InboxPagesDocument; replayed: boolean }>;
  generateReference?(caller: ActionCallContext): Promise<ActionReference>;
  readMaterial(entryKey: string, caller: ActionCallContext): InboxPagesInputSnapshot | Promise<InboxPagesInputSnapshot>;
  /** Before the document is kept: the material's source is still there and still allowed; the entry's state and version are not asked. */
  recheckSource(entryKey: string, caller: ActionCallContext): Promise<void>;
}

/** The identity of a request: the entries and what was asked, not the version of their material (the generation records that). */
export function inboxPagesRequestHash(input: InboxPagesInput): string {
  return sha256Json({ entryKeys: [...new Set(input.entry_keys)].sort(),
    mode: input.instructions ? undefined : input.mode, instructions: input.instructions.trim(), title: input.title.trim() });
}

/**
 * The source recheck before a paid document is kept (C-09), over Feed's `feed.items.material`: Feed answers for the item's source first
 * (gone, disconnected, no longer allowed), and those refusals stand. Its "not available" after that is about the item (ignored, or no
 * body left), not the source, and does not throw the document away.
 */
export async function recheckFeedSource(readMaterial: (itemId: string) => Promise<unknown>, itemId: string): Promise<void> {
  try { await readMaterial(itemId); }
  catch (error) { if (!(error instanceof ActionError && error.code === "actions.subject_unavailable")) throw error; }
}

/** Inbox owns material selection; Pages owns generation, persistence and recovery. */
export function createInboxPagesHandlers(ports: InboxPagesPorts) {
  return {
    preparePages: async (input: SubjectOffersInput, caller: ActionCallContext): Promise<InboxPagesInput | null> => {
      let material: InboxPagesInputSnapshot;
      try { material = await ports.readMaterial(input.subject.id, caller); }
      catch (error) { caller.signal?.throwIfAborted(); if (error instanceof ActionError) return null; throw error; }
      return { request_id: `inbox-pages:${sha256Json([input.request_id, input.subject.id])}`,
        entry_keys: [material.entry_id], title: "", mode: "compose", instructions: "" };
    },
    pagesResults: async (caller: ActionCallContext) => (await ports.generations(caller))
      .map(({ inputs, ...record }) => ({ ...record, entry_keys: inputs.map(item => item.entry_id) })),
    generatePages: async (input: InboxPagesInput, caller: ActionExecutionContext) => {
      const entryKeys = [...new Set(input.entry_keys)].sort();
      const instructions = input.instructions.trim(), title = input.title.trim();
      const mode = input.instructions ? undefined : input.mode;
      if (!instructions && !mode) throw inboxErrors.invalid("Document generation needs instructions or a preset", { key: "inbox.error.instructions-required" });
      const request_hash = inboxPagesRequestHash(input);
      const existing = await ports.generation(input.request_id, caller);
      if (existing && existing.request_hash !== request_hash) throw inboxErrors.invalid("Document request reused with different inputs", { key: "inbox.error.request-changed" });
      if (existing?.status === "completed" && existing.document_id) return { document: await ports.readDocument(existing.document_id, caller),
        replayed: true, request_id: input.request_id, entry_keys: entryKeys };
      const inputs = existing ? [...existing.inputs] : await Promise.all(entryKeys.map(key => ports.readMaterial(key, caller)));
      // Before the model is asked and again before the document is saved, only what C-09 asks: the call is still allowed (not cancelled,
      // revoked or turned off) and each material's source is still there and allowed; a source disconnected meanwhile refuses. An entry
      // handled, or a material edited, meanwhile does not: the paid document is kept, and the generation records the version it was made
      // from (spec slimming §5.4; §5.8, no version check on one machine).
      const guarded: ActionCallContext = { ...caller, validate_authority: async reference => {
        await caller.beforeEffect();
        await caller.validate_authority?.(reference);
        await Promise.all(entryKeys.map(key => ports.recheckSource(key, caller)));
        await caller.beforeEffect();
      } };
      if (ports.generateReference) await guarded.validate_authority!(await ports.generateReference(caller));
      let result: Awaited<ReturnType<InboxPagesPorts["generate"]>>;
      try { result = await ports.generate({ request_id: input.request_id, request_hash, inputs, instructions, title, ...(mode ? { mode } : {}) }, guarded); }
      catch (error) {
        // A provider can commit a recoverable failure. A refusal, or a failure before any new receipt, changes no Inbox view.
        const kind = actionErrorKind(error);
        if (kind !== "cancelled" && kind !== "forbidden" && !caller.signal?.aborted) {
          try {
            await caller.beforeEffect();
            const receipt = await ports.generation(input.request_id, caller);
            await caller.beforeEffect();
            if (receipt?.status === "failed" && receipt.request_hash === request_hash
              && (existing?.status !== "failed" || receipt.updated_at !== existing.updated_at || receipt.error !== existing.error)) ports.resultsChanged(entryKeys);
          } catch { /* Preserve the generation's original error if the receipt cannot be verified. */ }
        }
        throw error;
      }
      if (!result.replayed) ports.resultsChanged(entryKeys);
      return { ...result, request_id: input.request_id, entry_keys: entryKeys };
    },
  };
}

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
  use_id: nullableText, outcome: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: strings,
  error_code: nullableText, created_at: text };
const judgmentSchema = { type: "object", properties: { ...judgmentProperties, based_on_earlier_version: { type: "boolean" } }, required: Object.keys(judgmentProperties) };

/** An entry as Inbox gives it: the owner's record, the project, and Inbox's key for it (`attentionEntryKey`), which its actions take. */
export type InboxActionEntry = AttentionEntryRecord & { project_id: string; entry_key: string; object_kind?: string };
export interface InboxStageSubject { readonly entry_key: string; readonly title: string | null; readonly source_label: string | null; readonly summary?: string; readonly open?: { surface: string; id: string } }
export interface InboxStageData extends Pick<UiStageProjection, "frame_assets"> {
  readonly entries: readonly InboxActionEntry[];
  readonly partial?: boolean;
  readonly subjects: readonly InboxStageSubject[];
  readonly judgment?: InboxJudgmentSummary;
  readonly judgments: readonly InboxJudgment[];
}

/** Use the owner's existing brief for the reading page. A missing subject never replaces the attention entry. */
export async function readInboxStageSubjects(entries: readonly InboxActionEntry[], ports: {
  briefs(ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs>;
  feedAvailability(): ActionAvailability;
  subject(entry: InboxActionEntry): Promise<{ title: string; open?: { surface: string; id: string } } | null>;
}): Promise<readonly InboxStageSubject[]> {
  const state = ports.feedAvailability();
  const missing = !state.available && ["actions.dependency_missing", "actions.plugin_disabled"].includes(state.code ?? "");
  const ids = {
    item_ids: [...new Set(entries.filter(isInboxFeedItem).map(entry => entry.subject_id))],
    source_ids: [...new Set(entries.filter(isInboxSourceFault).map(entry => entry.subject_id))],
  };
  let items: InboxBriefs["items"] = new Map(), sources: InboxBriefs["sources"] = new Map();
  if (!missing && (ids.item_ids.length || ids.source_ids.length)) {
    try { ({ items, sources } = await ports.briefs(ids)); }
    catch (error) { if (!(isFeedMissingError(error) || (error instanceof ActionError && error.code === "actions.missing"))) throw error; }
  }
  const keyOf = (entry: InboxActionEntry) => JSON.stringify([entry.owner_plugin_uuid, entry.subject_type, entry.subject_id]);
  const resolved = new Map<string, Awaited<ReturnType<typeof ports.subject>>>();
  for (const entry of entries) {
    if (isInboxFeedItem(entry) || isInboxSourceFault(entry)) continue;
    const key = keyOf(entry);
    if (resolved.has(key)) continue;
    try { resolved.set(key, await ports.subject(entry)); }
    catch (error) {
      if (isFeedMissingError(error) || (error instanceof ActionError && ["goals.not_found", "actions.subject_unavailable", "actions.missing", "actions.forbidden"].includes(error.code))) {
        resolved.set(key, null);
      } else throw error;
    }
  }
  return entries.map(entry => {
    if (isInboxFeedItem(entry)) {
      const item = items.get(entry.subject_id);
      const summary = item?.summary?.trim();
      return { entry_key: entry.entry_key, title: item?.title ?? null, source_label: item?.source_label || item?.source_kind || (tryUiText("inbox.ui.other-source") ?? "Other source"),
        ...(summary && summary !== item?.title.trim() ? { summary } : {}) };
    }
    if (isInboxSourceFault(entry)) {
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
  input: S, output: ActionSchema, permissions: string[], requiredActions?: readonly ActionReference[], execution?: ActionDefinition["action"]["execution"], requiredRoles?: readonly { readonly input_type: string; readonly output_type: string }[]) =>
  createActionDefinition<InferActionInput<S>, O>(id, operation, { title, description, ...(execution ? { execution } : {}),
    audiences: ["user", "agent", "workflow", "mcp"],
    permissions, ...(requiredActions ? { required_actions: requiredActions } : {}),
    ...(requiredRoles?.length ? { required_roles: requiredRoles } : {}),
    subject_kinds: ["inbox_entry"], input_schema: input, output_schema: output,
    // Writing a document waits on a model through Pages and writes nothing of its own here.
    // The status change asks Feed whether the item may come back, and `services.attention` writes only from a waiting action.
    ...(["inbox.pages.generate", "inbox.judgment.evaluate", "inbox.judgment.write", "inbox.judgment.restore", "inbox.entry.status", "inbox.entry.status.undo"].includes(id) ? { scheduling: "concurrent" as const } : {}) });

/**
 * A status change refreshes its entry through the platform once the command has succeeded, so the call asks nothing of its caller after
 * the write (an owner stopped at any earlier check is refused, RAC-808). A repeat that changes nothing refreshes the same entry again.
 */
function entryRefresh<Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", "search", "home", "mainline"], result_subject: { id: "entry.entry_key" } } };
}

type ActionUndo = Pick<ActionDefinition["action"], "undo" | "nothing_to_undo">;
const undoable = <Input, Output>(definition: ActionDefinition<Input, Output>, undo: ActionUndo): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, ...undo } });

/** It answers with a document in Pages, whose number is no Inbox item's. */
function answersWithOther<Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, invalidates: [], result_subject: false } };
}

/** These commands publish their affected subjects after the owner commits a change. */
export function invalidateAfterCommit<Input, Output>(definition: ActionDefinition<Input, Output>, more: Pick<ActionDefinition["action"], "result_subject"> = {}): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, invalidates: [], ...more } };
}

const stage = define<InboxStageData>()("inbox.stage.read", "读取 Inbox 舞台", "Reads current items, source summaries, and valid next-step suggestions. Keeps the item record even if its original source is gone.", "query", { type: "object", properties: { entry_keys: strings } },
  { type: "object", properties: { entries: { type: "array", items: entrySchema },
    partial: { type: "boolean" },
    frame_assets: { type: "object", required: ["items"] },
    subjects: { type: "array", items: { type: "object", properties: { entry_key: text, title: nullableText, source_label: nullableText, summary: text,
      open: { type: "object", properties: { surface: text, id: text }, required: ["surface", "id"] } }, required: ["entry_key", "title", "source_label"] } },
    judgment: { type: "object", required: ["name", "enabled", "available", "reason"] }, judgments: { type: "array", items: judgmentSchema } },
    required: ["entries", "subjects", "judgments"] }, ["inbox:read", "feed:read", "evidence:read"]);
const slotRule = { type: "object", properties: { capability_id: { type: "string", minLength: 1 }, provider_id: { type: "string", minLength: 1 } }, required: ["capability_id", "provider_id"] } as const;
/** What a change of the slot replaced; a call that changed nothing has none. */
const slotChange = { type: "object", properties: { revision: { type: "string", minLength: 1 }, before: { anyOf: [{ type: "null" },
  { type: "object", properties: { rule: slotRule, enabled: { type: "boolean" }, revision: { type: "string", minLength: 1 } }, required: ["rule", "enabled", "revision"] }] } }, required: ["revision", "before"] } as const;
const slotUndo: ActionUndo = { undo: { capability_id: "inbox.judgment.restore", input: { change: "change" } } };
/** The entry as a status change left it: handling it again moves `handled_at`, and its owner raising it again moves `revision`. */
const handledState = { type: "object", properties: { status: statusInput.properties.status, revision, handled_at: { type: ["string", "null"] } }, required: ["status", "revision", "handled_at"] } as const;
export type InboxHandled = InferActionInput<typeof handledState>;
const undoStatusInput = { type: "object", properties: { entry_key: { type: "string", minLength: 1 }, status: statusInput.properties.status, after: handledState }, required: ["entry_key", "status", "after"] } as const;
export type InboxUndoStatusInput = InferActionInput<typeof undoStatusInput>;
/** Where Inbox uses a judgment, for the page where rules are written. */
const slotActions = defineJudgmentSlotActions({ use_id: INBOX_NEXT_USE_ID, subject_kinds: ["inbox_entry"] },
  { capability_id: "inbox.judgment.slots", title: "收件箱用判断的地方", description: "List where Inbox uses a judgment rule in this project and which one it uses.", permissions: ["inbox:read"] },
  { capability_id: "inbox.judgment.slots.change", title: "收件箱用哪条判断规则", description: "Use a rule for Inbox next steps in this project, or stop using one. Existing items are not judged again.", permissions: ["inbox:write"], scheduling: "concurrent" });

export const inboxActions = {
  stage: { ...stage, action: { ...stage.action, audiences: ["user"] } },
  offers: defineSubjectOffersAction("inbox.actions.prepare", ["inbox_entry"], "Inbox available actions", ["inbox:read"], [
    { offer_id: "inbox.done", title: "Mark as handled", action: { capability_id: "inbox.entry.status" } },
    { offer_id: "inbox.dismiss", title: "Dismiss", action: { capability_id: "inbox.entry.status" } },
    { offer_id: "inbox.pages", title: "Compose a document", action: { capability_id: "inbox.pages.generate" } },
  ]),
  list: withResultItems(define<Page<InboxActionEntry> & { partial?: boolean }>()("inbox.list", "待处理事项", "List a page of Inbox items and their current versions in this project. A partial result does not cover all sources.", "query",
    { type: "object", properties: pageFields }, { ...pageSchema(entrySchema), properties: { ...pageSchema(entrySchema).properties, partial: { type: "boolean" } } }, ["inbox:read"]), { list: "items", id: "entry_key" }),
  setStatus: undoable(entryRefresh(define<{ entry: InboxActionEntry } & InboxStatusChange>()("inbox.entry.status", "更新事项状态", "Record the status for seen_revision or, if omitted, the current revision. The latest local action wins. Later source revisions can resurface the item.", "local_write", statusInput, { type: "object", properties: { entry: entrySchema, before: statusInput.properties.status, after: handledState }, required: ["entry"] }, ["inbox:write", "attention:write"])),
    { undo: { capability_id: "inbox.entry.status.undo", input: { entry_key: "entry.entry_key", status: "before", after: "after" } } }),
  undoStatus: entryRefresh(define<{ entry: InboxActionEntry }>()("inbox.entry.status.undo", "撤销状态更新", "Undo one status change with the before and after it returned. Refused if the item was handled again or its source raised it again since.", "local_write",
    undoStatusInput, { type: "object", properties: { entry: entrySchema }, required: ["entry"] }, ["inbox:write", "attention:write"])),
  pagesResults: withResultItems(define<Page<InboxPagesResult>>()("inbox.pages.results", "生成的文稿", "Lists a page of Inbox drafts and their progress. Filter by source item to see its drafts.", "query",
    { type: "object", properties: { ...pageFields, entry_keys: strings } }, pageSchema(generationSchema), ["inbox:read", "pages:read"], undefined, undefined,
    [DOCUMENT_GENERATION_PROTOCOL["generations.list"]]), { list: "items", id: "request_id", title: "title" }),
  generatePages: answersWithOther(define<InboxGeneratedPages>()("inbox.pages.generate", "整理成文稿", "Generate and save a document from the selected items. Reuse request_id when retrying the same task. This does not mark the items done.", "local_write", pagesInput, { type: "object", properties: { document: documentSchema, replayed: { type: "boolean" }, request_id: text, entry_keys: strings },
    required: ["document", "replayed", "request_id", "entry_keys"] }, ["inbox:read", "pages:read", "pages:write", "model:invoke"],
    // The material is Feed's, read again before the document is written: a client granted the generation must be granted Feed's material read with it.
    [{ capability_id: "feed.items.material", provider_id: FEED_PLUGIN_ID }], { cost: "metered" },
    Object.values(DOCUMENT_GENERATION_PROTOCOL))),
  readJudgment: define<InboxJudgmentState>()("inbox.judgment.read", "下一步判断规则", "Reads the active judgment rule and other judgment rules you can bind.", "query", empty, {
    type: "object", properties: { summary: { type: "object", properties: { name: nullableText, enabled: { type: "boolean" }, available: { type: "boolean" }, reason: nullableText }, required: ["name", "enabled", "available", "reason"] }, function_key: functionKey, functions: { type: "array", items: { type: "object",
      properties: { function_key: { type: "string" }, name: { type: "string" } }, required: ["function_key", "name"] } } }, required: ["function_key", "functions"],
  }, ["inbox:read"]),
  recommendations: define<Page<InboxJudgment>>()("inbox.judgment.recommendations", "当前下一步建议", "Page through current suggestions under the active rule and permissions. Older source revisions are marked and earlier records remain in history.", "query",
    { type: "object", properties: pageFields }, pageSchema(judgmentSchema), ["inbox:read", "feed:read"]),
  writeJudgment: undoable(invalidateAfterCommit(define<InboxJudgmentWritten>()("inbox.judgment.write", "设置下一步判断", "Bind a judgment rule or pass null to remove the binding.", "local_write", {
    type: "object", properties: { function_key: functionKey }, required: ["function_key"],
  }, { type: "object", properties: { function_key: functionKey, change: slotChange }, required: ["function_key"] }, ["inbox:write"]), { result_subject: false }), slotUndo), // The rule changes, no entry does.
  restoreJudgment: invalidateAfterCommit(define<JudgmentSlots>()("inbox.judgment.restore", "撤销判断规则设置", "Undo one change of the rule Inbox uses with the change it returned. Refused if the rule was changed again since.", "local_write",
    { type: "object", properties: { change: slotChange }, required: ["change"] }, slotActions.slots.action.output_schema!, ["inbox:write"]), { result_subject: false }),
  evaluateJudgment: undoable(invalidateAfterCommit(define<{ judgments: readonly JudgmentRecord[] }>()("inbox.judgment.evaluate", "判断下一步", "Run the bound rule for selected entries and save its suggestions without performing the suggested actions.", "local_write", {
    type: "object", properties: { entry_keys: ids }, required: ["entry_keys"],
  }, { type: "object", properties: { judgments: { type: "array", items: judgmentSchema } }, required: ["judgments"] }, ["inbox:read", "model:invoke", "feed:read", "judgments:write"],
    // The text the judgment reads is Feed's: a client granted the judgment must be granted Feed's content action with it.
    [{ capability_id: "feed.items.content", provider_id: FEED_PLUGIN_ID }], { cost: "metered" }), { result_subject: false }), { nothing_to_undo: true }), // Several entries at once.
  judgmentSlots: slotActions.slots,
  changeJudgmentSlot: undoable<JudgmentSlotChange, JudgmentSlots & { change?: InboxSlotChange }>({ ...slotActions.change, action: { ...slotActions.change.action,
    output_schema: { ...slotActions.change.action.output_schema, properties: { ...slotActions.change.action.output_schema!.properties as object, change: slotChange } } } }, slotUndo),
} as const;

export const INBOX_ACTIONS: readonly ActionDefinition[] = Object.values(inboxActions);
export const INBOX_ACTION_PERMISSIONS = ["inbox:read", "inbox:write", "pages:read", "pages:write", "model:invoke", "functions:invoke", "feed:read", "attention:write", "judgments:write", "evidence:read"] as const;

/** What a status change replaced and made; none when the entry already had the status. */
export interface InboxStatusChange { before?: AttentionStatus; after?: InboxHandled }
export interface InboxJudgmentWritten { function_key: string | null; change?: InboxSlotChange }
export interface InboxActionPorts {
  listEntries(request: PageRequest): Page<InboxActionEntry> & { partial?: boolean };
  entry(key: string): InboxActionEntry | undefined;
  stageSubjects?(entries: readonly InboxActionEntry[], caller: ActionExecutionContext): Promise<readonly InboxStageSubject[]>;
  setStatus(entryKey: string, status: AttentionStatus, seenRevision?: number): Promise<{ entry: InboxActionEntry } & InboxStatusChange>;
  undoStatus?(input: InboxUndoStatusInput): Promise<InboxActionEntry>;
  pagesResults?(caller: ActionCallContext): readonly InboxPagesResult[] | Promise<readonly InboxPagesResult[]>;
  preparePages?(input: SubjectOffersInput, caller: ActionCallContext): Promise<InboxPagesInput | null>;
  generatePages?(input: InboxPagesInput, caller: ActionExecutionContext): Promise<InboxGeneratedPages>;
  readJudgment?(caller: ActionCallContext): InboxJudgmentState | Promise<InboxJudgmentState>;
  recommendations?(caller: ActionCallContext, entryKeys?: ReadonlySet<string>, prefetchedEntries?: ReadonlyMap<string, InboxActionEntry>): Promise<{ judgments: readonly InboxJudgment[] }>;
  writeJudgment?(key: string | null, caller: ActionExecutionContext): InboxJudgmentWritten | Promise<InboxJudgmentWritten>;
  restoreJudgment?(change: InboxSlotChange, caller: ActionExecutionContext): Promise<JudgmentSlots>;
  judgmentSlots?(caller: ActionCallContext): JudgmentSlots;
  changeJudgmentSlot?(change: JudgmentSlotChange, caller: ActionExecutionContext): Promise<JudgmentSlots & { change?: InboxSlotChange }>;
  /** Whether a rule is chosen and there is a model to ask it. */
  judgmentAvailability?(): ActionAvailability;
  evaluateJudgment?(entryKeys: readonly string[], caller: ActionExecutionContext): Promise<{ judgments: readonly JudgmentRecord[] }>;
}

/** A later page that succeeds does not make an earlier unavailable source readable. */
export function readInboxEntries(read: InboxActionPorts["listEntries"], size?: number) {
  let partial = false;
  const entries = allInboxPages(request => {
    const page = read(request);
    partial ||= page.partial === true;
    return page;
  }, undefined, size);
  return { entries, partial };
}

/** Business ports are supplied once at activation; every consumer calls these registered handlers. */
export function createInboxActionHandlers(ports: InboxActionPorts): ActionHandlerBinding[] {
  const unavailable = { available: false as const, code: "actions.connection_required", reason: "This Inbox action needs a connected personal service", text_key: "inbox.error.service-required" };
  const whenEnabled = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, enabled: boolean, availability?: () => ActionAvailability) =>
    bindActionHandler(definition, (input, caller) => {
      if (!enabled) throw actionErrorFromAvailability(unavailable);
      return handle(input, caller);
    }, enabled ? availability && { availability } : { availability: () => unavailable });
  return [
    whenEnabled(inboxActions.stage, async ({ entry_keys }, caller) => {
      const { entries, partial } = entry_keys
        ? { entries: [...new Set(entry_keys)].flatMap(key => ports.entry(key) ?? []), partial: false }
        : readInboxEntries(request => ports.listEntries(request));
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
      if (!isActiveInboxStatus(entry.status)) return { offers: [] };
      const model = modelReadsAction(caller);
      const offers: SubjectActionOffer[] = ([
        ["done", model ? "Mark as handled" : (tryUiText("inbox.ui.mark-handled") ?? "Mark as handled")],
        ["dismissed", model ? "Dismiss" : (tryUiText("inbox.ui.ignore") ?? "Dismiss")],
      ] as const).map(([status, title]) => ({
        offer_id: status === "done" ? "inbox.done" : "inbox.dismiss", title,
        action: { capability_id: inboxActions.setStatus.capability_id },
        input: { entry_key: entry.entry_key, status },
      }));
      if (isInboxFeedItem(entry) && ports.preparePages && ports.generatePages) {
        const pages = await ports.preparePages(input, caller);
        if (pages) offers.push({ offer_id: "inbox.pages", title: model ? "Compose a document" : (tryUiText("inbox.ui.create-document") ?? "Compose a document"),
          action: { capability_id: inboxActions.generatePages.capability_id }, input: pages });
      }
      return { offers };
    }),
    bindActionHandler(inboxActions.list, input => ports.listEntries(input)),
    bindActionHandler(inboxActions.setStatus, input => ports.setStatus(input.entry_key, input.status, input.seen_revision)),
    whenEnabled(inboxActions.undoStatus, async input => ({ entry: await ports.undoStatus!(input) }), !!ports.undoStatus),
    whenEnabled(inboxActions.pagesResults, async (input, caller) => {
      const rows = await ports.pagesResults!(caller);
      const keys = input.entry_keys && new Set(input.entry_keys);
      return recentPage(keys ? rows.filter(row => row.entry_keys.some(key => keys.has(key))) : rows, input, row => row.updated_at, row => row.request_id);
    }, !!ports.pagesResults),
    whenEnabled(inboxActions.generatePages, (input, caller) => ports.generatePages!(input, caller), !!ports.generatePages),
    whenEnabled(inboxActions.readJudgment, (_input, caller) => ports.readJudgment!(caller), !!ports.readJudgment),
    whenEnabled(inboxActions.recommendations, async (input, caller) => recentPage((await ports.recommendations!(caller)).judgments, input, row => row.created_at, row => row.judgment_id), !!ports.recommendations),
    whenEnabled(inboxActions.writeJudgment, (input, caller) => ports.writeJudgment!(input.function_key?.trim() || null, caller), !!ports.writeJudgment),
    whenEnabled(inboxActions.restoreJudgment, (input, caller) => ports.restoreJudgment!(input.change, caller), !!ports.restoreJudgment),
    whenEnabled(inboxActions.evaluateJudgment, (input, caller) => ports.evaluateJudgment!(input.entry_keys, retainActionAuthority(caller, inboxActions.evaluateJudgment, caller.beforeEffect)), !!ports.evaluateJudgment, ports.judgmentAvailability),
    whenEnabled(inboxActions.judgmentSlots, (_input, caller) => ports.judgmentSlots!(caller), !!ports.judgmentSlots),
    whenEnabled(inboxActions.changeJudgmentSlot, (input, caller) => ports.changeJudgmentSlot!(input, caller), !!ports.changeJudgmentSlot),
  ];
}

function pageRequest(query: URLSearchParams): PageRequest {
  return { cursor: query.get("cursor"), ...(query.has("page_size") && { page_size: Number(query.get("page_size")) }) };
}

/** HTTP adapts presentation and path parameters; validation and business work belong to actions. */
export function createInboxRouteHandlers(options: InboxRouteHandlerPorts): Record<string, InboxPluginRouteHandler> {
  const run = async <I, O>(definition: ActionDefinition<I, O>, input: I) => {
    const body = await options.actions.invoke(definition, input);
    return { status: 200, body };
  };
  return {
    "inbox.list": ({ request }) => run(inboxActions.list, pageRequest(request.query)),
    "inbox.entry.status": ({ params, request }) => {
      if (!params.entry_key) throw inboxErrors.entry_not_found("Inbox status route has no entry key", { key: "common.error.not-found" });
      const input: InboxPluginRouteRequest["body"] = { ...request.body, entry_key: params.entry_key };
      return run(inboxActions.setStatus, input);
    },
    "inbox.pages.results": async ({ request: { query } }) => {
      try {
        return await run(inboxActions.pagesResults, { ...pageRequest(query),
          ...(query.has("entry_key") && { entry_keys: query.getAll("entry_key") }) });
      } catch (error) {
        // Every entry shows optional history. The gateway checks the list role before invoking Inbox.
        // Keep permission failures, provider outages and explicit generation errors visible.
        if (error instanceof ActionError && error.code === "actions.dependency_missing") {
          return { status: 200, body: { items: [], next_cursor: null } };
        }
        throw error;
      }
    },
    "inbox.pages.generate": ({ request }) => run(inboxActions.generatePages, request.body),
    "inbox.judgment.read": () => run(inboxActions.readJudgment, {}),
    "inbox.judgment.write": ({ request }) => run(inboxActions.writeJudgment, request.body),
    "inbox.judgment.evaluate": ({ request }) => run(inboxActions.evaluateJudgment, request.body),
  };
}
