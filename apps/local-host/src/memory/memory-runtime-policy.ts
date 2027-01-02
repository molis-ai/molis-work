import { isDeepStrictEqual } from "node:util";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type {
  AgentMemoryCaller, AgentMemoryExtractor, AgentMemorySourceRef, AgentMemorySourceRequest,
  AgentMemorySourceSnapshot, AgentRunRef, AgentRuntimeAdapter, AgentSessionRef, AgentSessionView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { type AgentSaidAnswer, saidAnswersIn } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { memoryStorePlace } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type MemoryCardAccess, MEMORY_CONSUMERS, MEMORY_EVERYWHERE, type MemoryConsumer, type MemoryPrefs } from "@molis-ai/molis-work-contracts/services/memory";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { formationAllowed, MEMORY_ALWAYS, MEMORY_LAYER, MEMORY_MAY_CHANGE, memoryErrors, pluginReadsKind, reachesPlugin, spaceOf, type MemoryCallsApi, type MemoryForgettingPhase, type MemoryInputIdentity, type MemoryReaderIdentity, readMemoryInputSource, type AssistantMemorySourceWork } from "@molis-ai/molis-work-service-memory";
import { onPluginChanged } from "../effective-plugin-manifests.js";
import { PROLOGUE_APP_ID } from "@molis-ai/molis-work-service-agent-host";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { memorySceneTaxonomy, pluginMemoryScene } from "./memory-plugin-scene.js";

type Options = NonNullable<PrologueNodeAdapterOptions["memory"]>;
type Request = Parameters<Options["authorize"]>[1];
type Decision = Awaited<ReturnType<Options["authorize"]>>;
type SessionOwner = NonNullable<Parameters<Options["authorize"]>[2]>["owner"];
type Target = Parameters<Options["authorize"]>[3];
type SourcePort = NonNullable<Options["sources"]>;

/** Current facts of the already-open Memory owner. No second ledger or cached grant. */
export interface MemoryRuntimePolicyOwner {
  alive(): boolean;
  /** One synchronous read of the forgetting facts for one decision; never kept across an `await`. */
  forgettingPhase(): MemoryForgettingPhase;
  /** The switches a space is under: the person's own for everywhere and the personal space, else that project's. */
  prefsIn(space: string): MemoryPrefs;
  /** The one rule for which spaces a reader may bind now. `automatic`: only those that come up by themselves. */
  bindableSpaces(caller: Reader, automatic?: boolean): readonly string[];
  /** 谁会翻: how far the cards of one memory let this reader at it, and whether any card is open to it in full (`MemoryCardAccess`). */
  cards(caller: Reader): { access(memoryId: string): MemoryCardAccess; inFull: boolean };
  /** Where a memory is used and of what kind, as the log last recorded it; nothing for one it does not know. The store's question names a memory and says nothing of it. */
  lastKnown(memoryId: string): { spaces: readonly string[]; kind?: string };
  /** 本次对话不用: what the person keeps out of this conversation, asked for each decision. */
  skipped(actorId: string, sessionId: string): readonly string[];
  /** Whether a started Session clear planned these exact entries; see `MemorySessionClear.authorizePurge`. */
  authorizeSessionPurge?(caller: AgentMemoryCaller, request: MemorySessionPurgeRequest): boolean;
  projectExists(projectId: string): Promise<boolean | null>;
  /** Present only during the trusted project-deletion hook, never from an Action's input. */
  deletingProject(): string | undefined;
}
export interface MemorySessionPurgeRequest {
  selection: { session_ref: { kind: "session"; id: string; revision: 1 }; operation_id: string };
  ids: readonly string[];
}
type Reader = Pick<AgentMemoryCaller, "actor_id" | "project_id" | "plugin_id" | "for_plugin" | "session_id" | "spaces" | "skipped"> & { consumer: MemoryConsumer; person?: boolean };

export type { MemoryForgettingPhase };

/** The matrix grants the SDK's three actions; `judgeMemoryOperation` below narrows each operation (save, propose, manage-read, delete…) on live facts. */
const ACTIONS = ["read", "write", "approve"] as const;
const KINDS = ["preference", "convention", "fact", "experience", "habit", "project-decision"] as const;
// Decision 88 D8: disarm SDK formation's 120s wall-clock ceiling; extraction streams are bounded by `modelIdleMinutes` and caller/C-09 signals.
const UNBOUNDED_FORMATION_TIMEOUT_MS = 100 * 365 * 24 * 60 * 60 * 1000;

