import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { AgentMemoryCapability, AgentMemoryClearResult, AgentMemoryEntry } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { defineErrorCodes, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { clearHomeRetentionReapply, homeRetentionLatest, pendingHomeRetentionReapply, recordHomeRetention, settleHomeRetention,
  type HomeRetentionPart, type HomeRetentionState, type HomeRetentionTarget } from "@molis-ai/molis-work-storage";
import { removeRestoredOriginals } from "./home-backup.js";
import { hostLog } from "./host-log.js";

/**
 * Restore keeps later deletions deleted (spec slimming-and-unified-permissions §5.9 #18). Every memory removal, forgetting, switch-off,
 * pause and switch-back-on, and every candidate removal or rejection, is written to the Home's deletion record (identity and time, never the
 * text) before the runtime makes it, and whether it was made once the call returns. After a restore the record's last state per item that
 * counts is made again: in the Host's memory ledger before its first use, and in the runtime before it is registered, each under its own
 * mark, so nothing can read a deleted memory's text in between whichever of the two starts first.
 */
const errors = defineErrorCodes("host.home_restore", { reapply_failed: "unavailable" });
const UNREADABLE = "Home 已从快照恢复，但记下哪些记忆删掉或停用过的那份记录读不出来，所以记忆和用到记忆的功能暂时不能用，以免把删掉的又显示出来。"
  + "重新启动 Molis Work 时会再试。";

/** A memory carried to another scope is not a deletion: a restore puts it back where the snapshot had it. */
const unrecorded = new AsyncLocalStorage<true>();
export const withoutRetentionRecord = <T>(work: () => Promise<T>): Promise<T> => unrecorded.run(true, work);

type Scope = Parameters<AgentMemoryCapability["list"]>[0];

/** The memory as it stands now, including one already logically removed (a later purge must still reach it). */
async function locate(bound: AgentMemoryCapability, scope: Scope, owner: string, id: string): Promise<AgentMemoryEntry | undefined> {
  const live = (await bound.list(scope, owner)).find(entry => entry.memory_id === id);
  if (live) return live;
  for (let cursor: string | undefined, more = true; more;) {
    const page = await bound.page({ scope, owner, filter: { tombstone: true }, ...(cursor ? { cursor } : {}) });
    const found = page.items.find(entry => entry.memory_id === id);
    if (found) return found;
    if (!page.exhausted && page.stopped !== "end" && !page.cursor) throw new Error("tombstoned memories could not be read to the end");
    cursor = page.cursor;
    more = !page.exhausted && !!cursor;
  }
  return undefined;
}

/** After a call that failed: whether the item is nevertheless already where the change would have put it (a reply lost after the change). */
async function reached(memory: AgentMemoryCapability, target: HomeRetentionTarget): Promise<boolean> {
  const scope = target.scope as Scope, owner = target.owner ?? "";
  if (target.kind === "memory-candidate") {
    const found = await memory.candidates.get({ scope, owner, candidate_id: target.id });
    return target.state === "purged" ? !found : !found || found.state !== "pending";
  }
  const found = await locate(memory, scope, owner, target.id);
  if (target.state === "purged") return !found;
  if (target.state === "tombstoned") return !found || found.tombstoned;
  if (!found || found.tombstoned) return false;
  if (target.state === "disabled") return Boolean(found.disabled);
  if (target.state === "paused") return Boolean(found.paused);
  return !found.paused && !found.disabled;
}

/**
 * Records the changes before the call and their outcome after it. A change the record cannot hold is not made, so a later restore can never
 * bring it back; a call that fails is recorded as not made unless the item is found changed anyway.
 */
async function recorded<T>(home: string, memory: AgentMemoryCapability, targets: readonly HomeRetentionTarget[], change: () => Promise<T>,
  made: (result: T) => readonly boolean[] = () => targets.map(() => true)): Promise<T> {
  if (unrecorded.getStore() || !targets.length) return change();
  const ops = recordHomeRetention(home, targets);
  const settle = (outcomes: readonly boolean[]) => {
    try { settleHomeRetention(home, ops.map((op, index) => ({ op, made: outcomes[index] ?? true }))); }
    catch (error) { hostLog.warn("home", "retention_outcome_not_recorded", error); }
  };
  let result: T;
  try { result = await change(); }
  catch (error) {
    settle(await Promise.all(targets.map(target => reached(memory, target).catch(() => true))));
    throw error;
  }
  settle(made(result));
  return result;
}

/** Per item of a batch or a cleared scope: only an item reported as not done (a conflict, not run) is recorded as not made. */
const batchMade = (ids: readonly string[]) => (result: AgentMemoryClearResult) => {
  const outcome = new Map(result.items.map(item => [item.memory_id, item.outcome]));
  return ids.map(id => outcome.get(id) !== "conflict" && outcome.get(id) !== "not-executed");
};

/** The same capability, writing the deletion record around each change it makes. Reads are untouched. */
export function recordingMemory(memory: AgentMemoryCapability, home: string): AgentMemoryCapability {
  const formal = (input: { scope: string; owner: string; memory_id: string }, state: HomeRetentionState): HomeRetentionTarget =>
    ({ kind: "memory", id: input.memory_id, scope: input.scope, owner: input.owner, state });
  const candidate = (input: { scope: string; owner: string; candidate_id: string }, state: HomeRetentionState): HomeRetentionTarget =>
    ({ kind: "memory-candidate", id: input.candidate_id, scope: input.scope, owner: input.owner, state });
  const wrap = (current: AgentMemoryCapability): AgentMemoryCapability => ({
    ...current,
    withCaller: next => wrap(current.withCaller(next)),
    ...(current.withExecution ? { withExecution: (next: Parameters<NonNullable<AgentMemoryCapability["withExecution"]>>[0]) => wrap(current.withExecution!(next)) } : {}),
    remove: input => recorded(home, current, [formal(input, "purged")], () => current.remove(input)),
    tombstone: input => recorded(home, current, [formal(input, "tombstoned")], () => current.tombstone(input)),
    disable: input => recorded(home, current, [formal(input, "disabled")], () => current.disable(input)),
    pause: input => recorded(home, current, [formal(input, "paused")], () => current.pause(input)),
    resume: input => recorded(home, current, [formal(input, "active")], () => current.resume(input)),
    applyBatch: input => {
      const { scope, owner, items } = input.preview.decision;
      return recorded(home, current, items.map(item => formal({ scope, owner, memory_id: item.ref.id }, item.mutation.kind === "disable" ? "disabled" : "purged")),
        () => current.applyBatch(input), batchMade(items.map(item => item.ref.id)));
    },
    clearScope: input => recorded(home, current, input.preview.items.map(item => formal({ scope: input.scope, owner: input.owner, memory_id: item.memory_id }, "purged")),
      () => current.clearScope(input), batchMade(input.preview.items.map(item => item.memory_id))),
    ...(current.purgeSessionTarget ? { purgeSessionTarget: (input: Parameters<NonNullable<AgentMemoryCapability["purgeSessionTarget"]>>[0]) =>
      recorded(home, current, [{ kind: input.kind, id: input.id, scope: input.scope, owner: input.owner, state: "purged" }], () => current.purgeSessionTarget!(input)) } : {}),
    candidates: {
      ...current.candidates,
      purge: input => recorded(home, current, [candidate(input, "purged")], () => current.candidates.purge(input)),
      discard: input => recorded(home, current, [candidate(input, "discarded")], () => current.candidates.discard(input)),
    },
  });
  return wrap(memory);
}

/** The record's items, or the plain refusal every use gets while it cannot be read. */
function latest(home: string): ReturnType<typeof homeRetentionLatest> {
  try { return homeRetentionLatest(home); }
  catch (error) {
    hostLog.warn("home", "retention_record_unreadable", error);
    throw errors.reapply_failed(UNREADABLE);
  }
}

/** Replaced contents of the last restore: removed in the background once no part waits to re-apply the record. */
function finished(home: string, part: HomeRetentionPart): void {
  clearHomeRetentionReapply(home, part);
  if (pendingHomeRetentionReapply(home)) return;
  void removeRestoredOriginals(home).catch(error => hostLog.warn("home", "restore_originals_not_removed", error));
}

/**
 * The Host's memory ledger keeps change notes, candidate notes and revisions with their text. After a restore it holds what the snapshot had,
 * so before any use of it (read or write) the record's removals are forgotten there too, under the ledger's own mark; an unreadable record
 * refuses every use instead. A candidate note a forgetting decision selected goes too, also one only the ledger still held (a correction
 * proposed for a memory that was then removed), whose removal was cut short before the snapshot.
 */
export function retainedMemoryLedger(ledger: MemoryLedgerPort, home: string): MemoryLedgerPort {
  let settled = false;
  const settle = () => {
    if (settled) return;
    if (pendingHomeRetentionReapply(home, "memory-ledger")) {
      for (const item of latest(home)) {
        if (item.kind === "memory" && item.state === "purged") ledger.forget(item.id, "related");
        if (item.kind === "memory-candidate" && item.state === "purged") ledger.dropCandidate(item.id);
      }
      for (const decision of ledger.forgetting.read().decisions) for (const item of decision.candidates) ledger.dropCandidate(item.candidate_id);
      finished(home, "memory-ledger");
    }
    settled = true;
  };
  return new Proxy(ledger, {
    get(target, property, receiver) {
      if (property !== "close") settle();
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Runs inside the runtime's start, before it is registered: nothing (HTTP, MCP, CLI, scheduled work, an Assistant round) can read a memory
 * until this has finished. A failure leaves the mark, so the next start tries again.
 */
export async function reapplyHomeRetention(home: string, memory: AgentMemoryCapability | undefined): Promise<void> {
  if (!pendingHomeRetentionReapply(home, "memory-runtime")) {
    if (!pendingHomeRetentionReapply(home)) void removeRestoredOriginals(home).catch(error => hostLog.warn("home", "restore_originals_not_removed", error));
    return;
  }
  const failed: string[] = [];
  for (const item of latest(home)) {
    try {
      if (!memory || item.scope === undefined || item.owner === undefined) throw new Error("memory unavailable");
      const scope = item.scope as Scope, owner = item.owner, operation_id = randomUUID();
      const bound = memory.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: scope === "project" ? owner : null, consumer: "ui", person: true,
        ...(scope === "character" ? { character_id: owner } : {}), current_scene: "common", purpose: "management" });
      if (item.kind === "memory-candidate") {
        const found = await bound.candidates.get({ scope, owner, candidate_id: item.id });
        const at = found && { scope, owner, candidate_id: item.id, expected_version: found.version, operation_id };
        if (at && item.state === "purged") await bound.candidates.purge(at);
        else if (at && item.state === "discarded" && found.state === "pending") await bound.candidates.discard(at);
        continue;
      }
      const found = await locate(bound, scope, owner, item.id);
      if (!found) continue;
      const at = { scope, owner, memory_id: item.id, expected_version: found.version, operation_id };
      if (item.state === "purged") await bound.remove(at);
      else if (found.tombstoned) continue;
      else if (item.state === "tombstoned") await bound.tombstone(at);
      else if (item.state === "disabled" && !found.disabled) await bound.disable({ ...at, reason: "restore" });
      else if (item.state === "paused" && !found.paused && !found.disabled) await bound.pause({ ...at, reason: "restore" });
      else if (item.state === "active" && (found.paused || found.disabled)) await bound.resume(at);
    } catch (error) {
      hostLog.warn("home", "retention_reapply_failed", error);
      failed.push(item.id);
    }
  }
  if (failed.length) throw errors.reapply_failed(`Home 已从快照恢复，但有 ${failed.length} 条之前删除或停用的记忆还没能重新处理，`
    + "所以记忆和用到记忆的功能暂时不能用，以免把它们又显示出来。重新启动 Molis Work 时会自动再试。");
  finished(home, "memory-runtime");
}
