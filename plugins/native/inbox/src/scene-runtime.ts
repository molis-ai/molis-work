import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { judgmentViewForCaller, modelReadsAction, ActionError, type ActionCallContext, type ActionReference, type ActionSceneBinding, type ActionSceneConfigureOptions, type ActionSceneExecutionContext, type ActionSceneHandlerBinding, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { ruleFunctionKey, type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { FEED_PLUGIN_ID } from "./identity.js";
import { INBOX_NEXT_SCENE_ID } from "./scene-options.js";
import type { PluginJudgmentsClient, PluginSceneClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { inboxActions, type InboxActionPorts, type InboxJudgment } from "./actions.js";
import { createInboxSceneHandler, inboxNextModelTitle, inboxNextScene, inboxSceneBindingId, type InboxJudgmentSubject } from "./scenes.js";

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

/**
 * The text Feed gave for the entries one `inbox.judgment.evaluate` call is judging, kept for the callbacks of that call only: the scene's
 * `prepare` and `consume` run where no action can call Feed, so the action reads the text first and the callbacks find it here. Nothing is
 * stored, and a callback that no action started (so with nothing staged) judges nothing (`actions.subject_unavailable`).
 */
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

const OPEN = (status: string) => status === "open" || status === "in_progress";
/** What a judgment read: the content alone. A new revision or status of the entry does not make a judgment of the same content an old one. */
const subjectRevision = (subject: InboxJudgmentSubject) => createHash("sha256").update(subject.content).digest("hex");

/** The scene handler the plugin registers, and the judgment ports the Inbox action handlers take. */
export function createInboxSceneRuntime(options: InboxSceneRuntimeOptions): {
  handler: ActionSceneHandlerBinding;
  ports: Pick<InboxActionPorts, "readJudgment" | "writeJudgment" | "evaluateJudgment" | "recommendations">;
} {
  const { projectId, scenes, judgments, bindings } = options;
  // Per-entry serialization + opaque staging_id guarantee 1:1 caller-to-effect correlation across ExtensionHost MessagePort callbacks (C-09).
  const entryLocks = new Map<string, Promise<void>>();
  const activeRunByEntry = new Map<string, StagedEntryRun>();
  const activeRunByStagingId = new Map<string, StagedEntryRun>();
  const withEntryLock = async <T>(entryKey: string, caller: ActionCallContext, effect: () => Promise<void>, run: () => Promise<T>): Promise<T> => {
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
  const subjectOf = (entry: InboxSceneEntry, item: InboxFeedContent | null): InboxJudgmentSubject =>
    ({ entry_key: entry.entry_key, revision: entry.revision, status: entry.status, content: judgmentContent(entry, item) });
  /** In a scene callback: the entry as Attention has it now, and the item's text as the running action read it. */
  const fromStaged = (entryKey: string, stagingId?: string): InboxJudgmentSubject => {
    const entry = options.entry(entryKey);
    const als = stagedContent.getStore();
    const staged = stagingId !== undefined ? activeRunByStagingId.get(stagingId) : activeRunByEntry.get(entryKey);
    if (stagingId !== undefined && (!staged || staged.entryKey !== entryKey)) {
      throw new ActionError("actions.subject_unavailable", "No matching staged run for the Inbox entry", { text_key: "inbox.error.evaluate-in-inbox" });
    }
    if ((entry.owner_plugin_uuid && entry.owner_plugin_uuid !== FEED_PLUGIN_ID) || entry.subject_type !== "feed_item") return { ...subjectOf(entry, null), ...(staged ? { staging_id: staged.stagingId } : {}) };
    const item = (stagingId !== undefined ? staged!.content : (als?.content ?? staged?.content))?.get(entry.subject_id);
    if (!item) throw new ActionError("actions.subject_unavailable", "No item content staged for the Inbox judgment", { text_key: "inbox.error.evaluate-in-inbox" });
    return { ...subjectOf(entry, item), ...(staged ? { staging_id: staged.stagingId } : {}) };
  };
  /** In an action: the resolved entry and a fresh read of the item's text. */
  const fetched = async (entry: InboxSceneEntry): Promise<{ subject: InboxJudgmentSubject; item: InboxFeedContent | null }> => {
    const item = (!entry.owner_plugin_uuid || entry.owner_plugin_uuid === FEED_PLUGIN_ID) && entry.subject_type === "feed_item" ? await options.content(entry.subject_id) : null;
    return { subject: subjectOf(entry, item), item };
  };
  const bindingFor = (rule: InboxSceneRule): ActionSceneBinding => ({
    binding_id: inboxSceneBindingId(projectId), scene_id: inboxNextScene.scene_id, scene_version: inboxNextScene.version,
    project_id: projectId, function: rule.reference, enabled: true,
    title: inboxNextScene.title, href: `/projects/${encodeURIComponent(projectId)}/`,
  });
  const publishedRules = (actions: readonly ActionView[]): InboxSceneRule[] => actions.flatMap(view => {
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const function_key = ruleFunctionKey(reference);
    return function_key ? [{ function_key, name: view.action.title, reference }] : [];
  });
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
    readJudgment: async caller => {
      const model = modelReadsAction(caller);
      const current = bindings.get();
      const [allActions, usages] = await Promise.all([
        options.judgmentActions(),
        current ? scenes.usages() : Promise.resolve([]),
      ]);
      const candidates = allActions.filter(action => action.action.kind === "judgment");
      const views = candidates.length
        ? await scenes.discoverScenesFor(candidates.map(action => ({ capability_id: action.capability_id, provider_id: action.provider.provider_id })))
        : [];
      const capabilities = candidates.filter((_, index) => views[index]!.some(scene => scene.definition.scene_id === INBOX_NEXT_SCENE_ID && scene.compatible))
        .map(view => judgmentViewForCaller(caller, view));
      const usage = usages.find(usage => usage.scene_id === INBOX_NEXT_SCENE_ID && usage.binding_id === inboxSceneBindingId(projectId));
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
        functions: publishedRules(capabilities).map(rule => ({ function_key: rule.function_key, name: rule.name })),
        capabilities, binding: model && current ? { ...current, title: inboxNextModelTitle } : current,
        summary: { name: title ?? (!model && current ? uiText.text("inbox.judgment.capability-bound") : null), enabled: Boolean(current?.enabled),
          available: Boolean(usage?.enabled && usage.availability.available), reason: reason() },
      };
    },
    recommendations: async (_caller, entryKeys, prefetchedEntries) => {
      if (entryKeys?.size === 0) return { judgments: [] };
      const current = bindings.get();
      if (!current?.enabled) return { judgments: [] };
      const latest = judgments.latest(INBOX_NEXT_SCENE_ID).filter(record =>
        (!entryKeys || entryKeys.has(record.subject.id)) && record.subject.kind === "inbox_entry" && !!record.scene_provenance);
      if (!latest.length) return { judgments: [] };
      const usage = (await scenes.usages()).find(usage => usage.scene_id === INBOX_NEXT_SCENE_ID && usage.binding_id === inboxSceneBindingId(projectId));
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
          if (!entry || !OPEN(entry.status)) return null;
          subject = (await fetched(entry)).subject;
        } catch (error) {
          if (error instanceof Error && "code" in error && (error.code === "inbox.entry_not_found" || error.code === "feed.item_not_found")) return null;
          throw error;
        }
        // A judgment of content that has changed since is kept and shown, marked as based on an earlier version.
        return subjectRevision(subject) === provenance.subject_revision ? record : { ...record, based_on_earlier_version: true };
      }));
      return { judgments: resolved.filter((record): record is InboxJudgment => record !== null) };
    },
    writeJudgment: async key => {
      if (!key) {
        const current = bindings.get();
        if (current) await scenes.bind({ ...current, enabled: false });
      } else {
        const rule = publishedRules(await options.judgmentActions()).find(rule => rule.function_key === key);
        if (!rule) throw new ActionError("actions.binding_invalid", "Selected Inbox judgment rule not found", { text_key: "inbox.error.rule-required" });
        await scenes.bind(bindingFor(rule));
      }
      return { function_key: key };
    },
    evaluateJudgment: async (entryKeys, caller) => {
      // The running action as the dispatcher resolved it, provider included: a client's grant names the provider, so a bare reference would read as revoked.
      const effect = async () => { await caller.validate_authority?.(caller.current_action ?? inboxActions.evaluateJudgment); };
      const uniqueKeys = [...new Set(entryKeys)];
      const entryMap = uniqueKeys.length > 1 && options.entries
        ? new Map(options.entries().map(entry => [entry.entry_key, entry]))
        : undefined;
      const entries = uniqueKeys.map(key => entryMap?.get(key) ?? options.entry(key));
      if (entries.some(entry => !OPEN(entry.status))) throw new ActionError("actions.subject_unavailable", "Inbox judgment includes a closed entry", { text_key: "inbox.error.reopen-required" });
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