/**
 * A card is given whole, however many a round opens (MR-26): what one round carries is bounded by its model's window alone (a tenth of it, the directory of cards included: `memoryTokens`).
 */
const UNBOUNDED = { maxCandidates: Number.MAX_SAFE_INTEGER, maxScanned: Number.MAX_SAFE_INTEGER, maxItems: Number.MAX_SAFE_INTEGER, maxChars: Number.MAX_SAFE_INTEGER, budgetTokens: Number.MAX_SAFE_INTEGER };

/**
 * The App's declared classification over the Home's scene list (`memorySceneTaxonomy`). A scene says where a memory was noted, never who may read it:
 * that is asked at each operation below, by its spaces, its kind, its card and 谁能用.
 */
function declaredPolicy(scenes: readonly string[], extractor?: AgentMemoryExtractor): Options["policy"] {
  return {
    preset: "manual",
    taxonomy: {
      scenes: { values: scenes.map(id => ({ id, label: id })) },
      kinds: { values: KINDS.map(id => ({ id, label: id })) },
      lifecycles: { values: [{ id: "long-term", label: "long-term", retention: "persistent" },
        { id: "short-term", label: "short-term", retention: "expiry" }, { id: "session", label: "session", retention: "session" }] },
      extra: [MEMORY_MAY_CHANGE, MEMORY_ALWAYS, MEMORY_LAYER],
    },
    // The runtime takes the narrower of the two, and gives a whole round no more than this one.
    budgets: UNBOUNDED,
    matrix: { default: { actions: ["read", "write"], formation: [] },
      rows: scenes.map(scene => ({ id: scene, selector: { scenes: [scene], consumers: [...MEMORY_CONSUMERS] },
        actions: ACTIONS, formation: extractor ? ["run-end" as const, "app-scheduled" as const] : [],
        read: { modes: ["explicit", "task", "resident"] as const, visible: { scenes } },
        write: { approval: "person-or-policy" as const, classes: { scenes } },
        budgets: UNBOUNDED,
      })),
    },
  };
}

type State = { owner: MemoryRuntimePolicyOwner; deletion: boolean };
const readerOf = (caller: AgentMemoryCaller): Reader => ({ actor_id: caller.actor_id, project_id: caller.project_id, plugin_id: caller.plugin_id, ...(caller.for_plugin ? { for_plugin: caller.for_plugin } : {}),
  consumer: MEMORY_CONSUMERS.find(value => value === caller.consumer)!, ...(caller.session_id ? { session_id: caller.session_id } : {}), ...(caller.person ? { person: true } : {}), ...(caller.spaces ? { spaces: caller.spaces } : {}), ...(caller.skipped ? { skipped: caller.skipped } : {}) });

/** The person clearing one Session's memories from its own page: the plan names each entry before any delete. */
function inspection(caller: AgentMemoryCaller, request: Request, state: State, session: { owner: SessionOwner } | undefined, home?: string) {
  const binding = caller.memory_session, selection = request.purgeSelection!, owner = session?.owner;
  if (request.operation !== "delete" || !binding || !owner || caller.person !== true || caller.consumer !== "ui" || caller.purpose !== "management" || state.deletion
    || selection.sessionRef.id !== binding.session.session_id || selection.sessionRef.revision !== 1
    || binding.target.project_id !== caller.project_id || binding.current_scene !== caller.current_scene) return false;
  const ownerMatches = binding.target.kind === "assistant"
    ? owner.plugin_id === ASSISTANT_PLUGIN_ID && owner.install_id === ASSISTANT_INSTALL_ID
    : Boolean(binding.target.plugin_id) && owner.plugin_id === binding.target.plugin_id
      && pluginMemoryScene(owner.plugin_id, undefined, owner.project_id, home) === binding.target.kind;
  if (!owner.install_id || owner.actor_id !== caller.actor_id || owner.project_id !== caller.project_id || !ownerMatches) return false;
  // The scan that finds the Session's entries names none; every actual delete names the planned ones, in the one place they are kept.
  if (!request.refs?.length) return true;
  return inStore(caller, request) && state.owner.authorizeSessionPurge?.(caller, { selection: { session_ref: { kind: "session", id: selection.sessionRef.id, revision: 1 }, operation_id: selection.operationId },
    ids: request.refs.map(ref => ref.id) }) === true;
}

/** The one place a person's memories are kept; an operation on any other is refused. */
function inStore(caller: AgentMemoryCaller, request: Request): boolean {
  const place = memoryStorePlace(caller.actor_id);
  return request.scopes.length > 0 && request.scopes.every(one => one.scope === place.scope && one.owner === place.owner);
}

