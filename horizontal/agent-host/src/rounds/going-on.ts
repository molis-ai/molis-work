import { type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { stableRefOf } from "@molis-ai/molis-work-contracts/modules/character-refs";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import { queuedByPerson, type AgentCollaborationWait, type AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { type AgentRunView, type AgentSessionOwner, type AgentStartInput, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import type { AgentHost, AgentStartAuthority } from "../index.js";
import { CONTINUATION_RESUME } from "../run-prompts.js";
import { type AgentConversationRules, withDefaults } from "./declaration.js";

/** What the wait was for and how each part of it stands, as data. What it brought (a command's output, a reply) the runtime puts into the turn itself. */
const factsOf = ({ reason, mode, until, state, conditions }: AgentCollaborationWait) => fencedMaterialText({ source: "wait", reason, mode, until, state,
  conditions: conditions.map(({ kind, ref, last }) => ({ kind, ref, status: last.status, ...(kind !== "external" && last.note ? { note: last.note } : {}) })) });

/** The model the person left the round on, when they switched it; else the one it was started with, if anyone chose one. A switch of the person's always names its provider. */
function modelOf({ frozen, model_switch: to }: AgentRunView): AgentStartInput["model_selection"] {
  const [provider_id, model_id] = to?.now_provider_id ? [to.now_provider_id, to.now!] : [frozen.provider_id, frozen.model_id];
  return provider_id ? { provider_id, model_id } : undefined;
}

/** What the round was asked for, less what the declaration filled in: that is decided anew, for the model the person left it on. */
function askedFor({ reasoning_effort, budget }: AgentRunView["frozen"], rules: AgentConversationRules): Pick<AgentStartInput, "reasoning_effort" | "budget"> {
  const declared: Record<string, unknown> = { ...rules }, own = Object.entries(budget ?? {}).filter(([limit, value]) => value !== declared[limit]);
  return { ...(reasoning_effort && reasoning_effort !== rules.effort ? { reasoning_effort } : {}), ...(own.length ? { budget: Object.fromEntries(own) } : {}) };
}

/**
 * How a round was started, for another that works the same way: in its place, on the model the person left it on, with what was asked for
 * it. What only the declaration asked for is not among it: that is decided anew.
 */
export function startedLike(round: AgentRunView, rules: AgentConversationRules) {
  const { frozen } = round, model_selection = modelOf(round);
  return { role_id: frozen.role_id, ...(frozen.directory ? { directory: frozen.directory } : {}), ...(model_selection ? { model_selection } : {}), ...askedFor(frozen, rules),
    ...(frozen.auto_skills === false ? { auto_skills: false as const } : {}) };
}

/**
 * The same for a round that goes on from it, with all it had: read from its own frozen record, so a plugin keeps nothing for it, and what the person
 * asked about in between changes nothing of it. A Skill the person named was theirs for that round, and its text is in the conversation already.
 */
export function goesOnLike(round: AgentRunView, rules: AgentConversationRules) {
  const { frozen } = round, actions = frozen.action_tools?.filter((ref: ExactActionReference) => ref.provider_id !== SKILLS_PROVIDER_ID);
  return { ...startedLike(round, rules),
    ...(frozen.subagent_workspaces ? { subagent_workspaces: frozen.subagent_workspaces } : {}),
    ...(frozen.character ? { character: stableRefOf(frozen.character.ref) } : {}),
    ...(frozen.character_skill_ids ? { character_skill_ids: frozen.character_skill_ids } : {}),
    skills: frozen.skills.filter(skill => !skill.named).map(skill => skill.ref),
    mcp_tools: frozen.mcp_tools, mcp_sources: frozen.mcp_sources ?? [],
    ...(frozen.action_gateway ? { action_gateway: true as const } : actions?.length ? { action_tools: actions } : {}) };
}

/** The round a session goes on with once its wait is over: the way the one that waited was started. Its task is only where the wait stands; the person's words are in the conversation already. */
export function nextRound(waited: AgentRunView, wait: AgentCollaborationWait, rules: AgentConversationRules): Omit<AgentStartInput, "session"> {
  const facts = factsOf(wait);
  // What a sub-task hands back is taken up under its own proof: the person's waiting words stay for a round of theirs.
  // What was handed to a role is checked and told by the Host itself (dispatch/returns.ts).
  const subtasks = wait.by !== "app" && wait.background_subtasks && !wait.background_stopped;
  return {
    task: facts.text, material_notice_offsets: facts.material_notice_offsets, ...goesOnLike(waited, rules),
    ...(subtasks ? { background_wait_id: wait.wait_id, queued: "leave" as const } : { continued_from: waited.ref, queued: "carry" as const }),
  } as Omit<AgentStartInput, "session">;
}

const later = (code: string, again?: true): AgentContinuationStartAnswer => ({ later: { code, ...(again ? { again } : {}) } });

/**
 * Starts the next round of a session whose wait is over, for the plugin that owns it and starts none itself (S-continuation-start). It is
 * a round of that plugin's like any other: `authority` is what its installation holds now, asked again right up to the start.
 */
export async function goOn(host: AgentHost, { runtime_id, session_id, request_key, wait_id }: PluginContinuation, owner: AgentSessionOwner,
  authority: AgentStartAuthority): Promise<AgentContinuationStartAnswer> {
  const adapter = host.adapter(runtime_id), session = { runtime_id, session_id }, view = (await adapter.collaboration?.read(owner.project_id, session_id, wait_id))?.[0];
  // Taken up or given up since the runtime asked.
  if (!view?.wait || view.continuation?.request_key !== request_key) return later("agent.continuation_settled");
  // A round queued behind another conversation is known only to the plugin that queued it. The Host's other wait is for what was handed to roles.
  if (queuedByPerson(view.wait) || !view.wait.run_id) return { refused: { code: "agent.continuation_unknown" } };
  const { title, latest_run: last, recovery } = await adapter.readSession(session);
  if (recovery || last && !isTerminalAgentPhase(last.phase)) return later("agent.session_busy", true);
  const waited = await adapter.read({ session_id, run_id: view.wait.run_id });
  // One call of the plugin's owned that round, and it is answered: what is left of it goes on for nobody.
  if (waited.frozen.one_call) return later("agent.continuation_not_own");
  const request = { ...nextRound(waited, view.wait, withDefaults(authority.manifest).conversation), ...owner, session, session_title: title } as AgentStartInput & AgentSessionOwner;
  const start = () => host.start(runtime_id, request, { ...authority, task_instruction: CONTINUATION_RESUME });
  try {
    const { ref } = await (adapter.withEffect
      ? adapter.withEffect({ beforeEffect: async () => { await authority.beforeStart?.(); }, assert_current: () => { authority.assertBeforeStart?.(); } }, start) : start());
    return { run: ref };
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code;
    // The round it waited in may still be closing. Given up while this start was on its way, it is the person's own decision.
    if (code === "agent.session_busy") return later(code, true);
    if (code === "agent.queue_given_up") return later(code);
    throw error;
  }
}
