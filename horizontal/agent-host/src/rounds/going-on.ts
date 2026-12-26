import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import { fitsRole, takesCharacters } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { queuedByPerson, type AgentCollaborationOpenWait, type AgentCollaborationWait, type AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { type AgentChosenNow, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionOwner, type AgentSessionRef, type AgentStartInput, agentRoundOver } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import { withDefaults } from "./declaration.js";
import { nextRound } from "./goes-on-like.js";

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