/**
 * Whether this reader's spaces are all still allowed. A Run's were fixed when it started: one closed since (the switch between spaces, a
 * project's memory, this reader) ends the reads of the whole round, which goes on without memories, and the next round binds anew (C-09).
 */
function boundStill(caller: AgentMemoryCaller, state: State): boolean {
  if (!caller.spaces?.length) return false;
  const now = state.owner.bindableSpaces(readerOf(caller));
  return caller.spaces.every(space => now.includes(space));
}

/** A write that only takes spaces away from the one memory it changes. */
function narrowing(target: Target): boolean {
  const next = target?.meta?.applies_when?.spaces, was = target?.changing?.length === 1 ? target.changing[0]!.applies_when?.spaces : undefined;
  return !!next?.length && !!was && next.length < was.length && next.every(space => was.includes(space));
}

/** One operation, judged synchronously on the current facts; `revoked` re-runs it before each return and commit. */
function judgeMemoryOperation(caller: AgentMemoryCaller, request: Request, state: State, home: string | undefined, session?: { owner: SessionOwner }, target?: Target): Omit<Decision, "current"> {
  const deny = { allowed: false };
  // What a Run already carries is asked about by name before each of its model requests. Refused whole, the question would fail the Run; closed
  // to it, those memories are taken out of what it goes on with, and it goes on (MR-20, MR-24). Any other read of a closed one is refused alike.
  const withheld = { allowed: true, restrictions: [{ read: "none" as const }] };
  if (request.appId !== PROLOGUE_APP_ID) return deny;
  if (request.purgeSelection) return { allowed: inspection(caller, request, state, session, home) };
  if (!inStore(caller, request)) return deny;
  const operation = request.operation, managing = caller.person === true && caller.purpose === "management";
  const reading = operation === "read" || operation === "manage-read";
  // An erase (user decision 61), marked by the memory owner's code only, writes its cleaned copy and purges the memory it replaces and
  // the duplicates merged into it, each named in its own call (`erase_target`): it reads what that purge clears and deletes the one named, nothing else.
  const erasing = !managing && caller.change === "erase" && !!caller.erase_target;
  const onTarget = !!request.refs?.length && request.refs.every(ref => ref.id === caller.erase_target);
  // Its own reads: the place it writes its copy into and purges from (what the purge clears, whether a copy is already there), or the target.
  const erasingRead = erasing && reading && (onTarget || !request.refs?.length);
  // An entry accepted for forgetting takes no new change, and no read may return it while its cleanup is pending; the person's
  // management reads and the delete itself still reach it. A read naming nothing goes on for all the others: what it finds is
  // checked one by one by the memory service's own listing.
  // A deleted project is taken off one that may still be taken back.
  if (operation !== "delete" && !(operation === "manage-read" && managing || erasingRead || state.deletion && operation === "save") && request.refs?.length) {
    const phase = state.owner.forgettingPhase();
    if (request.refs.some(ref => reading ? phase.cleanupPending(ref.id) : (["memory", "memory-candidate"] as const).some(kind => phase.isForgotten(kind, ref.id)))) return operation === "read" ? withheld : deny;
  }
  // A deleted project takes what only it used, and stops being named by the rest.
  if (state.deletion) return { allowed: operation === "manage-read" || operation === "delete" || operation === "save" };
  if (managing && (operation === "manage-read" || operation === "delete")) return { allowed: true };
  if (erasingRead || erasing && operation === "delete" && onTarget) return { allowed: true };
  if (operation === "delete") return deny;
  const here = spaceOf(caller), prefs = state.owner.prefsIn(here), forms = formationAllowed(state.owner.prefsIn(MEMORY_EVERYWHERE), prefs);
  if (operation === "read") {
    const cards = state.owner.cards(readerOf(caller)), named = request.refs ?? [];
    if (!boundStill(caller, state)) return named.length ? withheld : deny;
    // One on no card open to this reader is not handed over by name either, nor one the person keeps out of its conversation: the runtime
    // goes on carrying what an earlier round of it was given, and asks here before each request. A round goes by what was kept out as it began:
    // refused one of those it carries it would drop all of them, in the middle of its work.
    if (named.some(ref => cards.access(ref.id) === "none")) return withheld;
    if (named.length && caller.session_id) { const out = caller.skipped ?? state.owner.skipped(caller.actor_id, caller.session_id); if (named.some(ref => out.includes(ref.id))) return withheld; }
    if (!reachesPlugin(caller)) return { allowed: true };
    // What a plugin's AI is never given is closed in the store itself, but for the cards it was let into: of every memory when it names none,
    // where what depends on the memory's spaces is checked for each one (the service's own reads); of the ones it names, by the
    // kind and the places of each.
    const handed = KINDS.filter(kind => pluginReadsKind(kind, [here], here)), given = new Set<string>(named.length ? [] : cards.inFull ? KINDS : handed);
    for (const ref of named) {
      const { spaces, kind } = state.owner.lastKnown(ref.id), full = cards.access(ref.id) === "full";
      // One the log knows nothing of is given only if it turns out to be of a kind that is given wherever it is used.
      for (const one of kind ? [kind] : full ? KINDS : handed.filter(any => pluginReadsKind(any, [], here))) if (full || pluginReadsKind(one, spaces, here)) given.add(one); else return withheld;
    }
    const closed = KINDS.filter(kind => !given.has(kind));
    return { allowed: true, ...(closed.length ? { restrictions: [{ kinds: closed, read: "none" as const }] } : {}) };
  }
  const mayUse = caller.spaces ? boundStill(caller, state) && caller.spaces.includes(here) : !caller.session_id && state.owner.bindableSpaces(readerOf(caller)).includes(here);
  if (operation === "manage-read") {
    // A management read is narrowed by no space, so an AI has none: only the memory service's own, for its own decision, which hands on
    // no more than the caller's spaces allow, and the receipt of the one suggestion it formed.
    const candidate = caller.candidate_access;
    if (candidate?.purpose === "formation-receipt" && request.refs?.length === 1 && request.refs[0]!.id === candidate.candidate_id)
      return { allowed: caller.purpose === "management" && prefs.enabled && forms && (caller.source_use !== "learning" || prefs.learn_from_work) && mayUse };
    return { allowed: caller.screened === true && (caller.spaces ? boundStill(caller, state) : !caller.session_id && state.owner.bindableSpaces(readerOf(caller)).length > 0)
      || candidate?.purpose === "proposal-check" && !!candidate.operation_id && prefs.enabled && forms && (caller.person === true || mayUse) };
  }
  // The person writes only where memory is on in one of the spaces a memory is used in, before and after; what is off is still seen,
  // deleted, and no longer used in a space they clear.
  if (managing) return { allowed: narrowing(target) || [target?.meta, ...target?.changing ?? []].every(meta => !meta?.applies_when?.spaces || meta.applies_when.spaces.some(space => state.owner.prefsIn(space).enabled)) };
  if (!prefs.enabled || !mayUse && caller.person !== true) return deny;
  if (operation === "promote" && (!forms || !prefs.learn_from_work || !prefs.auto)) return deny;
  if (erasing && operation === "save") return { allowed: true };
  // Switching a memory off only narrows its use: allowed while forming is off (user 2026-11-12); marked by the memory owner's code only.
  if (operation !== "promote" && (operation === "accept" || !forms && !(operation === "save" && caller.change === "disable"))) return deny;
  // A direct write, promotion or class change names what it stores (`target`): a plugin stores only in its own namespace, and only what it could read back.
  const stored = target?.meta ?? (operation === "promote" ? target?.changing?.[0] : undefined);
  const ownNamespaceRequired = caller.consumer === "plugin" && operation === "save";
  if (stored && caller.person !== true && ((ownNamespaceRequired || Boolean(stored.namespace)) && stored.namespace !== caller.plugin_id
    || reachesPlugin(caller) && !pluginReadsKind(stored.kind, stored.applies_when?.spaces ?? [], here))) return deny;
  return { allowed: true };
}

