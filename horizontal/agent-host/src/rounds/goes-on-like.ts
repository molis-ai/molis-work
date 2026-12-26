import { stableRefOf } from "@molis-ai/molis-work-contracts/modules/characters";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunView, AgentStartInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";

/**
 * How a round that goes on from another is started: one answer, whichever plugin's it is, read from the frozen record of the round before.
 */

/** What a plugin's declaration fills in where nobody chose (`agent.conversation`). */
type Declared = Pick<NonNullable<import("@molis-ai/molis-work-contracts/platform/plugin-agent").AgentConversationDeclaration>, "effort" | "max_output_tokens" | "max_total_tokens">;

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
function askedFor({ reasoning_effort, budget }: AgentRunView["frozen"], rules: Declared): Pick<AgentStartInput, "reasoning_effort" | "budget"> {
  const declared: Record<string, unknown> = { ...rules }, own = Object.entries(budget ?? {}).filter(([limit, value]) => value !== declared[limit]);
  return { ...(reasoning_effort && reasoning_effort !== rules.effort ? { reasoning_effort } : {}), ...(own.length ? { budget: Object.fromEntries(own) } : {}) };
}

/**
 * How a round was started, for another that works the same way: in its place, on the model the person left it on, with what was asked for
 * it. What only the declaration asked for is not among it: that is decided anew.
 */
export function startedLike(round: AgentRunView, rules: Declared) {
  const { frozen } = round, model_selection = modelOf(round);
  return { role_id: frozen.role_id, ...(frozen.directory ? { directory: frozen.directory } : {}), ...(model_selection ? { model_selection } : {}), ...askedFor(frozen, rules),
    ...(frozen.auto_skills === false ? { auto_skills: false as const } : {}) };
}

/**
 * The same for a round that goes on from it, with all it had: read from its own frozen record, so a plugin keeps nothing for it, and what the person
 * asked about in between changes nothing of it. A Skill the person named was theirs for that round, and its text is in the conversation already.
 */
export function goesOnLike(round: AgentRunView, rules: Declared) {
  const { frozen } = round, actions = frozen.action_tools?.filter((ref: ExactActionReference) => ref.provider_id !== SKILLS_PROVIDER_ID);
  return { ...startedLike(round, rules),
    ...(frozen.subagent_workspaces ? { subagent_workspaces: frozen.subagent_workspaces } : {}),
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
export function nextRound(waited: AgentRunView, wait: AgentCollaborationWait, rules: Declared, held = false): Omit<AgentStartInput, "session"> {
  const facts = waitFacts(wait);
  return {
    task: facts.text, material_notice_offsets: facts.material_notice_offsets, ...goesOnLike(waited, rules),
    ...(bringsSubtasks(wait) && !held ? { background_wait_id: wait.wait_id, queued: "leave" as const } : { continued_from: waited.ref, queued: "carry" as const }),
  } as Omit<AgentStartInput, "session">;
}

