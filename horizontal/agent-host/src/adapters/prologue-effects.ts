import { requireSynchronous, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { agentErrors } from "../errors.js";
import type { StorageGuard, StorageWriteContext, ModelEvent, PrologueErrorCode, ModelRequestObserved } from "@prologue/sdk";
import type { NodeHost, PrologueModelConfiguration } from "./prologue-node-kit.js";
import type { AgentSessionWriteObservation, AgentMemoryCapability, AgentMemoryExecutionControl, AgentStartExecution, AgentRoundSkill, AgentRunRef, AgentRunView, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MODEL_PROVIDER_REASONS } from "@molis-ai/molis-work-contracts/services/models";
import type { ObservationDetail, ObservationFailureClass, ObservationEvidenceInput, ObservationSubject, ObservationFactInput, ObservationOutcome, ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import { modelFailureReason, type ModelFailureFacts, type PrologueUsageReceipt, promptIncludesCache } from "../inference.js";
import { skillRefKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { actionToolRefs } from "./prologue-action-tools.js";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import type { PrologueEvent } from "./prologue-stream.js";

type StorageCommitInput = Parameters<NodeHost["storage"]["commit"]>[0];

/** Marks the storage that judges a start's board writes; only `prologueEffects` makes it, so the bare Node host's storage is not one. */
const JUDGED: unique symbol = Symbol("judged runtime storage");

type JudgedStorage = NodeHost["storage"] & { readonly [JUDGED]: true };

/** Runtime identity set backing `JUDGED` so even a copied object carrying the symbol is rejected by `createNodeRuntime` (S-18). */
const JUDGED_STORAGES = new WeakSet<NodeHost["storage"]>();

/** The Node host as the Runtime must be given it: its storage settles a refused start's board writes (S-18), so the mark is on the storage. */
type RuntimeHost = Omit<NodeHost, "storage"> & { readonly storage: JudgedStorage };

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

/** Why a kind of runtime event makes no work record. */
interface NotRecorded { readonly not_recorded: string }

const not = <const Reason extends string>(not_recorded: Reason): { readonly not_recorded: Reason } => ({ not_recorded });

/**
 * Every kind of event the runtime can send of a round, and whether the round's work records keep it (63-1). The list is the SDK's own type: a
 * runtime with a new kind of event does not compile here until someone decides what becomes of it, so none is ever dropped unnoticed. The
 * recorder has exactly one handler for each `recorded` kind (`prologue-run-observation.ts`).
 */
export const RUN_EVENT_RECORDING = {
  prompt: "recorded",
  "text-delta": "recorded",
  "reasoning-delta": "recorded",
  "tool-call": "recorded",
  "tool-result": "recorded",
  "usage-recorded": "recorded",
  "compaction-usage-recorded": "recorded",
  "compaction-started": "recorded",
  compacted: "recorded",
  "compaction-skipped": "recorded",
  "compaction-failed": "recorded",
  "compaction-cancelled": "recorded",
  "memory-recalled": "recorded",
  "memory-context": "recorded",
  "context-truncated": "recorded",
  "history-projected": "recorded",
  "steer-applied": "recorded",
  "steer-read": "recorded",
  "steer-withdrawn": "recorded",
  "awaiting-approval": "recorded",
  "awaiting-input": "recorded",
  "pending-settled": "recorded",
  "pending-expired": "recorded",
  "pending-cancelled": "recorded",
  "retry-waiting": "recorded",
  fallback: "recorded",
  "model-switched": "recorded",
  "model-response-repair": "recorded",
  "repeat-noticed": "recorded",
  "inbound-flagged": "recorded",
  tripped: "recorded",
  "effect-unknown": "recorded",
  "turn-changes": "recorded",
  "subagent-started": "recorded",
  "subagent-ended": "recorded",
  "handed-off": "recorded",
  "objective-checked": "recorded",
  "agent-control": "recorded",
  "run-recovered": "recorded",
  completed: "recorded",
  failed: "recorded",
  cancelled: "recorded",
  // The running snapshot of a call whose final receipt is `usage-recorded`; counting it too would charge the call twice.
  usage: not("preview_of_the_receipt"),
  // The model the provider says it was is on the call's own receipt (`reported_model`).
  "model-reported": not("kept_by_the_receipt"),
  // Which of the opening texts and memories are said this time: the round's start lists them, and recall has a record of its own.
  "opening-told": not("kept_by_the_round_start"),
  // A nudge of the runtime's own to the model: what it is about has an event of its own (the goal's check, the repeat, the cut answer).
  "runtime-said": not("kept_by_the_event_it_follows"),
  // What the tool gave back, with the same call number, is the record.
  "tools-found": not("kept_by_the_tool_result"),
  "command-receipt": not("kept_by_the_tool_result"),
  // Skills reach a round through the platform's catalog, which records each stage itself (`skill-catalog.ts`).
  "skill-invoked": not("kept_by_the_skill_catalog"),
  // Drawn while something runs; what it came to is the tool's result.
  "tool-generation": not("display_only"),
  "command-progress": not("display_only"),
  // The model's own list says what it plans, and decides and proves nothing.
  "todo-changed": not("display_only"),
  // A frame the runtime itself did not understand: it keeps the frame, and there is no fact to state.
  unknown: not("not_understood_by_the_runtime"),
} as const satisfies Readonly<Record<ModelEvent["type"], "recorded" | NotRecorded>>;

export type RecordedRunEvent = { [Type in keyof typeof RUN_EVENT_RECORDING]: (typeof RUN_EVENT_RECORDING)[Type] extends "recorded" ? Type : never }[keyof typeof RUN_EVENT_RECORDING];

/** The sort of each runtime code a tool or a round commonly ends on. The table is of codes, never of words; one not here is `unclassified`. */
const RUNTIME_CLASSES: Readonly<Partial<Record<PrologueErrorCode, ObservationFailureClass>>> = {
  TOOL_ARGUMENTS_INVALID: "invalid", PATCH_APPLY_FAILED: "invalid", UI_ACTION_INVALID: "invalid", MCP_PROMPT_ARGUMENTS_INVALID: "invalid",
  AGENT_TOOL_NOT_ALLOWED: "forbidden", POLICY_DENIED: "forbidden", COMMAND_DENIED: "forbidden", EFFECT_NOT_AUTHORIZED: "forbidden", ROOT_PATH_DENIED: "forbidden",
  ROOT_PATH_PROTECTED: "forbidden", WORKSPACE_NOT_TRUSTED: "forbidden", WORKSPACE_SECRET_DETECTED: "forbidden", NETWORK_TARGET_DENIED: "forbidden",
  NETWORK_CHANNEL_DENIED: "forbidden", UI_ACTION_DENIED: "forbidden", UI_OBSERVATION_DENIED: "forbidden", MEMORY_SCOPE_DENIED: "forbidden", TASKBOARD_ACCESS_DENIED: "forbidden",
  TOOL_UNKNOWN: "not_found", HOST_CAPABILITY_MISSING: "not_found", ROOT_NOT_FOUND: "not_found", SUBAGENT_NOT_FOUND: "not_found", MEMORY_NOT_FOUND: "not_found",
  PATCH_BASE_CHANGED: "conflict", WORKSPACE_NOT_OBSERVED: "conflict", UI_OBSERVATION_STALE: "conflict", TASKBOARD_STALE_GENERATION: "conflict", TASKBOARD_CONFLICT: "conflict",
  WORKSPACE_TOO_LARGE: "too_large", RESOURCE_LIMIT_EXCEEDED: "too_large", MCP_RESOURCE_TOO_LARGE: "too_large",
  TOOL_TIMEOUT: "timeout", HOOK_TIMED_OUT: "timeout",
  CANCELLED: "cancelled", RUN_INTERRUPTED: "cancelled",
  TOOL_UNAVAILABLE: "unavailable", MCP_NOT_CONNECTED: "unavailable", STORAGE_UNAVAILABLE: "unavailable", RESOURCE_CAPACITY_FULL: "unavailable", EFFECT_PAUSED_FOR_RECONCILE: "unavailable",
  MCP_CALL_FAILED: "upstream",
  TOOL_FAILED: "internal", COMMAND_FAILED: "internal", GUARDRAIL_FAILED: "internal",
  // It was sent and its answer was lost: saying only "failed" would invite doing it again.
  EFFECT_RECONCILE_REQUIRED: "outcome_unknown", STORAGE_RECONCILE_REQUIRED: "outcome_unknown",
};

/** What sort of failure a runtime's, a model's or the platform's structured code is. Never read from a message. */
export function runtimeFailureClass(code: string, facts?: ModelFailureFacts): ObservationFailureClass {
  const model = modelFailureReason(code, facts);
  if (model) return MODEL_PROVIDER_REASONS[model];
  return (Object.hasOwn(RUNTIME_CLASSES, code) ? RUNTIME_CLASSES[code as PrologueErrorCode] : undefined) ?? platformErrorKind(code) ?? "unclassified";
}

/** A receipt's numbers with where each came from: one the provider never gave is `unknown` and has no number, not a zero. */
export function usageFactDetail(receipt: PrologueUsageReceipt): ObservationDetail {
  const detail: Record<string, number | string | boolean> = {};
  for (const [key, count] of [["input_tokens", receipt.input], ["output_tokens", receipt.output], ["cache_read_tokens", receipt.cacheRead], ["cache_write_tokens", receipt.cacheWrite]] as const) {
    detail[`${key}_source`] = count.source;
    if (count.source !== "unknown" && count.tokens !== undefined) detail[key] = count.tokens;
  }
  if (receipt.promptIncludesCache !== undefined) detail.prompt_includes_cache = receipt.promptIncludesCache;
  const { cost } = receipt;
  detail.cost_source = cost.source;
  if (cost.source !== "unknown" && cost.amount !== undefined && cost.currency) { detail.cost = cost.amount; detail.currency = cost.currency; }
  return detail;
}

const text = (role: string, body: string, media_type = "text/plain"): ObservationEvidenceInput => ({ role, ref: { kind: "content", media_type, text: body } });

const kept = (role: string): ObservationEvidenceInput => ({ role, ref: { kind: "missing", reason: "by_rule" } });

/** The Assistant's fixed tools that call the action their input names; its other fixed tools look things up, offer or talk. */
export const CALLING_TOOLS: ReadonlySet<string> = new Set([GATEWAY_TOOLS.read, GATEWAY_TOOLS.change, GATEWAY_TOOLS.direct]);

const PROVIDER_ID_LIMIT = 512;

/** The action a gateway tool was asked to call, where what the model wrote is an identity at all: what was asked for, not proof that it was called. */
function askedFor(input: Record<string, unknown> | undefined): ObservationDetail {
  const { provider_id, capability_id } = input ?? {};
  // Match `packages/contracts/src/platform/actions.ts` provider ids (`system.connectors#mcp:<id>`, `<plugin>#mcp:<id>`): non-empty printable, no whitespace or control chars.
  const isProvider = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= PROVIDER_ID_LIMIT && !/[\s\p{Cc}]/u.test(value);
  const isCapability = (value: unknown): value is string => typeof value === "string" && value.length <= PROVIDER_ID_LIMIT && /^[\w.:-]+$/u.test(value);
  return isProvider(provider_id) && isCapability(capability_id) ? { provider_id, capability_id } : {};
}

/** A code and its sort, and never the message (S-18). */
const failed = (code: string | undefined): ObservationDetail => code === undefined ? {} : { code, failure_class: runtimeFailureClass(code) };

/**
 * What one Agent round did, as work records (specs/observation-collection/contract-design.md §4, design §4「各类 AI」): the start with the
 * versions in force and the task, the prompt and Skill bodies it was sent, messages the person added while it ran, each model reply (its text and any reasoning the model
 * reported, folded per model call), the tools it used, usage with its model, compaction, memory recall, guardrails, waits and the end.
 * An action tool's input and result are the action exit's record of the same call; here it is only linked, never stored twice: both carry
 * the round's run and the tool call's number. Each request the round's loop sent is kept as the runtime handed it to the Host (`request`):
 * what the model actually received, joined to its usage by the model call's id. A compaction summary's request and an image a reply returned
 * are not among them (by rule). Which events are kept at all is `RUN_EVENT_RECORDING`.
 */
/** What the round was sent at its start, as the Host froze it: the task, each prompt body, each Skill's body and each text material. */
export interface RunObservationStart {
  readonly task: string;
  readonly prompts: readonly { readonly prompt_id: string; readonly body: string }[];
  readonly skills: readonly AgentRoundSkill[];
  /** Skills offered to the round at start (role skills / catalog offers), emitted with `run_id` once the run exists. */
  readonly offered_skills?: readonly Pick<AgentRoundSkill, "ref">[];
  readonly materials: readonly AgentTextMaterial[];
}

/** A round's two ways in: the events it streams, and each model request it sent. */
export interface RoundObserver {
  readonly event: (event: PrologueEvent) => void;
  /** `parent`: the run that dispatched the subagent which sent it; absent for the round's own request. */
  readonly request: (request: ModelRequestObserved, parent?: string) => void;
}

// Observation subjects use the same owner/skill key as the definitions catalog.
const skillSubject = ({ ref }: Pick<AgentRoundSkill, "ref">) => ({ id: skillRefKey(ref) });

/** An error page is an answer too: the request was sent and refused, so what the Host saw is not a success. */
function requestOutcome(request: ModelRequestObserved): ObservationOutcome {
  if (request.status === "not-dispatched") return "no_action";
  if (request.status === "dispatched-or-unknown") return "unknown";
  return request.httpStatus !== undefined && request.httpStatus >= 400 ? "failed" : "succeeded";
}

const SUBAGENT_END: Readonly<Record<string, ObservationOutcome>> = { completed: "succeeded", failed: "failed", cancelled: "cancelled" };

const CONTEXT_OUTCOME = { "not-dispatched": "no_action", "dispatched-or-unknown": "unknown", "response-observed": "succeeded" } as const satisfies Record<string, ObservationOutcome>;

/** The runtime's own check of a standing objective: a word about the round, never proof that the work was delivered. */
const OBJECTIVE_OUTCOME = { met: "succeeded", stalled: "failed", park: "waiting", continue: "no_action" } as const satisfies Record<string, ObservationOutcome>;

/** An interrupted round was closed by the person after checking: how many operations it had left, and of how many the outcome stays unknown. */
const recoveredFact = (event: ModelEvent & { readonly type: "run-recovered" }): Omit<ObservationFactInput, "work" | "subjects"> => ({
  fact: "agent.run", outcome: "succeeded", stage: "recovered", occurred_at: new Date(event.atMs).toISOString(),
  detail: { operations: event.operations.length, unknown_operations: event.operations.filter(operation => operation.outcome === "unknown").length, questions: event.questions?.length ?? 0 },
  evidence: event.operations.length ? [text("operations", JSON.stringify(event.operations.map(({ effect_id, kind, outcome }) => ({ effect_id, kind, outcome }))), "application/json")] : [],
});

/**
 * Close the records of a round whose Host stopped in the middle of it. Nobody follows such a round, so its recovery and its end are read from
 * the ledger once the person closed it; what it did before is on record already, and nothing of it is written again.
 */
export function recordRecoveredRun(recorder: ObservationRecorder, ref: AgentRunRef, events: readonly ModelEvent[]): void {
  const latest = [...events].reverse(), recovered = latest.find(event => event.type === "run-recovered"), failure = latest.find(event => event.type === "failed");
  const work = { run_id: ref.run_id }, subjects = [{ kind: "agent_session", id: ref.session_id }];
  if (recovered) recorder.record({ ...recoveredFact(recovered), work, subjects });
  if (failure) recorder.record({ fact: "agent.run", outcome: "failed", stage: "ended", work, subjects, detail: failed(failure.error.code) });
}

/** Compacting a conversation between its rounds, as work records: what it cost and how it ended. It belongs to the conversation, not to a round. */
export function recordIdleCompaction(recorder: ObservationRecorder | undefined, session_id: string, model: { provider: string; model_id: string },
  outcome: "compacted" | "nothing" | "failed", receipts: readonly { callId: string; receipt: PrologueUsageReceipt }[], code?: string): void {
  if (!recorder) return;
  const subjects = [{ kind: "agent_session", id: session_id }];
  for (const { callId, receipt } of receipts) {
    const detail = usageFactDetail(receipt);
    recorder.record({ fact: "agent.usage", outcome: "succeeded", stage: "compaction", subjects, conditions: { model },
      detail: { ...detail, ...(detail.prompt_includes_cache === undefined ? { prompt_includes_cache: promptIncludesCache(model.provider) } : {}), model_call_id: callId } });
  }
  recorder.record({ fact: "agent.compaction", outcome: outcome === "compacted" ? "succeeded" : outcome === "nothing" ? "no_action" : code === "CANCELLED" ? "cancelled" : "failed",
    stage: "ended", subjects, detail: outcome === "failed" ? failed(code) : {} });
}

type Handlers = { readonly [Type in RecordedRunEvent]: (event: ModelEvent & { readonly type: Type }) => void };

export function observeRun(recorder: ObservationRecorder, ref: AgentRunRef, frozen: AgentRunView["frozen"], start: RunObservationStart, model: PrologueModelConfiguration | undefined): RoundObserver {
  const work = { run_id: ref.run_id }, subjects = [{ kind: "agent_session", id: ref.session_id }];
  const conditions = {
    prompts: frozen.prompts.map(prompt => ({ key: prompt.prompt_id, hash: prompt.user_revision === undefined ? prompt.hash : `${prompt.hash}+${prompt.user_revision}` })),
    skills: frozen.skills.map(skillSubject),
    model: { provider: model?.protocol ?? "unknown", model_id: frozen.model_id },
  };
  // The recorder only queues, but a fault in it must never reach the round it describes.
  const put = (input: ObservationFactInput) => { try { recorder.record(input); } catch { /* counted by nobody: the round goes on unrecorded */ } };
  const record = (fact: string, outcome: ObservationOutcome, more: Omit<ObservationFactInput, "fact" | "outcome" | "work" | "subjects"> = {}) => put({ fact, outcome, work, subjects, ...more });
  const tools = new Map<string, { name: string; input?: Record<string, unknown> }>();
  const actionTools = actionToolRefs(frozen.action_tools ?? []);
  let reply = "", reasoning = "";
  /** The model each of the round's own requests went to, by its call number: the receipt of a call is never given to the model in use at the time. */
  const sentTo = new Map<string, { provider: string; model_id: string }>(), receipts = new Set<string>();
  const flushReply = () => {
    if (!reply && !reasoning) return;
    record("agent.reply", "succeeded", { evidence: [...(reply ? [text("reply", reply)] : []), ...(reasoning ? [text("reasoning", reasoning)] : [])] });
    reply = ""; reasoning = "";
  };
  const end = (outcome: ObservationOutcome, detail: ObservationDetail = {}) => { flushReply(); record("agent.run", outcome, { stage: "ended", detail }); };

  record("agent.run", "succeeded", { stage: "started", conditions: { ...conditions, tools: [...frozen.host_tools] }, evidence: [text("task", start.task)],
    detail: { role_id: frozen.role_id, execution: frozen.execution } });
  // The bodies in force are kept here because their owners keep only the current one (D1): what the model was told, not what it says now.
  if (start.prompts.length) record("agent.instructions", "succeeded", { conditions: { prompts: conditions.prompts }, evidence: start.prompts.map(prompt => text(`prompt:${prompt.prompt_id}`, prompt.body)) });
  // The materials the Host put into the round: the very text the model could read, and where each came from at the version read.
  const sources = start.materials.flatMap((item): ObservationSubject[] => item.material_ref ? [{ kind: item.material_ref.subject.kind, id: item.material_ref.subject.id,
    ...(item.read_revision !== undefined ? { version: item.read_revision } : {}) }] : item.source_version_uuid !== undefined ? [{ kind: "artifact", id: item.source_version_uuid }] : []);
  const materials = [...start.materials.map(item => text(`material:${item.material_id}`, item.text)),
    ...(frozen.image_materials ?? []).map((item): ObservationEvidenceInput => ({ role: `image:${item.material_id}`, ref: { kind: "missing", reason: "not_obtained" } }))];
  // Too long for the window, a material stays whole and is offered by range: the model saw it only if a tool attempt read it.
  const byRange = start.materials.filter(item => item.read_by_range).length;
  if (materials.length) put({ fact: "agent.materials", outcome: "succeeded", work, subjects: [...subjects, ...sources], evidence: materials,
    detail: { text: start.materials.length, images: frozen.image_materials?.length ?? 0, ...(byRange ? { by_range: byRange } : {}) } });
  if (start.offered_skills?.length) {
    put({ fact: "agent.skill", outcome: "succeeded", stage: "offered", work,
      subjects: [...subjects, ...start.offered_skills.map(skill => ({ kind: "skill", ...skillSubject(skill) }))],
      detail: { count: start.offered_skills.length } });
  }
  for (const skill of start.skills) {
    const named = { work, subjects: [...subjects, { kind: "skill", ...skillSubject(skill) }], detail: { origin: skill.origin, picked: skill.named ? "named" : "role" } };
    put({ fact: "agent.skill", outcome: "succeeded", stage: "selected", ...named });
    put({ fact: "agent.skill", outcome: "succeeded", stage: "effective", ...named, evidence: [text("body", skill.body)] });
  }
  // What was sent, byte for byte as text; a request that never left keeps no body (nothing reached the model).
  // A subagent's request is its own run's work, in its own session, naming the run that dispatched it.
  const request = (sent: ModelRequestObserved, parent?: string) => {
    const target = { provider: sent.protocol ?? conditions.model.provider, model_id: sent.model ?? frozen.model_id };
    if (sent.runId === ref.run_id) sentTo.set(sent.callId, target);
    const includesCache = sent.promptIncludesCache ?? (sent.protocol === undefined ? undefined : promptIncludesCache(sent.protocol));
    put({ fact: "agent.model_request", outcome: requestOutcome(sent), stage: sent.status,
      ...(sent.runId === ref.run_id ? { work, subjects } : { work: { run_id: sent.runId }, subjects: [{ kind: "agent_session", id: sent.sessionId }] }),
      conditions: { model: target },
      detail: { model_call_id: sent.callId, bytes: sent.body.byteLength, attachments: sent.attachments, ...(parent === undefined ? {} : { parent_run_id: parent }),
        ...(sent.ttftMs === undefined ? {} : { ttft_ms: sent.ttftMs }), ...(sent.durationMs === undefined ? {} : { duration_ms: sent.durationMs }),
        ...(sent.httpStatus === undefined ? {} : { http_status: sent.httpStatus }),
        ...(sent.prefixHash === undefined ? {} : { prompt_prefix_hash: sent.prefixHash }), ...(sent.toolsHash === undefined ? {} : { tools_hash: sent.toolsHash }),
        ...(includesCache === undefined ? {} : { prompt_includes_cache: includesCache }) },
      evidence: [sent.status === "not-dispatched" ? kept("request") : text("request", new TextDecoder().decode(sent.body), "application/json")] });
  };
  /** One receipt per call: the model is the one the receipt names, else the one the Host saw the call sent to, else unknown. */
  const usage = (stage: "model" | "compaction", event: ModelEvent & { readonly type: "usage-recorded" | "compaction-usage-recorded" }) => {
    flushReply();
    if (receipts.has(`${stage}:${event.callId}`)) return;
    receipts.add(`${stage}:${event.callId}`);
    const attempt = event.type === "usage-recorded" ? event.attempt : undefined, sent = sentTo.get(event.callId);
    const target = attempt ? { provider: attempt.protocol, model_id: attempt.model } : sent;
    const detail = usageFactDetail(event.receipt);
    record("agent.usage", !attempt || attempt.outcome === "completed" ? "succeeded" : attempt.outcome, { stage, ...(target ? { conditions: { model: target } } : {}),
      detail: { ...detail, ...(detail.prompt_includes_cache === undefined && target ? { prompt_includes_cache: promptIncludesCache(target.provider) } : {}), model_call_id: event.callId,
        ...(attempt ? { attempt: attempt.sequence, attempt_kind: attempt.kind, ...(attempt.reportedModel ? { reported_model: attempt.reportedModel } : {}) } : {}),
        ...(attempt?.outcome === "failed" ? { failure_code: attempt.failure.code, failure_class: runtimeFailureClass(attempt.failure.code, { status: attempt.failure.status }) } : {}),
        ...(event.type === "usage-recorded" && event.toolCallId ? { tool_call_id: event.toolCallId } : {}) } });
  };
  const waited = (stage: "settled" | "expired" | "cancelled", outcome: ObservationOutcome) => (event: ModelEvent & { readonly type: "pending-settled" | "pending-expired" | "pending-cancelled" }) =>
    record("agent.waiting", outcome, { stage, detail: { pending_id: event.pendingRef.id } });

  const on: Handlers = {
    "text-delta": event => { reply += event.text ?? ""; },
    "reasoning-delta": event => { reasoning += event.text ?? ""; },
    prompt: event => {
      flushReply();
      if (!event.text) return;
      record("agent.prompt", "succeeded", { stage: event.role, evidence: [text(event.role === "system" ? "system_prompt" : "message", event.text)],
        ...(event.source || event.steerId ? { detail: { ...(event.source ? { source: event.source } : {}), ...(event.steerId ? { steer_id: event.steerId } : {}) } } : {}) });
    },
    // What the person added while it ran: taken in, read by a reply the round kept, or taken back before the model saw it.
    "steer-applied": event => record("agent.steer", "succeeded", { stage: "applied", detail: { steer_id: event.steerId } }),
    "steer-read": event => { for (const steer_id of event.steerIds) record("agent.steer", "succeeded", { stage: "read", detail: { steer_id, model_call_id: event.callId } }); },
    "steer-withdrawn": event => record("agent.steer", "cancelled", { stage: "withdrawn", detail: { steer_id: event.steerId } }),
    "tool-call": event => { flushReply(); tools.set(event.call.id, event.call as { name: string; input?: Record<string, unknown> }); },
    "tool-result": event => {
      // An action tool is recorded by the provider and capability the Host bound to its name, so concurrent and repeated calls of same-named
      // capabilities stay apart. A gateway tool names its action only in what the model wrote, so it is marked as one that calls (`calls_action`)
      // beside the identity it asked for. Either way the input and result are the exit's record's, which carries the same run and tool call number
      // (`withToolAttempt`): a success keeps them there, and a failed or refused call has them in neither record (S-18).
      const call = tools.get(event.callId), action = actionTools.get(event.name), calls = action !== undefined || CALLING_TOOLS.has(event.name);
      tools.delete(event.callId);
      const failedCall = event.outcome === "failed";
      record("agent.tool", failedCall ? "failed" : "succeeded", { stage: event.name, detail: { tool_call_id: event.callId,
        ...(failedCall ? event.errorCode ? failed(event.errorCode) : { failure_class: "unclassified" } : {}),
        ...(action ? { provider_id: action.provider_id, capability_id: action.capability_id } : calls ? { calls_action: true, ...askedFor(call?.input) } : {}) },
        // A failed call keeps neither raw input nor raw result in observation evidence (S-18 / P2-10).
        evidence: calls || failedCall ? [kept("input"), kept("result")] : [text("input", JSON.stringify(call?.input ?? {}), "application/json"), text("result", event.text ?? "")] });
    },
    "usage-recorded": event => usage("model", event),
    "compaction-usage-recorded": event => usage("compaction", event),
    "compaction-started": event => record("agent.compaction", "succeeded", { stage: "started", detail: event.preparation ? { preparation: event.preparation } : {} }),
    compacted: event => record("agent.compaction", "succeeded", { stage: "ended", detail: event.replaced === undefined ? {} : { replaced: event.replaced } }),
    "compaction-failed": event => record("agent.compaction", "failed", { stage: "ended", detail: failed(event.error?.code) }),
    "compaction-cancelled": () => record("agent.compaction", "cancelled", { stage: "ended" }),
    "compaction-skipped": () => record("agent.compaction", "no_action", { stage: "ended" }),
    "memory-recalled": event => {
      const injected = event.injected ?? [], retrieval = event.retrieval, cost = retrieval?.cost, recaller = cost?.recallerUsage;
      put({ fact: "agent.memory", outcome: retrieval && retrieval.outcome !== "ready" && retrieval.outcome !== "none" ? retrieval.outcome === "cancelled" ? "cancelled" : "failed" : "succeeded",
        stage: "recalled", work, subjects: [...subjects, ...injected.map(item => ({ kind: "memory", id: item.id, version: item.version }))],
        detail: { injected: injected.length, omitted: event.omitted?.length ?? 0, unavailable: event.unavailable?.length ?? 0, ...(retrieval ? { retrieval: retrieval.outcome } : {}),
          ...(retrieval?.errorCode ? failed(retrieval.errorCode) : {}), ...(retrieval?.attempts ? { retrieval_attempts: retrieval.attempts.length } : {}),
          ...(cost ? { recaller_calls: cost.recallerCalls, candidates: cost.candidatesExposed, cost_complete: cost.complete, ...(cost.elapsedMs === undefined ? {} : { elapsed_ms: cost.elapsedMs }) } : {}),
          ...(recaller?.inputTokens === undefined ? {} : { recaller_input_tokens: recaller.inputTokens }), ...(recaller?.outputTokens === undefined ? {} : { recaller_output_tokens: recaller.outputTokens }) },
        // Which way of looking was tried, how each ended and what it read: counts and codes, never a query or a memory's words.
        ...(retrieval?.attempts || cost ? { evidence: [text("retrieval", JSON.stringify({ attempts: retrieval?.attempts ?? [], cost: cost ?? null }), "application/json")] } : {}) });
    },
    // Prepared says only that a request was put together; what became of that request follows under the same call number.
    "memory-context": event => {
      if (event.status === "prepared") return;
      put({ fact: "agent.memory", outcome: CONTEXT_OUTCOME[event.status], stage: "context", work,
        subjects: [...subjects, ...event.references.map(item => ({ kind: "memory", id: item.id, version: item.version }))],
        detail: { model_call_id: event.callId, tokens: event.tokens, budget_tokens: event.budgetTokens, basis: event.basis } });
    },
    // What the model was not given whole, and why: a material cut to its limit, or earlier rounds whose source could not be confirmed.
    "context-truncated": event => record("agent.materials", "succeeded", { stage: "truncated", detail: { source: event.source, chars: event.chars, limit: event.limit } }),
    "history-projected": event => record("agent.materials", "succeeded", { stage: "history_omitted", detail: { omitted: event.omitted, reason: event.reason, source_run_id: event.sourceRun.id } }),
    "awaiting-approval": event => { flushReply(); record("agent.waiting", "waiting", { stage: "approval", detail: { why: String(event.why), pending_id: event.pendingRef.id } }); },
    "awaiting-input": event => { flushReply(); record("agent.waiting", "waiting", { stage: "input", detail: { kind: event.kind, why: String(event.why), pending_id: event.pendingRef.id } }); },
    "pending-settled": waited("settled", "succeeded"),
    "pending-expired": waited("expired", "no_response"),
    "pending-cancelled": waited("cancelled", "cancelled"),
    "retry-waiting": event => record("agent.retry", "waiting", { detail: { reason: event.reason, attempt: event.attempt, wait_ms: event.waitMs, ...(event.status === undefined ? {} : { http_status: event.status }) } }),
    // The runtime went on with another model because one failed; the person choosing another is the next line.
    fallback: event => record("agent.model", "succeeded", { stage: "fallback", detail: { from: event.from, to: event.to, ...(event.callId ? { model_call_id: event.callId } : {}) } }),
    "model-switched": event => record("agent.model", "succeeded", { stage: "switched", conditions: { model: { provider: event.to.protocol, model_id: event.to.model } } }),
    "model-response-repair": event => record("agent.repair", "succeeded", { stage: event.reason }),
    tripped: event => {
      record("agent.guard", event.railFailed ? "failed" : "refused", { stage: event.stage, detail: { rail: event.rail, why: String(event.why) } });
      end("cancelled", { reason: event.type });
    },
    // Repeating itself no longer ends a round: the runtime gives the model one neutral reminder and goes on.
    "repeat-noticed": event => record("agent.guard", "succeeded", { stage: "repeat", detail: { kind: event.kind, count: event.count, ...(event.tool ? { tool: event.tool } : {}) } }),
    // Content from outside that looked like instructions: it was not stopped, and `origin` is the tool call it came from.
    "inbound-flagged": event => record("agent.guard", "succeeded", { stage: "inbound", detail: { kind: event.kind, origin: event.origin, rules: event.rules.join(",") } }),
    // Sent, and its receipt lost, somewhere in this round's tree of sessions: whether it took effect is not known until it is reconciled.
    "effect-unknown": event => put({ fact: "agent.effect", outcome: "unknown", stage: "receipt_lost", work, subjects: [...subjects, { kind: "agent_session", id: event.session.id }],
      detail: { effect_id: event.effectRef.id, effect_kind: event.effectKind, failure_class: "outcome_unknown" } }),
    "turn-changes": event => record("agent.changes", "succeeded", { detail: { files: event.changes.length },
      evidence: event.changes.map(change => ({ role: change.path, ref: { kind: "owner", owner: "agent-runtime", id: change.checkpointId, version: change.digest } })) }),
    // A subagent this round dispatched: when it started and how it ended, naming its run and session (its requests carry the same run).
    "subagent-started": event => put({ fact: "agent.subagent", outcome: "succeeded", stage: "started", work, subjects: [...subjects, { kind: "agent_session", id: event.session.id }],
      detail: { child_run_id: event.run.id, ...(event.character ? { character: event.character } : {}) } }),
    "subagent-ended": event => put({ fact: "agent.subagent", outcome: SUBAGENT_END[event.state] ?? "unknown", stage: "ended", work, subjects: [...subjects, { kind: "agent_session", id: event.session.id }],
      detail: { child_run_id: event.run.id } }),
    "handed-off": event => record("agent.run", "succeeded", { stage: "handed_off", detail: { from: event.from, to: event.to, dropped: event.dropped.length } }),
    "objective-checked": event => record("agent.objective", OBJECTIVE_OUTCOME[event.status], { stage: event.status }),
    // The person (or the Host for them) held the round or let it go on; its end is a record of its own.
    "agent-control": event => record("agent.control", event.state === "running" ? "succeeded" : "waiting", { stage: event.state }),
    "run-recovered": event => put({ ...recoveredFact(event), work, subjects }),
    completed: () => end("succeeded"),
    failed: event => end("failed", failed(event.error?.code)),
    cancelled: () => end("cancelled"),
  };
  // The adapter's event type ends in an open shape for frames its own projection does not read; a kind is handled here exactly when the table says it is recorded.
  const event = (event: PrologueEvent) => { if (Object.hasOwn(on, event.type)) (on[event.type as RecordedRunEvent] as (event: PrologueEvent) => void)(event); };
  return { event, request };
}