/** SDK authority sees only trusted caller bindings and current owner facts, never model-supplied permissions. */
export function memoryRuntimePolicy(ownerFor: () => MemoryRuntimePolicyOwner | undefined, extractor?: AgentMemoryExtractor,
  home?: string): Options {
  const scenes = () => memorySceneTaxonomy(home);
  const callerAllowed = (caller: AgentMemoryCaller) => caller.actor_id === LOCAL_PERSON_ACTOR_ID
    && MEMORY_CONSUMERS.some(value => value === caller.consumer) && caller.current_scene !== undefined && scenes().includes(caller.current_scene)
    && (caller.consumer !== "plugin" || !!caller.plugin_id)
    // A plugin scene is its own plugins': another plugin cannot read or write in it, the person can (BL-b44-coding-scene-enum).
    && (!isPluginSceneName(caller.current_scene) || pluginMemoryScene(caller.plugin_id, undefined, caller.project_id, home) === caller.current_scene || caller.person === true)
    && (caller.current_scene !== "assistant" || caller.consumer === "assistant" || caller.person === true);

  const currentFacts = (caller: AgentMemoryCaller): State | undefined => {
    const owner = ownerFor();
    if (!owner?.alive() || !callerAllowed(caller)) return undefined;
    const deletion = caller.person === true && caller.purpose === "management" && caller.consumer === "ui"
      && caller.project_id !== null && owner.deletingProject() === caller.project_id;
    return { owner, deletion };
  };
  const current = async (caller: AgentMemoryCaller) => {
    const state = currentFacts(caller);
    if (!state || caller.project_id && !state.deletion && await state.owner.projectExists(caller.project_id) !== true) return undefined;
    return state.owner.alive() ? state : undefined;
  };
  const withSkips = async (caller: AgentMemoryCaller): Promise<AgentMemoryCaller | undefined> => { const state = await current(caller); return state && { ...caller, skipped: [...state.owner.skipped(caller.actor_id, caller.session_id!)] }; };
  // R8: specs/prologue-memory-strategy pins these formation limits for replacement metadata and new slots.
  const initialScenes = scenes();
  const policy = (currentScenes: readonly string[]): Options["policy"] => ({ ...declaredPolicy(currentScenes, extractor), ...(extractor ? { formation: { maxSlots: 144, timeoutMs: UNBOUNDED_FORMATION_TIMEOUT_MS,
    // How much of what the person said goes into one request is the memory service's to say (`learningPortions`): here one message too many would drop the whole round.
    maxSources: Number.MAX_SAFE_INTEGER, maxSourceChars: Number.MAX_SAFE_INTEGER },
    limits: { maxContentChars: 655360, maxContentNodes: 16384 } } : {}) });
  return {
    policy: policy(initialScenes),
    // Reconciliation can precede a lazy subscription. Catch up only when the scenes actually changed,
    // otherwise attachment would silently replace the retrieval strategy supplied to the adapter.
    watchPolicy: changed => {
      let previous = initialScenes;
      const refresh = () => {
        const next = scenes();
        if (isDeepStrictEqual(previous, next)) return;
        changed(policy(next));
        previous = next;
      };
      refresh();
      const own = home && resolveHomeDirectory(home);
      // Another Home of this process (a team's space) changes nothing here.
      return onPluginChanged(changedHome => { if (!own || changedHome === undefined || changedHome === own) refresh(); });
    },
    ...(extractor ? { extractor } : {}),
    async authorize(caller, request, session, target) {
      const state = await current(caller);
      const first = state ? judgeMemoryOperation(caller, request, state, home, session, target) : { allowed: false };
      if (!first.allowed) return { allowed: false };
      // Still current while the same facts give the same answer: a read whose space or reader was
      // closed since stops before it returns.
      return { ...first, current: () => {
        const now = currentFacts(caller), again = now && judgeMemoryOperation(caller, request, now, home, session, target);
        return !!again && again.allowed && isDeepStrictEqual(again.restrictions ?? [], first.restrictions ?? []);
      } };
    },
    async callerForSession(owner, sessionId) {
      if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID || !owner.project_id || !owner.plugin_id || !sessionId) return undefined;
      if (owner.plugin_id === ASSISTANT_PLUGIN_ID) {
        if (owner.install_id !== ASSISTANT_INSTALL_ID) return undefined;
        const caller: AgentMemoryCaller = { actor_id: owner.actor_id, project_id: owner.project_id,
          consumer: "assistant", current_scene: "assistant", purpose: "task", session_id: sessionId };
        return withSkips(caller);
      }
      const caller: AgentMemoryCaller = { actor_id: owner.actor_id, project_id: owner.project_id, plugin_id: owner.plugin_id,
        consumer: "agent", current_scene: pluginMemoryScene(owner.plugin_id, undefined, owner.project_id, home), purpose: "task", session_id: sessionId };
      return withSkips(caller);
    },
  };
}

