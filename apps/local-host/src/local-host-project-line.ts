import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { HostCapabilityDescriptor, HostCapabilityInvocation, LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import { CapabilityRegistry, type ActionSelection, type CallContext, type CallDescription, type CallObservation, type CallOutcome, type SubjectOfferChoiceView } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionAvailability, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionExecutionContext, type ActionInputAuthority, type ActionProvider, type ActionReference, type ActionSceneClient, type ActionSceneDefinition, type ActionSceneUsage, type ActionSceneView, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostErrors } from "./host-errors.js";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import { hostLog } from "./host-log.js";

/** Host composition can project a subset of its directory without changing the caller's authority. */
export interface HostActionClient extends ActionClient {
  discoverMatching?(caller: ActionCallContext, select: ActionSelection): ReturnType<ActionClient["discover"]>;
  /** Resolve an explicit target for a Host-bound call, including its current refusal. */
  resolveForCall?: ActionClient["discoverOne"];
}

/** Host-internal scene client supporting narrow single-scene lookup without changing public contracts. */
export interface HostSceneClient extends ActionSceneClient {
  discoverScenes(
    context: ActionCallContext,
    judgment?: ActionReference,
    reference?: { readonly scene_id: string; readonly version: number; readonly provider_id?: string },
  ): readonly ActionSceneView[] | Promise<readonly ActionSceneView[]>;
}

/** Host adapters that pin an owner before calling must use invocation resolution. */
export function resolveForCall(client: HostActionClient, caller: ActionCallContext, reference: ActionReference) {
  return client.resolveForCall ? client.resolveForCall(caller, reference) : client.discoverOne(caller, reference);
}

/** Standalone consumers can select from the ordinary client's authorized directory. */
export async function matchingActions(client: HostActionClient, caller: ActionCallContext, select: ActionSelection): Promise<readonly ActionView[]> {
  if (client.discoverMatching) return client.discoverMatching(caller, select);
  return (await client.discover(caller)).filter(view => select(view, view.provider));
}

/** `client` narrowed to the actions `select` keeps: the listing, and a lookup of one, show only those. */
export function selectedActionClient(client: HostActionClient, select: ActionSelection): ActionClient {
  return {
    invoke: client.invoke,
    discover: caller => matchingActions(client, caller, select),
    discoverOne: async (caller, reference) => {
      const view = await client.discoverOne(caller, reference);
      return view && select(view, view.provider) ? view : undefined;
    },
  };
}

export interface LocalHostRuntimeFactory<Runtime> {
  open(reference: LocalHostProjectReference): Runtime | Promise<Runtime>;
  close(runtime: Runtime, reference: LocalHostProjectReference): void | Promise<void>;
}

export type ActionAvailabilityCheck = (context: ActionCallContext, action: ActionView) => ActionAvailability | Promise<ActionAvailability>;
/** What an action the Host registers runs: its project's runtime, the input, and the call's own fences. */
export type HostCapabilityHandler<Runtime, Input, Output> = (runtime: Runtime, input: Input, invocation: HostCapabilityInvocation) => Output | Promise<Output>;
/** What one discovery reads once and shares across its actions' dependency checks. */
type SceneReference = Pick<ActionSceneDefinition, "scene_id" | "version"> & { readonly provider_id?: string };
export interface DiscoveryPass {
  actions(): (reference: ActionReference) => ActionView | undefined | Promise<ActionView | undefined>;
  /** The visible rows whose input and output types some role names, in directory order. */
  withRoles(roles: readonly NonNullable<ActionView["action"]["required_roles"]>[number][]): readonly ActionView[] | Promise<readonly ActionView[]>;
  /** The one scene a reference means, or none; a reference several providers answer throws `actions.provider_ambiguous`. */
  scene(reference: SceneReference): ActionSceneView | undefined | Promise<ActionSceneView | undefined>;
  bindings(reference: SceneReference): Promise<readonly ActionSceneUsage[]>;
  choices(): readonly SubjectOfferChoiceView[] | Promise<readonly SubjectOfferChoiceView[]>;
}
export type ActionAvailabilityPolicy = ActionAvailabilityCheck & {
  /** One directory read may share a snapshot; invocation and effect checks always use the live function. */
  snapshotForDiscovery?(context: ActionCallContext): ActionAvailabilityCheck | Promise<ActionAvailabilityCheck>;
};

