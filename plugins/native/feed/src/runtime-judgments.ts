import { AsyncLocalStorage } from "node:async_hooks";
import {
  ActionError, type ActionCallContext, type ActionClient, type ActionExecutionContext,
  type ActionReference, type ActionSceneClient, type ActionSceneHandlerBinding,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginJudgmentsClient, PluginSceneClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { FeedApplication } from "./application.js";
import type { FeedApplicationPorts } from "./application-support.js";
import type { FeedHydrate } from "./helpers.js";
import type { FeedItemRecord } from "./projection.js";
import type { FeedRuleJudgmentSelection } from "./rule-actions.js";
import { createFeedCaptureTrigger, createFeedSceneRuntime } from "./scenes.js";

export const HOME_JUDGMENT_EVALUATE = { capability_id: "home.judgment.evaluate" } as const satisfies ActionReference;
const INBOX_JUDGMENT_EVALUATE = { capability_id: "inbox.judgment.evaluate" } as const satisfies ActionReference;
const BASE_TOLERATED_CODES: readonly string[] = ["actions.binding_changed", "actions.binding_missing", "actions.provider_changed", "actions.subject_changed", "actions.subject_unavailable"];

export interface FeedHomeJudgmentOptions {
  projectId: string;
  directory(caller?: ActionCallContext): Pick<PluginActionDirectory, "discover" | "invoke">;
}

function createDirectoryJudgmentTrigger<Subject extends { project_id: string }>(
  options: FeedHomeJudgmentOptions,
  target: ActionReference,
  mismatchMessage: string,
  toleratedCodes: readonly string[],
  payloadOf: (subject: Subject) => Record<string, unknown>,
) {
  return async (subject: Subject, caller?: ActionCallContext): Promise<void> => {
    if (subject.project_id !== options.projectId) throw new ActionError("actions.scope_mismatch", mismatchMessage, { text_key: "common.error.forbidden" });
    const directory = options.directory(caller);
    const available = async () => (await directory.discover()).some(view => view.capability_id === target.capability_id && view.availability.available);
    if (!await available()) return;
    try { await directory.invoke(target, payloadOf(subject)); }
    catch (error) {
      if (error instanceof ActionError && toleratedCodes.includes(error.code)) return;
      if (!await available()) return;
      throw error;
    }
  };
}

export const feedHomeJudgmentTrigger = (options: FeedHomeJudgmentOptions) =>
  createDirectoryJudgmentTrigger<{ kind: "feed_item" | "inbox_entry"; id: string; project_id: string }>(
    options, HOME_JUDGMENT_EVALUATE, "Home event belongs to another project",
    [...BASE_TOLERATED_CODES, "actions.subject_incompatible"],
    subject => ({ subjects: [{ kind: subject.kind, id: subject.id }] }),
  );

const feedInboxJudgmentTrigger = (options: FeedHomeJudgmentOptions) =>
  createDirectoryJudgmentTrigger<{ project_id: string; owner_plugin_uuid: string; entry_id: string }>(
    options, INBOX_JUDGMENT_EVALUATE, "Inbox event belongs to another project",
    BASE_TOLERATED_CODES,
    entry => ({ entry_keys: [attentionEntryKey(entry)] }),
  );

interface RuntimeJudgmentServices {
  readonly scenes: PluginSceneClient;
  readonly judgments: PluginJudgmentsClient;
  readonly directory: PluginActionDirectory;
}

const executing = (caller: ActionCallContext): ActionExecutionContext => {
  if (typeof (caller as Partial<ActionExecutionContext>).beforeEffect !== "function") {
    throw new ActionError("actions.execution_failed", "Scene callback is missing beforeEffect", { text_key: "common.error.internal" });
  }
  return caller as ActionExecutionContext;
};

interface RuntimeItemStaging {
  run<T>(item: FeedItemRecord, body: () => Promise<T>): Promise<T>;
  resolve(itemId: string): FeedItemRecord;
}

export function createRuntimeItemStaging(feed: () => FeedApplication, projectId: string): RuntimeItemStaging {
  const staged = new AsyncLocalStorage<ReadonlyMap<string, FeedItemRecord>>();
  const itemLocks = new Map<string, Promise<void>>();
  const activeByItem = new Map<string, FeedItemRecord>();
  return {
    run: async (item, body) => {
      for (;;) {
        const prior = itemLocks.get(item.item_id);
        if (!prior) break;
        await prior;
      }
      let release!: () => void;
      const lock = new Promise<void>(resolve => { release = resolve; });
      itemLocks.set(item.item_id, lock);
      activeByItem.set(item.item_id, item);
      try { return await staged.run(new Map([[item.item_id, item]]), body); }
      finally {
        if (activeByItem.get(item.item_id) === item) activeByItem.delete(item.item_id);
        if (itemLocks.get(item.item_id) === lock) itemLocks.delete(item.item_id);
        release();
      }
    },
    resolve: itemId => {
      const fresh = feed().getItem(projectId, itemId);
      const item = staged.getStore()?.get(itemId) ?? activeByItem.get(itemId);
      if (!item) throw new ActionError("actions.subject_unavailable", "Judgment did not read the original Feed item", { text_key: "common.error.not-found" });
      return item.revision === fresh.revision ? item : fresh;
    },
  };
}

const sceneClientOf = (scenes: PluginSceneClient): ActionSceneClient => ({
  discoverScenes: (_caller, judgment) => scenes.discoverScenes(judgment),
  discoverScenesFor: (_caller, judgments) => scenes.discoverScenesFor(judgments),
  usages: (_caller, judgment) => scenes.usages(judgment),
  targets: (_caller, judgment, scene) => scenes.targets(judgment, scene),
  bind: (_caller, binding, options) => scenes.bind(binding, options),
  runScene: (_caller, scene, bindingId, event) => scenes.runScene(scene, bindingId, event),
});

export const actionClientOf = (directory: PluginActionDirectory): ActionClient => ({
  discover: () => directory.discover(),
  discoverOne: (_caller, reference) => directory.discoverOne(reference),
  invoke: (_caller, reference, input) => directory.invoke(reference, input),
});

export function createRuntimeJudgmentTriggers(options: {
  readonly projectId: string;
  readonly services: RuntimeJudgmentServices;
  readonly feed: () => FeedApplication;
  readonly hydrate: FeedHydrate;
  readonly staging: RuntimeItemStaging;
}): Required<Pick<FeedApplicationPorts, "captureJudgment" | "homeJudgment" | "inboxJudgment">> {
  const { projectId, services, feed, hydrate, staging } = options;
  const directory = () => services.directory;
  return {
    captureJudgment: createFeedCaptureTrigger({
      scenes: sceneClientOf(services.scenes), projectId,
      context: () => ({ actor_id: "feed", project_id: projectId, audience: "workflow", principal: { kind: "system" }, permissions: [] }),
      stage: async (itemId, run) => staging.run(await hydrate(feed().getItem(projectId, itemId)), run),
    }),
    homeJudgment: feedHomeJudgmentTrigger({ projectId, directory }),
    inboxJudgment: feedInboxJudgmentTrigger({ projectId, directory }),
  };
}

export function createRuntimeSceneRuntime(options: {
  readonly projectId: string;
  readonly services: RuntimeJudgmentServices;
  readonly feed: FeedApplication;
  readonly hydrate: FeedHydrate;
  readonly staging: RuntimeItemStaging;
  commit<T>(caller: ActionExecutionContext, body: () => T): Promise<T>;
}): { handler: ActionSceneHandlerBinding; selection: FeedRuleJudgmentSelection } {
  const { projectId, services, feed, hydrate, staging, commit } = options;
  return createFeedSceneRuntime({
    projectId, feed, actions: actionClientOf(services.directory), scenes: sceneClientOf(services.scenes),
    host: {
      latestJudgments: sceneId => services.judgments.latest(sceneId),
      recordJudgment: input => services.judgments.record(input),
      item: async itemId => {
        try { return staging.resolve(itemId); }
        catch (error) { if (!(error instanceof ActionError) || error.code !== "actions.subject_unavailable") throw error; }
        return hydrate(feed.getItem(projectId, itemId));
      },
    },
    writes: { commit: (caller, body) => commit(executing(caller), body), beforeRecord: caller => executing(caller).beforeEffect() },
  });
}