// --- Memory SourcePort ---

/** All owners are resolved at use time; creating the Runtime does not capture an unregistered Memory service. */
export interface MemorySourceOwner {
  adapter: AgentRuntimeAdapter;
  policy: MemoryRuntimePolicyOwner;
  sourceAllowed(actorId: string, refs: readonly AgentMemorySourceRef[]): boolean;
  /** Current installation/owner grant, from the existing Host rather than the source locator. */
  sessionAllowed(owner: AgentSessionView["owner"]): Promise<boolean>;
  /** What the person wrote for a plugin's AI in a call of its own, while it is noted (`calls.ts`). */
  saidInCall?(ref: AgentMemorySourceRef): ReturnType<MemoryCallsApi["read"]>;
  /** Current active Assistant work owner for canonical Assistant sessions; absent fails closed for Assistant sources. */
  assistantSourceWork?: AssistantMemorySourceWork;
}

/** The space something formed from this source is used in: the one the source's own work is in. Undefined when it may not be formed there. */
function sourceSpace(caller: AgentMemoryCaller, target: AgentMemorySourceRequest["target"], projectId: string | null): string | undefined {
  const place = memoryStorePlace(caller.actor_id);
  if (target.namespace && !caller.person && target.namespace !== caller.plugin_id || target.scope !== place.scope || target.owner !== place.owner) return undefined;
  const space = spaceOf({ project_id: projectId });
  // The person decides about what came from any of their projects, whichever they are on.
  return caller.person || space === spaceOf(caller) ? space : undefined;
}

