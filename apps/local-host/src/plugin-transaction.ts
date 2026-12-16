import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AfterCommit, LibraryTransactionHooks } from "@molis-ai/molis-work-storage";

interface Transaction {
  readonly owner: PluginDatabase;
  readonly check: () => void;
  readonly hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">;
}
const active = new WeakMap<PluginDatabaseTransaction, Transaction>();
const ownerAliases = new WeakMap<PluginDatabase, PluginDatabase>();

/** Link a wrapped `PluginDatabase` facade (e.g. `withArtifactRootStore`) to the original database owner that opens its transactions. */
export function aliasPluginDatabaseOwner(alias: PluginDatabase, original: PluginDatabase): void {
  ownerAliases.set(alias, ownerAliases.get(original) ?? original);
}

/**
 * Only the database owner opens this binding, for the lifetime of its synchronous write body. The before- and after-commit effects are the
 * library transaction's own (`runLibraryTransaction`): a rollback or a rolled-back savepoint drops them there.
 */
export function bindPluginTransaction(handle: PluginDatabaseTransaction, owner: PluginDatabase, check: () => void,
  hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">) {
  active.set(handle, { owner, check, hooks });
  return { close() { active.delete(handle); } };
}

/**
 * Platform services join the exact live transaction, without handing out its connection. `beforeCommit` is for the Host's own bookkeeping
 * that must be on disk with the write (a derived index's mark); like the rest, it never reaches the plugin.
 */
export function joinPluginTransaction<T>(owner: PluginDatabase, handle: PluginDatabaseTransaction,
  write: (afterCommit: AfterCommit, check: () => void, beforeCommit: AfterCommit) => T): T {
  const transaction = active.get(handle);
  const resolvedOwner = ownerAliases.get(owner) ?? owner;
  const check = () => {
    if (!transaction || transaction.owner !== resolvedOwner || active.get(handle) !== transaction) {
      throw new ActionError("actions.forbidden", "Expected a live transaction from this plugin's project database", { text_key: "common.error.forbidden" });
    }
    transaction.check();
  };
  check();
  const result = write((effect, once) => {
    check();
    transaction!.hooks.afterCommit(effect, once);
  }, check, (effect, once) => {
    check();
    transaction!.hooks.beforeCommit(effect, once);
  });
  requireSynchronous(result, "Scheduled writes must complete synchronously in the active transaction");
  check();
  return result;
}
