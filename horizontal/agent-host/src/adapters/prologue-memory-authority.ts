import { prologueMemoryRecaller, type MemorySelection } from "./prologue-memory-values.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import type { AgentMemoryCaller, AgentMemoryExtractor, AgentMemoryMeta, AgentMemoryPromotion, AgentMemorySourceRequest, AgentMemorySourceRef, AgentMemorySourceIdentity, AgentMemorySourceSnapshot, AgentSessionView, AgentSessionWriteObservation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isTerminalEventType, type Run } from "@prologue/sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryAuthority, MemoryAuthorizationRequest, MemoryCallerContext, MemoryExtractor, MemoryPolicyConfig, MemoryReadRestriction, MemorySourcePort, MemoryPromotionPolicy } from "@prologue/sdk";
import { prologueMemoryPromotion } from "./prologue-memory-values.js";
import { prologueMemoryExtractor } from "./prologue-memory-values.js";
import { readerFacts, sourceIdentityToSdk, sourceIdentityView } from "./prologue-memory-values.js";
import { agentErrors } from "../errors.js";
import type { PrologueMemoryBinding, PrologueMemoryCallFrame, PrologueMemoryWriteTarget } from "./prologue-memory.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import type { PrologueEffects } from "./prologue-effects.js";

/** App policy and live grants; SDK types occur only at this SDK adapter boundary. */
export interface PrologueMemoryOptions {
  policy: MemoryPolicyConfig;
  /** Hands over the App's new policy when it changes while the runtime runs (a plugin's memory scene came or went); returns the unsubscribe. */
  watchPolicy?(changed: (policy: MemoryPolicyConfig) => void): () => void;
  promotion?: AgentMemoryPromotion;
  extractor?: AgentMemoryExtractor;
  selection?: MemorySelection;
  sources?: {
    capture?(caller: AgentMemoryCaller, request: AgentMemorySourceRequest & { refs: readonly AgentMemorySourceRef[] }): AgentSessionWriteObservation;
    resolve(caller: AgentMemoryCaller, request: AgentMemorySourceRequest & { refs: readonly AgentMemorySourceRef[] }): Promise<readonly AgentMemorySourceSnapshot[]>;
    check(caller: AgentMemoryCaller, request: AgentMemorySourceRequest & { identities: readonly AgentMemorySourceIdentity[] }): Promise<boolean>;
  };
  /**
   * The one question per memory operation. `session` is the persisted owner of the Session a deletion names
   * (`purgeSelection`), read from the index here, never from the request. `current` re-answers synchronously whether the
   * decision still holds: the SDK asks it (as `revoked`) right before each return and commit of the operation.
   */
  authorize(caller: AgentMemoryCaller, request: MemoryAuthorizationRequest, session?: { owner: AgentSessionView["owner"] }, target?: PrologueMemoryWriteTarget): Promise<PrologueMemoryDecision>;
  /** Resolve a current trusted caller from the persistent owner, never from Agent query fields. */
  callerForSession(owner: AgentSessionView["owner"], sessionId: string): Promise<AgentMemoryCaller | undefined>;
}

/** The App's answer to one memory operation (see `PrologueMemoryOptions.authorize`). */
interface PrologueMemoryDecision {
  allowed: boolean;
  restrictions?: readonly MemoryReadRestriction[];
  current?(): boolean;
}

/**
 * The SDK's `revoked` is an AbortSignal it only ever reads `aborted` of, right before each return and commit. Work's
 * revocations (a switch turned off, a project being deleted) are facts read on demand, not events, so the signal aborts
 * itself the first time it is read after `stillCurrent` stops holding.
 */