export interface LocalHostOptions<Runtime> {
  runtimeFactory: LocalHostRuntimeFactory<Runtime>;
  /** Synchronous lifecycle fence; does not grant project access. */
  assertProjectAvailable?(projectId: string): void;
  instanceId?: string;
  /** Identities the platform's own providers register later (a project's platform, when it opens): plugins are refused them from the start (`CapabilityRegistry.reserve`). */
  reservedSystemActions?: Iterable<{ readonly capability_id: string }>;
  /** Scene identities the platform's own providers register later: a plugin is refused a scene of one of them from the start (`ActionService.reserveScenes`). */
  reservedSystemScenes?: Iterable<{ readonly scene_id: string; readonly version: number }>;
  sceneAvailability?(context: ActionCallContext, scene: ActionSceneView): ActionAvailability | Promise<ActionAvailability>;
  actionAvailability?: ActionAvailabilityPolicy;
  /**
   * Whether a plugin calling as itself may use another provider's action: the Host's permission service (`actionPermission`), asked on
   * admission and before each effect. Absent, every such call is refused (batch 113 P 0a).
   */
  pluginPermits?(caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider): boolean;
  /** Additional input-specific authority; receives the verified caller and registered definition, never a plugin-supplied contract. */
  inputAuthority?(caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown): ActionInputAuthority | undefined;
  /** Throws to refuse a provider before it is registered: nothing is registered or written for a refused one. */
  admitActionProvider?(provider: ActionProvider, scenes?: readonly ActionSceneDefinition[]): void;
  /**
   * An evaluation room's alone (`evaluation/room.ts`): a platform action whose answers the question holds returns those. Its declaration, the
   * checks and reviews on its calls and their records stay the platform's; only what it gives back is the question's. Undefined: its own handler.
   */
  recordedAnswer?(provider: ActionProvider, definition: ActionDefinition): ((input: unknown, caller: ActionExecutionContext) => unknown) | undefined;
  /** Registration and withdrawal both change a provider's offers. Only registration supplies its scenes. */
  actionProvidersChanged?(provider: ActionProvider, scenes: readonly ActionSceneDefinition[] | undefined, offersChanged: boolean): void;
  /** Every call, once, as it ended (a handler's result or failure, or a refusal before any handler), with its caller and the operation's call id; never its input or result. */
  actionSettled?(caller: CallContext, action: CallDescription, outcome: CallOutcome): void;
  /** The collection exit: every call, once, with its input, result and timing (specs/observation-collection/contract-design.md §4). Must not throw. */
  actionObserved?(caller: CallContext, action: CallDescription, observation: CallObservation): void;
}

/** How long one queued project operation may hold everything else of the project before the log names it. */
const HELD_IN_LINE_WARN_MS = 20_000;
/** How long a call waits for a project being put to sleep before it is refused as closing (`waitForAwake`). */
const AWAKE_WAIT_MS = 5_000;

export interface RuntimeEntry<Runtime> {
  reference: LocalHostProjectReference;
  runtime: Promise<Runtime>;
  /** Populated once `runtime` resolves; allows synchronous inspection without opening asleep projects. */
  opened?: Runtime;
  state: "opening" | "ready" | "closing";
  operationTail: Promise<void>;
  activeUses: number;
  queuedUses: number;
  /** Live observations keep the runtime awake without occupying its call line or blocking an explicit close. */
  activityObservers: number;
  /** When a call last entered or left the project (`Date.now()`): a project unused for long may be put to sleep (`sleepIfIdle`). */
  lastUsedAt: number;
  idleWaiters: Array<() => void>;
  /** Aborted when the project starts closing: a wait only observes, so it ends then instead of holding close until it times out. */
  observing: AbortController;
  actionDisposers: Set<() => void>;
}