const personDecision = (caller: AgentMemoryCaller) => caller.person === true && caller.purpose === "management" && caller.source_use === undefined;

function sourceFormationAllowed(owner: MemorySourceOwner, caller: AgentMemoryCaller, space: string, sourcePluginId: string | undefined, refs: readonly AgentMemorySourceRef[]): boolean {
  if (!owner.policy.alive() || !owner.sourceAllowed(caller.actor_id, refs)) return false;
  const prefs = owner.policy.prefsIn(space);
  if (!prefs.enabled) return false;
  // Accepting an existing candidate is the person's decision; automatic formation switches do not authorize or veto it.
  if (personDecision(caller)) return true;
  const reader: MemoryReaderIdentity = sourcePluginId ? { consumer: "agent", plugin_id: sourcePluginId } : { consumer: "assistant" };
  return formationAllowed(owner.policy.prefsIn(MEMORY_EVERYWHERE), prefs) && (caller.source_use === "explicit" || prefs.learn_from_work)
    && owner.policy.bindableSpaces({ actor_id: caller.actor_id, project_id: space, ...reader }).includes(space);
}

/** What the person wrote on a question card, and the round that was given it: the one that asked, or, answered after a restart, a later one, here or in the session it went on from. */
async function roundGiven(adapter: AgentRuntimeAdapter, session: AgentSessionRef, input_id: string): Promise<AgentSaidAnswer & { run: AgentRunRef } | undefined> {
  const { runs } = await adapter.readSession(session), asked = runs.findIndex(run => input_id.startsWith(`${run.run_id}/`));
  for (const run of runs.slice(Math.max(asked, 0))) {
    const found = saidAnswersIn(await adapter.read(run)).find(one => one.input_id === input_id);
    if (found) return { ...found, run };
  }
  return undefined;
}

/**
 * Reads only the canonical inputs of one session and their existing owners; body text is never copied into a source ledger. All of them or none:
 * a long round's messages share one look at who owns them before they are read and one after, however many they are.
 */
