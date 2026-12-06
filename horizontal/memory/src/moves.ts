import type { MemoryChangeRecord, MemoryChangeRequest, MemoryChangeResult, MemoryLedgerPort, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller } from "./service.js";
import type { MemoryBackendPort } from "./backend.js";
import { MemoryOperations, type MemoryPurgeTarget } from "./operations.js";
import type { MemoryPreferences } from "./preferences.js";
import type { Located, MemoryScopeCommands } from "./scope-commands.js";
import { fromEntryMeta, toEntryMeta } from "./facts.js";
import { memoryErrors } from "./errors.js";
import { assertManagedMemorySession } from "./classification.js";
import { placeOf } from "./places.js";
import { changeView } from "./shapes.js";

interface Ports {
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  operations: MemoryOperations;
  scopes: MemoryScopeCommands;
  preferences: MemoryPreferences;
  date(at: string): string;
  bindTarget?(target: { scope: MemoryScope; owner: string; project: string | null }): void;
  /** `movedTo`: the source copy of a move, whose earlier changes then say where it went. */
  purge(caller: MemoryCaller, target: MemoryPurgeTarget, version: number, movedTo: "personal" | "project" | undefined): Promise<void>;
  record(caller: MemoryCaller, target: Located, kind: "move" | "erase"): MemoryChangeRecord;
}

/** What replaces a passage the person had erased: the same everywhere, so it says nothing about what was there. */
export const ERASED_MARK = "••••";

/**
 * A memory that leaves its old copy behind: a move to the other scope, or an erasure (user decision 61) that keeps the memory without a
 * passage in it. Both write the successor under one creation identity, then purge the original, its earlier versions and every ledger copy
 * of it (`MemoryLedgerPort.forget`), so the moved or erased text is found nowhere but in the successor.
 */
export class MemoryMoves {
  constructor(private readonly ports: Ports) {}

  async change(caller: MemoryCaller, request: MemoryChangeRequest): Promise<MemoryChangeResult> {
    const to = request.to;
    if (to !== "personal" && to !== "project") throw memoryErrors.invalid("只能改为个人记忆或项目记忆");
    return this.replace(caller, request, "move", source => {
      if (source.scope === to) throw memoryErrors.invalid(to === "project" ? "它已经是项目记忆" : "它已经是个人记忆");
      return { ...placeOf(caller, to), moved: true };
    });
  }

  /** Takes `passage` out of one memory, its evidence and its origin; nothing else about it changes. */
  async erase(caller: MemoryCaller, request: MemoryChangeRequest): Promise<MemoryChangeResult> {
    const passage = request.passage?.trim() ?? "";
    if (!passage || passage === ERASED_MARK) throw memoryErrors.invalid("要抹掉哪段内容？请给出记忆里的原文");
    return this.replace(caller, request, "erase", source => {
      if ("meta" in source && !source.entry.text.includes(passage)) throw memoryErrors.invalid("这条记忆里没有这段内容，什么也没抹掉");
      return { scope: source.scope, owner: source.owner, project: "meta" in source ? source.project ?? null : source.scope === "project" ? source.owner : null, moved: false };
    }, text => text.split(passage).join(ERASED_MARK));
  }