/** `holdsQueue`: the call sits on the project's line (or inside one that does); a concurrent call runs beside the line and holds nothing. */
export interface ProjectScope<Runtime> { entry: RuntimeEntry<Runtime>; runtime: Runtime; active: boolean; holdsQueue: boolean }

/** What the line asks of the Host that owns it. */
export interface ProjectLineHost {
  /** Throws once the Host no longer takes work. */
  assertRunning(): void;
  running(): boolean;
  assertProjectAvailable?(projectId: string): void;
  /** Whether the registered action runs beside the line (`runsBesideLine`): read from the registry, never from the caller. */
  concurrent(capability: Pick<HostCapabilityDescriptor, "capability_id" | "action_provider">): boolean;
}

/**
 * Whether a registered action runs beside the project's line instead of waiting in it. One declared `scheduling: "concurrent"` owns its
 * transactions across its awaits; a pure read (a query whose effect is `read`) changes nothing another operation relies on, so it does not
 * wait behind a long command. Every other command stays in line. Read from the registered descriptor, never from the caller.
 * A pure read is not cancelled when the project starts closing (`callSignal` is for declared concurrent work): it is short, and close waits for it.
 */
export function runsBesideLine(descriptor: Pick<HostCapabilityDescriptor, "capability_id" | "operation" | "action"> | undefined): boolean {
  const action = descriptor?.action;
  if (!action) return false;
  return action.scheduling === "concurrent" || (descriptor.operation === "query" && action.effect === "read");
}

export function normalizeReference(reference: LocalHostProjectReference): LocalHostProjectReference {
  const normalized = {
    project_id: reference.project_id.trim(),
    storage_key: reference.storage_key.trim(),
  };
  if (!normalized.project_id || !normalized.storage_key) {
    throw hostErrors.project_invalid("Empty project reference", { key: "common.error.invalid" });
  }
  return normalized;
}

function assertSameIdentity(current: LocalHostProjectReference, next: LocalHostProjectReference): void {
  if (current.project_id !== next.project_id || current.storage_key !== next.storage_key) {
    throw hostErrors.project_identity_conflict("Storage key maps to different projects", { key: "common.error.invalid" });
  }
}

/**
 * Closes a project's runtime once it has opened. An open that failed (the Host closing under it, say) has already told
 * its own caller why; there is nothing to close, and the Host's close goes on (HOST-CLOSE-01).
 */
async function closeOpened<Runtime>(runtime: Promise<Runtime>, close: (runtime: Runtime) => void | Promise<void>): Promise<boolean> {
  const opened = await runtime.then(value => ({ value }), () => null);
  if (!opened) return false;
  await close(opened.value);
  return true;
}

function markEntryUsed(quiet: AsyncLocalStorage<true>, entry: RuntimeEntry<unknown>): void {
  if (!quiet.getStore()) entry.lastUsedAt = Date.now();
}

function waitForAwake<Runtime>(
  sleeping: Map<string, { closing: Promise<unknown>; usedAt: number }>,
  scope: AsyncLocalStorage<ProjectScope<Runtime>>,
  reference: LocalHostProjectReference,
): Promise<void> | undefined {
  const key = reference.storage_key.trim(), closing = sleeping.get(key)?.closing;
  // A call from the project's own work, which its close may be waiting for, is refused as closing, as before: waiting would never end.
  if (!closing || scope.getStore()?.entry.reference.storage_key === key) return undefined;
  // Nor does any other call wait longer than a close takes; past that it is refused as closing too.
  return new Promise<void>(resolve => {
    const timer = setTimeout(resolve, AWAKE_WAIT_MS);
    timer.unref?.();
    const done = () => { clearTimeout(timer); resolve(); };
    void closing.then(done, done);
  });
}

