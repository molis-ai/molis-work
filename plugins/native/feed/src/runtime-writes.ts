import { isThenable } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { ActionError, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginRequestWriter, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { FeedApplication } from "./application.js";
import { captureFeedItem, feedCaptureFailure } from "./out-rules.js";
import type { FeedRuntimePorts, PendingFeedCapture } from "./runtime-ports.js";
import { createFeedChanges, type FeedChanges } from "./application-support.js";

/**
 * How a Runtime Feed writes (113-4): Feed commits its own WAL partition library transaction first (`body` runs synchronously inside
 * `database.transaction`), then keeps each captured item as a fixed version (`services.fixedVersions`), recording `artifact_out_failed`
 * when one could not be kept.
 */
export interface FeedWriter {
  commit<T>(caller: ActionExecutionContext, body: (requests: PluginRequestWriter) => T, afterCommit?: () => void): Promise<T>;
  commitAs<T>(guard: { beforeEffect(): Promise<void>; signal?: AbortSignal }, actorId: string, body: (requests: PluginRequestWriter) => T, afterCommit?: () => void): Promise<T>;
  writing(
    definitions: readonly ActionDefinition[],
    bindings: readonly ActionHandlerBinding[],
    afterCommit?: (capabilityId: string) => void,
  ): ActionHandlerBinding[];
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: never[]) => unknown;


export function createFeedWriter(
  database: PluginDatabase,
  ports: Pick<FeedRuntimePorts, "within">,
  ui?: Pick<PluginUiClient, "invalidate">,
  capture?: { readonly feed: () => FeedApplication; readonly versions: Pick<PluginFixedVersionsClient, "fix"> },
): FeedWriter {
  const flushCaptures = async (
    guard: { beforeEffect(): Promise<void>; signal?: AbortSignal },
    actorId: string,
    captures: readonly PendingFeedCapture[],
    changes: FeedChanges,
  ): Promise<void> => {
    if (!captures.length || !capture) return;
    const app = capture.feed(), before = () => guard.beforeEffect();
    for (const { item, matched } of captures) {
      await guard.beforeEffect();
      const failure = await captureFeedItem(capture.versions, item).then(() => null, feedCaptureFailure);
      if (failure !== null) {
        await database.transaction(transaction =>
          ports.within(transaction, actorId, () => app.capture.recordFailure(item, matched.map(rule => rule.rule_id), [failure]), changes.add), { before });
      } else if (app.capture.hasOpenFailure(item)) {
        await database.transaction(transaction =>
          ports.within(transaction, actorId, () => app.capture.completeFailure(item), changes.add), { before });
      }
    }
  };
  const commitAs = async <T>(
    guard: { beforeEffect(): Promise<void>; signal?: AbortSignal },
    actorId: string,
    body: (requests: PluginRequestWriter) => T,
    afterCommit?: () => void,
  ): Promise<T> => {
    const changes = createFeedChanges();
    const captures: PendingFeedCapture[] = [];
    const result = await database.transaction(transaction => ports.within(transaction, actorId, () => body(transaction.requests), changes.add, captures), { before: () => guard.beforeEffect() });
    await flushCaptures(guard, actorId, captures, changes);
    afterCommit?.();
    const targets = changes.targets();
    if (targets.length && ui && !guard.signal?.aborted) {
      try { for (const target of targets) ui.invalidate(target); } catch { /* No notice for a caller whose access ended. */ }
    }
    return result;
  };
  const commit = <T>(
    caller: ActionExecutionContext,
    body: (requests: PluginRequestWriter) => T,
    afterCommit?: () => void,
  ): Promise<T> => commitAs(caller, caller.audit_actor_id ?? caller.actor_id, body, afterCommit);
  const writing = (
    definitions: readonly ActionDefinition[],
    bindings: readonly ActionHandlerBinding[],
    afterCommit?: (capabilityId: string) => void,
  ): ActionHandlerBinding[] => {
    const commands = new Set(definitions.filter(definition => definition.operation === "command").map(definition => `${definition.capability_id}`));
    return bindings.map(binding => {
      if (!commands.has(`${binding.capability_id}`)) return { ...binding };
      if (binding.handle instanceof AsyncFunction) {
        throw new ActionError("actions.execution_failed", `Command handler ${binding.capability_id} must be synchronous before its first wait`, { text_key: "common.error.internal" });
      }
      return { ...binding, handle: async (caller: ActionExecutionContext, input: unknown) => {
        let started: unknown;
        await commit(caller, () => {
          started = binding.handle(caller, input);
          if (isThenable(started)) started.then(undefined, () => {});
        }, afterCommit ? () => afterCommit(binding.capability_id) : undefined);
        return await started;
      } };
    });
  };
  return { commit, commitAs, writing };
}
