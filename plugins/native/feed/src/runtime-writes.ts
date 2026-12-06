import { ActionError, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginProjectDatabase, PluginProjectDatabaseTransaction, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FeedRuntimePorts } from "./runtime-ports.js";
import { FeedChanges } from "./refresh.js";

/**
 * How a Runtime Feed writes (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §11). Feed's application writes
 * synchronously through ports, and the platform's write transaction is synchronous too, so the two meet in one place: the ports are bound
 * to a transaction for the length of a synchronous body, and a write made at any other time fails with `actions.execution_failed` instead
 * of landing anywhere. Every write is therefore a commit that opens after `beforeEffect()` has been awaited and re-asks the grants and the
 * original caller before it commits.
 */
export interface FeedWriter {
  /**
   * One commit: `body` runs inside the plugin's write transaction with the ports bound to it, so rows, Inbox entries, ledger edges and
   * journal events are all committed or none. For a handler that has to wait (for a model, another plugin, a decryption) before it
   * writes: do the waiting first, then commit what was decided. The journal's actor is the original caller's.
   */
  commit<T>(caller: ActionExecutionContext, body: () => T, afterWrite?: (transaction: PluginProjectDatabaseTransaction) => void): Promise<T>;
  /** The same commit for work that has no caller: a job the installation keeps, whose last check is its own `beforeEffect` and whose actor is named. */
  commitAs<T>(guard: { beforeEffect(): Promise<void>; signal?: AbortSignal }, actorId: string, body: () => T, afterWrite?: (transaction: PluginProjectDatabaseTransaction) => void): Promise<T>;
  /**
   * The handlers of the commands among `definitions`, each run so that its synchronous part is one commit. What the handler does after
   * its first `await` is outside the commit and cannot write (it fails loudly): that is a judgment started after the write, not a
   * second write. A handler that throws before its first `await` rolls everything it wrote back. Queries are returned as they are,
   * and they read through the read-only client.
   */
  writing(
    definitions: readonly ActionDefinition[],
    bindings: readonly ActionHandlerBinding[],
    afterWrite?: (capabilityId: string, transaction: PluginProjectDatabaseTransaction) => void,
  ): ActionHandlerBinding[];
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: never[]) => unknown;

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";

export function createFeedWriter(database: PluginProjectDatabase, ports: Pick<FeedRuntimePorts, "within">, ui?: Pick<PluginUiClient, "invalidate">): FeedWriter {
  const commitAs = async <T>(
    guard: { beforeEffect(): Promise<void>; signal?: AbortSignal },
    actorId: string,
    body: () => T,
    afterWrite?: (transaction: PluginProjectDatabaseTransaction) => void,
  ): Promise<T> => {
    const changes = new FeedChanges();
    const result = await database.transaction(() => guard.beforeEffect(), transaction => ports.within(transaction, actorId, () => {
      const value = body();
      afterWrite?.(transaction);
      return value;
    }, changes.add));
    const targets = changes.targets();
    // The notice writes nothing: it asks open views to read again what this commit wrote. `beforeEffect` is not asked again here,
    // because a caller may compose it with its own pre-write checks (a scheduled pull's source guard) that this very commit changes.
    // The Host refuses the notice once the caller's access ends after the commit; the write stands and its result is still returned.
    if (targets.length && ui && !guard.signal?.aborted) {
      try { for (const target of targets) ui.invalidate(target); } catch { /* No notice for a caller whose access ended. */ }
    }
    return result;
  };
  const commit = <T>(
    caller: ActionExecutionContext,
    body: () => T,
    afterWrite?: (transaction: PluginProjectDatabaseTransaction) => void,
  ): Promise<T> => commitAs(caller, caller.audit_actor_id ?? caller.actor_id, body, afterWrite);
  const writing = (
    definitions: readonly ActionDefinition[],
    bindings: readonly ActionHandlerBinding[],
    afterWrite?: (capabilityId: string, transaction: PluginProjectDatabaseTransaction) => void,
  ): ActionHandlerBinding[] => {
    const commands = new Set(definitions.filter(definition => definition.operation === "command").map(definition => `${definition.capability_id}@${definition.version}`));
    return bindings.map(binding => {
      if (!commands.has(`${binding.capability_id}@${binding.version}`)) return { ...binding };
      if (binding.handle instanceof AsyncFunction) {
        throw new ActionError("actions.execution_failed", `Command handler ${binding.capability_id}@${binding.version} must be synchronous before its first wait`);
      }
      return { ...binding, handle: async (caller: ActionExecutionContext, input: unknown) => {
        let started: unknown;
        // The handler is not awaited inside the transaction (which must finish without waiting); its result is, once the commit is done.
        await commit(caller, () => {
          started = binding.handle(caller, input);
          // Nothing may reject unobserved if the commit fails after the handler has started its asynchronous part.
          if (isThenable(started)) started.then(undefined, () => {});
        }, afterWrite ? transaction => afterWrite(binding.capability_id, transaction) : undefined);
        return await started;
      } };
    });
  };
  return { commit, commitAs, writing };
}