async function readSessionSources(owner: MemorySourceOwner, caller: AgentMemoryCaller, request: AgentMemorySourceRequest, sources: readonly { ref: AgentMemorySourceRef; identity: MemoryInputIdentity }[]): Promise<AgentMemorySourceSnapshot[] | undefined> {
  const { actor_id, session_id } = sources[0]!.identity, refs = sources.map(source => source.ref);
  if (request.app_id !== PROLOGUE_APP_ID || request.signal?.aborted || !owner.policy.alive() || actor_id !== caller.actor_id || caller.actor_id !== LOCAL_PERSON_ACTOR_ID) return undefined;
  const sessionRef = { session_id, runtime_id: owner.adapter.descriptor.runtime_id };
  const lifecycle = await owner.adapter.sessionLifecycle?.read(sessionRef);
  if (lifecycle?.view.state !== "active") return undefined;
  const session = await owner.adapter.readSessionStatus?.(sessionRef);
  if (!session || !isDeepStrictEqual(session.owner, lifecycle.owner) || session.status.recovery || session.owner.actor_id !== actor_id) return undefined;
  const assistant = session.owner.plugin_id === ASSISTANT_PLUGIN_ID;
  const sourcePluginId = assistant ? undefined : session.owner.plugin_id;
  if (assistant ? session.owner.install_id !== ASSISTANT_INSTALL_ID || caller.consumer !== "assistant" && !caller.person
    : !sourcePluginId || caller.plugin_id !== sourcePluginId && !caller.person) return undefined;
  const projectId = session.owner.project_id;
  if (!assistant && !caller.person) {
    if (!caller.session_id || caller.project_id !== projectId) return undefined;
    const current = caller.session_id === session_id ? session : await owner.adapter.readSessionStatus?.({
      session_id: caller.session_id, runtime_id: owner.adapter.descriptor.runtime_id });
    if (!current || current.status.recovery || current.owner.actor_id !== caller.actor_id
      || current.owner.project_id !== caller.project_id || current.owner.plugin_id !== caller.plugin_id
      || current.owner.install_id !== session.owner.install_id) return undefined;
  }
  const space = sourceSpace(caller, request.target, projectId);
  if (!space || projectId && await owner.policy.projectExists(projectId) !== true || !await owner.sessionAllowed(session.owner)) return undefined;
  const work = () => {
    if (!assistant) return true;
    if (owner.assistantSourceWork === undefined) return false;
    const found = owner.assistantSourceWork(actor_id, session_id,
      caller.source_use === "explicit" && caller.session_id === session_id);
    return found !== undefined && found.project_id === projectId;
  };
  const allowed = () => work() && sourceFormationAllowed(owner, caller, space, sourcePluginId, refs);
  if (!allowed()) return undefined;

  const read: { identity: MemoryInputIdentity; text: string; at: number; run: AgentRunRef }[] = [];
  for (const { identity } of sources) {
    if (identity.kind === "original") {
      const found = await owner.adapter.readOriginalInput?.({ session_id, input_id: identity.input_id, version: 1 });
      if (!found || found.original.written_by !== "person") return undefined;
      read.push({ identity, text: found.original.text, at: Date.parse(found.original.occurred_at), run: found.accepted_run });
    } else if (identity.kind === "answer") {
      const found = await roundGiven(owner.adapter, sessionRef, identity.input_id);
      if (!found) return undefined;
      read.push({ identity, text: found.text, at: found.at_ms, run: found.run });
    } else {
      const found = await owner.adapter.inputs?.read?.({ session_id, input_id: identity.input_id });
      if (!found || found.state !== "run" || personalInputText(found.text, found.receipt) === undefined || !["applied", "read"].includes(found.receipt.state)
        || found.receipt.accepted_at_ms === undefined) return undefined;
      read.push({ identity, text: personalInputText(found.text, found.receipt)!, at: found.receipt.accepted_at_ms, run: found.run });
    }
  }
  if (read.some(({ text, at, run }) => !Number.isFinite(at) || !text.trim() || run.session_id !== session_id)) return undefined;
  const usablePhase = (phase: string, kind: MemoryInputIdentity["kind"]) => phase === "completed" || kind === "original" && personDecision(caller) && phase === "failed" || caller.source_use === "explicit"
    && ["running", "awaiting-input", "awaiting-review", "compacting"].includes(phase);
  const runs = new Map(read.map(({ run }) => [run.run_id, run]));
  const usable = async () => {
    for (const [id, run] of runs) { const { phase } = await owner.adapter.read(run); if (read.some(one => one.run.run_id === id && !usablePhase(phase, one.identity.kind))) return false; }
    return true;
  };
  if (!await usable()) return undefined;
  if (request.signal?.aborted || !work() || !await owner.sessionAllowed(session.owner)
    || projectId && await owner.policy.projectExists(projectId) !== true || !allowed()) return undefined;
  if (!await usable()) return undefined;
  // These are the last asynchronous source reads. A withdrawn/queued input wins over an earlier readable receipt.
  for (const { identity, text, at, run } of read) if (identity.kind === "supplement") {
    const current = await owner.adapter.inputs?.read?.({ session_id, input_id: identity.input_id });
    if (!current || current.state !== "run" || current.run.run_id !== run.run_id || personalInputText(current.text, current.receipt) !== text
      || !["applied", "read"].includes(current.receipt.state)
      || current.receipt.accepted_at_ms !== at) return undefined;
  }
  if (request.signal?.aborted || !allowed()) return undefined;
  const final = await owner.adapter.sessionLifecycle?.read(sessionRef);
  if (final?.view.state !== "active" || !isDeepStrictEqual(final.owner, session.owner) || request.signal?.aborted || !allowed()) return undefined;
  return read.map(({ text, at }, index) => ({ ...refs[index]!, speaker: { kind: "person", id: actor_id }, derivation: "original", occurred_at_ms: at, text }));
}