  private async replace(caller: MemoryCaller, request: MemoryChangeRequest, kind: "move" | "erase",
    destinationOf: (source: Located | MemoryPurgeTarget) => { scope: MemoryScope; owner: string; project: string | null; moved: boolean },
    rewrite: (text: string) => string = text => text): Promise<MemoryChangeResult> {
    const { operations, scopes, preferences, ledger } = this.ports;
    // The erase's own save and purge say what they are, so the memory policy lets them through for this caller (`AgentMemoryCaller.change`).
    if (kind === "erase") caller = { ...caller, change: "erase" };
    const located = await scopes.find(caller, request.memory_id).catch(error => {
      if ((error as { code?: string }).code !== "memory.not_found") throw error;
      return undefined;
    });
    let source: MemoryPurgeTarget;
    if (located) assertManagedMemorySession(caller, located.entry.meta);
    if (located) {
      const previous = operations.find(caller, `change:${request.memory_id}`);
      if (request.expected_version !== undefined && request.expected_version !== located.entry.version && !previous)
        throw memoryErrors.conflict("记忆已变化，请重新查看后再决定");
      source = located;
    } else source = operations.purgeRecovery(caller, request.memory_id, `change:${request.memory_id}`, kind,
      scopes.scopesFor(caller, undefined, true), request.expected_version);
    const target = destinationOf(located ?? source), to = target.scope;
    this.ports.bindTarget?.({ scope: source.scope, owner: source.owner, project: source.scope === "project" ? source.owner : located?.project ?? null });
    const stamp = located ? operations.begin(caller, `change:${request.memory_id}`, { kind, scope: source.scope, owner: source.owner,
      memory_id: request.memory_id, expected_version: request.expected_version ?? located.entry.version, original_state: located.meta.state })
      : operations.find(caller, `change:${request.memory_id}`)!;
    if (request.expected_version !== undefined && request.expected_version !== stamp.expected_version
      || located && located.entry.version !== stamp.expected_version)
      throw memoryErrors.conflict("重试不能改变原先确认的记忆版本");
    const previous = operations.find(caller, `${kind}-create`);
    if (!located && !previous) throw memoryErrors.conflict("原操作缺少新记忆的创建身份，不能重建");
    const move = previous ?? operations.begin(caller, `${kind}-create`, { kind: "append", scope: to, owner: target.owner });
    if (move.kind !== "append" || move.scope !== to || move.owner !== target.owner || move.phase === "closed")
      throw memoryErrors.conflict("原操作的新记忆已关闭或与本次不一致");
    let destination: Located | undefined;
    // From here an erase has (or may have) written its cleaned copy while the original, passage and all, is still there until the purge
    // below finishes: a stop or failure in between is said as exactly that, never as an ordinary error the person could read as "not done".
    const unfinished = (error: unknown): never => {
      if (kind !== "erase") throw error;
      throw memoryErrors.unavailable("抹掉没有做完：原来那条记忆（还带着这段内容）还在，抹掉后的新一条可能已经存好。请用同一个操作再试一次把它做完，或到记忆设置里删掉原来那条",
        { operation_id: caller.operation_id, erase: "incomplete", original_memory_id: request.memory_id,
          ...(destination ? { memory_id: destination.entry.memory_id } : {}), cause: (error as { code?: unknown } | null)?.code ?? null });
    };
    try {
    if (move.result?.memory_id) {
      const found = (await scopes.located(caller, to, target.owner)).find(item => item.entry.memory_id === move.result!.memory_id);
      if (!found || found.entry.version !== move.result.version) throw memoryErrors.conflict("移动目标已有变化，不能把后来版本当成原移动结果");
      destination = found;
    } else {
      if (!located) throw memoryErrors.conflict("原移动缺少目标创建回执，源记忆已不可用；请核对现有目标，本操作不能自动继续");
      preferences.assertEnabled(caller.actor_id, { ...source, project: located.project ?? caller.project_id });
      preferences.assertEnabled(caller.actor_id, target);
      destination = await this.create(caller, located, target, stamp.at, move.operation_id, kind, rewrite);
      caller.signal?.throwIfAborted();
      const created = destination;
      ledger.transaction(() => {
        operations.committed(caller, move, { memory_id: created.entry.memory_id, version: created.entry.version });
        ledger.addRevision(created.entry.memory_id, { version: created.entry.version,
          change: "created", by: "person", at: stamp.at });
      });
    }
    await this.ports.purge(caller, source, stamp.expected_version!, target.moved ? to as "personal" | "project" : undefined);
    } catch (error) { unfinished(error); }
    caller.signal?.throwIfAborted();
    const change = this.ports.record(caller, destination!, kind);
    return { memory: scopes.item(destination!), change: changeView(change) };
  }

  private async create(caller: MemoryCaller, original: Located, target: { scope: MemoryScope; owner: string; project: string | null }, at: string, operation_id: string,
    kind: "move" | "erase", rewrite: (text: string) => string): Promise<Located> {
    const { scope, owner } = target, date = this.ports.date(at), backend = this.ports.backend.withCaller(caller);
    const origin = kind === "erase" ? rewrite(original.entry.origin) : scope === "personal" ? `${date} · 由项目记忆改为个人记忆` : `${date} · 由个人记忆改为项目记忆`;
    const evidence = kind === "move" && scope === "personal" ? original.meta.evidence.filter(item => item.kind === "said") : original.meta.evidence;
    const moved = { ...original.meta, evidence: evidence.map(item => item.text === undefined ? item : { ...item, text: rewrite(item.text) }) };
    let entry = await backend.write({ scope, owner, text: rewrite(original.entry.text), origin, tags: [moved.source, moved.kind],
      meta: toEntryMeta(moved, original.entry.meta), operation_id, ...(caller.signal ? { signal: caller.signal } : {}) });
    // An append replay can return a later edit. It must never be recorded as the original creation.
    if (entry.version !== 1 && !this.ports.operations.find(caller, `${kind}-${moved.state}:${entry.memory_id}`))
      throw memoryErrors.conflict("新记忆已有后来版本，不能补造创建历史");
    if (moved.state !== "active") {
      const input = { scope, owner, memory_id: entry.memory_id,
        ...this.ports.operations.formal(caller, { scope, owner, entry }, `${kind}-${moved.state}`), reason: moved.state_reason ?? "person" };
      entry = await backend.disable(input);
    }
    const meta = fromEntryMeta({ ...entry, scope, owner });
    if (!meta || meta.state !== moved.state) throw memoryErrors.conflict("新记忆的状态与原决定不一致");
    return { scope, owner, entry, meta, project: target.project };
  }
}
