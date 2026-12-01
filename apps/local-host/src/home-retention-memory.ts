import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentMemoryCapability, AgentMemoryEntry } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { defineErrorCodes, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { clearHomeRetentionReapply, homeRetentionSince, pendingHomeRetentionReapply, recordHomeRetention, type HomeRetentionState,
  type HomeRetentionTarget } from "@molis-ai/molis-work-storage";
import { randomUUID } from "node:crypto";
import { removeRestoredOriginals } from "./home-backup.js";
import { hostLog } from "./host-log.js";

/**
 * Restore keeps later deletions deleted (spec slimming-and-unified-permissions §5.9 #18). Every memory removal, switch-off and switch-back-on,
 * and every candidate removal or rejection, is written to the Home's deletion record (identity and time, never the text) before the runtime
 * makes it. After a restore the record's last state per item is made again: in the Host's memory ledger before its first use, and in the
 * runtime before it is registered, so nothing can read a deleted memory's text in between.
 */
const errors = defineErrorCodes("host.home_restore", { reapply_failed: "unavailable" });
const UNREADABLE = "Home 已从快照恢复，但记下哪些记忆删掉或停用过的那份记录读不出来，所以记忆和用到记忆的功能暂时不能用，以免把删掉的又显示出来。"
  + "重新启动 Molis Work 时会再试。";

/** A memory carried to another scope is not a deletion: a restore puts it back where the snapshot had it. */
const unrecorded = new AsyncLocalStorage<true>();
export const withoutRetentionRecord = <T>(work: () => Promise<T>): Promise<T> => unrecorded.run(true, work);

/** Written before the change: a change the record cannot hold is not made, so a later restore can never bring it back. */
function remember(home: string, targets: readonly HomeRetentionTarget[]): void {
  if (!unrecorded.getStore()) recordHomeRetention(home, targets);
}

/** The same capability, writing the deletion record before each change it makes. Reads are untouched. */
export function recordingMemory(memory: AgentMemoryCapability, home: string): AgentMemoryCapability {
  const formal = (input: { scope: string; owner: string; memory_id: string }, state: HomeRetentionState): HomeRetentionTarget =>
    ({ kind: "memory", id: input.memory_id, scope: input.scope, owner: input.owner, state });
  const candidate = (input: { scope: string; owner: string; candidate_id: string }, state: HomeRetentionState): HomeRetentionTarget =>
    ({ kind: "memory-candidate", id: input.candidate_id, scope: input.scope, owner: input.owner, state });
  const wrap = (current: AgentMemoryCapability): AgentMemoryCapability => ({
    ...current,
    withCaller: next => wrap(current.withCaller(next)),
    ...(current.withExecution ? { withExecution: (next: Parameters<NonNullable<AgentMemoryCapability["withExecution"]>>[0]) => wrap(current.withExecution!(next)) } : {}),
    remove: async input => {
      remember(home, [formal(input, "purged")]);
      await current.remove(input);
    },
    tombstone: async input => {
      remember(home, [formal(input, "tombstoned")]);
      return current.tombstone(input);
    },
    disable: async input => {
      remember(home, [formal(input, "disabled")]);
      return current.disable(input);
    },
    pause: async input => {
      remember(home, [formal(input, "paused")]);
      return current.pause(input);
    },
    resume: async input => {
      remember(home, [formal(input, "active")]);
      return current.resume(input);
    },
    applyBatch: async input => {
      const { scope, owner, items } = input.preview.decision;
      remember(home, items.map(item => formal({ scope, owner, memory_id: item.ref.id }, item.mutation.kind === "disable" ? "disabled" : "purged")));
      return current.applyBatch(input);
    },
    clearScope: async input => {
      remember(home, input.preview.items.map(item => formal({ scope: input.scope, owner: input.owner, memory_id: item.memory_id }, "purged")));
      return current.clearScope(input);
    },
    ...(current.purgeSessionTarget ? { purgeSessionTarget: async (input: Parameters<NonNullable<AgentMemoryCapability["purgeSessionTarget"]>>[0]) => {
      remember(home, [{ kind: input.kind, id: input.id, scope: input.scope, owner: input.owner, state: "purged" }]);
      await current.purgeSessionTarget!(input);
    } } : {}),
    candidates: {
      ...current.candidates,
      purge: async input => {
        remember(home, [candidate(input, "purged")]);
        await current.candidates.purge(input);
      },
      discard: async input => {
        remember(home, [candidate(input, "discarded")]);
        return current.candidates.discard(input);
      },
    },
  });
  return wrap(memory);
}

/**
 * The Host's memory ledger keeps change notes, candidate notes and revisions with their text. After a restore it holds what the snapshot had,
 * so before any use of it (read or write) the record's removals are forgotten there too; an unreadable record refuses every use instead.
 */
export function retainedMemoryLedger(ledger: MemoryLedgerPort, home: string): MemoryLedgerPort {
  let settled = false;
  const settle = () => {
    if (settled) return;
    let items: ReturnType<typeof homeRetentionSince>;
    try {
      const pending = pendingHomeRetentionReapply(home);
      items = pending ? homeRetentionSince(home, pending.snapshot_created_at) : [];
    } catch (error) {
      hostLog.warn("home", "retention_record_unreadable", error);
      throw errors.reapply_failed(UNREADABLE);
    }
    for (const item of items) {
      if (item.kind === "memory" && item.state === "purged") ledger.forget(item.id, "related");
      if (item.kind === "memory-candidate" && item.state === "purged") ledger.dropCandidate(item.id);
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

/** Replaced contents of the last restore: removed in the background once nothing waits to be re-applied. */
function removeOriginalsLater(home: string): void {
  void removeRestoredOriginals(home).catch(error => hostLog.warn("home", "restore_originals_not_removed", error));
}

/**
 * Runs inside the runtime's start, before it is registered: nothing (HTTP, MCP, CLI, scheduled work, an Assistant round) can read a memory
 * until this has finished. A failure leaves the mark, so the next start tries again.
 */
export async function reapplyHomeRetention(home: string, memory: AgentMemoryCapability | undefined): Promise<void> {
  let items: ReturnType<typeof homeRetentionSince>;
  try {
    const pending = pendingHomeRetentionReapply(home);
    if (!pending) {
      removeOriginalsLater(home);
      return;
    }
    items = homeRetentionSince(home, pending.snapshot_created_at);
  } catch (error) {
    hostLog.warn("home", "retention_record_unreadable", error);
    throw errors.reapply_failed(UNREADABLE);
  }
  const failed: string[] = [];
  for (const item of items) {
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
  clearHomeRetentionReapply(home);
  removeOriginalsLater(home);
}