function revokedWhen(stillCurrent: () => boolean): AbortSignal {
  const controller = new AbortController();
  return new Proxy(controller.signal, { get(target, key) {
    if (key === "aborted" && !target.aborted) {
      let holds = false;
      try { holds = stillCurrent(); } catch { holds = false; }
      if (!holds) controller.abort();
    }
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

/** Live source proofs belong to one existing call/Run; later reads cannot refresh an invalidated proof. */
type SourceObservations = {
  assertCurrent(): void;
  capture(caller: AgentMemoryCaller, request: AgentMemorySourceRequest & { refs: readonly AgentMemorySourceRef[] }): void;
  close(): void;
};

function createSourceObservations(observe: NonNullable<PrologueMemoryOptions["sources"]>["capture"]): SourceObservations {
  const seen = new Set<string>();
  const held: AgentSessionWriteObservation[] = [];
  let closed = false;
  const assertCurrent = () => {
    if (closed) throw agentErrors.memory_read_changed("The original source call has ended", { key: "common.error.conflict" });
    for (const observation of held) observation.assert_current();
  };
  return {
    assertCurrent,
    capture(caller, request) {
      assertCurrent();
      const refs = request.refs.filter(ref => !seen.has(JSON.stringify([ref.event_id, ref.version])));
      if (!refs.length || !observe) return;
      const observation = observe(caller, { ...request, refs });
      held.push(observation);
      for (const ref of refs) seen.add(JSON.stringify([ref.event_id, ref.version]));
      assertCurrent();
    },
    close() { closed = true; for (const observation of held) observation.dispose(); held.length = 0; seen.clear(); },
  };
}

/** A started SDK Run outlives its start promise; its published terminal event (and optional `done` signal for outliving helpers) releases this frame. */
async function retainRunSources<T extends { run: Pick<Run, "subscribe"> }>(sources: SourceObservations,
  active: Set<() => void>, work: () => Promise<T>, disposeDispatch?: () => void, done?: AbortSignal): Promise<T> {
  let closedSources = false, runEnded = false, unsubscribe: (() => void) | undefined;
  const closeSources = () => {
    if (closedSources) return;
    closedSources = true;
    done?.removeEventListener("abort", closeSources);
    sources.close();
    active.delete(closeSources);
  };
  const endRun = () => {
    if (runEnded) return;
    runEnded = true;
    active.delete(endRun);
    unsubscribe?.();
    disposeDispatch?.();
    if (!done || done.aborted) closeSources();
  };
  // Shutdown can happen before there is a Run to publish a terminal event. Track its dispatch independently:
  // after a normal terminal event a helper may still need the source observations until done.
  active.add(closeSources);
  active.add(endRun);
  if (done) {
    if (done.aborted) closeSources();
    else done.addEventListener("abort", closeSources, { once: true });
  }
  try {
    const started = await work();
    unsubscribe = started.run.subscribe(event => { if (isTerminalEventType(event.type)) endRun(); });
    // subscribe replays synchronously, including an already published terminal event.
    if (runEnded) unsubscribe();
    return started;
  } catch (error) {
    closeSources();
    endRun();
    throw error;
  }
}

export function createPrologueMemoryAuthority(options: PrologueMemoryOptions | undefined, index: SessionIndexStore, effects: Pick<PrologueEffects, "beforeEffect" | "assertCurrent" | "observeMemoryWrites">): {
  admitClone(parent: string, child: string): void;
  forAttempt<T extends { run: Pick<Run, "subscribe"> }>(sessionId: string, attemptIndex: number, work: () => Promise<T>, prepareDispatch: () => Promise<() => void>, disposeDispatch?: () => void, clone?: SessionIndex["ref"], done?: AbortSignal): Promise<T>;
  close(): void;
  authority: MemoryAuthority; binding: PrologueMemoryBinding; sources?: MemorySourcePort; promotion?: MemoryPromotionPolicy; extractor?: MemoryExtractor; recaller?: ReturnType<typeof prologueMemoryRecaller>;
} {
  const calls = new AsyncLocalStorage<{ caller: AgentMemoryCaller; sources: SourceObservations; changing: AgentMemoryMeta[]; answered?: boolean } & PrologueMemoryCallFrame>();
  type RunFrame = { ref: SessionIndex["ref"]; owner: SessionIndex["owner"]; attempt: SessionIndex["attempts"][number]; caller?: AgentMemoryCaller; sources: SourceObservations; prepareDispatch: () => Promise<() => void>; taskRead?: AbortSignal; clones?: Map<string, RunFrame> };
  const runs = new AsyncLocalStorage<RunFrame>();
  const activeRuns = new Set<() => void>();
  let closed = false;
  const assertOpen = () => { if (closed) throw agentErrors.capability_unavailable("Cannot prepare memory sources after runtime shutdown", { key: "common.error.invalid" }); };
  const sourcePort = options?.sources;
  const assertSources = () => { (calls.getStore() ?? runs.getStore())?.sources.assertCurrent(); };
  const sourceEffects = { beforeEffect: () => effects.beforeEffect(), assertCurrent: () => { effects.assertCurrent(); assertSources(); } };
  const captureSources = (caller: AgentMemoryCaller, request: AgentMemorySourceRequest & { refs: readonly AgentMemorySourceRef[] }) => {
    const frame = calls.getStore() ?? runs.getStore();
    if (!frame) throw agentErrors.capability_unavailable("Source check is outside its owning call", { key: "common.error.invalid" });
    frame.sources.capture(caller, request);
  };
  const context = (caller: AgentMemoryCaller): MemoryCallerContext => {
    if (!caller.actor_id || !caller.consumer || !caller.current_scene) throw agentErrors.capability_unavailable("Memory call has no trusted identity or scene", { key: "common.error.invalid" });
    return { consumer: caller.consumer, currentScene: caller.current_scene, purpose: caller.purpose,
      ...(caller.session_id ? { sessionRef: { kind: "session", id: caller.session_id, revision: 1 } } : {}),
      ...readerFacts(caller.facts || !caller.plugin_id ? caller : { ...caller, facts: { plugins: [caller.plugin_id] } }) };
  };
  const runCaller = (current: AgentMemoryCaller | undefined, frame: RunFrame): AgentMemoryCaller | undefined => {
    const memory = frame.attempt.memory_context;
    if (!current || !memory || memory.consumer !== current.consumer || memory.current_scene !== current.current_scene) return undefined;
    return { ...current, run_explicit: true, spaces: [...memory.spaces], ...(memory.for_plugin ? { for_plugin: memory.for_plugin } : {}),
      ...(memory.facts ? { facts: structuredClone(memory.facts) } : {}), ...(memory.character_id ? { character_id: memory.character_id } : {}) };
  };
  /** The SDK hands the context back frozen, its nested parts on its own prototypes: what matters is the same data. */
  const same = (a: unknown, b: unknown) => isDeepStrictEqual(structuredClone(a), structuredClone(b));
  const boundCaller = (requested: MemoryCallerContext) => {
    const caller = calls.getStore()?.caller;
    return caller && same(context(caller), requested) ? caller : undefined;
  };
  const runFor = (requested: MemoryCallerContext) => {
    if (requested.purpose !== "task" || !requested.sessionRef) return undefined;
    const parent = runs.getStore();
    const frame = parent?.ref.id === requested.sessionRef.id ? parent : parent?.clones?.get(requested.sessionRef.id);
    return frame && same(frame.ref, requested.sessionRef) ? frame : undefined;
  };
  const callerFor = async (requested: MemoryCallerContext): Promise<AgentMemoryCaller | undefined> => {
    assertSources();
    const bound = boundCaller(requested);
    if (bound) return bound;
    const frame = runFor(requested);
    if (!options || !frame) return undefined;
    const caller = runCaller(await options.callerForSession(frame.owner, frame.ref.id), frame);
    return caller && isDeepStrictEqual(caller, frame.caller) && same(context(caller), requested) ? caller : undefined;
  };
  const sourceRequest = (request: Parameters<MemorySourcePort["resolve"]>[0] | Parameters<MemorySourcePort["check"]>[0]): AgentMemorySourceRequest => ({
    app_id: request.appId, target: { scope: request.target.scope as AgentMemorySourceRequest["target"]["scope"], owner: request.target.owner,
      ...(request.target.namespace === undefined ? {} : { namespace: request.target.namespace }) }, ...(request.signal ? { signal: request.signal } : {}),
  });
  return {
    close() { closed = true; for (const release of activeRuns) release(); },
    admitClone(parent, child) {
      // The SDK opens the child under this exact parent attempt. Only its session changes, never the scene, facts or spaces.
      const frame = runs.getStore();
      if (!frame?.caller || frame.ref.id !== parent) return;
      (frame.clones ??= new Map()).set(child, { ...frame, clones: undefined, ref: { ...frame.ref, id: child },
        caller: { ...frame.caller, session_id: child } });
    },
    async forAttempt(sessionId, attemptIndex, work, prepareDispatch, disposeDispatch, clone, done) {
      assertOpen();
      const sources = createSourceObservations(sourcePort?.capture);
      return retainRunSources(sources, activeRuns, async () => {
        const saved = await index.read(sessionId), attempt = saved?.attempts[attemptIndex];
        assertOpen();
        if (!saved || !attempt) throw agentErrors.capability_unavailable("Cannot read the original run’s memory configuration", { key: "common.error.invalid" });
        const frame: RunFrame = { ref: clone ?? saved.ref, owner: saved.owner, attempt, sources, prepareDispatch };
        const caller = options && runCaller(await options.callerForSession(frame.owner, frame.ref.id), frame);
        if (caller) frame.caller = Object.freeze(structuredClone(caller));
        assertOpen();
        return runs.run(frame, work);
      }, disposeDispatch, done);
    },
    ...(options?.selection ? { recaller: prologueMemoryRecaller(options.selection, () => {
      const frame = runs.getStore(), grant = frame?.taskRead;
      if (!frame?.caller || !grant || calls.getStore()) return undefined;
      const unchanged = effects.observeMemoryWrites();
      let dispatch: (() => void) | undefined;
      return { caller: frame.caller, model: frame.attempt.model_selection,
        beforeDispatch: async () => { dispatch = await frame.prepareDispatch(); },
        assertCurrent: () => {
          assertOpen(); unchanged(); sourceEffects.assertCurrent(); dispatch?.();
          if (grant.aborted) throw agentErrors.memory_read_changed("Memory read grant changed", { key: "workbench.agent-host.error.memory-access-changed" });
        } };
    }) } : {}),
    ...(options?.extractor ? { extractor: prologueMemoryExtractor(options.extractor, () => calls.getStore(), sourceEffects) } : {}),
    ...(options?.promotion ? { promotion: prologueMemoryPromotion(options.promotion, requested => {
      const bound = calls.getStore()?.caller;
      return requested ? callerFor(requested) : Promise.resolve(bound);
    }) } : {}),
    binding: { context, run: (caller, work, call = {}) => {
      const frame = { caller: Object.freeze(structuredClone(caller)), sources: createSourceObservations(sourcePort?.capture),
        ...(call.formation ? { formation: structuredClone(call.formation) } : {}), ...(call.validateContext ? { validateContext: call.validateContext } : {}), ...(call.noted ? { noted: call.noted } : {}),
        ...(call.target ? { target: Object.freeze(structuredClone(call.target)) } : {}), changing: [] };
      return calls.run(frame, async () => { try { return await work(); } finally { frame.sources.close(); } });
    }, changing: meta => { calls.getStore()?.changing.push(Object.freeze(structuredClone(meta))); } },
    ...(sourcePort ? { sources: {
      async resolve(request: Parameters<MemorySourcePort["resolve"]>[0]) {
        const caller = await callerFor(request.context);
        if (!caller) return [];
        const input = { ...sourceRequest(request), refs: request.refs.map(ref => ({ event_id: ref.eventId, version: ref.version })) };
        captureSources(caller, input);
        const values = await sourcePort.resolve(structuredClone(caller), input);
        assertSources();
        return values.map(source => ({ ...sourceIdentityToSdk(source), text: source.text }));
      },
      async check(request: Parameters<MemorySourcePort["check"]>[0]) {
        const caller = await callerFor(request.context);
        if (!caller) return false;
        const identities = request.identities.map(sourceIdentityView), input = { ...sourceRequest(request), identities };
        captureSources(caller, { ...input, refs: identities.map(({ event_id, version }) => ({ event_id, version })) });
        const accepted = await sourcePort.check(structuredClone(caller), input);
        assertSources(); return accepted;
      },
    } } : {}),
    authority: {
      async authorize(request) {
        const denied = { allowed: false } as const;
        if (!options) return denied;
        const caller = await callerFor(request.context);
        if (!caller) return denied;
        let session: { owner: AgentSessionView["owner"] } | undefined;
        if (request.purgeSelection) {
          // A Session deletion is the person's own management of that Session: its bound caller names it, and the index says whose it is.
          const named = request.purgeSelection.sessionRef;
          if (!caller.person || !caller.memory_session || caller.consumer !== "ui" || caller.purpose !== "management"
            || !same(named, { kind: "session", id: caller.memory_session.session.session_id, revision: 1 })) return denied;
          const saved = await index.read(named.id);
          if (!saved?.owner || saved.owner.actor_id !== caller.actor_id) return denied;
          session = { owner: saved.owner };
        }
        if (request.operation !== "read" && request.operation !== "manage-read") { await effects.beforeEffect(); effects.assertCurrent(); }
        const writing = request.operation === "read" || request.operation === "manage-read" ? undefined : calls.getStore();
        const target = writing && (writing.target || writing.changing.length) ? { ...writing.target, changing: writing.changing } : undefined;
        // The Run's own reads name the memories its model asked to expand. Its one read that names nothing is the automatic
        // recall, which reads as a task would: what is open only to explicit reads stays closed to it.
        const { run_explicit: _explicit, ...asTask } = caller;
        const automatic = caller.run_explicit === true && request.operation === "read" && !request.refs?.length && !boundCaller(request.context);
        const decision = await options.authorize(automatic ? asTask : caller, request, session, target);
        if (!decision.allowed) return denied;
        // A formation asks for its proposals after the model answered. The memory service rechecks what it planned the formation
        // under (each class's forming switch, forgotten context) once the Host's decision is held, and that decision keeps those
        // switches from here to the commit, so a class closed at any point after planning leaves no suggestion. The SDK's own
        // checks before the model call are left to the extractor's dispatch boundary, which rechecks the same thing.
        const frame = calls.getStore(), validate = frame?.validateContext;
        if (request.operation === "propose" && validate && frame.answered) { try { await validate(true); } catch { return denied; } }
        const requested = request.context;
        const stillCurrent = () => {
          sourceEffects.assertCurrent();
          const now = boundCaller(requested) ?? runFor(requested)?.caller;
          if (!now || !same(context(now), requested)) return false;
          const holds = decision.current?.() ?? true;
          requireSynchronous(holds, "Final memory authority check must complete synchronously");
          return holds;
        };
        const revoked = revokedWhen(stillCurrent);
        const run = runFor(requested);
        if (run && automatic) run.taskRead = revoked;
        return { allowed: true, revoked, ...(decision.restrictions ? { restrictions: decision.restrictions } : {}) };
      },
    },
  };
}
