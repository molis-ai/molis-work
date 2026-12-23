import { isDeepStrictEqual } from "node:util";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type {
  AgentMemoryCaller, AgentMemoryExtractor, AgentMemorySourceRef, AgentMemorySourceRequest,
  AgentMemorySourceSnapshot, AgentRuntimeAdapter, AgentSessionView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { MEMORY_CONSUMERS, type MemoryClassRestriction, type MemoryPrefs, type MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import {
  callerClassAllowed, characterOwner, consumerAccess, formationAllowed as memoryFormationAllowed, memoryErrors,
  type MemoryForgettingPhase,
} from "@molis-ai/molis-work-service-memory";
import { assistantMemorySourceWork } from "../assistant/assistant-memory-bridge.js";
import { onPluginChanged } from "../effective-plugin-manifests.js";
import { PROLOGUE_APP_ID } from "../product-version.js";
import { memorySceneTaxonomy, pluginMemoryScene, readMemoryInputSource } from "./memory-plugin-scene.js";

type Options = NonNullable<PrologueNodeAdapterOptions["memory"]>;
type Request = Parameters<Options["authorize"]>[1];
type Decision = Awaited<ReturnType<Options["authorize"]>>;
type Restriction = NonNullable<Decision["restrictions"]>[number];
type SessionOwner = NonNullable<Parameters<Options["authorize"]>[2]>["owner"];
type Target = Parameters<Options["authorize"]>[3];
type Place = Request["scopes"][number];
type SourcePort = NonNullable<Options["sources"]>;

/** Current facts of the already-open Memory owner. No second ledger or cached grant. */
export interface MemoryRuntimePolicyOwner {
  alive(): boolean;
  /** One synchronous read of the forgetting facts for one decision; never kept across an `await`. */
  forgettingPhase(): MemoryForgettingPhase;
  prefsFor(scope: MemoryScope, projectId: string | null): MemoryPrefs;
  owners(projectId: string): readonly { scope: MemoryScope; owner: string; subject: string | null }[];
  candidateOwners(projectId: string): readonly { scope: MemoryScope; owner: string }[];
  /** Whether a started Session clear planned these exact entries; see `MemorySessionClear.authorizePurge`. */
  authorizeSessionPurge?(caller: AgentMemoryCaller, request: MemorySessionPurgeRequest): boolean;
  projectExists(projectId: string): Promise<boolean | null>;
  /** Present only during the trusted project-deletion hook, never from an Action's input. */
  deletingProject(): string | undefined;
}
export interface MemorySessionPurgeRequest {
  selection: { session_ref: { kind: "session"; id: string; revision: 1 }; operation_id: string };
  ids: readonly string[];
  scopes: readonly { scope: MemoryScope; owner: string }[];
}

export type { MemoryForgettingPhase };

/** The matrix grants the SDK's three actions; `judgeMemoryOperation` below narrows each operation (save, propose, manage-read, delete…) on live facts. */
const ACTIONS = ["read", "write", "approve"] as const;
const KINDS = ["preference", "convention", "fact", "experience", "habit", "project-decision"] as const;
// Decision 88 D8: disarm SDK formation's 120s wall-clock ceiling; extraction streams are bounded by `modelIdleMinutes` and caller/C-09 signals.
const UNBOUNDED_FORMATION_TIMEOUT_MS = 100 * 365 * 24 * 60 * 60 * 1000;

/** The App's declared classification over the Home's scene list (`memorySceneTaxonomy`); the person's live switches narrow it below. */
function declaredPolicy(scenes: readonly string[], extractor?: AgentMemoryExtractor, selection?: Options["selection"]): Options["policy"] {
  return {
    preset: "manual",
    taxonomy: {
      scenes: { values: scenes.map(id => ({ id, label: id })) },
      kinds: { values: KINDS.map(id => ({ id, label: id })) },
      lifecycles: { values: [{ id: "long-term", label: "长期", retention: "persistent" },
        { id: "short-term", label: "短期", retention: "expiry" }, { id: "session", label: "会话", retention: "session" }] },
    },
    matrix: { default: { actions: ["read", "write"], formation: [] },
      rows: scenes.map(scene => ({ id: scene, selector: { scenes: [scene], consumers: [...MEMORY_CONSUMERS] },
        actions: ACTIONS, formation: extractor ? ["run-end" as const] : [],
        read: { ...(selection ? { algorithm: selection.algorithm } : {}), modes: ["explicit", "task", "resident"] as const, visible: { scenes: scene === "common" ? ["common"] : [scene, "common"] } },
        write: { approval: "person-or-policy" as const, classes: { scenes } },
        // Every readable memory is ranked: stopping at a number would let a person's own memories push a project's out unseen.
        budgets: { maxCandidates: Number.MAX_SAFE_INTEGER, maxScanned: Number.MAX_SAFE_INTEGER },
      })),
    },
  };
}

type State = { owner: MemoryRuntimePolicyOwner; deletion: boolean };
const scopeOf = (place: Pick<Place, "scope">): MemoryScope => place.scope === "user" ? "personal" : place.scope as MemoryScope;
const spaceOf = (place: Pick<Place, "scope">): "personal" | "project" => place.scope === "user" ? "personal" : "project";
const prefsAt = (caller: AgentMemoryCaller, place: Place, state: State) =>
  state.owner.prefsFor(place.scope === "user" ? "personal" : "project", place.scope === "user" ? null : caller.project_id);

function scoped(caller: AgentMemoryCaller, target: Place, state: State) {
  if (target.scope === "user") return !state.deletion && target.owner === caller.actor_id;
  if (!caller.project_id) return false;
  if (target.scope === "project") return target.owner === caller.project_id;
  if (target.scope !== "character") return false;
  const recorded = state.owner.owners(caller.project_id).find(row => row.scope === "character" && row.owner === target.owner);
  if (state.deletion) return !!recorded || state.owner.candidateOwners(caller.project_id).some(row => row.scope === "character" && row.owner === target.owner);
  // The person's own Character space in this project is theirs before its first entry is recorded: one question per
  // operation asks even when that space is still empty.
  if (caller.person === true) return !!recorded || !!caller.character_id && target.owner === characterOwner(caller.project_id, caller.character_id);
  return !!caller.character_id && (!recorded || recorded.subject === caller.character_id)
    && target.owner === characterOwner(caller.project_id, caller.character_id);
}

/** A character owner known only from its suggestions is still the person's to manage before any memory exists there. */
function scopedAccess(caller: AgentMemoryCaller, target: Place, operation: Request["operation"], state: State) {
  return scoped(caller, target, state) || caller.person === true && caller.purpose === "management" && !!caller.project_id
    && target.scope === "character" && (operation === "manage-read" || operation === "delete")
    && state.owner.candidateOwners(caller.project_id).some(row => row.scope === "character" && row.owner === target.owner);
}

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
  if (!request.scopes.every(target => ["user", "project", "character"].includes(target.scope) && scoped(caller, target, state))) return false;
  // The scan that finds the Session's entries names none; every actual delete names the planned ones.
  if (!request.refs?.length) return true;
  return state.owner.authorizeSessionPurge?.(caller, { selection: { session_ref: { kind: "session", id: selection.sessionRef.id, revision: 1 }, operation_id: selection.operationId },
    ids: request.refs.map(ref => ref.id), scopes: request.scopes.map(target => ({ scope: scopeOf(target), owner: target.owner })) }) === true;
}

function access(caller: AgentMemoryCaller, prefs: MemoryPrefs, place: Place, readMode: "explicit" | "task") {
  const consumer = MEMORY_CONSUMERS.find(value => value === caller.consumer)!, scope = place.scope === "character" ? undefined : scopeOf(place);
  const own = consumerAccess(prefs, consumer, caller.plugin_id, readMode, scope);
  const plugin = caller.plugin_id ? consumerAccess(prefs, "plugin", caller.plugin_id, readMode, scope) : null;
  const kinds = [own.kinds, plugin?.kinds].filter(list => !!list) as (readonly string[])[];
  return { allowed: own.allowed && (!plugin || plugin.allowed), kinds: kinds.length ? KINDS.filter(kind => kinds.every(list => list.includes(kind))) : null };
}

/**
 * One space's read switches, in the SDK's narrowing-only vocabulary; `none` when nothing in it may be read. What is open
 * only to explicit reads is open only to the person and to a Run's own explicit memory call; every other caller reads it
 * as a task would, so it is closed to them.
 */
function spaceRestrictions(caller: AgentMemoryCaller, prefs: MemoryPrefs, place: Place, listing: boolean): readonly Restriction[] | "none" {
  // The SDK's `explicit` admits only entries the operation names. A Run's own explicit call that names nothing (its list or
  // recall) is how it finds what to name, so what is open to its explicit reads is open to that call whole.
  const naming = caller.person === true || caller.run_explicit === true, byName = listing ? undefined : naming ? "explicit" as const : "none" as const;
  const explicit = access(caller, prefs, place, naming ? "explicit" : "task");
  if (!explicit.allowed) return "none";
  const out: Restriction[] = [];
  // Task recall off: only what the person names is read.
  if (byName === "explicit" && !access(caller, prefs, place, "task").allowed) out.push({ read: "explicit" });
  if (explicit.kinds) {
    const closed = KINDS.filter(kind => !explicit.kinds!.includes(kind));
    if (closed.length) out.push({ kinds: closed, read: "none" });
  }
  const frozen = caller.class_restrictions?.[spaceOf(place)] ?? [];
  for (const row of [...prefs.class_restrictions, ...frozen] as readonly MemoryClassRestriction[]) {
    const selector = row.selector;
    const read = row.read === "off" ? "none" as const : row.read === "inherit" ? undefined : byName;
    if (!read || selector.consumer !== caller.consumer || selector.current_scene !== caller.current_scene) continue;
    // A scene row narrows only the current scene and common ones (`memoryClassReadAllowed`).
    if (selector.scene !== undefined && selector.scene !== caller.current_scene && selector.scene !== "common") continue;
    out.push({ ...(selector.scene !== undefined ? { scenes: [selector.scene] } : {}), ...(selector.kind !== undefined ? { kinds: [selector.kind] } : {}),
      ...(selector.lifecycle !== undefined ? { lifecycles: [selector.lifecycle] } : {}), read });
  }
  // A row that closes every class closes the space: nothing is scanned for it.
  return out.some(one => one.read === "none" && !one.kinds && !one.scenes && !one.lifecycles && !one.sources) ? "none" : out;
}

/**
 * Each space read by one operation keeps its own restrictions (a Run's opening recall reads the person's and the project's
 * memory together): every restriction carries the scopes of its space, so what the person closed in one space never
 * narrows the other. A space with nothing readable becomes one restriction closing all of it.
 */
function bySpace(caller: AgentMemoryCaller, places: readonly Place[], state: State, listing: boolean): readonly Restriction[] | "none" {
  const spaces = new Map<"personal" | "project", Place[]>();
  for (const place of places) spaces.set(spaceOf(place), [...spaces.get(spaceOf(place)) ?? [], place]);
  const each = [...spaces.values()].map(within => ({ scopes: within.map(place => ({ scope: place.scope, owner: place.owner })),
    own: spaceRestrictions(caller, prefsAt(caller, within[0]!, state), within[0]!, listing) }));
  if (each.every(({ own }) => own === "none")) return "none";
  const all = each.flatMap(({ scopes, own }) => own === "none" ? [{ scopes, read: "none" as const }] : own.map(restriction => ({ ...restriction, scopes })));
  // A live row and the Run's frozen one often say the same thing: each restriction once.
  return all.filter((one, at) => all.findIndex(other => isDeepStrictEqual(other, one)) === at);
}

/** One operation, judged synchronously on the current facts; `revoked` re-runs it before each return and commit. */
function judgeMemoryOperation(caller: AgentMemoryCaller, request: Request, state: State, home: string | undefined, session?: { owner: SessionOwner }, target?: Target): Omit<Decision, "current"> {
  const deny = { allowed: false };
  if (request.appId !== PROLOGUE_APP_ID) return deny;
  if (request.purgeSelection) return { allowed: inspection(caller, request, state, session, home) };
  const operation = request.operation, managing = caller.person === true && caller.purpose === "management";
  // An erase (user decision 61), marked by the memory owner's code only, writes its cleaned copy and purges the memory it replaces and
  // the duplicates merged into it, each named in its own call (`erase_target`): it reads what that purge clears and deletes the one named, nothing else, only within the caller's own scopes (checked next).
  const erasing = !managing && caller.change === "erase" && !!caller.erase_target;
  const onTarget = !!request.refs?.length && request.refs.every(ref => ref.id === caller.erase_target);
  // Its own reads: the scope it writes its copy into and purges from (what the purge clears, whether a copy is already there), or the target.
  const erasingRead = erasing && (operation === "read" || operation === "manage-read") && (onTarget || !request.refs?.length);
  if (!request.scopes.length || !request.scopes.every(place => scopedAccess(caller, place, operation, state))) return deny;
  // An entry accepted for forgetting takes no new change, and no read may return it while its cleanup is pending; the
  // person's management reads and the delete itself still reach it. Once it is tombstoned or removed, no read returns it,
  // so a read naming it goes on for its other entries. A read naming nothing waits while any forgetting in its space
  // still has an entry neither tombstoned nor removed.
  let phase: MemoryForgettingPhase | undefined;
  const forgetting = () => phase ??= state.owner.forgettingPhase();
  if (operation !== "delete" && !(operation === "manage-read" && managing || erasingRead)) {
    const reading = operation === "read" || operation === "manage-read";
    if (request.refs?.some(ref => request.scopes.some(place => reading ? forgetting().cleanupPending(scopeOf(place), place.owner, ref.id)
      : (["memory", "memory-candidate"] as const).some(kind => forgetting().isForgotten(scopeOf(place), place.owner, kind, ref.id))))) return deny;
    if (reading && !request.refs?.length && request.scopes.some(place => forgetting().cleanupPending(scopeOf(place), place.owner))) return deny;
  }
  if (state.deletion) return { allowed: operation === "manage-read" || operation === "delete" };
  if (operation === "manage-read" || operation === "delete") {
    if (managing) return { allowed: true };
    if (erasingRead || erasing && operation === "delete" && onTarget) return { allowed: true };
    if (operation === "delete") return deny;
  }
  // A Session's reads and a Run's own changes follow its frozen recipe; the person's own changes, and their management of
  // that Session, go without one.
  if (caller.session_id && !caller.class_restrictions && (operation === "read" || !managing) && !(managing && caller.memory_session?.session.session_id === caller.session_id
    && caller.memory_session.current_scene === caller.current_scene)) return deny;
  const forms = (value: MemoryPrefs) => memoryFormationAllowed(state.owner.prefsFor("personal", null), value);
  const candidate = caller.candidate_access;
  // A formation receipt answers only for its one suggestion; its other reads (the memory a replacement settles into) go as the
  // caller itself, under the ordinary read rule below.
  if (operation === "manage-read" && candidate && (candidate.purpose !== "formation-receipt"
    || request.refs?.length === 1 && request.refs[0]!.id === candidate.candidate_id)) {
    // The memory service's own look at one suggestion it formed or is about to propose, while forming is allowed.
    const place = request.scopes[0]!;
    const matching = caller.purpose === "management" && (caller.source_use === "learning" || caller.source_use === "explicit")
      && request.scopes.every(one => one.scope === candidate.scope && one.owner === candidate.owner)
      && (candidate.purpose === "formation-receipt" ? request.refs?.length === 1 && request.refs[0]!.id === candidate.candidate_id
        : candidate.purpose === "proposal-check" && !!candidate.operation_id);
    const prefs = prefsAt(caller, place, state);
    return { allowed: matching && prefs.enabled && forms(prefs) && (caller.source_use !== "learning" || prefs.learn_from_work) && access(caller, prefs, place, "explicit").allowed };
  }
  if (erasingRead) return { allowed: true };
  if (operation === "read" || operation === "manage-read") {
    const restrictions = bySpace(caller, request.scopes, state, caller.run_explicit === true && !request.refs?.length);
    if (restrictions === "none") return deny;
    return { allowed: true, ...(restrictions.length ? { restrictions } : {}) };
  }
  const all = request.scopes.map(place => ({ place, prefs: prefsAt(caller, place, state) }));
  if (!all.every(one => one.prefs.enabled)) return deny;
  if (operation === "promote") return { allowed: all.every(({ place, prefs }) => forms(prefs) && prefs.learn_from_work && prefs.auto && access(caller, prefs, place, "explicit").allowed) };
  if (managing || erasing && operation === "save") return { allowed: true };
  // Switching a memory off only narrows its use: allowed while forming is off (user 2026-11-12); marked by the memory owner's code only.
  const disabling = operation === "save" && caller.change === "disable";
  if (operation === "accept" || !all.every(({ place, prefs }) => (forms(prefs) || disabling) && access(caller, prefs, place, "explicit").allowed)) return deny;
  // A direct write or class change names what it stores (`target`): a plugin stores only in its own namespace and only the
  // kinds the person granted it, and that class's forming switch (live and the Run's frozen one) must be on.
  const ownNamespaceRequired = caller.consumer === "plugin" && operation === "save";
  if (target && (caller.person !== true && (ownNamespaceRequired || Boolean(target.meta.namespace)) && target.meta.namespace !== caller.plugin_id
    || !all.every(({ place, prefs }) => { const kinds = access(caller, prefs, place, "explicit").kinds; return !kinds || kinds.some(kind => kind === target.meta.kind); })
    || !disabling && !all.every(({ place, prefs }) => callerClassAllowed(prefs, caller, spaceOf(place), target.meta, "formation")))) return deny;
  // The memory service checks each class's forming switch before it writes. A model's own proposal carries no class here,
  // so it is admitted only where no class's forming is switched off for this caller.
  if (request.origin === "model" && !all.every(({ place, prefs }) => [...prefs.class_restrictions, ...(caller.class_restrictions?.[spaceOf(place)] ?? [])]
    .every(row => row.form === "inherit" || row.selector.consumer !== caller.consumer || row.selector.current_scene !== caller.current_scene))) return deny;
  return { allowed: true };
}

/** SDK authority sees only trusted caller bindings and current owner facts, never model-supplied permissions. */
export function memoryRuntimePolicy(ownerFor: () => MemoryRuntimePolicyOwner | undefined, extractor?: AgentMemoryExtractor,
  home?: string, selection?: Options["selection"]): Options {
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
  // R8: specs/prologue-memory-strategy pins these formation limits for replacement metadata and new slots.
  const initialScenes = scenes();
  const policy = (currentScenes: readonly string[]): Options["policy"] => ({ ...declaredPolicy(currentScenes, extractor, selection), ...(extractor ? { formation: { maxSlots: 144, timeoutMs: UNBOUNDED_FORMATION_TIMEOUT_MS },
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
      return onPluginChanged(refresh);
    },
    ...(extractor ? { extractor } : {}),
    ...(selection ? { selection } : {}),
    async authorize(caller, request, session, target) {
      const state = await current(caller);
      const first = state ? judgeMemoryOperation(caller, request, state, home, session, target) : { allowed: false };
      if (!first.allowed || !state) return { allowed: false };
      // The question names no class, and the memory service checks each class's forming switch before it asks. A write that is
      // not the person's own management (a formation waiting on the model, a proposal, a promotion) therefore holds only while
      // the class switches of the spaces it writes stay as they were when it was checked.
      const writing = !(caller.person === true && caller.purpose === "management") && request.operation !== "read"
        && request.operation !== "manage-read" && request.operation !== "delete";
      const classes = (facts: State) => request.scopes.map(place => prefsAt(caller, place, facts).class_restrictions);
      const classesThen = writing ? classes(state) : undefined;
      // Still current while the same facts give the same answer: a read whose restrictions changed since (a class closed)
      // stops before it returns, and asking again gets the new ones.
      return { ...first, current: () => {
        const now = currentFacts(caller), again = now && judgeMemoryOperation(caller, request, now, home, session, target);
        return !!again && again.allowed && isDeepStrictEqual(again.restrictions ?? [], first.restrictions ?? [])
          && (!classesThen || isDeepStrictEqual(classes(now), classesThen));
      } };
    },
    async callerForSession(owner, sessionId) {
      if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID || !owner.project_id || !owner.plugin_id || !sessionId) return undefined;
      if (owner.plugin_id === ASSISTANT_PLUGIN_ID) {
        if (owner.install_id !== ASSISTANT_INSTALL_ID) return undefined;
        const caller: AgentMemoryCaller = { actor_id: owner.actor_id, project_id: owner.project_id,
          consumer: "assistant", current_scene: "assistant", purpose: "task", session_id: sessionId };
        return await current(caller) ? caller : undefined;
      }
      const caller: AgentMemoryCaller = { actor_id: owner.actor_id, project_id: owner.project_id, plugin_id: owner.plugin_id,
        consumer: "agent", current_scene: pluginMemoryScene(owner.plugin_id, undefined, owner.project_id, home), purpose: "task", session_id: sessionId };
      return await current(caller) ? caller : undefined;
    },
  };
}

// --- Memory SourcePort ---

/** All owners are resolved at use time; creating the Runtime does not capture an unregistered Memory service. */
export interface MemorySourceOwner {
  adapter: AgentRuntimeAdapter;
  policy: MemoryRuntimePolicyOwner;
  sourceAllowed(actorId: string, scope: MemoryScope, owner: string, refs: readonly AgentMemorySourceRef[]): boolean;
  /** Current installation/owner grant, from the existing Host rather than the source locator. */
  sessionAllowed(owner: AgentSessionView["owner"]): Promise<boolean>;
}

function sourceScope(caller: AgentMemoryCaller, target: AgentMemorySourceRequest["target"], projectId: string | null): MemoryScope | undefined {
  if (target.namespace && !caller.person && target.namespace !== caller.plugin_id) return undefined;
  if (target.scope === "user" && target.owner === caller.actor_id) return "personal";
  if (!projectId || projectId !== caller.project_id) return undefined;
  if (target.scope === "project" && target.owner === projectId) return "project";
  if (target.scope === "character" && caller.character_id && target.owner === characterOwner(projectId, caller.character_id)) return "character";
  return undefined;
}

const personDecision = (caller: AgentMemoryCaller) => caller.person === true && caller.purpose === "management" && caller.source_use === undefined;

function sourceFormationAllowed(owner: MemorySourceOwner, caller: AgentMemoryCaller, scope: MemoryScope, projectId: string | null, sourcePluginId: string | undefined, ref: AgentMemorySourceRef, targetOwner: string): boolean {
  const prefs = owner.policy.prefsFor(scope === "personal" ? "personal" : "project", scope === "personal" ? null : projectId);
  const consumer = sourcePluginId ? "agent" : "assistant", plugin = sourcePluginId;
  // Accepting an existing candidate is the person's decision; automatic formation switches do not authorize or veto it.
  const permitted = (value: typeof prefs) => value.enabled && (personDecision(caller) || memoryFormationAllowed(owner.policy.prefsFor("personal", null), value) && (caller.source_use === "explicit" || value.learn_from_work)
    && consumerAccess(value, consumer, plugin, "explicit").allowed
    && (!plugin || consumerAccess(value, "plugin", plugin, "explicit").allowed));
  return owner.policy.alive() && permitted(prefs)
    && (scope !== "personal" || !projectId || permitted(owner.policy.prefsFor("project", projectId)))
    && owner.sourceAllowed(caller.actor_id, scope, targetOwner, [ref]);
}

/** Reads only the canonical input and its existing owners; body text is never copied into a source ledger. */
async function readSource(home: string, owner: MemorySourceOwner, caller: AgentMemoryCaller, request: AgentMemorySourceRequest, ref: AgentMemorySourceRef): Promise<AgentMemorySourceSnapshot | undefined> {
  const identity = readMemoryInputSource(ref);
  if (!identity || request.app_id !== PROLOGUE_APP_ID || request.signal?.aborted || !owner.policy.alive()
    || identity.actor_id !== caller.actor_id || caller.actor_id !== LOCAL_PERSON_ACTOR_ID) return undefined;
  const sessionRef = { session_id: identity.session_id, runtime_id: owner.adapter.descriptor.runtime_id };
  const lifecycle = await owner.adapter.sessionLifecycle?.read(sessionRef);
  if (lifecycle?.view.state !== "active") return undefined;
  const session = await owner.adapter.readSessionStatus?.(sessionRef);
  if (!session || !isDeepStrictEqual(session.owner, lifecycle.owner) || session.status.recovery || session.owner.actor_id !== identity.actor_id) return undefined;
  const assistant = session.owner.plugin_id === ASSISTANT_PLUGIN_ID;
  const sourcePluginId = assistant ? undefined : session.owner.plugin_id;
  if (assistant ? session.owner.install_id !== ASSISTANT_INSTALL_ID || caller.consumer !== "assistant" && !caller.person
    : !sourcePluginId || caller.plugin_id !== sourcePluginId && !caller.person) return undefined;
  const projectId = session.owner.project_id;
  if (!assistant && !caller.person) {
    if (!caller.session_id || caller.project_id !== projectId) return undefined;
    const current = caller.session_id === sessionRef.session_id ? session : await owner.adapter.readSessionStatus?.({
      session_id: caller.session_id, runtime_id: owner.adapter.descriptor.runtime_id });
    if (!current || current.status.recovery || current.owner.actor_id !== caller.actor_id
      || current.owner.project_id !== caller.project_id || current.owner.plugin_id !== caller.plugin_id
      || current.owner.install_id !== session.owner.install_id) return undefined;
  }
  const scope = sourceScope(caller, request.target, projectId);
  if (!scope || projectId && await owner.policy.projectExists(projectId) !== true || !await owner.sessionAllowed(session.owner)) return undefined;
  const work = () => !assistant || assistantMemorySourceWork(home, identity.actor_id, identity.session_id,
    caller.source_use === "explicit" && caller.session_id === identity.session_id)?.project_id === projectId;
  if (!work() || !sourceFormationAllowed(owner, caller, scope, projectId, sourcePluginId, ref, request.target.owner)) return undefined;

  let text: string, at: number, runRef;
  if (identity.kind === "original") {
    const found = await owner.adapter.readOriginalInput?.({ session_id: identity.session_id, input_id: identity.input_id, version: 1 });
    if (!found || found.original.written_by !== "person") return undefined;
    text = found.original.text; at = Date.parse(found.original.occurred_at); runRef = found.accepted_run;
  } else {
    const found = await owner.adapter.inputs?.read?.({ session_id: identity.session_id, input_id: identity.input_id });
    if (!found || found.state !== "run" || personalInputText(found.text, found.receipt) === undefined || !["applied", "read"].includes(found.receipt.state)
      || found.receipt.accepted_at_ms === undefined) return undefined;
    text = personalInputText(found.text, found.receipt)!; at = found.receipt.accepted_at_ms; runRef = found.run;
  }
  if (!Number.isFinite(at) || !text.trim() || runRef.session_id !== identity.session_id) return undefined;
  const run = await owner.adapter.read(runRef);
  const usablePhase = (phase: string) => phase === "completed" || identity.kind === "original" && personDecision(caller) && phase === "failed" || caller.source_use === "explicit"
    && ["running", "awaiting-input", "awaiting-review", "compacting"].includes(phase);
  if (!usablePhase(run.phase)) return undefined;
  if (request.signal?.aborted || !work() || !await owner.sessionAllowed(session.owner)
    || projectId && await owner.policy.projectExists(projectId) !== true
    || !sourceFormationAllowed(owner, caller, scope, projectId, sourcePluginId, ref, request.target.owner)) return undefined;
  if (!usablePhase((await owner.adapter.read(runRef)).phase)) return undefined;
  // This is the last asynchronous source read. A withdrawn/queued input wins over an earlier readable receipt.
  if (identity.kind === "supplement") {
    const current = await owner.adapter.inputs?.read?.({ session_id: identity.session_id, input_id: identity.input_id });
    if (!current || current.state !== "run" || current.run.run_id !== runRef.run_id || personalInputText(current.text, current.receipt) !== text
      || !["applied", "read"].includes(current.receipt.state)
      || current.receipt.accepted_at_ms !== at) return undefined;
  }
  if (request.signal?.aborted || !work() || !sourceFormationAllowed(owner, caller, scope, projectId, sourcePluginId, ref, request.target.owner)) return undefined;
  const final = await owner.adapter.sessionLifecycle?.read(sessionRef);
  if (final?.view.state !== "active" || !isDeepStrictEqual(final.owner, session.owner) || request.signal?.aborted || !work()
    || !sourceFormationAllowed(owner, caller, scope, projectId, sourcePluginId, ref, request.target.owner)) return undefined;
  return { ...ref, speaker: { kind: "person", id: identity.actor_id }, derivation: "original", occurred_at_ms: at, text };
}

/** App SourcePort, sharing the SDK's existing bound caller and current scope authorization. */
export function memorySources(home: string, ownerFor: () => MemorySourceOwner | undefined): SourcePort {
  const resolve: SourcePort["resolve"] = async (caller, request) => {
    const owner = ownerFor();
    if (!owner || request.signal?.aborted || !request.refs.length || new Set(request.refs.map(ref => ref.event_id)).size !== request.refs.length) return [];
    const fixedCaller = structuredClone(caller), refs = request.refs.map(ref => ({ ...ref })), fixed = { ...request, target: { ...request.target } };
    const sources: AgentMemorySourceSnapshot[] = [];
    for (const ref of refs) {
      const source = await readSource(home, owner, fixedCaller, fixed, ref).catch(() => undefined);
      const current = ownerFor();
      if (!source || request.signal?.aborted || current?.adapter !== owner.adapter || current.policy !== owner.policy) return [];
      sources.push(source);
    }
    return sources;
  };
  return { resolve, capture(caller, request) {
    const owner = ownerFor(), lifecycle = owner?.adapter.sessionLifecycle;
    if (!owner || !owner.adapter.withEffect || !lifecycle?.observeWrites || request.app_id !== PROLOGUE_APP_ID || request.signal?.aborted) throw memoryErrors.unavailable("Source session write observation is unavailable", { key: "common.error.unavailable" });
    const ids = request.refs.map(ref => readMemoryInputSource(ref));
    if (ids.some(identity => !identity || identity.actor_id !== caller.actor_id)) throw memoryErrors.forbidden("Cannot verify source session identity", { key: "common.error.forbidden" });
    return lifecycle.observeWrites([...new Set(ids.map(identity => identity!.session_id))].map(session_id => ({ session_id, runtime_id: owner.adapter.descriptor.runtime_id })));
  }, async check(caller, request) {
    const identities = structuredClone(request.identities);
    if (!identities.length) return false;
    const found = await resolve(caller, { ...request, refs: identities.map(({ event_id, version }) => ({ event_id, version })) });
    return found.length === identities.length && found.every(({ text: _text, ...identity }, index) => isDeepStrictEqual(identity, identities[index]));
  } };
}
