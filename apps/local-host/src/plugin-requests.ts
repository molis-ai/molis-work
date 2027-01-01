import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction, PluginRequest, PluginRequestReader, PluginRequestWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sha256CanonicalJson, sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";
import { type JournalSqliteDatabase, type LibraryTransactionHooks, LocalSqliteJournal } from "@molis-ai/molis-work-storage";

/** The journal's records name whose they are. A request is nobody's: whoever repeats it asks for the same thing. */
const NOBODY = "";

type Journal = LocalSqliteJournal<JournalSqliteDatabase>;

const nameOf = (owner: string, operation: string) => `${owner}:request:${operation}`;
/** As JSON has it: two dates are two different things to ask for. */
const hashOf = (input: unknown) => sha256CanonicalJson(JSON.parse(JSON.stringify(input ?? null)));

/**
 * `requests` of a plugin's database and of its write transactions, over the storage package's own table in the plugin's library
 * (`idempotency_records`), which no statement of a plugin reaches. Names are kept under the plugin's UUID as those of its journal are, and apart from
 * them: an operation that a plugin's journal takes to other computers is declared, without a colon, so none of these is ever taken along.
 * `check` is what the handle asks before each call; `savepoint` is its transaction's, and `statements` are the handle's own reads and writes, each with
 * all that is asked of a statement of the plugin's.
 */
export function pluginRequests({ project_id, owner, reader, writer }: { readonly project_id: string; readonly owner: string; readonly reader: Journal; readonly writer: Journal }) {
  const reads = (journal: Journal, check: () => void): PluginRequestReader => ({
    done<T>(operation: string, key: string) { check(); const found = journal.getIdempotency(project_id, NOBODY, nameOf(owner, operation), key); return found && { value: found.outcome as T }; },
    doneOf(operation, keys) { check(); return journal.recordedKeys(project_id, NOBODY, nameOf(owner, operation), keys); },
  });
  return {
    reader: (check: () => void): PluginRequestReader => Object.freeze(reads(reader, check)),
    writer(check: () => void, savepoint: LibraryTransactionHooks["savepoint"], statements: Pick<PluginDatabaseTransaction, "get" | "run">): PluginRequestWriter {
      const once: PluginRequestWriter["once"] = <T>({ operation, key, input, reused }: PluginRequest, make: () => T) => {
        check();
        if (!key || !operation) throw new ActionError("actions.input_invalid", "A request that is done once needs its operation and its key", { text_key: "common.error.invalid" });
        const named = nameOf(owner, operation), requestHash = hashOf(input);
        const found = writer.getIdempotency(project_id, NOBODY, named, key);
        if (found) {
          if (found.request_hash !== requestHash) throw reused?.() ?? new ActionError("actions.request_reused", `Request ${key} was already used for something else`, { text_key: "common.error.request-reused" });
          return { value: found.outcome as T, again: true };
        }
        // A plugin that catches what `make` throws and carries on has nothing of it left either; nor of what was made and could not be written down.
        const value = savepoint(() => {
          const made = requireSynchronous(make(), "A request is done in the synchronous transaction it was asked in") as T;
          check();
          writer.putIdempotency({ projectId: project_id, actorId: NOBODY, operation: named, key, requestHash, outcome: made, at: new Date().toISOString() });
          return { keep: true, value: made };
        });
        return { value, again: false };
      };
      return Object.freeze({
        ...reads(writer, check), once,
        onceEach: (requests => requests.map(({ operation, key, input, statements: work, finds }) => {
          try {
            const { again } = once({ operation, key, input }, () => {
              for (const { sql, parameters } of work) statements.run(sql, parameters);
              if (finds && statements.get(finds.sql, finds.parameters) === null) throw new ActionError("actions.missing", `Request ${key} did not make what it was to make`, { text_key: "common.error.not-found" });
              return null;
            });
            return { again };
          } catch (error) {
            // A transaction that is over, or that nobody may write in any more, is no single request's error.
            check();
            return { error };
          }
        })) satisfies PluginRequestWriter["onceEach"],
      });
    },
  };
}

/** Those of `keys` that a plugin's library has a record of under one operation: read from the file, for the Host's own look at it. */
export function requestKeys(db: JournalSqliteDatabase, project_id: string, owner: string, operation: string, keys: readonly string[]): ReadonlySet<string> {
  return new Set(sqliteTableExists(db as Parameters<typeof sqliteTableExists>[0], "idempotency_records") ? new LocalSqliteJournal(db).recordedKeys(project_id, NOBODY, nameOf(owner, operation), keys) : []);
}

/** Whether anything of one operation was recorded after this record of another one, but for the keys that its outcome names. */
export function requestedSince(db: JournalSqliteDatabase, project_id: string, owner: string, operation: string, than: { readonly operation: string; readonly key: string }, but: (outcome: unknown) => ReadonlySet<string>): boolean {
  if (!sqliteTableExists(db as Parameters<typeof sqliteTableExists>[0], "idempotency_records")) return false;
  const journal = new LocalSqliteJournal(db), named = nameOf(owner, than.operation), known = but(journal.getIdempotency(project_id, NOBODY, named, than.key)?.outcome);
  return journal.recordedLaterThan(project_id, NOBODY, nameOf(owner, operation), { operation: named, key: than.key }).some(key => !known.has(key));
}

export type PluginRequests = ReturnType<typeof pluginRequests>;
