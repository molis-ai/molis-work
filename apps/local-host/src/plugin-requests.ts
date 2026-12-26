import { createHash } from "node:crypto";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRequest, PluginRequestReader, PluginRequestWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import type { JournalSqliteDatabase, LocalSqliteJournal } from "@molis-ai/molis-work-storage";

/** The journal's records name whose they are. A request is nobody's: whoever repeats it asks for the same thing. */
const NOBODY = "";

type Journal = LocalSqliteJournal<JournalSqliteDatabase>;

/**
 * `requests` of a plugin's database and of its write transactions, over the storage package's own table in the plugin's library
 * (`idempotency_records`), which no statement of a plugin reaches. Names are kept under the plugin's UUID, as those of its journal are.
 * `check` is what the handle asks before each call.
 */
export function pluginRequests({ project_id, owner, reader, writer }: { readonly project_id: string; readonly owner: string; readonly reader: Journal; readonly writer: Journal }) {
  const reads = (journal: Journal, check: () => void): PluginRequestReader => ({
    done<T>(operation: string, key: string) { check(); const found = journal.getIdempotency(project_id, NOBODY, `${owner}:${operation}`, key); return found && { value: found.outcome as T }; },
  });
  return {
    reader: (check: () => void): PluginRequestReader => Object.freeze(reads(reader, check)),
    writer: (check: () => void): PluginRequestWriter => Object.freeze({
      ...reads(writer, check),
      once<T>({ operation, key, input, reused }: PluginRequest, make: () => T) {
        check();
        if (!key || !operation) throw new ActionError("actions.input_invalid", "A request that is done once needs its operation and its key", { text_key: "common.error.invalid" });
        const named = `${owner}:${operation}`, requestHash = createHash("sha256").update(canonicalJsonText(input, "null")).digest("hex");
        const found = writer.getIdempotency(project_id, NOBODY, named, key);
        if (found) {
          if (found.request_hash !== requestHash) throw reused?.() ?? new ActionError("actions.request_reused", `Request ${key} was already used for something else`, { text_key: "common.error.request-reused" });
          return { value: found.outcome as T, again: true };
        }
        const value = requireSynchronous(make(), "A request is done in the synchronous transaction it was asked in") as T;
        check();
        writer.putIdempotency({ projectId: project_id, actorId: NOBODY, operation: named, key, requestHash, outcome: value, at: new Date().toISOString() });
        return { value, again: false };
      },
    }),
  };
}
export type PluginRequests = ReturnType<typeof pluginRequests>;