async function closeRuntimeEntry<Runtime>(
  entries: Map<string, RuntimeEntry<Runtime>>,
  closingKeys: Set<string>,
  host: ProjectLineHost,
  runtimeFactory: LocalHostRuntimeFactory<Runtime>,
  storageKey: string,
  entry: RuntimeEntry<Runtime>,
): Promise<boolean> {
  entry.state = "closing";
  entry.observing.abort(host.running()
    ? hostErrors.project_closing("Project runtime closing", { key: "workbench.local.error.project-closing" })
    : new ActionError("actions.host_closed", "Action host closed", { text_key: "common.error.unavailable" }));
  closingKeys.add(storageKey);
  try {
    await entry.operationTail;
    if (entry.activeUses > 0) {
      await new Promise<void>(resolve => { entry.idleWaiters.push(resolve); });
    }
    return await closeOpened(entry.runtime, runtime => runtimeFactory.close(runtime, entry.reference));
  } finally {
    for (const dispose of entry.actionDisposers) dispose();
    if (entries.get(storageKey) === entry) entries.delete(storageKey);
    closingKeys.delete(storageKey);
  }
}

async function runHeldInLine<Output>(
  reference: LocalHostProjectReference,
  capability: Pick<HostCapabilityDescriptor, "capability_id">,
  run: () => Promise<Output>,
): Promise<Output> {
  const started = Date.now();
  const watch = setInterval(
    () => hostLog.warn("actions", "project_queue_held", undefined, { capability: `${capability.capability_id}`, project_id: reference.project_id, seconds: Math.round((Date.now() - started) / 1000) }),
    HELD_IN_LINE_WARN_MS,
  );
  watch.unref?.();
  try { return await run(); } finally { clearInterval(watch); }
}

/**
 * The projects a Host has open, and the line each one's operations wait in. Each storage key is opened exactly once, including
 * concurrent discovery, and all of its queued action calls are serialized through that Project runtime. The Home's own line is
 * `HomeLine`; a project's is the same mechanism with one runtime behind it.
 */
export class ProjectLine<Runtime> {
  private readonly entries = new Map<string, RuntimeEntry<Runtime>>();
  private readonly closingKeys = new Set<string>();
  /** The close under way for each project, so a second close waits for it instead of closing the same runtime twice. */
  private readonly closings = new Map<string, Promise<boolean>>();
  /** How many times each project was closed on purpose, so a sleep that ends after one does not mark it asleep again. */
  private readonly purposeful = new Map<string, number>();
  /** Projects being put to sleep: a call that comes meanwhile waits for it, then opens the project again (`waitForAwake`). */
  private readonly sleeping = new Map<string, { closing: Promise<unknown>; usedAt: number }>();
  /** Projects put to sleep and not opened since, with when they had last been used then: what the Home read of them before still holds. */
  private readonly rested = new Map<string, number>();
  /** Projects closed on purpose (not put to sleep) and not opened since: the Home does not open them to read them. */
  private readonly dismissed = new Set<string>();
  /** Reads that do not count as using a project (`quietly`): the Home's own reads, which must not keep every project awake. */
  private readonly quiet = new AsyncLocalStorage<true>();
  /** Quiet reads under way, some of them started by no request (the Home's background pass): the Host waits for them before it closes. */
  private readonly quietWork = new Set<Promise<unknown>>();
  private readonly scope = new AsyncLocalStorage<ProjectScope<Runtime>>();

  constructor(private readonly runtimeFactory: LocalHostRuntimeFactory<Runtime>, private readonly host: ProjectLineHost) {}

  /** The runtime scope the running call belongs to, if it runs inside one. */
  currentScope(): ProjectScope<Runtime> | undefined { return this.scope.getStore(); }

  /** Whether the call that is running belongs to a project that has started closing. */
  scopeClosing(): boolean { return this.scope.getStore()?.entry.state === "closing"; }

  isBusy(storageKey: string): boolean {
    const entry = this.entries.get(storageKey.trim());
    return !!entry && (entry.state !== "ready" || entry.activeUses > 0 || entry.queuedUses > 0);
  }

  /** Synchronously lists currently opened (non-closing) project runtimes without waking asleep projects. */
  openRuntimes(): Runtime[] {
    const result: Runtime[] = [];
    for (const entry of this.entries.values()) {
      if (entry.state !== "closing" && entry.opened !== undefined) result.push(entry.opened);
    }
    return result;
  }

