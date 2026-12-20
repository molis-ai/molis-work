import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { agentErrors } from "../errors.js";
import type { StorageGuard, StorageWriteContext } from "@prologue/sdk";
import type { NodeHost } from "./prologue-node-kit.js";
import type { AgentSessionWriteObservation, AgentMemoryCapability, AgentMemoryExecutionControl, AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";

type StorageCommitInput = Parameters<NodeHost["storage"]["commit"]>[0];

/** Marks the storage that judges a start's board writes; only `prologueEffects` makes it, so the bare Node host's storage is not one. */
const JUDGED: unique symbol = Symbol("judged runtime storage");
type JudgedStorage = NodeHost["storage"] & { readonly [JUDGED]: true };
/** Runtime identity set backing `JUDGED` so even a copied object carrying the symbol is rejected by `createNodeRuntime` (S-18). */
const JUDGED_STORAGES = new WeakSet<NodeHost["storage"]>();
/** The Node host as the Runtime must be given it: its storage settles a refused start's board writes (S-18), so the mark is on the storage. */
export type RuntimeHost = Omit<NodeHost, "storage"> & { readonly storage: JudgedStorage };

/** Runtime brand guard (S-18): refuses any host whose storage was not created directly by `prologueEffects`. */
export function assertJudgedRuntimeHost(host: RuntimeHost | undefined): void {
  if (!host || !JUDGED_STORAGES.has(host.storage)) {
    throw agentErrors.delegation_invalid("Runtime requires the storage created by prologueEffects", { key: "common.error.invalid" });
  }
}

export interface PrologueEffects {
  /** For Work's own writes (the session index, boards, plugin operations): each is checked here, whole. */
  readonly host: NodeHost;
  /**
   * For the Runtime: `storageGuard` checks its writes, and this host only settles what the guard cannot see, the rows of a
   * start's board writes (which attempts it opened, and once it is refused whether a write is only its bookkeeping).
   */
  readonly runtimeHost: RuntimeHost;
  /** First-class SDK `ScopedStorage` guard observing logical unprefixed kinds (`sessions`, `memories`, `memory-candidates`). */
  readonly storageGuard: StorageGuard;
  call<T>(control: AgentMemoryExecutionControl, work: () => Promise<T>): Promise<T>;
  untilInputReceipt<T>(work: () => Promise<T>): Promise<T>;
  guardStorage<T>(control: AgentMemoryExecutionControl, work: () => Promise<T>): Promise<T>;
  memory<T>(control: AgentMemoryExecutionControl | undefined, work: () => Promise<T>): Promise<T>;
  start<T>(execution: AgentStartExecution | undefined, work: () => Promise<T>): Promise<T>;
  bindStart(execution: AgentStartExecution): () => void;
  /**
   * Marks the calling invocation's start as accepted once the SDK accepts the round (`startAgentRun`'s `onAccepted`): from
   * then on the round is the SDK's, and the submitting invocation's authority no longer reaches into it. The SDK finds a
   * session by the handle it issued, so the session itself is passed as given.
   */
  acceptance(): () => void;
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
  accepted(): boolean;
  /** SDK continuation returned its durable accepted Run; background work releases the submitting invocation. */
  accept(): void;
  detach<T>(work: () => T): T;
  bind(memory: AgentMemoryCapability, control: AgentMemoryExecutionControl): AgentMemoryCapability;
  observeMemoryWrites(): () => void;
  observeSessionWrites(ids: readonly string[]): AgentSessionWriteObservation;
  close(): void;
}

/** Per-invocation SDK commit checks; accepted runs detach from the start call before driving background work. */
export function prologueEffects(host: NodeHost): PrologueEffects {
  const observers = new Set<{ keys: ReadonlySet<string>; invalid: boolean; closed: boolean }>();
  const pending = new Map<string, number>();
  let closed = false;
  const observeSessionWrites = (ids: readonly string[]): AgentSessionWriteObservation => {
    if (closed) throw agentErrors.capability_unavailable("Session write observation is closed", { key: "common.error.invalid" });
    const observation = { keys: new Set(ids), invalid: ids.some(id => pending.has(id)), closed: false };
    observers.add(observation);
    return { assert_current() {
      if (closed || observation.closed || observation.invalid) throw agentErrors.memory_read_changed("The observed source session changed after preparation", { key: "common.error.conflict" });
    }, dispose() { observation.closed = true; observers.delete(observation); } };
  };
  // `start` marks a run start's frame; `refused` is set once that start's own authority said no. From then on only the SDK's
  // own bookkeeping of that refusal on the step's board still lands without asking again (`refusalOnly`; the third C-09
  // exception the user set on 2026-12-03): the attempt this start opened (`opened`) settled refused, its step back to
  // waiting, the continuation it claimed given back — each once (`kept`: `done` once written, `pending` while a batch carrying
  // it is in flight, given up again if that write fails), on that one step. Leaving the claim held would let a recovery run
  // the work by itself. Everything else meets the refusal again. A refusal whose bookkeeping does not fit (its reason not
  // one error code, say) writes nothing here: the attempt stays open on the board until the runtime's next recovery closes
  // it under the Host's own authority (`refused` with `DISPATCH_INTERRUPTED` before a Run was bound, `settled` with
  // `RUN_INTERRUPTED` after, the step back to `blocked`), so nothing is left for the refused caller to write.
  type Frame = { control: AgentMemoryExecutionControl; active: boolean; accepted: boolean; memory?: true; start?: true; refused?: true;
    opened?: Set<string>; kept?: { row: string; done: Set<string>; pending: Set<string> } };
  const calls = new AsyncLocalStorage<Frame>();
  const BOARDS = "taskboards";
  const boardsOnly = (kinds: readonly string[]) => kinds.length > 0 && kinds.every(kind => kind.slice(kind.lastIndexOf("~") + 1) === BOARDS);
  const refusedBoards = (kinds: readonly string[]) => calls.getStore()?.refused === true && boardsOnly(kinds);
  type Row = Record<string, unknown>;
  const json = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(bytes));
  /** A refusal's reason is one Prologue error code, nothing that could carry text. */
  const refusalCode = (code: unknown) => typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code);
  const without = (value: Row, ...keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  /**
   * The refused start's bookkeeping, and nothing more (SECURITY-INVARIANTS S-18, C-09): a board batch — its head and the one
   * step's cell — over exactly the stored rows (same versions, same metadata), where the head only counts one version on
   * and the step changes only by the SDK's refusal moves: the attempt this start opened settled `refused` with a code, the
   * step left `waiting` instead of `running`, the continuation it claimed given back `eligible` (at least one of them).
   * Only on the step whose attempt this start opened, once that attempt stands refused, and each move once for the
   * whole refusal. No text, no new step, no other row. A batch that fits holds its moves until its write is told
   * (`true` once written; a failed write gives them back).
   */
  const refusalOnly = async (frame: Frame, inputs: readonly StorageCommitInput[]): Promise<((written: boolean) => void) | undefined> => {
    if (inputs.length !== 2 || !boardsOnly(inputs.map(input => input.kind))) return undefined;
    const rows: Array<{ was: Row; now: Row }> = [];
    for (const input of inputs) {
      const record = await host.storage.get(input);
      if (!record || record.tombstoned || !record.hasSecureBody || input.secureBody === undefined || record.version !== input.expectedVersion
        || !isDeepStrictEqual(record.metadata, input.metadata)) return undefined;
      const was = json(await host.storage.readSecure(input)), now = json(input.secureBody);
      if (!was || typeof was !== "object" || !now || typeof now !== "object") return undefined;
      rows.push({ was: was as Row, now: now as Row });
    }
    const [head, cell] = rows as [{ was: Row; now: Row }, { was: Row; now: Row }];
    if (head.was.kind !== "board" || typeof head.was.version !== "number" || head.now.version !== head.was.version + 1
      || !isDeepStrictEqual(without(head.now, "version"), without(head.was, "version"))) return undefined;
    if (cell.was.kind !== "cell" || cell.was.board !== head.was.id || !isDeepStrictEqual(without(cell.now, "node"), without(cell.was, "node"))) return undefined;
    const was = cell.was.node as Row | undefined, now = cell.now.node as Row | undefined;
    if (!was || !now || now.changedAt !== head.now.version) return undefined;
    const moved = (key: string, allowed: (before: unknown, after: unknown) => boolean) => isDeepStrictEqual(was[key], now[key]) || allowed(was[key], now[key]);
    const settled = (before: unknown, after: unknown) => {
      if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return false;
      const changed = before.flatMap((one: Row, at) => isDeepStrictEqual(one, after[at]) ? [] : [[one, after[at] as Row] as const]);
      return changed.length === 1 && changed.every(([one, next]) => frame.opened?.has(one.id as string) === true
        && (one.state === "dispatching" || one.state === "running") && next.state === "refused"
        && typeof next.settledAtMs === "number" && isDeepStrictEqual(without(next, "state", "settledAtMs", "reason"), without(one, "state", "settledAtMs", "reason"))
        && (next.reason === undefined || isDeepStrictEqual(Object.keys(next.reason as Row), ["code"]) && refusalCode((next.reason as Row).code)));
    };
    const givenBack = (before: unknown, after: unknown) => {
      const one = before as Row | undefined;
      return one?.state === "claimed" && typeof one.revision === "number"
        && isDeepStrictEqual(after, { ...without(one, "claim", "reason"), revision: one.revision + 1, state: "eligible" });
    };
    // Only the step whose attempt this start opened, once that attempt stands refused, and none of this start's attempts still live.
    const own = ((now.attempts as Row[] | undefined) ?? []).filter(one => frame.opened?.has(one.id as string));
    if (!own.some(one => one.state === "refused") || own.some(one => one.state === "dispatching" || one.state === "running")) return undefined;
    // The first batch that fits names the one step for the whole refusal, whether or not its write then goes through: a
    // failed write gives back its moves, never the step, so a later batch cannot settle another step instead.
    const where = `${inputs[1]!.kind}/${inputs[1]!.id}`;
    if (frame.kept !== undefined && frame.kept.row !== where) return undefined;
    // At least one refusal move really happens, and none twice: a batch that only moves the version on, or repeats a move
    // already written (or in flight) for this refusal, is not bookkeeping, and is refused.
    const moves = ["attempts", "state", "continuation"].filter(key => !isDeepStrictEqual(was[key], now[key]));
    if (moves.length === 0 || moves.some(key => frame.kept?.done.has(key) || frame.kept?.pending.has(key))) return undefined;
    const fits = moved("attempts", settled) && moved("state", (before, after) => before === "running" && after === "waiting") && moved("continuation", givenBack)
      && isDeepStrictEqual(without(now, "attempts", "state", "continuation", "changedAt"), without(was, "attempts", "state", "continuation", "changedAt"));
    if (!fits) return undefined;
    const kept = frame.kept ??= { row: where, done: new Set(), pending: new Set() };
    for (const key of moves) kept.pending.add(key);
    return written => {
      for (const key of moves) {
        kept.pending.delete(key);
        if (written) kept.done.add(key);
      }
    };
  };
  /** The attempts a start's own board writes open (new on a step, dispatching or running), so its refusal can name them. */
  const opening = async (inputs: readonly StorageCommitInput[]): Promise<string[]> => {
    const ids: string[] = [];
    for (const input of inputs) {
      if (!boardsOnly([input.kind]) || input.secureBody === undefined) continue;
      const now = json(input.secureBody) as Row | null;
      const attempts = (now?.kind === "cell" ? (now.node as Row | undefined)?.attempts : undefined) as Row[] | undefined;
      if (!Array.isArray(attempts)) continue;
      const record = await host.storage.get(input);
      const was = record && !record.tombstoned && record.hasSecureBody ? json(await host.storage.readSecure(input)) as Row | null : null;
      const before = new Set((((was?.node as Row | undefined)?.attempts as Row[] | undefined) ?? []).map(one => one.id));
      for (const one of attempts) {
        if (typeof one.id === "string" && !before.has(one.id) && (one.state === "dispatching" || one.state === "running")) ids.push(one.id);
      }
    }
    return ids;
  };
  let memoryWrites = 0, writingMemory = 0;
  const isMemoryKind = (kind: string) => kind === "memories" || kind === "memory-candidates";
  const observeMemoryWrites = () => {
    const observed = memoryWrites;
    const unchanged = () => {
      if (writingMemory !== 0 || memoryWrites !== observed)
        throw agentErrors.memory_read_changed("Memory was written during the pinned read", { key: "common.error.conflict" });
    };
    unchanged(); return unchanged;
  };
  const beforeEffect = async () => {
    const frame = calls.getStore();
    if (!frame?.active) return;
    try { await frame.control.beforeEffect(); } catch (error) { if (frame.start) frame.refused = true; throw error; }
  };
  const assertCurrent = () => {
    const frame = calls.getStore();
    if (!frame?.active) return;
    try { requireSynchronous(frame.control.assert_current(), "The final authorization check must be synchronous"); } catch (error) { if (frame.start) frame.refused = true; throw error; }
  };
  const memoryTrackers = new WeakMap<StorageWriteContext, () => void>();
  const storageGuard: StorageGuard = {
    onWriteStart(context) {
      const hasSession = context.entries.some(entry => entry.kind === "sessions");
      const hasMemory = context.entries.some(entry => isMemoryKind(entry.kind));
      if (!hasSession && !hasMemory) return undefined;
      const sessionIds = hasSession ? new Set(context.entries.filter(entry => entry.kind === "sessions").map(entry => entry.id)) : undefined;
      if (sessionIds) {
        for (const id of sessionIds) pending.set(id, (pending.get(id) ?? 0) + 1);
        for (const observation of observers) if ([...sessionIds].some(id => observation.keys.has(id))) observation.invalid = true;
      }
      let trackedMemory = false;
      if (hasMemory) {
        memoryTrackers.set(context, () => {
          if (trackedMemory) return;
          trackedMemory = true;
          memoryWrites++;
          writingMemory++;
        });
      }
      return () => {
        if (sessionIds) {
          for (const id of sessionIds) {
            const count = pending.get(id)! - 1;
            if (count) pending.set(id, count); else pending.delete(id);
          }
        }
        if (trackedMemory) { writingMemory--; memoryWrites++; }
      };
    },
    beforeWrite(context) {
      const frame = calls.getStore();
      const trackMemory = memoryTrackers.get(context);
      if (!frame?.active) return trackMemory ? () => { trackMemory(); } : undefined;
      // A refused start's board commit is judged whole where its rows are visible (`commitRuntime`, `refusalOnly`);
      // its removals, purges and discards carry no rows to judge and meet the start's authority here like any other write.
      if ((context.operation === "commit" || context.operation === "commitBatch") && refusedBoards(context.entries.map(entry => entry.kind))) return undefined;
      // Only Memory's put/remove follows its canonical authorization without reopening an asynchronous window.
      if (frame.memory && (context.operation === "commit" || context.operation === "remove")) {
        assertCurrent();
        return () => { assertCurrent(); trackMemory?.(); };
      }
      return beforeEffect().then(() => () => { assertCurrent(); trackMemory?.(); });
    },
  };
  const commitApp = <T>(write: () => Promise<T>, inputs?: readonly StorageCommitInput[]): Promise<T> => {
    const frame = calls.getStore();
    if (!frame?.active) return write();
    return (async () => {
      const keep = frame.refused && inputs !== undefined ? await refusalOnly(frame, inputs) : undefined;
      if (keep) {
        let written = false;
        try {
          const result = await write();
          written = true;
          return result;
        } finally { keep(written); }
      }
      // What the write opens is read first: nothing is awaited between the last check and the write.
      const opened = frame.start && inputs !== undefined ? await opening(inputs) : [];
      await beforeEffect();
      assertCurrent();
      const written = await write();
      noteOpened(frame, opened);
      return written;
    })();
  };
  const noteOpened = (frame: Frame, opened: readonly string[]) => {
    if (opened.length === 0) return;
    frame.opened ??= new Set();
    for (const id of opened) frame.opened.add(id);
  };
  /**
   * The Runtime's board writes in a start. `storageGuard` has already checked one that is not refused, with its fence
   * inside the write; here only the attempts it opens are noted. A refused start's board write passes the guard
   * unchecked, because the guard sees no rows: here it lands only as that refusal's bookkeeping (`refusalOnly`), and
   * anything else meets the start's authority again, as every other write of a refused start does.
   */
  const commitRuntime = <T>(write: () => Promise<T>, inputs: readonly StorageCommitInput[]): Promise<T> => {
    const frame = calls.getStore();
    if (!frame?.active || !frame.start || !boardsOnly(inputs.map(input => input.kind))) return write();
    return (async () => {
      if (frame.refused) {
        const keep = await refusalOnly(frame, inputs);
        if (!keep) {
          await beforeEffect();
          assertCurrent();
          return write();
        }
        let written = false;
        try {
          const result = await write();
          written = true;
          return result;
        } finally { keep(written); }
      }
      const opened = await opening(inputs);
      const written = await write();
      noteOpened(frame, opened);
      return written;
    })();
  };
  const runtimeStorage: JudgedStorage = {
    [JUDGED]: true,
    ...(host.storage.observations === undefined ? {} : { observations: host.storage.observations.bind(host.storage) }),
    get: input => host.storage.get(input), list: input => host.storage.list(input), readSecure: input => host.storage.readSecure(input),
    remove: input => host.storage.remove(input), purge: input => host.storage.purge(input), discard: input => host.storage.discard(input),
    commit: input => commitRuntime(() => host.storage.commit(input), [input]),
    commitBatch: inputs => commitRuntime(() => host.storage.commitBatch(inputs), inputs),
    ...(host.storage.commitGuarded === undefined ? {} : {
      commitGuarded: (inputs, check) => commitRuntime(() => host.storage.commitGuarded!(inputs, check), inputs),
    }),
  };
  JUDGED_STORAGES.add(runtimeStorage);
  const storage: NodeHost["storage"] = {
    ...(host.storage.observations === undefined ? {} : { observations: host.storage.observations.bind(host.storage) }),
    get: input => host.storage.get(input), list: input => host.storage.list(input), readSecure: input => host.storage.readSecure(input),
    commit: input => commitApp(() => host.storage.commit(input), [input]),
    commitBatch: inputs => commitApp(() => host.storage.commitBatch(inputs), inputs),
    ...(host.storage.commitGuarded === undefined ? {} : {
      commitGuarded: (inputs, check) => commitApp(() => host.storage.commitGuarded!(inputs, check)),
    }),
    remove: input => commitApp(() => host.storage.remove(input)),
    purge: input => commitApp(() => host.storage.purge(input)),
    discard: input => commitApp(() => host.storage.discard(input)),
  };
  const wrap = <T extends object>(target: T, control: AgentMemoryExecutionControl): T => new Proxy(target, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key);
      if (key === "candidates" && value && typeof value === "object") return wrap(value, control);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => calls.run({ control, active: true, accepted: false }, () => Reflect.apply(value, object, args));
    },
  });
  const call = <T>(control: AgentMemoryExecutionControl, work: () => Promise<T>): Promise<T> => {
    const frame = { control, active: true, accepted: false };
    return calls.run(frame, work);
  };
  // The SDK's progress writer can keep draining Run events after acknowledging an input. Guard the input's
  // commit through its receipt, then release only this writer's frame, leaving the enclosing invocation guarded.
  const untilInputReceipt = async <T>(work: () => Promise<T>): Promise<T> => {
    const caller = calls.getStore();
    if (!caller?.active) return work();
    const frame = { control: caller.control, active: true, accepted: false };
    try { return await calls.run(frame, work); } finally { frame.active = false; }
  };
  const guardStorage = <T>(control: AgentMemoryExecutionControl, work: () => Promise<T>): Promise<T> => {
    const enclosing = calls.getStore();
    if (!enclosing?.active) return call(control, work);
    return call({
      beforeEffect: async () => { await calls.run(enclosing, beforeEffect); await control.beforeEffect(); },
      assert_current: () => { calls.run(enclosing, assertCurrent); requireSynchronous(control.assert_current()); },
    }, work);
  };
  const memory = <T>(control: AgentMemoryExecutionControl | undefined, work: () => Promise<T>): Promise<T> => {
    const inherited = calls.getStore(), original = control ?? (inherited?.active ? inherited.control : undefined);
    if (!original) return work();
    // Every facade invocation owns its frame; a nested ordinary call never inherits the Memory marker.
    return calls.run({ control: original, active: true, accepted: false, memory: true }, work);
  };
  const start = <T>(execution: AgentStartExecution | undefined, work: () => Promise<T>): Promise<T> => {
    if (!execution?.beforeStart && !execution?.assertBeforeStart && !execution?.delegation) {
      const inherited = calls.getStore();
      return inherited?.active && inherited.memory ? call(inherited.control, work) : work();
    }
    const frame: Frame = { control: { beforeEffect: () => execution.beforeStart?.(), assert_current: () => execution.assertBeforeStart?.() }, active: true, accepted: false, start: true };
    return calls.run(frame, work);
  };
  const bindStart = (execution: AgentStartExecution) => {
    const frame = calls.getStore();
    if (!frame || !frame.active) throw new Error("Run start authority is missing");
    const before = frame.control;
    frame.control = { beforeEffect: () => execution.beforeStart?.(), assert_current: () => execution.assertBeforeStart?.() };
    return () => { frame.control = before; };
  };
  const acceptance = () => {
    const frame = calls.getStore();
    return () => { if (frame) { frame.accepted = true; frame.active = false; } };
  };
  return { observeSessionWrites, close() { closed = true; for (const observation of observers) observation.closed = true; observers.clear(); }, host: { ...host, storage }, runtimeHost: { ...host, storage: runtimeStorage }, storageGuard, call, untilInputReceipt, guardStorage, memory, start, bindStart, acceptance, beforeEffect, assertCurrent, observeMemoryWrites, accepted: () => calls.getStore()?.accepted ?? false,
    accept() { const frame = calls.getStore(); if (frame) { frame.accepted = true; frame.active = false; } },
    detach: <T>(work: () => T) => calls.exit(work), bind: (memory: AgentMemoryCapability, control: AgentMemoryExecutionControl) => wrap(memory, control) };
}