/** What was said in a call has no conversation that could be closed or changed: it is there as it was said, or not at all. */
async function readCallSource(owner: MemorySourceOwner, caller: AgentMemoryCaller, request: AgentMemorySourceRequest, ref: AgentMemorySourceRef): Promise<AgentMemorySourceSnapshot | undefined> {
  const found = owner.saidInCall?.(ref);
  if (!found || request.app_id !== PROLOGUE_APP_ID || caller.actor_id !== LOCAL_PERSON_ACTOR_ID) return undefined;
  const { plugin_id } = found.said, projectId = found.said.project_id === PERSONAL_SPACE_PROJECT_ID ? null : found.said.project_id;
  if (!caller.person && (caller.plugin_id !== plugin_id || (caller.project_id ?? null) !== projectId)) return undefined;
  const space = sourceSpace(caller, request.target, projectId);
  if (!space || projectId && await owner.policy.projectExists(projectId) !== true) return undefined;
  return !request.signal?.aborted && isDeepStrictEqual(owner.saidInCall!(ref), found) && sourceFormationAllowed(owner, caller, space, plugin_id, [ref]) ? found.source : undefined;
}

/** App SourcePort, sharing the SDK's existing bound caller and current scope authorization. */
export function memorySources(ownerFor: () => MemorySourceOwner | undefined): SourcePort {
  const resolve: SourcePort["resolve"] = async (caller, request) => {
    const owner = ownerFor();
    if (!owner || request.signal?.aborted || !request.refs.length || new Set(request.refs.map(ref => ref.event_id)).size !== request.refs.length) return [];
    const fixedCaller = structuredClone(caller), refs = request.refs.map(ref => ({ ...ref })), fixed = { ...request, target: { ...request.target } };
    const named = refs.map(ref => ({ ref, identity: readMemoryInputSource(ref) })), found = new Map<string, AgentMemorySourceSnapshot>();
    if (!named.every((one): one is { ref: typeof one.ref; identity: MemoryInputIdentity } => one.identity !== undefined && one.identity.actor_id === fixedCaller.actor_id)) return [];
    const inCalls = named.filter(one => one.identity.kind === "call"), inSessions = named.filter(one => one.identity.kind !== "call");
    for (const { ref } of inCalls) {
      const source = await readCallSource(owner, fixedCaller, fixed, ref).catch(() => undefined);
      if (!source) return [];
      found.set(source.event_id, source);
    }
    for (const session_id of new Set(inSessions.map(one => one.identity.session_id))) {
      const sources = await readSessionSources(owner, fixedCaller, fixed, inSessions.filter(one => one.identity.session_id === session_id)).catch(() => undefined);
      const current = ownerFor();
      if (!sources || request.signal?.aborted || current?.adapter !== owner.adapter || current.policy !== owner.policy) return [];
      for (const source of sources) found.set(source.event_id, source);
    }
    return refs.map(ref => found.get(ref.event_id)!);
  };
  return { resolve, capture(caller, request) {
    const owner = ownerFor(), lifecycle = owner?.adapter.sessionLifecycle;
    if (!owner || !owner.adapter.withEffect || !lifecycle?.observeWrites || request.app_id !== PROLOGUE_APP_ID || request.signal?.aborted) throw memoryErrors.unavailable("Source session write observation is unavailable", { key: "common.error.unavailable" });
    const ids = request.refs.map(ref => readMemoryInputSource(ref));
    if (ids.some(identity => !identity || identity.actor_id !== caller.actor_id)) throw memoryErrors.forbidden("Cannot verify source session identity", { key: "common.error.forbidden" });
    const sessions = [...new Set(ids.flatMap(identity => identity!.kind === "call" ? [] : [identity!.session_id]))], inCalls = request.refs.filter((_, index) => ids[index]!.kind === "call");
    // Learning draws on ended rounds only (`usablePhase`), and the person need not wait for it before they go on.
    const observed = sessions.length ? lifecycle.observeWrites(sessions.map(session_id => ({ session_id, runtime_id: owner.adapter.descriptor.runtime_id })), { goes_on: caller.source_use === "learning" }) : undefined;
    if (!inCalls.length) return observed!;
    return { assert_current() {
      observed?.assert_current();
      if (inCalls.some(ref => !ownerFor()?.saidInCall?.(ref))) throw memoryErrors.forbidden("What was said in this call is no longer kept", { key: "workbench.memory.error.source-unavailable" });
    }, dispose() { observed?.dispose(); } };
  }, async check(caller, request) {
    const identities = structuredClone(request.identities);
    if (!identities.length) return false;
    const found = await resolve(caller, { ...request, refs: identities.map(({ event_id, version }) => ({ event_id, version })) });
    return found.length === identities.length && found.every(({ text: _text, ...identity }, index) => isDeepStrictEqual(identity, identities[index]));
  } };
}