  /** Runs `work` without it counting as use of the projects it reads: they go to sleep as if it had not read them (`sleepIfIdle`). */
  quietly<T>(work: () => T): T {
    const result = this.quiet.run(true, work);
    if (result instanceof Promise) {
      const settled: Promise<unknown> = result.then(() => undefined, () => undefined).finally(() => this.quietWork.delete(settled));
      this.quietWork.add(settled);
    }
    return result;
  }

  /** Every quiet read under way has finished: once the Host stops opening projects, they end with refusals and give back what they hold. */
  async quietSettled(): Promise<void> {
    while (this.quietWork.size) await Promise.all([...this.quietWork]);
  }

  /** A project that is not open: put to sleep (`asleep`), closed on purpose (`closed`), or not opened since start (`never`). */
  rest(storageKey: string): { state: "open" | "asleep" | "closed" | "never"; usedAt: number | undefined } {
    if (this.dismissed.has(storageKey)) return { state: "closed", usedAt: undefined };
    const sleeping = this.sleeping.get(storageKey);
    if (sleeping) return { state: "asleep", usedAt: sleeping.usedAt };
    const entry = this.entries.get(storageKey);
    if (entry) return { state: "open", usedAt: entry.lastUsedAt };
    if (this.rested.has(storageKey)) return { state: "asleep", usedAt: this.rested.get(storageKey) };
    return { state: "never", usedAt: undefined };
  }

  isClosing(storageKey: string): boolean { return this.closingKeys.has(storageKey); }

  /** A Catalog call can follow an existing runtime's closure without opening a runtime to get a signal. */
  existingObservation(reference: LocalHostProjectReference): Pick<RuntimeEntry<Runtime>, "observing"> | undefined {
    return this.entries.get(reference.storage_key);
  }

  /** Follow an already open runtime until the caller or the runtime closes. */
  observeActivity(reference: LocalHostProjectReference, owner: AbortSignal): AbortSignal {
    this.host.assertRunning();
    const normalized = normalizeReference(reference), entry = this.entries.get(normalized.storage_key);
    if (!entry || !this.isReady(entry)) throw hostErrors.project_closing("Project runtime unavailable", { key: "workbench.local.error.project-closed" });
    assertSameIdentity(entry.reference, normalized);
    const lifetime = AbortSignal.any([owner, entry.observing.signal]);
    lifetime.throwIfAborted();
    entry.activityObservers += 1;
    markEntryUsed(this.quiet, entry);
    lifetime.addEventListener("abort", () => {
      entry.activityObservers -= 1;
      markEntryUsed(this.quiet, entry);
    }, { once: true });
    return lifetime;
  }

  /** The entry still serves its storage key and has not started closing. */
  isLive(entry: RuntimeEntry<Runtime>): boolean {
    return entry.state !== "closing" && this.entries.get(entry.reference.storage_key) === entry;
  }

  /** The entry has opened and still serves its storage key. */
  isReady(entry: RuntimeEntry<Runtime>): boolean {
    return entry.state === "ready" && this.entries.get(entry.reference.storage_key) === entry;
  }

