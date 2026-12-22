import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { bindActionClient, judgmentViewForCaller, modelReadsAction, ActionError, objectLink, type ActionCallContext, type ActionClient, type ActionReference, type ActionSceneBinding, type ActionSceneConfigureOptions, type ActionSceneDefinition, type ActionSceneExecutionContext, type ActionSceneHandlerBinding, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOME_DOCK_SCENE_ID, ruleFunctionKey, type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PartitionPluginDatabaseDeclaration, PluginJudgmentsClient, PluginSceneClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_PLUGIN_ID, INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, INBOX_NEXT_SCENE_ID, INBOX_PLUGIN_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "./identity.js";
import { inboxActions, inboxErrors, type InboxActionPorts, type InboxJudgment } from "./actions.js";
import { isActiveInboxStatus } from "./projection.js";

/** The binding of Inbox's next-step scene in each partition: which judgment rule the partition uses (one row, optimistic by `binding_revision`). */
export const INBOX_SCENE_BINDINGS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS inbox_scene_bindings (
      scene_id TEXT PRIMARY KEY,
      action_binding_json TEXT NOT NULL,
      binding_revision TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
`;

/**
 * Inbox's own library in each partition (`<partition>/libraries/<plugin_uuid>.db`, 113-4 ②). The Inbox entries are Attention's,
 * the items they point at are Feed's, the judgments are the platform's ledger; the binding of the scene Inbox declares is Inbox's
 * own fact and lives here, along with Inbox's domain journal (`events`/`idempotency_records`, managed by the Host via `journal:project`).
 */
export const INBOX_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "inbox.project-deletion.data" }, order: 55 },
  version: 1,
  schema: INBOX_SCENE_BINDINGS_SCHEMA_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

/** The two statements the binding needs, synchronous like the transaction it runs in (a host connection today, the plugin's project database next). */
export interface InboxSql {
  get(statement: string, ...parameters: unknown[]): unknown;
  run(statement: string, ...parameters: unknown[]): { changes: number | bigint };
}

interface BindingRow { action_binding_json: string; binding_revision: string }

/** The bindings, in the partition library they live in, of the scenes Inbox declares. A binding is its function and whether it is on; the revision is the row's, never the caller's. */
export class InboxSceneBindings {
  constructor(private readonly sql: InboxSql, private readonly now: () => string = () => new Date().toISOString()) {}

  get(sceneId: string): ActionSceneBinding | null {
    const row = this.sql.get("SELECT action_binding_json, binding_revision FROM inbox_scene_bindings WHERE scene_id = ?", sceneId) as BindingRow | undefined;
    return row ? { ...JSON.parse(row.action_binding_json) as ActionSceneBinding, revision: row.binding_revision } : null;
  }

  /**
   * Writes the binding. Without `expectedRevision` it replaces; with `null` it creates only if there is none; with a revision it replaces only
   * that revision. Anything else is a conflict: the person is told to reload, never overwritten.
   */
  save(binding: ActionSceneBinding, expectedRevision?: string | null): ActionSceneBinding {
    const stored: ActionSceneBinding = { binding_id: binding.binding_id, scene_id: binding.scene_id, scene_version: binding.scene_version,
      project_id: binding.project_id, function: { capability_id: binding.function.capability_id,
        ...(binding.function.provider_id ? { provider_id: binding.function.provider_id } : {}) },
      enabled: binding.enabled, title: binding.title, ...(binding.href ? { href: binding.href } : {}) };
    const revision = randomUUID(), at = this.now(), json = JSON.stringify(stored);
    const insert = "INSERT INTO inbox_scene_bindings (scene_id, action_binding_json, binding_revision, updated_at) VALUES (?, ?, ?, ?)";
    const written = expectedRevision === undefined
      ? this.sql.run(`${insert} ON CONFLICT(scene_id) DO UPDATE SET action_binding_json = excluded.action_binding_json, binding_revision = excluded.binding_revision, updated_at = excluded.updated_at`,
        binding.scene_id, json, revision, at)
      : expectedRevision === null ? this.sql.run(`${insert} ON CONFLICT(scene_id) DO NOTHING`, binding.scene_id, json, revision, at)
        : this.sql.run("UPDATE inbox_scene_bindings SET action_binding_json = ?, binding_revision = ?, updated_at = ? WHERE scene_id = ? AND binding_revision = ?",
          json, revision, at, binding.scene_id, expectedRevision);
    if (Number(written.changes) !== 1) throw inboxErrors.revision_conflict("Inbox scene binding revision changed", { key: "inbox.error.rule-changed" });
    return { ...stored, revision };
  }
}

export const inboxNextModelTitle = "Inbox next steps";
export const inboxNextScene: ActionSceneDefinition = {
  scene_id: INBOX_NEXT_SCENE_ID, version: 1, title_text: { key: "inbox.next.title" }, title: "Inbox next steps",
  description: "Recommend next steps from the item content and save suggestions for the person to choose. Suggestions are never executed automatically.",
  trigger: "When an item enters Inbox or the person asks to re-evaluate", scope: "project", subject_kinds: ["inbox_entry"],
  permissions: ["inbox:read", "model:invoke", "judgments:write"], configuration_permissions: ["inbox:write"],
  event_schema: { type: "object", properties: { entry_key: { type: "string", minLength: 1 } }, required: ["entry_key"] },
  input_schema: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] },
  result_type: "molis.behavior-recommendation.v1",
  default_rule: {
    name_text: { key: "inbox.next.rule.title" }, description_text: { key: "inbox.next.rule.description" },
    function_key: SYSTEM_INBOX_NEXT_FUNCTION_KEY, name: "Suggest an Inbox next step", instructions: "Recommend the next action for this Inbox item based on its original content. Choose only an available option. Leave the decision and execution to the person.", subject_kinds: ["inbox_entry"],
    joins: [HOME_DOCK_SCENE_ID],
    options: [{ key: INBOX_DONE_OPTION_ID, description: "Mark the item as handled." }, { key: INBOX_DISMISS_OPTION_ID, description: "Dismiss the item without marking it as handled." }] },
  recommendation_labels: { "inbox.compose": "Compose a draft", "inbox.verify": "Verify first", "inbox.done": "Mark as handled", "inbox.dismiss": "Dismiss" },
  recommendation_label_texts: {
    "inbox.compose": { key: "inbox.scene.option.compose" },
    "inbox.verify": { key: "inbox.ui.verify-first" },
    "inbox.done": { key: "inbox.ui.mark-handled" },
    "inbox.dismiss": { key: "inbox.ui.ignore" },
  },
  result_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] },
    suggested_behavior_ids: { type: "array", items: { enum: ["inbox.compose", "inbox.verify", "inbox.done", "inbox.dismiss"] } } },
  required: ["status", "suggested_behavior_ids"] },
};

export interface InboxJudgmentSubject {
  entry_key: string; revision: number; status: string; content: string;
  readonly staging_id?: string;
}
export interface InboxScenePorts {
  projectId: string;
  binding(): ActionSceneBinding | null;
  save(context: ActionSceneExecutionContext, binding: ActionSceneBinding, options?: ActionSceneConfigureOptions): void | Promise<void>;
  /** Reads what the callbacks of one run see: the entry and the text of the item it points at, both from the run that started them. */
  resolve(entryKey: string, stagingId?: string): InboxJudgmentSubject;
  record(context: ActionSceneExecutionContext, subject: InboxJudgmentSubject, binding: ActionSceneBinding, result: { status: "ok" | "needs_review"; suggested_behavior_ids: string[]; error_code?: string }): JudgmentRecord | Promise<JudgmentRecord>;
}

export function inboxSceneBindingId(projectId: string): string { return `${INBOX_NEXT_SCENE_ID}:${projectId}`; }

/**
 * Trigger identity and revision stay with the consumer; only content goes to the judgment. An entry changed while the model answered does
 * not throw the paid answer away: it is recorded as of the content the model read, and a page shows it as based on an earlier version.
 */
export function createInboxSceneHandler(ports: InboxScenePorts): ActionSceneHandlerBinding {
  const checkedSubject = (state: unknown) => {
    const subject = state as InboxJudgmentSubject;
    // The entry must still be there to record against; how it changed meanwhile does not matter here.
    ports.resolve(subject.entry_key, subject.staging_id);
    return subject;
  };
  return {
    scene_id: inboxNextScene.scene_id, version: inboxNextScene.version,
    bindings: () => { const binding = ports.binding(); return binding ? [binding] : []; },
    targets: caller => { const binding = ports.binding(); return [{ binding_id: inboxSceneBindingId(ports.projectId), title: modelReadsAction(caller) ? inboxNextModelTitle : (tryUiText("inbox.next.title") ?? inboxNextScene.title),
      href: objectLink(ports.projectId, { surface: INBOX_PLUGIN_ID }), revision: binding?.revision ?? null }]; },
    bind: (caller, binding, options) => {
      if (!caller.permissions.includes("inbox:write")) throw new ActionError("actions.forbidden", "Inbox scene binding requires inbox:write", { text_key: "inbox.error.rule-permission" });
      if (binding.binding_id !== inboxSceneBindingId(ports.projectId)) throw new ActionError("actions.binding_invalid", "Unexpected Inbox binding ID for this project", { text_key: "common.error.invalid" });
      return ports.save(caller, binding, options);
    },
    prepare: (_caller, event) => {
      const subject = ports.resolve((event as { entry_key: string }).entry_key);
      if (!isActiveInboxStatus(subject.status)) throw new ActionError("actions.subject_unavailable", "Cannot prepare a judgment for a closed Inbox entry", { text_key: "inbox.error.reopen-required" });
      return { input: { content: subject.content }, state: subject };
    },
    consume: (caller, _input, result, execution) => {
      const subject = checkedSubject(execution.state);
      const recommendation = result as { status: "ok" | "needs_review"; suggested_behavior_ids: string[] };
      return ports.record(caller, subject, execution.binding, { status: recommendation.status,
        suggested_behavior_ids: recommendation.status === "ok" ? recommendation.suggested_behavior_ids : [] });
    },
    failed: (caller, _input, error, execution) => ports.record(caller, checkedSubject(execution.state), execution.binding, {
      status: "needs_review", suggested_behavior_ids: [],
      error_code: error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "actions.judgment_failed",
    }),
  };
}

/** What starting the next-step judgment of an entry needs of its caller; the Host and Feed each give theirs. */
export interface InboxJudgmentTriggerOptions {
  readonly projectId: string;
  /** The caller of an event that has no person's request behind it (a source tick, a workflow's handoff). */
  context(): ActionCallContext;
  /** Whether `inbox.judgment.evaluate` is ready for this caller: a rule is bound, enabled and usable. Nothing is run to find out. */
  available(caller: ActionCallContext): Promise<boolean>;
  /** Runs `inbox.judgment.evaluate` for the one entry, as the caller. */
  evaluate(entryKey: string, caller: ActionCallContext): Promise<unknown>;
}

/** Judgment errors that invalidate this event's decision (an entry no longer open says `actions.subject_unavailable`); they must not turn a saved Inbox entry into an ingestion failure. */
const TOLERATED_CODES: readonly string[] = ["actions.binding_changed", "actions.binding_missing", "actions.provider_changed", "actions.subject_unavailable"];

/** An automatic trigger has the same caller and scope as its event source, and asks the Inbox's own action to judge. */
export function createInboxJudgmentTrigger(options: InboxJudgmentTriggerOptions) {
  return async (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }, explicitCaller?: ActionCallContext): Promise<void> => {
    if (entry.project_id !== options.projectId) throw new ActionError("actions.scope_mismatch", "Inbox event belongs to another project", { text_key: "common.error.forbidden" });
    const caller = explicitCaller ?? options.context();
    if (!await options.available(caller)) return;
    try {
      await options.evaluate(attentionEntryKey(entry), caller);
    } catch (error) {
      if (error instanceof ActionError && TOLERATED_CODES.includes(error.code)) return;
      if (!await options.available(caller)) return;
      throw error;
    }
  };
}

/**
 * The next-step judgment of an Inbox entry, started from Feed (a source's new message, a workflow's handoff, a person's own add): it asks
 * the Inbox's own action to judge, as the caller of the event, and passes over what that action says has no next step to judge. The
 * Inbox is a plugin of the project's Runtime; the Host knows its action, not its code, and takes this from the plugin's package.
 */
export function inboxJudgmentTrigger(options: { actions: ActionClient; projectId: string; context(): ActionCallContext }) {
  const evaluate = inboxActions.evaluateJudgment;
  return createInboxJudgmentTrigger({ projectId: options.projectId, context: options.context,
    available: async caller => (await options.actions.discover(caller)).some(view => view.capability_id === evaluate.capability_id
      && view.availability.available),
    evaluate: (entryKey, caller) => bindActionClient(options.actions, () => caller).invoke(evaluate, { entry_keys: [entryKey] }) });
}

// The judgment side of Inbox's next-step scene (PG-034): which published rules may be bound, which saved judgments still hold, and how
// a judgment is recorded. The plugin runs it over the platform's services: the scene client and the judgment ledger of its own scene,
// its own binding row, and the entry; what Feed keeps (the text of the item an entry points at) arrives through Feed's action.

/** The text of the Feed item an entry points at, as Feed's `feed.items.content` gives it. */
export interface InboxFeedContent {
  readonly item_id: string;
  readonly revision: number;
  readonly title: string;
  readonly summary: string | null;
  readonly body: string | null;
  readonly materials: ReadonlyArray<{ readonly content: string | null; readonly preview: string | null }>;
}

/** The entry as the judgment reads it. */
export interface InboxSceneEntry { readonly owner_plugin_uuid?: string; readonly entry_key: string; readonly revision: number; readonly status: string; readonly reason: string; readonly detail: unknown;
  readonly subject_type: string; readonly subject_id: string }

/** A rule the Functions owner has published, with the reference an action call or a binding names it by. */
export interface InboxSceneRule { readonly function_key: string; readonly name: string; readonly reference: ActionReference }

/** One judgment as the ledger takes it; the ledger derives its own key for the function from `function`. */
export type InboxSceneJudgmentInput = Parameters<PluginJudgmentsClient["record"]>[0];

type StagedFeedScope = { readonly content: ReadonlyMap<string, InboxFeedContent>; readonly effect: () => Promise<void> };
type StagedEntryRun = StagedFeedScope & { readonly stagingId: string; readonly entryKey: string };
const stagedContent = new AsyncLocalStorage<StagedFeedScope>();

function awaitOrAbort(wait: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return wait;
  if (signal.aborted) return Promise.reject(signal.reason ?? new ActionError("actions.cancelled", "Inbox judgment wait cancelled", { text_key: "common.error.cancelled" }));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { reject(signal.reason ?? new ActionError("actions.cancelled", "Inbox judgment wait cancelled", { text_key: "common.error.cancelled" })); };
    signal.addEventListener("abort", onAbort, { once: true });
    wait.then(
      () => { signal.removeEventListener("abort", onAbort); resolve(); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

/**
 * Runs `body` with this Feed content visible to the scene callbacks it starts, and to nothing else. `effect` is the initiating action's own
 * last check before an effect: the callback that writes the ledger runs it first, so an action revoked while the model answered writes nothing.
 */
export function withStagedFeedContent<T>(
  content: ReadonlyMap<string, InboxFeedContent>,
  body: () => T,
  effect: () => Promise<void> = async () => {},
): T {
  return stagedContent.run({ content, effect }, body);
}

/** What a judgment of an entry reads: the reason, the item's text and the entry's detail; one string, so a change anywhere changes it. */
export function judgmentContent(entry: InboxSceneEntry, item: InboxFeedContent | null): string {
  return [entry.reason, item?.title, item?.summary, item?.body, ...(item?.materials.map(material => material.content || material.preview) ?? []), JSON.stringify(entry.detail)]
    .filter(Boolean).join("\n");
}

/** What the plugin supplies for this scene; every member is the plugin's own data or a platform service it holds. */
export interface InboxSceneRuntimeOptions {
  readonly projectId: string;
  readonly scenes: PluginSceneClient;
  readonly judgments: PluginJudgmentsClient;
  /** Inbox's own row for the scene (`inbox_scene_bindings`). */
  readonly bindings: {
    get(): ActionSceneBinding | null;
    save(context: ActionSceneExecutionContext, binding: ActionSceneBinding, options?: ActionSceneConfigureOptions): void | Promise<void>;
  };
  /** The judgment actions the running action's caller can see: the choices for a rule and the title each is shown under. */
  judgmentActions(): Promise<readonly ActionView[]>;
  /** Reads the entry from Attention by Inbox's key for it; throws `inbox.entry_not_found`. */
  entry(entryKey: string): InboxSceneEntry;
  /** Optional batch read of all waiting entries (avoids per-entry Attention manifest scans when resolving multiple keys). */
  entries?(): readonly InboxSceneEntry[];
  /** Reads the text of one Feed item through Feed's action, for the running action's caller. */
  content(itemId: string): Promise<InboxFeedContent>;
  /** The judgment becomes an event of the entry's history, in the same transaction as the plugin's own rows. */
  recordEvent(context: ActionSceneExecutionContext, judgment: JudgmentRecord): void | Promise<void>;
}

/** What a judgment read: the content alone. A new revision or status of the entry does not make a judgment of the same content an old one. */
const subjectRevision = (subject: InboxJudgmentSubject) => createHash("sha256").update(subject.content).digest("hex");
const isScannableFeedItem = (entry: InboxSceneEntry) => (!entry.owner_plugin_uuid || entry.owner_plugin_uuid === FEED_PLUGIN_ID) && entry.subject_type === "feed_item";
const subjectOf = (entry: InboxSceneEntry, item: InboxFeedContent | null): InboxJudgmentSubject =>
  ({ entry_key: entry.entry_key, revision: entry.revision, status: entry.status, content: judgmentContent(entry, item) });
const findInboxUsage = (usages: Awaited<ReturnType<PluginSceneClient["usages"]>>, projectId: string) =>
  usages.find(usage => usage.scene_id === INBOX_NEXT_SCENE_ID && usage.binding_id === inboxSceneBindingId(projectId));
const publishedRulesOf = (actions: readonly ActionView[]): InboxSceneRule[] => actions.flatMap(view => {
  const reference = actionReferenceOf(view);
  const function_key = ruleFunctionKey(reference);
  return function_key ? [{ function_key, name: view.action.title, reference }] : [];
});

function createEntryLocker() {
  const entryLocks = new Map<string, Promise<void>>();
  return async <T>(entryKey: string, caller: ActionCallContext, effect: () => Promise<void>, run: () => Promise<T>): Promise<T> => {
    caller.signal?.throwIfAborted();
    await effect();
    for (;;) {
      const prior = entryLocks.get(entryKey);
      if (!prior) break;
      await awaitOrAbort(prior, caller.signal);
      caller.signal?.throwIfAborted();
      await effect();
    }
    let release!: () => void;
    const lock = new Promise<void>(resolve => { release = resolve; });
    entryLocks.set(entryKey, lock);
    try {
      caller.signal?.throwIfAborted();
      await effect();
      return await run();
    } finally {
      if (entryLocks.get(entryKey) === lock) entryLocks.delete(entryKey);
      release();
    }
  };
}

async function readInboxJudgmentState(options: InboxSceneRuntimeOptions, caller: ActionCallContext) {
  const model = modelReadsAction(caller);
  const current = options.bindings.get();
  const [allActions, usages] = await Promise.all([
    options.judgmentActions(),
    current ? options.scenes.usages() : Promise.resolve([]),
  ]);
  const candidates = allActions.filter(action => action.action.kind === "judgment");
  const views = candidates.length
    ? await options.scenes.discoverScenesFor(candidates.map(action => ({ capability_id: action.capability_id, provider_id: action.provider.provider_id })))
    : [];
  const capabilities = candidates.filter((_, index) => views[index]!.some(scene => scene.definition.scene_id === INBOX_NEXT_SCENE_ID && scene.compatible))
    .map(view => judgmentViewForCaller(caller, view));
  const usage = findInboxUsage(usages, options.projectId);
  const selected = capabilities.find(action => action.capability_id === current?.function.capability_id && action.provider.provider_id === current.function.provider_id);
  // The stage can read a binding's metadata without permission to list candidates. Never expand its directory.
  const declared = inboxNextScene.default_rule;
  const title = selected?.action.title ?? (caller.audience === "user" && usage && declared
    && ruleFunctionKey(usage.function) === declared.function_key && usage.function_title === declared.name
    ? uiText.text("inbox.next.rule.title") : usage?.function_title);
  const reason = () => {
    if (!current) return model ? "actions.binding_required" : uiText.text("inbox.judgment.rule-unbound");
    if (!current.enabled) return model ? "actions.binding_disabled" : uiText.text("inbox.judgment.paused");
    if (!usage) return model ? "actions.forbidden" : uiText.text("inbox.judgment.no-scene-access");
    const state = usage.availability;
    if (state.available) return null;
    if (model) return state.code;
    return state.text_key ? uiText.text(state.text_key, state.text_args) : state.reason ?? uiText.text("inbox.judgment.unavailable");
  };
  return { function_key: current?.enabled ? ruleFunctionKey(current.function) : null,
    functions: publishedRulesOf(capabilities).map(rule => ({ function_key: rule.function_key, name: rule.name })),
    capabilities, binding: model && current ? { ...current, title: inboxNextModelTitle } : current,
    summary: { name: title ?? (!model && current ? uiText.text("inbox.judgment.capability-bound") : null), enabled: Boolean(current?.enabled),
      available: Boolean(usage?.enabled && usage.availability.available), reason: reason() },
  };
}

async function readInboxRecommendations(
  options: InboxSceneRuntimeOptions,
  fetched: (entry: InboxSceneEntry) => Promise<{ subject: InboxJudgmentSubject; item: InboxFeedContent | null }>,
  entryKeys?: ReadonlySet<string>,
  prefetchedEntries?: ReadonlyMap<string, InboxSceneEntry>,
) {
  if (entryKeys?.size === 0) return { judgments: [] };
  const current = options.bindings.get();
  if (!current?.enabled) return { judgments: [] };
  const latest = options.judgments.latest(INBOX_NEXT_SCENE_ID).filter(record =>
    (!entryKeys || entryKeys.has(record.subject.id)) && record.subject.kind === "inbox_entry" && !!record.scene_provenance);
  if (!latest.length) return { judgments: [] };
  const usage = findInboxUsage(await options.scenes.usages(), options.projectId);
  if (!usage?.enabled || !usage.availability.available) return { judgments: [] };
  const matching = latest.filter(record => {
    const provenance = record.scene_provenance!;
    return provenance.binding_id === usage.binding_id && provenance.binding_revision === usage.revision
      && provenance.function.capability_id === usage.function.capability_id && provenance.function.provider_id === usage.function.provider_id;
  });
  if (!matching.length) return { judgments: [] };
  const entryMap: ReadonlyMap<string, InboxSceneEntry> | undefined = prefetchedEntries
    ?? (matching.length > 1 && options.entries ? new Map(options.entries().map(entry => [entry.entry_key, entry])) : undefined);
  const resolved = await Promise.all(matching.map(async (record): Promise<InboxJudgment | null> => {
    const provenance = record.scene_provenance!;
    let subject: InboxJudgmentSubject;
    try {
      const entry = entryMap ? entryMap.get(record.subject.id) : options.entry(record.subject.id);
      if (!entry || !isActiveInboxStatus(entry.status)) return null;
      subject = (await fetched(entry)).subject;
    } catch (error) {
      if (error instanceof Error && "code" in error && (error.code === "inbox.entry_not_found" || error.code === "feed.item_not_found")) return null;
      throw error;
    }
    // A judgment of content that has changed since is kept and shown, marked as based on an earlier version.
    return subjectRevision(subject) === provenance.subject_revision ? record : { ...record, based_on_earlier_version: true };
  }));
  return { judgments: resolved.filter((record): record is InboxJudgment => record !== null) };
}

/** The scene handler the plugin registers, and the judgment ports the Inbox action handlers take. */
export function createInboxSceneRuntime(options: InboxSceneRuntimeOptions): {
  handler: ActionSceneHandlerBinding;
  ports: Pick<InboxActionPorts, "readJudgment" | "writeJudgment" | "evaluateJudgment" | "recommendations">;
} {
  const { projectId, scenes, judgments, bindings } = options;
  // Per-entry serialization + opaque staging_id guarantee 1:1 caller-to-effect correlation across ExtensionHost MessagePort callbacks (C-09).
  const withEntryLock = createEntryLocker();
  const activeRunByEntry = new Map<string, StagedEntryRun>();
  const activeRunByStagingId = new Map<string, StagedEntryRun>();
  const fromStaged = (entryKey: string, stagingId?: string): InboxJudgmentSubject => {
    const entry = options.entry(entryKey);
    const als = stagedContent.getStore();
    const staged = stagingId !== undefined ? activeRunByStagingId.get(stagingId) : activeRunByEntry.get(entryKey);
    if (stagingId !== undefined && (!staged || staged.entryKey !== entryKey)) {
      throw new ActionError("actions.subject_unavailable", "No matching staged run for the Inbox entry", { text_key: "inbox.error.evaluate-in-inbox" });
    }
    if (!isScannableFeedItem(entry)) return { ...subjectOf(entry, null), ...(staged ? { staging_id: staged.stagingId } : {}) };
    const item = (stagingId !== undefined ? staged!.content : (als?.content ?? staged?.content))?.get(entry.subject_id);
    if (!item) throw new ActionError("actions.subject_unavailable", "No item content staged for the Inbox judgment", { text_key: "inbox.error.evaluate-in-inbox" });
    return { ...subjectOf(entry, item), ...(staged ? { staging_id: staged.stagingId } : {}) };
  };
  const fetched = async (entry: InboxSceneEntry) => {
    const item = isScannableFeedItem(entry) ? await options.content(entry.subject_id) : null;
    return { subject: subjectOf(entry, item), item };
  };
  const handler = createInboxSceneHandler({ projectId, binding: () => bindings.get(), resolve: fromStaged, save: (context, value, saveOptions) => bindings.save(context, value, saveOptions),
    record: async (context, subject, value, result) => {
      // The ledger lives in the Home's library and commits by itself: recorded first, so a judgment whose event did not follow is the harmless half.
      // The ledger writes only once the initiating action's and this callback's own checks before an effect have returned.
      if (subject.staging_id !== undefined) {
        const staged = activeRunByStagingId.get(subject.staging_id);
        if (!staged || staged.entryKey !== subject.entry_key) {
          throw new ActionError("actions.subject_unavailable", "Inbox judgment has no matching run at record time", { text_key: "inbox.error.evaluate-in-inbox" });
        }
        await staged.effect();
      } else {
        await stagedContent.getStore()?.effect();
      }
      await context.beforeEffect();
      const judgment = judgments.record({ function: value.function,
        subject: { kind: "inbox_entry", id: subject.entry_key, project_id: projectId }, scene_id: INBOX_NEXT_SCENE_ID,
        scene_provenance: { binding_id: value.binding_id, binding_revision: value.revision!, function: value.function, subject_revision: subjectRevision(subject) },
        outcome: result.status, suggested_behavior_ids: result.suggested_behavior_ids, error_code: result.error_code ?? null });
      await options.recordEvent(context, judgment);
      return judgment;
    },
  });
  const ports: Pick<InboxActionPorts, "readJudgment" | "writeJudgment" | "evaluateJudgment" | "recommendations"> = {
    readJudgment: caller => readInboxJudgmentState(options, caller),
    recommendations: (_caller, entryKeys, prefetchedEntries) => readInboxRecommendations(options, fetched, entryKeys, prefetchedEntries),
    writeJudgment: async key => {
      if (!key) {
        const current = bindings.get();
        if (current) await scenes.bind({ ...current, enabled: false });
      } else {
        const rule = publishedRulesOf(await options.judgmentActions()).find(rule => rule.function_key === key);
        if (!rule) throw new ActionError("actions.binding_invalid", "Selected Inbox judgment rule not found", { text_key: "inbox.error.rule-required" });
        await scenes.bind({ binding_id: inboxSceneBindingId(projectId), scene_id: inboxNextScene.scene_id, scene_version: inboxNextScene.version,
          project_id: projectId, function: rule.reference, enabled: true, title: inboxNextScene.title, href: `/projects/${encodeURIComponent(projectId)}/` });
      }
      return { function_key: key };
    },
    evaluateJudgment: async (entryKeys, caller) => {
      // The running action as the dispatcher resolved it, provider included: a client's grant names the provider, so a bare reference would read as revoked.
      const effect = async () => { await caller.validate_authority?.(caller.current_action ?? inboxActions.evaluateJudgment); };
      const uniqueKeys = [...new Set(entryKeys)];
      const entryMap = uniqueKeys.length > 1 && options.entries ? new Map(options.entries().map(entry => [entry.entry_key, entry])) : undefined;
      const entries = uniqueKeys.map(key => entryMap?.get(key) ?? options.entry(key));
      if (entries.some(entry => !isActiveInboxStatus(entry.status))) throw new ActionError("actions.subject_unavailable", "Inbox judgment includes a closed entry", { text_key: "inbox.error.reopen-required" });
      caller.signal?.throwIfAborted();
      const reads = await Promise.all(entries.map(entry => fetched(entry)));
      const content = new Map<string, InboxFeedContent>();
      for (const { item } of reads) if (item) content.set(item.item_id, item);
      const results: JudgmentRecord[] = [];
      for (const { subject } of reads) {
        await setImmediate();
        // A judgment of text that changed while the model answered is kept as of the text it read; `recommendations` marks it as based on an earlier version.
        results.push(await withEntryLock(subject.entry_key, caller, effect, async () => {
          const stagingId = randomUUID();
          const run: StagedEntryRun = { stagingId, entryKey: subject.entry_key, content, effect };
          activeRunByEntry.set(subject.entry_key, run);
          activeRunByStagingId.set(stagingId, run);
          try {
            return await withStagedFeedContent(content, () => scenes.runScene(inboxNextScene, inboxSceneBindingId(projectId), { entry_key: subject.entry_key }), effect) as JudgmentRecord;
          } finally {
            if (activeRunByEntry.get(subject.entry_key) === run) activeRunByEntry.delete(subject.entry_key);
            activeRunByStagingId.delete(stagingId);
          }
        }));
      }
      return { judgments: results };
    },
  };
  return { handler, ports };
}
