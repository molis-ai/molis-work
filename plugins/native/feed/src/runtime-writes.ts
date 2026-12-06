import { ActionError, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FeedApplication } from "./application.js";
import { captureFeedRules, feedCaptureFailure } from "./out-rules.js";
import type { FeedRuntimePorts, PendingFeedCapture } from "./runtime-ports.js";
import { FeedChanges } from "./refresh.js";

/**
 * How a Runtime Feed writes (113-4): Feed commits its own WAL partition library transaction first (`body` runs synchronously inside
 * `database.transaction`), then performs any deferred artifact captures separately against the platform 成果库 (`services.artifacts`),
 * recording `artifact_out_failed` on failure so pure WAL holds with zero cross-DB ATTACH.
 */
export interface FeedWriter {
  commit<T>(caller: ActionExecutionContext, body: () => T, afterCommit?: () => void): Promise<T>;
  commitAs<T>(guard: { beforeEffect(): Promise<void>; signal?: AbortSignal }, actorId: string, body: () => T, afterCommit?: () => void): Promise<T>;
  writing(
    definitions: readonly ActionDefinition[],
    bindings: readonly ActionHandlerBinding[],
    afterCommit?: (capabilityId: string) => void,
  ): ActionHandlerBinding[];
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: never[]) => unknown;

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";

export function createFeedWriter(
  database: PluginDatabase,
  ports: Pick<FeedRuntimePorts, "within" | "artifactWriter">,
  ui?: Pick<PluginUiClient, "invalidate">,
  feed?: () => FeedApplication,
): FeedWriter {
  const flushCaptures = async (
    guard: { beforeEffect(): Promise<void>; signal?: AbortSignal },
    actorId: string,
    captures: readonly PendingFeedCapture[],
    changes: FeedChanges,
  ): Promise<void> => {
    if (!captures.length || !feed) return;
    const app = feed(), writer = ports.artifactWriter();
    for (const { item, matched } of captures) {
      await guard.beforeEffect();
      let failedRuleIds: string[] = [];
      let errorCodes: string[] = [];
      try {
        const outcome = captureFeedRules(writer, item, matched);
        failedRuleIds = outcome.failedRuleIds;
        errorCodes = outcome.errorCodes;
      } catch (error) {
        const code = feedCaptureFailure(error);
        failedRuleIds = matched.map(rule => rule.rule_id);
        errorCodes = [code];
      }
      if (failedRuleIds.length > 0) {
        await database.transaction(() => guard.beforeEffect(), transaction =>
          ports.within(transaction, actorId, () => app.capture.recordFailure(item, failedRuleIds, errorCodes), changes.add));
      } else {
        const hasOpenFailure = app.listInboxEntries(item.project_id)
          .some(entry => entry.subject_type === "feed_item" && entry.subject_id === item.item_id && entry.reason === "artifact_out_failed" && (entry.status === "open" || entry.status === "in_progress"));
        if (hasOpenFailure) {
          await database.transaction(() => guard.beforeEffect(), transaction =>
            ports.within(transaction, actorId, () => app.capture.completeFailure(item), changes.add));
        }
      }
    }
  };
  const commitAs = async <T>(
    guard: { beforeEffect(): Promise<void>; signal?: AbortSignal },
    actorId: string,
    body: () => T,
    afterCommit?: () => void,
  ): Promise<T> => {
    const changes = new FeedChanges();
    const captures: PendingFeedCapture[] = [];
    const result = await database.transaction(() => guard.beforeEffect(), transaction => ports.within(transaction, actorId, () => body(), changes.add, captures));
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
    body: () => T,
    afterCommit?: () => void,
  ): Promise<T> => commitAs(caller, caller.audit_actor_id ?? caller.actor_id, body, afterCommit);
  const writing = (
    definitions: readonly ActionDefinition[],
    bindings: readonly ActionHandlerBinding[],
    afterCommit?: (capabilityId: string) => void,
  ): ActionHandlerBinding[] => {
    const commands = new Set(definitions.filter(definition => definition.operation === "command").map(definition => `${definition.capability_id}@${definition.version}`));
    return bindings.map(binding => {
      if (!commands.has(`${binding.capability_id}@${binding.version}`)) return { ...binding };
      if (binding.handle instanceof AsyncFunction) {
        throw new ActionError("actions.execution_failed", `Command handler ${binding.capability_id}@${binding.version} must be synchronous before its first wait`);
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
