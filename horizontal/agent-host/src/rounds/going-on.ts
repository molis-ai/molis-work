import { createHash } from "node:crypto";
import type { ExactRef } from "@prologue/sdk";
import { stableRefOf } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, type ActionDefinition, type ActionReference, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import {
  type AgentConversationDeclaration,
  type AgentManifest,
  type AgentRoleDeclaration,
  CONVERSATION_FULL_AT,
  CONVERSATION_HOST_TOOLS,
  SUBMIT_RESULT_TOOL,
  fitsRole,
  takesCharacters,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import {
  AGENT_ROUNDS_ALONE,
  STOPPED_BY_PERSON,
  queuedByPerson,
  type AgentCollaborationOpenWait,
  type AgentCollaborationWait,
  type AgentContinuationStartAnswer,
  type AgentContinuationStartRequest,
} from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import {
  type AgentActionClient,
  type AgentChosenNow,
  type AgentFrozenCharacter,
  type AgentMemoryTools,
  type AgentRunRef,
  type AgentRunView,
  type AgentRuntimeAdapter,
  type AgentSessionOwner,
  type AgentSessionRef,
  type AgentStartInput,
  agentRoundOver,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_REVIEW_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { MEMORY_PROVIDER_ID, isMemoryLookUp, memoryActions, memoryLine, memoryUsedIn } from "@molis-ai/molis-work-contracts/services/memory";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { sameActionReference, sha256Json, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "../errors.js";
import type { AgentHost, AgentStartAuthority } from "../index.js";

/** The catalog decides each Skill read itself, so these are never a Character's to leave out (S-skill-catalog). */
const SKILL_READS: ReadonlySet<string> = new Set([skillCatalogActions.list, skillCatalogActions.readBodies, skillCatalogActions.readResource].map(action => action.capability_id));

/**
 * A round's actions as its Character may use them: one that names its actions sees, checks, suggests and calls those and no others. One that
 * names none takes all the round has. The look-up of memories is the round's own, whoever carries it: there when asked for by name, and not among the
 * actions it sees. It only narrows what the round was granted, and holds wherever the round reaches an action: its own
 * calls, its children's, and a suggestion the person clicks afterwards.
 */
export function withinCharacter(client: AgentActionClient, character: Pick<AgentFrozenCharacter, "action_tools"> | undefined): AgentActionClient {
  const named = character?.action_tools;
  if (!named) return client;
  const listed = (ref: ActionReference) => ref.provider_id === SKILLS_PROVIDER_ID && SKILL_READS.has(ref.capability_id) || named.some(one => sameActionReference(one, ref));
  const allows = (ref: ActionReference) => isMemoryLookUp(ref) || listed(ref);
  const required = (ref: ActionReference, within = allows) => {
    if (!within(ref)) throw agentErrors.role_execution_exceeded("Selected action exceeds the character's tool scope", { key: "workbench.agent-host.error.character-scope" });
  };
  const { discoverOne, check, prepareReview, offer, direct } = client;
  return {
    ...client,
    discover: async () => (await client.discover()).filter(view => listed(actionReferenceOf(view))),
    ...(discoverOne && { discoverOne: async ref => { const view = await discoverOne(ref); return view && allows(actionReferenceOf(view)) ? view : undefined; } }),
    ...(check && { check: async (ref, input) => { required(ref); return check(ref, input); } }),
    ...(prepareReview && { prepareReview: async (view, ...rest) => { required(actionReferenceOf(view), listed); return prepareReview(view, ...rest); } }),
    ...(offer && { offer: async (proposal, ...rest) => { required(proposal.reference, listed); return offer(proposal, ...rest); } }),
    ...(direct && { direct: view => listed(actionReferenceOf(view)) && direct(view) }),
    invoke: async (ref, ...rest) => { required(ref); return client.invoke(ref, ...rest); },
  };
}

type Declared = AgentConversationDeclaration;

/** `agent.conversation` with everything it leaves out filled in. A field still absent here is one the platform has no word on either. */
export interface AgentConversationRules extends Pick<Declared, "materials_action" | "effort" | "max_output_tokens" | "max_total_tokens"> {
  role_id: string | undefined;
  own_role_only: string[];
  full: NonNullable<Declared["full"]> & { window_ratio: number };
  done: NonNullable<Declared["done"]> & { stuck_after: number };
  rounds_alone: number;
  /** Absent where the platform answers for no work handed to it. */
  second_look: Declared["second_look"];
  takes_work: Required<NonNullable<Declared["takes_work"]>> | undefined;
}

/** A role with what it left out filled in: how far it may act, and the tools it holds. */
export type AgentRole = AgentRoleDeclaration & Required<Pick<AgentRoleDeclaration, "execution" | "host_tools">>;

/** An Agent declaration with nothing left open: no code after `withDefaults` asks what an absent field means. */
export type AgentDeclaration = Omit<AgentManifest, "roles" | "conversation"> & { roles: AgentRole[]; conversation: AgentConversationRules };

/** Replies in a row that moved nothing on before a round stops and says so (decision 118). */
const STUCK_AFTER = 3;

/**
 * The declaration in force: what the plugin wrote, and the platform's default for each field it left out. This is the one place that knows
 * the defaults: the Agent Host asks it where an authority comes in (`completed`), the Host's own readers of a Manifest before they read one.
 */
export function withDefaults(manifest: AgentManifest): AgentDeclaration {
  const said = manifest.conversation ?? {};
  return { ...manifest,
    // A role that says nothing of its tools holds the conversation's own; `[]` says it holds none. One that reviews hands in what it found as every review does.
    roles: manifest.roles.map(role => ({ ...role, execution: role.execution ?? "read-only", host_tools: [...new Set([...role.host_tools ?? CONVERSATION_HOST_TOOLS, ...(role.reviews ? [SUBMIT_RESULT_TOOL] : [])])],
      ...(role.reviews ? { result_schema: AGENT_REVIEW_RESULT_SCHEMA } : {}) })),
    conversation: {
      role_id: said.role_id ?? manifest.roles[0]?.role_id,
      own_role_only: said.own_role_only ?? [],
      full: { ...said.full, window_ratio: said.full?.window_ratio ?? CONVERSATION_FULL_AT },
      done: { ...said.done, stuck_after: said.done?.stuck_after ?? STUCK_AFTER },
      rounds_alone: said.rounds_alone ?? AGENT_ROUNDS_ALONE,
      second_look: said.second_look,
      takes_work: said.takes_work && { ...said.takes_work, role_ids: said.takes_work.role_ids ?? manifest.roles.map(role => role.role_id) },
      // Nothing of the platform's stands in for these: none is given, and the person's settings or the model's own hold.
      materials_action: said.materials_action, effort: said.effort, max_output_tokens: said.max_output_tokens, max_total_tokens: said.max_total_tokens,
    } };
}

/**
 * The role of a round that names none: the first that was said, else the one a new conversation starts as. One the plugin has no longer is refused
 * and never swapped for another, which might do more than the one that was meant.
 */
export function standingRole({ roles, conversation }: AgentDeclaration, ...said: ReadonlyArray<string | undefined>): AgentRole | undefined {
  const wanted = said.find(role_id => role_id !== undefined) ?? conversation.role_id, role = roles.find(({ role_id }) => role_id === wanted);
  if (!role && wanted !== undefined) throw agentErrors.role_execution_exceeded("Original role is no longer available", { key: "workbench.agent-host.error.role-unavailable" });
  return role;
}

/**
 * What a session is refused before it goes on by itself, whoever starts its rounds: the person stopped it, or it went on in as many rounds in a
 * row as it may with nobody there (`rounds_alone`). One that only waited for its turn was let go on already.
 */
export function mayGoOnAlone({ rounds_alone, queued, stopped }: Pick<AgentContinuationStartRequest, "rounds_alone" | "queued" | "stopped">, agent: AgentManifest | undefined): AgentContinuationStartAnswer | undefined {
  if (stopped) return STOPPED_BY_PERSON;
  if (!queued && rounds_alone >= (agent ? withDefaults(agent).conversation.rounds_alone : AGENT_ROUNDS_ALONE)) return { refused: { code: "agent.auto_round_cap" } };
  return undefined;
}

/** An authority whose declaration is complete. */
export type Completed<Authority> = Omit<Authority, "manifest"> & { manifest: AgentDeclaration };

/**
 * The authority a composition gave, with its declaration complete. Underneath it stays the composition's own object, so a check that reads
 * live state (a Character removed mid-round) still reads it live.
 */
export const completed = <Authority extends { manifest: AgentManifest }>(authority: Authority) =>
  Object.create(authority, { manifest: { value: withDefaults(authority.manifest), enumerable: true } }) as Completed<Authority>;

/** What a plugin's declaration fills in where nobody chose (`agent.conversation`). */
type DeclaredBudgetRules = Pick<NonNullable<AgentConversationDeclaration>, "effort" | "max_output_tokens" | "max_total_tokens">;

/**
 * What the wait was for and how each part of it stands, as data. What it brought (a command's output, a reply) the runtime puts into the turn itself. Gone on from with
 * nothing back, as the person pressed or one asks, it is still waited for: one that was given up is not gone on from.
 */
const waitFacts = ({ reason, mode, until, state, conditions, continued }: AgentCollaborationWait) => fencedMaterialText({ source: "wait", reason, mode, until, state: state === "cancelled" ? "waiting" : state, ...(continued ? { continued_by_person: true } : {}),
  conditions: conditions.map(({ kind, ref, last }) => ({ kind, ref, status: last.status, ...(kind !== "external" && last.note ? { note: last.note } : {}) })) });

/** The model the person left the round on, when they switched it; else the one it was started with, if anyone chose one. A switch of the person's always names its provider. */
function modelOf({ frozen, model_switch: to }: AgentRunView): AgentStartInput["model_selection"] {
  const [provider_id, model_id] = to?.now_provider_id ? [to.now_provider_id, to.now!] : [frozen.provider_id, frozen.model_id];
  return provider_id ? { provider_id, model_id } : undefined;
}

/** What the round was asked for, less what the declaration filled in: that is decided anew, for the model the person left it on. */
function askedFor({ reasoning_effort, budget }: AgentRunView["frozen"], rules: DeclaredBudgetRules): Pick<AgentStartInput, "reasoning_effort" | "budget"> {
  const declared: Record<string, unknown> = { ...rules }, own = Object.entries(budget ?? {}).filter(([limit, value]) => value !== declared[limit]);
  return { ...(reasoning_effort && reasoning_effort !== rules.effort ? { reasoning_effort } : {}), ...(own.length ? { budget: Object.fromEntries(own) } : {}) };
}

/**
 * How a round was started, for another that works the same way: in its place, on the model the person left it on, with what was asked for
 * it. What only the declaration asked for is not among it: that is decided anew.
 */
export function startedLike(round: AgentRunView, rules: DeclaredBudgetRules) {
  const { frozen } = round, model_selection = modelOf(round);
  return { role_id: frozen.role_id, ...(frozen.directory ? { directory: frozen.directory } : {}), ...(model_selection ? { model_selection } : {}), ...askedFor(frozen, rules),
    ...(frozen.auto_skills === false ? { auto_skills: false as const } : {}) };
}

/**
 * The same for a round that goes on from it, with all it had: read from its own frozen record, so a plugin keeps nothing for it, and what the person
 * asked about in between changes nothing of it. A Skill the person named was theirs for that round, and its text is in the conversation already.
 */
export function goesOnLike(round: AgentRunView, rules: DeclaredBudgetRules) {
  const { frozen } = round, actions = frozen.action_tools?.filter((ref: ExactActionReference) => ref.provider_id !== SKILLS_PROVIDER_ID);
  return { ...startedLike(round, rules),
    ...(frozen.character ? { character: stableRefOf(frozen.character.ref) } : {}),
    ...(frozen.character_skill_ids ? { character_skill_ids: frozen.character_skill_ids } : {}),
    skills: frozen.skills.filter(skill => !skill.named).map(skill => skill.ref),
    mcp_tools: frozen.mcp_tools, mcp_sources: frozen.mcp_sources ?? [],
    ...(frozen.action_gateway ? { action_gateway: true as const } : actions?.length ? { action_tools: actions } : { action_gateway: false as const }) };
}

/**
 * What a sub-task hands back is taken up under its own proof, and the person's waiting words stay for a round of theirs. What was handed to a role is
 * checked and told by the Host itself (dispatch/returns.ts).
 */
const bringsSubtasks = (wait: AgentCollaborationWait): boolean => wait.by !== "app" && wait.background_subtasks !== undefined && !wait.background_stopped;

/**
 * The round a session goes on with once its wait is over: the way the one that waited was started. Its task is only where the wait stands; the person's words are in the
 * conversation already. `held`: its step was the person's and is given back, so there is nothing of sub-tasks to take up under its own proof.
 */
export function nextRound(waited: AgentRunView, wait: AgentCollaborationWait, rules: DeclaredBudgetRules, held = false): Omit<AgentStartInput, "session"> {
  const facts = waitFacts(wait);
  return {
    task: facts.text, material_notice_offsets: facts.material_notice_offsets, ...goesOnLike(waited, rules),
    ...(bringsSubtasks(wait) && !held ? { background_wait_id: wait.wait_id, queued: "leave" as const } : { continued_from: waited.ref, queued: "carry" as const }),
  } as Omit<AgentStartInput, "session">;
}

const later = (code: string, again?: true): AgentContinuationStartAnswer => ({ later: { code, ...(again ? { again } : {}) } });

/**
 * Starts the next round of a session whose wait is over, for the plugin that owns it (S-continuation-start). It is
 * a round of that plugin's like any other: `authority` is what its installation holds now, asked again right up to the start.
 */
export async function goOn(host: AgentHost, { runtime_id, session_id, request_key, wait_id }: PluginContinuation, owner: AgentSessionOwner,
  authority: AgentStartAuthority): Promise<AgentContinuationStartAnswer> {
  const adapter = host.adapter(runtime_id), session = { runtime_id, session_id }, view = (await adapter.collaboration?.read(owner.project_id, session_id, wait_id))?.[0];
  // Taken up or given up since the runtime asked.
  if (!view?.wait || view.continuation?.request_key !== request_key) return later("agent.continuation_settled");
  // A round queued behind another conversation is known only to the plugin that queued it. The Host's other wait is for what was handed to roles.
  if (queuedByPerson(view.wait) || !view.wait.run_id) return { refused: { code: "agent.continuation_unknown" } };
  try {
    const run = await begin(host, session, view.wait, owner, authority);
    // One call of the plugin's owned that round, and it is answered: what is left of it goes on for nobody.
    return run ? { run } : later("agent.continuation_not_own");
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code;
    // The round it waited in may still be closing. Given up while this start was on its way, it is the person's own decision.
    if (code === "agent.session_busy") return later(code, true);
    if (code === "agent.queue_given_up") return later(code);
    throw error;
  }
}

/**
 * The person has the session go on now, from a wait of its own whatever that stands at: the round is theirs, so neither the rounds before it nor a
 * stop of theirs keeps it back, and what it fails for they are told as they press. Undefined where only the plugin knows the
 * round, or none waited.
 */
export function goOnNow(host: AgentHost, session: AgentSessionRef, { wait, continuation }: AgentCollaborationOpenWait, owner: AgentSessionOwner,
  authority: AgentStartAuthority): (() => Promise<AgentRunRef | undefined>) | undefined {
  if (queuedByPerson(wait) || !wait.run_id) return undefined;
  return () => begin(host, session, { ...wait, continued: true }, owner, { ...authority, startedBy: "person" }, continuation !== undefined && ["blocked", "needs-reconciliation"].includes(continuation.state));
}

/** The person's latest pick of a role for the conversation, and its rounds, which say each the pick it was started with at hand. */
export async function picksOf({ collaboration }: Pick<AgentRuntimeAdapter, "collaboration">, session_id: string) {
  const handouts = collaboration?.boards?.handouts;
  await handouts?.load(session_id);
  return handouts?.session(session_id);
}

/**
 * The role the person picked for the conversation that its round `from` was not started with, whole: what was picked of the one before is not of this one. Nothing
 * where there is none: that round says it (S-continuation-start). `saw_pick`: the pick read here, whatever came of it.
 */
export async function pickedSince(adapter: Pick<AgentRuntimeAdapter, "collaboration">, session_id: string, from: string): Promise<{ chosen: Partial<AgentChosenNow>; saw_pick: string | null }> {
  const { picked, rounds } = await picksOf(adapter, session_id) ?? {}, round = rounds?.find(({ run_id }) => run_id === from);
  return { saw_pick: picked?.id ?? null, chosen: picked && round && round.saw_pick !== picked.id ? { character: picked.character, character_skill_ids: picked.character_skill_ids } : {} };
}

/**
 * The role the person has the round work as, whole. Nothing where they picked none, and nothing where a round of
 * `role_id` cannot be carried by it now: that keeps nothing from going on, which then goes on as it was.
 */
export function asChosen({ character, character_skill_ids }: Partial<AgentChosenNow>, role_id: string, { manifest, resolveCharacter }: AgentStartAuthority, { actor_id }: AgentSessionOwner): Partial<AgentChosenNow> {
  if (character === undefined) return {};
  if (character && character.kind !== "assistant") try {
    const { roles, conversation } = withDefaults(manifest);
    if (!resolveCharacter || !takesCharacters(role_id, conversation)) return {};
    const { ref, host_tools } = resolveCharacter(character, actor_id);
    if (!fitsRole({ kind: ref.kind, host_tools }, roles.find(role => role.role_id === role_id)?.host_tools ?? [])) return {};
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === "characters.disabled") return {};
    throw error;
  }
  return { character, character_skill_ids };
}

/** Asks for the round after the one that waited: undefined where that was of one call, which nothing goes on from. */
async function begin(host: AgentHost, session: AgentSessionRef, wait: AgentCollaborationWait, owner: AgentSessionOwner, authority: AgentStartAuthority,
  held = false): Promise<AgentRunRef | undefined> {
  const { runtime_id, session_id } = session, adapter = host.adapter(runtime_id), { title, latest_run: last, recovery } = await adapter.readSession(session);
  if (recovery || last && !agentRoundOver(last)) throw agentErrors.session_busy("Previous round is still running or saving", { key: "workbench.prologue.error.session-busy" });
  const waited = await adapter.read({ session_id, run_id: wait.run_id! });
  if (waited.frozen.one_call) return undefined;
  // As the round that waited was, but for a role the person has picked since. Nobody else's word makes it anything wider (S-continuation-start).
  const { chosen, saw_pick } = await pickedSince(adapter, session_id, waited.ref.run_id);
  const request = { ...nextRound(waited, wait, withDefaults(authority.manifest).conversation, held), ...asChosen(chosen, waited.frozen.role_id, authority, owner), ...owner, session, session_title: title } as AgentStartInput & AgentSessionOwner;
  const start = () => host.start(runtime_id, request, { ...authority, goes_on: "wait", saw_pick });
  const { ref } = await (adapter.withEffect
    ? adapter.withEffect({ beforeEffect: async () => { await authority.beforeStart?.(); }, assert_current: () => { authority.assertBeforeStart?.(); } }, start) : start());
  return ref;
}

type MemoryControl = Parameters<AgentMemoryTools["list"]>[0];
const memoryRefOf = ({ capability_id }: { readonly capability_id: string }) => ({ capability_id, provider_id: MEMORY_PROVIDER_ID });

/**
 * What a plugin's round is given of the person's memory: to look up what is kept, and to ask to keep something. Both are the memory actions
 * the round's own call may use, asked again at each use, so what closes those to it (the plugin off here, the person's switches for AI work, and,
 * for keeping something, its Character's tools) closes these. What an Agent asks to keep only waits for the person: nothing here changes what is kept.
 */
export async function roundMemory(client: Pick<AgentActionClient, "discoverOne" | "invoke">, here: string | null): Promise<AgentMemoryTools | undefined> {
  const usable = async (action: ActionReference) => (await client.discoverOne?.(action))?.availability.available === true;
  const [reads, asks] = await Promise.all([usable(memoryRefOf(memoryActions.list)), usable(memoryRefOf(memoryActions.write))]);
  if (!reads) return undefined;
  const use = <Input, Output>(action: ActionDefinition<Input, Output>, input: Input, { signal }: MemoryControl) =>
    client.invoke(memoryRefOf(action), input, signal, { assert_current: () => signal.throwIfAborted() }) as Promise<Output>;
  return {
    async list(call, asked = {}) {
      const { directory, items } = await use(memoryActions.list, { states: ["active"], ...asked }, call);
      return { ...(directory ? { directory } : {}), items: items.map(one => memoryLine(one, here)) };
    },
    ...(asks ? { async remember(asked: Parameters<NonNullable<AgentMemoryTools["remember"]>>[0], call: MemoryControl) {
      const { outcome, candidate, memory, incognito } = await use(memoryActions.write, asked, call);
      if (candidate) return { memory_id: "", candidate_id: candidate.candidate_id, note: "memoryWaits" as const, used_in: candidate.everywhere ? "everywhere" as const : memoryUsedIn(candidate.spaces, here) };
      if (incognito) return { memory_id: "", note: "memoryIncognito" as const };
      if (outcome === "refused" || !memory) throw new ActionError("memory.forbidden", "Memory service refused the write", { text_key: "common.error.forbidden" });
      if (memory.state === "active") return { memory_id: memory.memory_id, note: "memoryDuplicate" as const, used_in: memoryUsedIn(memory.spaces, here) };
      return { memory_id: memory.memory_id, note: "memoryDisabled" as const, used_in: memoryUsedIn(memory.spaces, here) };
    } } : {}),
  };
}

/** What a round and its sub-tasks were given of the person's memories by looking them up. */
export interface RoundLookups {
  /** The memory tools of the round, or of one of its sub-tasks, noting what each look-up gave it. */
  through(tools: AgentMemoryTools, of?: "sub-task"): AgentMemoryTools;
  /** Throws once the person took one of them back from this round. */
  assertCurrent(): void;
}

/**
 * Once the person takes back a memory that was looked up, the round and its sub-tasks send nothing more (C-09, S-memory-spaces). What a sub-task
 * looks up is in a tool's answer, which nothing takes back; what the round itself looks up the runtime brings (`AgentMemoryTools.hand_over`) and
 * leaves out of every request after that, and it is `opened` for the rounds of its conversation after it. Kept with the round, never by conversation:
 * a sub-task may outlive its round, and the next round answers only for what it looks up itself.
 */
const memoryCheckers = new WeakMap<AgentMemoryTools, (memoryIds: readonly string[]) => void>();
type StrictMemoryHandOver = (memoryIds: readonly string[], signal: AbortSignal, verifyLive?: (ids: readonly string[]) => Promise<boolean>) => Promise<{ given: readonly string[]; above: readonly string[] }>;
const strictMemoryHandOvers = new WeakMap<AgentMemoryTools, StrictMemoryHandOver>();

/** Synchronously verifies that `memoryIds` still stand for the round that owns `tools` before any text is returned (C-09). */
export function assertRoundMemories(tools: AgentMemoryTools, memoryIds: readonly string[]): void {
  if (memoryIds.length) memoryCheckers.get(tools)?.(memoryIds);
}

/** Preserves the standing check across wrappers around a round's `AgentMemoryTools`. */
export function inheritRoundMemories<T extends AgentMemoryTools>(derived: T, base: AgentMemoryTools): T {
  const check = memoryCheckers.get(base);
  if (check) memoryCheckers.set(derived, check);
  return derived;
}

/** Fails closed when a live re-read shows any memory from a lookup disappeared or changed version/text before return (C-09). */
export function assertMemoryLookupCurrent(unchanged: boolean): void {
  if (!unchanged) throw new ActionError("actions.unavailable", "Memory changed during lookup", { text_key: "common.error.unavailable" });
}

/** Registers the binding's strict hand_over so tool dispatch can supply a live-list recheck on prior-memory storage conflicts. */
export function registerStrictHandOver(tools: AgentMemoryTools, handler: StrictMemoryHandOver): void {
  strictMemoryHandOvers.set(tools, handler);
}

/** Invokes the binding's strict hand_over (with optional live-list recheck for mid-round prior-memory storage conflicts). */
export function runMemoryHandOver(
  tools: AgentMemoryTools,
  memoryIds: readonly string[],
  signal: AbortSignal,
  verifyLive?: (ids: readonly string[]) => Promise<boolean>,
): Promise<{ given: readonly string[]; above: readonly string[] }> {
  const strict = strictMemoryHandOvers.get(tools);
  if (strict) return strict(memoryIds, signal, verifyLive);
  return tools.hand_over ? tools.hand_over(memoryIds, signal) : Promise.resolve({ given: [], above: [] });
}

export function roundLookups(assertCurrent: ((memoryIds: readonly string[]) => void) | undefined, opened?: (memoryIds: readonly string[]) => void): RoundLookups {
  const own = new Set<string>(), handed = new Set<string>();
  return {
    through: (tools, of) => {
      const { erase } = tools, held = of ? handed : own;
      const wrapped: AgentMemoryTools = { ...tools, shown: ids => { for (const id of ids) held.add(id); },
        ...(of ? {} : { opened: ids => { for (const id of ids) held.add(id); opened?.(ids); } }),
        // Taken out on the person's asking in this very round, which goes on to say so with what is left; a sub-task that looked it up has the words still.
        ...(erase ? { erase: async (...asked: Parameters<typeof erase>) => { const result = await erase(...asked);
          if (result.erased) { held.delete(asked[0].memory_id); if (result.memory_id) held.add(result.memory_id); } return result; } } : {}) };
      if (assertCurrent) memoryCheckers.set(wrapped, assertCurrent);
      return wrapped;
    },
    assertCurrent: () => { if (own.size || handed.size) assertCurrent?.([...new Set([...own, ...handed])]); },
  };
}

/**
 * What a round is told as it opens, beside its task, and the name each text has in the conversation. A conversation only grows until it is
 * compacted: a service reads at its cached price, and takes a model's own reasoning back, only as far as a request says what the last one
 * said. So every text has a name here and stays where it was said, and under a name the newest text holds: how things are now is given every
 * round, said again only when it changed, and said to hold no more once a round has nothing to give (`OPENING_NONE`), but not because it
 * could not be read (`unread`). What is true for good
 * (`told_once`) goes by its own words and is given in its round alone. Nothing is taken out because its round is over, except what was lent
 * to that round alone (`this_round_only`: an outside session's content, a terminal, words nobody saved). What has to vanish later is taken
 * out by its source (`quotes`).
 */
export const OPENING = {
  /** Where the conversation's plan stands. */ plan: "round:plan",
  /** The board as the round starts on it. */ board: "round:board",
  /** Which boards there are. */ boards: "round:boards",
  goal: "round:goal",
  /** Files the person put back by hand. */ rewinds: "round:rewinds",
} as const;

/** Ids of the materials the Host itself adds to a round, each at most once in it; `plugin` starts the id of each one a plugin's action gives. */
export const HOST_MATERIALS = { bindings: "method-bindings", questions: "subtask-questions", undone: "undone", stopped: "subtasks-stopped", cut_off: "round-cut-off", memory: "memory-cards", plugin: "plugin-" } as const;

const NAME = /^[\w.:-]{1,64}$/;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * A material's name in the conversation is its id. One the runtime cannot take as a name goes by its digest, between how it starts and which
 * part of the text it is: what goes under an id is found by how its name starts.
 */
export function materialOpening(material_id: string): string {
  const name = `given:${material_id}`, [, id, part] = /^(.*?)(\.\d{1,4})?$/su.exec(material_id)!;
  return NAME.test(name) ? name : `given:${id!.slice(0, 12).replace(/[^\w.:-]/g, "-")}:${digest(id!).slice(0, 40)}${part ?? ""}`;
}

/**
 * Whether a name in the conversation is of what goes under an id: its text, or a part of it. What a plugin gives (`HOST_MATERIALS.plugin`) has no one
 * id: every one that starts so is under it.
 */
export function goesUnder(under: string, name: string): boolean {
  const whole = materialOpening(under);
  return name.startsWith(whole) && (under === HOST_MATERIALS.plugin || /^(\.\d{1,4})?$/u.test(name.slice(whole.length)));
}

/** What is told once goes by its own words, so the next of its kind does not take its place. */
export const recordOpening = (text: string): string => `record:${digest(text).slice(0, 40)}`;

/** One text as a round opened with it: where the runtime keeps it, and whose content it repeats. Without a name it was lent to that round alone. */
export interface ToldOpening { name?: string; /** True for good (`AgentTextMaterial.told_once`). */ once?: true; /** Given by whoever started that round (`AgentTextMaterial.stands`). */ stands?: true; /** `AgentTextMaterial.during_round`. */ during_round?: "archived" | "never"; digest: string; ref: ExactRef<"resource">; /** The text it only points to, by the id a round reads that by: kept for one that goes on from this round. */ whole?: { readonly id: string; readonly header: number; readonly ref: ExactRef<"resource"> }; quotes?: readonly MaterialRef[] }

/**
 * Data in a fence named by its own digest: the same data is the same bytes, so a text given again is known for the one already said, and
 * no text can hold the end of its own fence (S-13).
 */
export const fencedByDigest = (data: unknown, prefix = "MATERIALS_") => fencedMaterialText(data, prefix + sha256Json(data));