  ensureEntry(reference: LocalHostProjectReference): RuntimeEntry<Runtime> {
    this.host.assertRunning();
    const normalized = normalizeReference(reference);
    this.host.assertProjectAvailable?.(normalized.project_id);
    this.assertCompatibleReference(normalized);
    if (this.closingKeys.has(normalized.storage_key)) {
      throw hostErrors.project_closing("Project runtime closing", { key: "workbench.local.error.project-closing" });
    }
    const existing = this.entries.get(normalized.storage_key);
    if (inLanguagePreview() && existing?.state !== "ready") throw languagePreviewUnavailable();
    if (existing) { markEntryUsed(this.quiet, existing); return existing; }
    this.rested.delete(normalized.storage_key);
    this.dismissed.delete(normalized.storage_key);
    const entry: RuntimeEntry<Runtime> = {
      reference: normalized, runtime: Promise.resolve().then(() => this.runtimeFactory.open(normalized)),
      state: "opening", operationTail: Promise.resolve(),
      activeUses: 0, queuedUses: 0, activityObservers: 0, lastUsedAt: this.quiet.getStore() ? 0 : Date.now(),
      idleWaiters: [], observing: new AbortController(), actionDisposers: new Set(),
    };
    this.entries.set(normalized.storage_key, entry);
    entry.runtime.then(
      runtime => { entry.opened = runtime; if (entry.state === "opening") entry.state = "ready"; },
      () => {
        for (const dispose of entry.actionDisposers) dispose();
        if (this.entries.get(normalized.storage_key) === entry) this.entries.delete(normalized.storage_key);
      },
    );
    return entry;
  }

  assertCompatibleReference(reference: LocalHostProjectReference): void {
    this.host.assertRunning();
    const sameProject = [...this.entries.values()].find(entry => entry.reference.project_id === reference.project_id);
    if (sameProject && sameProject.reference.storage_key !== reference.storage_key) {
      throw hostErrors.project_identity_conflict("Project already bound to another storage location", { key: "common.error.invalid" });
    }
    const existing = this.entries.get(reference.storage_key);
    if (existing) assertSameIdentity(existing.reference, reference);
  }

  async enqueue<Output>(
    reference: LocalHostProjectReference,
    capability: Pick<HostCapabilityDescriptor, "capability_id" | "action_provider">,
    execute: () => Promise<Output>,
    step = false,
  ): Promise<Output> {
    const sleeping = waitForAwake(this.sleeping, this.scope, reference);
    if (sleeping) await sleeping;
    const entry = this.ensureEntry(reference);
    const run = async (holdsQueue: boolean) => {
      const scope = { entry, runtime: await entry.runtime, active: true, holdsQueue };
      return this.scope.run(scope, async () => { try { return await execute(); } finally { scope.active = false; } });
    };
    const parent = this.scope.getStore();
    if (parent?.active && parent.entry === entry && (parent.holdsQueue || step)) return run(parent.holdsQueue);
    if (this.host.concurrent(capability)) return this.withRuntime(reference, () => run(false));
    entry.queuedUses += 1;
    const operation = entry.operationTail.then(() => runHeldInLine(reference, capability, () => run(true)));
    entry.operationTail = operation.then(() => undefined, () => undefined);
    try { return await operation; } finally { entry.queuedUses -= 1; markEntryUsed(this.quiet, entry); }
  }

  /** Direct composition port for Host code that works inside one project's runtime. */
  async withRuntime<Result>(
    reference: LocalHostProjectReference,
    operation: (runtime: Runtime) => Result | Promise<Result>,
  ): Promise<Result> {
    const sleeping = waitForAwake(this.sleeping, this.scope, reference);
    if (sleeping) await sleeping;
    const entry = this.ensureEntry(reference);
    entry.activeUses += 1;
    try {
      return await operation(await entry.runtime);
    } finally {
      entry.activeUses -= 1;
      markEntryUsed(this.quiet, entry);
      if (entry.activeUses === 0) for (const resolve of entry.idleWaiters.splice(0)) resolve();
    }
  }

  /** Observe an already running project without constructing or activating one. */
  async withExistingRuntime<Result>(reference: LocalHostProjectReference, operation: (runtime: Runtime) => Result | Promise<Result>): Promise<Result | null> {
    this.host.assertRunning();
    const normalized = normalizeReference(reference);
    this.host.assertProjectAvailable?.(normalized.project_id);
    const entry = this.entries.get(normalized.storage_key);
    if (!entry || entry.state !== "ready" || entry.reference.project_id !== normalized.project_id) return null;
    entry.activeUses += 1;
    try {
      const runtime = await entry.runtime;
      this.host.assertRunning();
      this.host.assertProjectAvailable?.(normalized.project_id);
      if (!this.isReady(entry)) return null;
      return await operation(runtime);
    } finally {
      entry.activeUses -= 1;
      if (entry.activeUses === 0) for (const resolve of entry.idleWaiters.splice(0)) resolve();
    }
  }

