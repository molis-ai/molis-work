import { createInFlightCoalescer, type InFlightCaller } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentWriteCheckResult, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isCancelledOrDenied } from "./errors.js";

/**
 * What the person's after-write check of one write came to, as the timeline shows it on that write's row
 * (specs/prologue-adoption §6.0p.5, PA-35).
 *
 * Every fact here is read from the check's own command receipt (`<write call id>:diagnostics` in the round's
 * `command_outputs`), never from the words the model was given. A write with no entry had no check run for it; a receipt
 * that exists but cannot be read is said to be unreadable, never passed off as "not checked".
 */
export type CodingWriteCheck =
  | AgentWriteCheckResult
  | { call_id: string; unreadable: true };

const RECEIPT = ":diagnostics";
/** A write with a receipt has a check even when its result cannot be read. */
export function writeCheckIds(run: Pick<AgentRunView, "ref" | "command_outputs">): string[] {
  return [...new Set((run.command_outputs ?? []).filter(ref => ref.run_id === run.ref.run_id && ref.call_id.endsWith(RECEIPT))
    .map(ref => ref.call_id.slice(0, -RECEIPT.length)).filter(Boolean))];
}
/** Upper bound for cached settled receipts (oldest-used evicted first). */
const MAX_ENTRIES = 1000;

type Load = (runId: string, writeIds: string[], signal?: AbortSignal) => Promise<AgentWriteCheckResult[]>;

function rememberBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= MAX_ENTRIES) break;
    map.delete(oldest);
  }
}

async function verifyCaller(caller?: InFlightCaller): Promise<void> {
  if (!caller) return;
  caller.assertCurrent?.();
  caller.signal?.throwIfAborted();
  if (caller.beforeReturn) {
    await caller.beforeReturn();
    caller.assertCurrent?.();
    caller.signal?.throwIfAborted();
  }
}

/** Immutable successes scoped to session, round and write; every read and settled hit revalidates the caller with no negative cache. */
export function writeCheckCache(_now: () => number = Date.now) {
  const settled = new Map<string, AgentWriteCheckResult>();
  const coalescer = createInFlightCoalescer<AgentWriteCheckResult | null>();
  return {
    async attach<Run extends Pick<AgentRunView, "ref" | "command_outputs">>(
      session: string,
      runs: readonly Run[],
      load: Load,
      caller?: InFlightCaller,
    ) {
      caller?.assertCurrent?.();
      caller?.signal?.throwIfAborted();
      const attached = await Promise.all(runs.map(async run => {
        const runId = run.ref.run_id;
        const ids = writeCheckIds(run);
        const key = (id: string) => JSON.stringify([session, runId, id]);
        const due = ids.filter(id => {
          const entryKey = key(id);
          return !settled.has(entryKey) && !coalescer.has(entryKey);
        });
        let batchPromise: Promise<Map<string, AgentWriteCheckResult>> | undefined;
        const loadDue = (signal: AbortSignal) => batchPromise ??= Promise.resolve()
          .then(() => load(runId, due, signal))
          .then(rows => {
            const results = new Map(rows.map(result => [result.call_id, result]));
            if (!signal.aborted) {
              for (const id of due) {
                const hit = results.get(id);
                if (hit) rememberBounded(settled, key(id), hit);
              }
            }
            return results;
          });
        const dueSet = new Set(due);
        const resolveOne = async (id: string): Promise<CodingWriteCheck> => {
          const entryKey = key(id);
          const cached = settled.get(entryKey);
          if (cached) {
            caller?.assertCurrent?.();
            caller?.signal?.throwIfAborted();
            rememberBounded(settled, entryKey, cached);
            return cached;
          }
          for (;;) {
            let led = false;
            try {
              const found = await coalescer.run(
                entryKey,
                async signal => {
                  led = true;
                  const row = dueSet.has(id)
                    ? (await loadDue(signal)).get(id) ?? null
                    : (await load(runId, [id], signal)).find(result => result.call_id === id) ?? null;
                  if (row && !signal.aborted) rememberBounded(settled, entryKey, row);
                  return row;
                },
                caller,
              );
              return found ?? { call_id: id, unreadable: true };
            } catch (error) {
              caller?.assertCurrent?.();
              caller?.signal?.throwIfAborted();
              if (isCancelledOrDenied(error)) {
                if (led || !caller) throw error;
                await caller.beforeReturn?.();
                caller.assertCurrent?.();
                caller.signal?.throwIfAborted();
                dueSet.delete(id);
                continue;
              }
              return { call_id: id, unreadable: true };
            }
          }
        };
        const write_checks: CodingWriteCheck[] = await Promise.all(ids.map(resolveOne));
        return { ...run, write_checks };
      }));
      await verifyCaller(caller);
      return attached;
    },
  };
}