  /** Current project states, owned by the caller; listing projects never copies the capability directory. */
  projects(): LocalHostStatus["projects"] {
    return [...this.entries.values()]
      .map(entry => ({ ...entry.reference, state: entry.state }))
      .sort((left, right) => left.storage_key.localeCompare(right.storage_key));
  }

  closeProject(referenceOrStorageKey: LocalHostProjectReference | string): Promise<boolean> {
    const storageKey = typeof referenceOrStorageKey === "string"
      ? referenceOrStorageKey.trim()
      : normalizeReference(referenceOrStorageKey).storage_key;
    // Closed on purpose, open or asleep: the Home neither reads it nor opens it to read it until it is opened again.
    this.rested.delete(storageKey);
    this.dismissed.add(storageKey);
    this.purposeful.set(storageKey, (this.purposeful.get(storageKey) ?? 0) + 1);
    return this.closeKey(storageKey);
  }

  private closeKey(storageKey: string): Promise<boolean> {
    const under = this.closings.get(storageKey);
    if (under) return under;
    const entry = this.entries.get(storageKey);
    if (!entry) return Promise.resolve(false);
    // The entry goes before anyone waiting on it hears the close finished, so a close asked after that closes what is open then.
    const closing: Promise<boolean> = closeRuntimeEntry(this.entries, this.closingKeys, this.host, this.runtimeFactory, storageKey, entry)
      .finally(() => { if (this.closings.get(storageKey) === closing) this.closings.delete(storageKey); });
    this.closings.set(storageKey, closing);
    return closing;
  }

  /**
   * Closes a project nobody has used for `idleMs` and that has nothing running: no call in it or waiting for it, and
   * `hasLiveWork` (asked last, it may wait) says no work of it would end. Checked again just before closing; a call that comes while it
   * closes waits and opens it again (`waitForAwake`). Whether it was put to sleep.
   */
  async sleepIfIdle(storageKey: string, idleMs: number, hasLiveWork: () => Promise<boolean>): Promise<boolean> {
    const entry = this.entries.get(storageKey);
    const idle = () => !!entry && this.isReady(entry) && entry.activeUses === 0 && entry.queuedUses === 0
      && entry.activityObservers === 0 && Date.now() - entry.lastUsedAt >= idleMs;
    if (!idle()) return false;
    const usedAt = entry!.lastUsedAt;
    if (await hasLiveWork() || !idle() || entry!.lastUsedAt !== usedAt) return false;
    const purposeful = this.purposeful.get(storageKey);
    const closing = this.closeKey(storageKey).then(closed => {
      // Closed on purpose meanwhile (deleted, restored, synced): it stays closed, not asleep.
      if (closed && this.purposeful.get(storageKey) === purposeful) {
        this.dismissed.delete(storageKey);
        this.rested.set(storageKey, usedAt);
      }
      return closed;
    });
    const sleepingEntry = { closing, usedAt };
    this.sleeping.set(storageKey, sleepingEntry);
    try { return await closing; }
    finally { if (this.sleeping.get(storageKey) === sleepingEntry) this.sleeping.delete(storageKey); }
  }

  /** Settled once no call is under way in the project or waiting for it: what `sleepIfIdle` asks first. */
  async unused(storageKey: string): Promise<void> {
    for (let entry = this.entries.get(storageKey); entry && (entry.activeUses > 0 || entry.queuedUses > 0); entry = this.entries.get(storageKey)) {
      const current = entry;
      if (current.activeUses > 0) await new Promise<void>(resolve => { current.idleWaiters.push(resolve); });
      else await current.operationTail;
    }
  }

  /** Closes every project that is open now. */
  closeAll(): Promise<boolean[]> {
    return Promise.all([...this.entries.keys()].map(key => this.closeProject(key)));
  }
}

/**
 * Project-runtime lifecycle layer for `LocalHost`: owns `instanceId`, the capability registry, host running state,
 * and `ProjectLine` delegation. Kept as a base class so `LocalHost` stays focused on action/scene composition.
 */
export class LocalHostRuntimeBase<Runtime> {
  readonly instanceId: string;
  readonly capabilities = new CapabilityRegistry<ActionCallContext>();
  protected readonly line: ProjectLine<Runtime>;
  protected state: "running" | "closing" | "closed" = "running";

  constructor(protected readonly options: LocalHostOptions<Runtime>) {
    this.instanceId = options.instanceId?.trim() || `local-host-${randomUUID()}`;
    this.line = new ProjectLine(options.runtimeFactory, {
      assertRunning: () => this.assertRunning(),
      assertProjectAvailable: projectId => options.assertProjectAvailable?.(projectId),
      running: () => this.state === "running",
      concurrent: capability => runsBesideLine(this.capabilities.descriptor(capability, capability.action_provider?.project_id)),
    });
  }

  projectClosingSignal(reference: LocalHostProjectReference): AbortSignal | undefined {
    this.assertProjectOpenForCatalog(reference);
    return this.line.existingObservation(reference)?.observing.signal;
  }

  observeProjectActivity(reference: LocalHostProjectReference, lifetime: AbortSignal): AbortSignal {
    return this.line.observeActivity(reference, lifetime);
  }

  assertProjectOpenForCatalog(reference: LocalHostProjectReference): void {
    this.assertRunning();
    this.line.assertCompatibleReference(reference);
    this.options.assertProjectAvailable?.(reference.project_id);
    if (this.line.isClosing(reference.storage_key)) throw new ActionError("actions.host_closed", "Project runtime closing", { text_key: "workbench.local.error.project-closing" });
  }

  /** Direct composition port for Host code that works inside one project's runtime. */
  withRuntime<Result>(reference: LocalHostProjectReference, operation: (runtime: Runtime) => Result | Promise<Result>): Promise<Result> {
    return this.line.withRuntime(reference, operation);
  }

  /** Whether the Host still takes work, without copying every registered capability as status() does. */
  lifecycle(): LocalHostStatus["state"] { return this.state; }

  /** Current project states, owned by the caller; listing projects never copies the capability directory. */
  projects(): LocalHostStatus["projects"] { return this.line.projects(); }

  closeProject(referenceOrStorageKey: LocalHostProjectReference | string): Promise<boolean> {
    return this.line.closeProject(referenceOrStorageKey);
  }

  withExistingRuntime<Result>(reference: LocalHostProjectReference, operation: (runtime: Runtime) => Result | Promise<Result>): Promise<Result | null> {
    return this.line.withExistingRuntime(reference, operation);
  }

  isProjectBusy(storageKey: string): boolean { return this.line.isBusy(storageKey); }

  /** Settled once no call is under way in the project or waiting for it (`ProjectLine.unused`). */
  projectUnused(storageKey: string): Promise<void> { return this.line.unused(storageKey.trim()); }

  /** Synchronously lists currently opened project runtimes without opening asleep or closed projects. */
  openRuntimes(): Runtime[] { return this.line.openRuntimes(); }

  /** Runs `work` without it counting as use of the projects it reads (`ProjectLine.quietly`). */
  quietly<T>(work: () => T): T { return this.line.quietly(work); }

  /** Whether the project is open, asleep, closed on purpose or not opened yet, and when it was last used (`ProjectLine.rest`). */
  projectRest(storageKey: string): ReturnType<ProjectLine<Runtime>["rest"]> { return this.line.rest(storageKey); }

  /** Closes the project if it has been idle for `idleMs` and nothing of it is running (`ProjectLine.sleepIfIdle`). */
  sleepIfIdle(storageKey: string, idleMs: number, hasLiveWork: () => Promise<boolean>): Promise<boolean> {
    return this.line.sleepIfIdle(storageKey, idleMs, hasLiveWork);
  }

  protected assertRunning(): void {
    if (this.state !== "running") throw hostErrors.closed("Local Host closed", { key: "common.error.invalid" });
  }
}
