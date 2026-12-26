import {
  CONVERSATION_FULL_AT, HELPER_ROLE_ID, SUBMIT_RESULT_TOOL, hostToolWithin, isAgentHostTool,
  type AgentConversationDeclaration, type AgentManifest, type AgentTakesWork, type AgentRoleDeclaration, type AgentRoleExecution, type AgentSubagentRoleDeclaration, type AgentSubagentsDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { TAKEN_WORK_ACTION_PREFIX, workExecutorRoleOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDeclarationProblem, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { promptDeclarationProblems, type PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_ROUNDS_ALONE } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { GOAL_CHECK_INPUT_TYPE, GOAL_CHECK_OUTPUT_TYPE, ROUND_MATERIALS_INPUT_TYPE, ROUND_MATERIALS_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { AGENT_REASONING_EFFORTS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assertJsonSchema } from "./json-schema.js";
import { isRecord } from "./json-value.js";
import { validToken } from "./declaration-problems.js";
import { skillFieldProblems } from "./skill-declarations.js";

// The checks a Manifest's `agent` block gets (the `methods` block's are in `skill-declarations.ts`). `parsePluginManifest` is the one caller; they return every problem, in
// the order the checks run, so an author sees the whole contract at once. Moved here from the contracts package (W3-03): they run
// code, so they live with the other Manifest rules in the SDK, and they are not part of the SDK's public exports.

/** What one pass over a list of declarations found: the problems, and the ids that passed the identity check. */
interface Reviewed {
  readonly problems: string[];
  readonly ids: Set<string>;
}

interface ReviewedRoles extends Reviewed {
  /** Roles that asked for a directory of their own per sub-Agent: the only parents a writing sub-Agent may have. */
  readonly workspaceParents: Set<string>;
}

/** Validate the Agent block. Returns every problem so an author sees the whole contract at once. */
export function inspectAgentDeclaration(
  agent: AgentManifest | undefined,
  prompts: unknown,
  methods: unknown,
  actions: PluginManifest["actions"],
): Array<string | PluginDeclarationProblem> {
  const declared = reviewPrompts(prompts);
  if (!agent) return [...declared.problems, ...instructionRoleProblems(declared.instructions, new Set())];
  const promptIds = declared.agentIds;
  const roles = reviewRoles(agent, promptIds);
  return [
    ...(agent.work_policies !== undefined && agent.work_policies !== true ? ["agent.work_policies must be true or omitted"] : []),
    ...(agent.mcp !== undefined && agent.mcp !== true ? ["agent.mcp must be true or omitted: it lets this plugin's own Agent use the project's external MCP servers. Tools for every AI are brought by a service in connection_services"] : []),
    ...agentRolePromptProblems(agent, promptIds),
    ...declared.problems,
    ...instructionRoleProblems(declared.instructions, roles.ids),
    ...roles.problems,
    ...conversationProblems(agent.conversation, roles.ids, promptIds, actions),
    ...agentSkillProblems(agent),
    ...agentSkillMethodProblems(agent, methods),
    ...agentSubagentProblems(agent, roles.ids, promptIds, roles.workspaceParents),
  ];
}

/** What a field of the conversation block must be: `true`, or what is wrong with it, said of its own path. */
type FieldRule = (value: unknown, path: string) => string[];
const rule = (holds: (value: unknown) => boolean, must: string): FieldRule => (value, path) => holds(value) ? [] : [`${path} must be ${must}`];
/** A block of the conversation declaration: every field it may have, each with its rule. A field it does not have is refused by name. */
const block = (fields: Record<string, FieldRule>): FieldRule => (value, path) => !isRecord(value) ? [`${path} must be an object`]
  : Object.keys(value).flatMap(key => Object.hasOwn(fields, key) ? value[key] === undefined ? [] : fields[key]!(value[key], `${path}.${key}`)
    : [`${path}.${key} is not a field of the conversation declaration; it has ${Object.keys(fields).join(", ")}`]);
const share = (value: unknown, below = 1) => typeof value === "number" && value > 0 && value < below;
const whole = (least: number, most: number, must: string) => rule(value => Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most, must);
const tokens = whole(1, Number.MAX_SAFE_INTEGER, "a whole number of tokens above 0");
const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
const filled = (holds: (value: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(holds);
/** A file of the round's own folder, named from it: nothing above it, nothing absolute. */
const inFolder = (value: unknown) => text(value) && !/^[\\/]|^[a-z]:|(^|[\\/])\.\.?([\\/]|$)/iu.test(value as string);

/**
 * `agent.conversation`, held to its fields: unlike the rest of the Agent block a field it does not have is refused, not ignored (S-105),
 * because a misspelt one would leave the conversation working some other way than its author wrote.
 */
function conversationProblems(conversation: unknown, roles: ReadonlySet<string>, prompts: ReadonlySet<string>, actions: PluginManifest["actions"]): string[] {
  if (conversation === undefined) return [];
  const role = (value: unknown) => typeof value === "string" && roles.has(value);
  const said = isRecord(conversation) && isRecord(conversation.full) ? conversation.full.window_ratio : undefined, full = { window_ratio: share(said) ? said as number : CONVERSATION_FULL_AT };
  /** One of this plugin's own queries for its Agent, in the one shape its helper writes, so a round can ask it and read its answer. */
  const asked = (input_type: string, output_type: string, helper: string) => rule(id => {
    const found = Array.isArray(actions) ? actions.find(item => item?.capability_id === id) : undefined;
    return found?.operation === "query" && found.action?.effect === "read" && Boolean(found.action.audiences?.includes("agent"))
      && found.action.input_type === input_type && found.action.output_type === output_type;
  }, `one of this plugin's actions written with ${helper}`);
  const fields = {
    role_id: rule(role, "one of this plugin's roles"),
    own_role_only: rule(value => Array.isArray(value) && new Set(value).size === value.length && value.every(role), "a list of this plugin's roles, each once"),
    full: block({
      prompt_id: rule(value => typeof value === "string" && prompts.has(value), "one of this plugin's agent prompts"),
      window_ratio: rule(value => share(value), "a share of the window between 0 and 1"),
      keep_ratio: rule(value => share(value, full.window_ratio), "a share of the window above 0 and below window_ratio"),
    } satisfies Record<keyof NonNullable<AgentConversationDeclaration["full"]>, FieldRule>),
    done: block({
      done_action: asked(GOAL_CHECK_INPUT_TYPE, GOAL_CHECK_OUTPUT_TYPE, "defineGoalCheckAction"),
      changed_files: block({ paths: rule(filled(inFolder), "a list of files, each relative to the round's folder") }),
      checks_passed: rule(filled(check => isRecord(check) && text(check.command) && (check.args === undefined || Array.isArray(check.args) && check.args.every(arg => typeof arg === "string"))
        && Object.keys(check).every(key => key === "command" || key === "args")), "a list of commands, each { command, args? }"),
      stuck_after: whole(1, 10, "a whole number from 1 to 10"),
    } satisfies Record<keyof NonNullable<AgentConversationDeclaration["done"]>, FieldRule>),
    materials_action: asked(ROUND_MATERIALS_INPUT_TYPE, ROUND_MATERIALS_OUTPUT_TYPE, "defineRoundMaterialsAction"),
    effort: rule(value => (AGENT_REASONING_EFFORTS as readonly unknown[]).includes(value), `one of ${AGENT_REASONING_EFFORTS.join(", ")}`),
    max_output_tokens: tokens,
    rounds_alone: whole(0, AGENT_ROUNDS_ALONE, `a whole number from 0 to ${AGENT_ROUNDS_ALONE}`),
    max_total_tokens: tokens,
    takes_work: block({
      role_ids: rule(value => Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(role), "a list of this plugin's main roles (agent.roles), each once"),
    } satisfies Record<keyof AgentTakesWork, FieldRule>),
  } satisfies Record<keyof AgentConversationDeclaration, FieldRule>;
  return block(fields)(conversation, "agent.conversation");
}

/**
 * `agent.conversation.takes_work`: the platform answers the work-executor protocol for this plugin, so nothing of it is written here a second
 * time, and what is done there is done under a permission the person sees when they install it.
 */
export function takesWorkProblems({ agent, actions, runtime }: Pick<PluginManifest, "agent" | "actions" | "runtime">, permissions: ReadonlySet<string>): string[] {
  const takes: unknown = isRecord(agent?.conversation) ? agent.conversation.takes_work : undefined, at = "agent.conversation.takes_work";
  if (!isRecord(takes)) return [];
  const written = (Array.isArray(actions) ? actions : []).filter(item => isRecord(item?.action) && (workExecutorRoleOf(item.action) !== null || String(item.capability_id).startsWith(TAKEN_WORK_ACTION_PREFIX)));
  // The protocol names a way of working by its role's id, and takes one that begins with a letter.
  const roles = Array.isArray(agent?.roles) ? agent.roles.map(role => role.role_id) : [], taken = Array.isArray(takes.role_ids) ? takes.role_ids : roles;
  return [
    ...written.map(({ capability_id }) => `${at} has the platform answer the work-executor protocol, so ${capability_id} cannot be declared beside it: leave one of the two out`),
    ...taken.filter(id => typeof id === "string" && roles.includes(id) && !/^[a-z].{0,63}$/u.test(id)).map(id => `${at}: role ${id} cannot take work under that id; it must begin with a letter and have at most 64`),
    ...(permissions.has("agent:run") ? [] : [`${at} requires agent:run permission`]),
    ...(runtime?.scope === "home" ? [`${at} needs a plugin that runs in a project: leave out runtime.scope`] : []),
  ];
}

/** A role may only name `agent` prompts the Manifest declares. */
function agentRolePromptProblems(agent: AgentManifest, declaredPromptIds: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const role of agent.roles ?? []) {
    for (const promptId of role.prompts ?? []) {
      if (!declaredPromptIds.has(promptId)) {
        problems.push(`Agent role ${role.role_id} names prompt ${promptId}, which is not declared as an agent prompt`);
      }
    }
  }
  return problems;
}

/** The Manifest's `prompts`, whichever calls use them: the ids a role may be composed from, and the instructions of direct calls. */
function reviewPrompts(prompts: unknown): { problems: string[]; agentIds: Set<string>; instructions: PromptDeclaration[] } {
  const problems: string[] = [], seen = new Set<string>(), agentIds = new Set<string>(), instructions: PromptDeclaration[] = [];
  if (prompts !== undefined && !Array.isArray(prompts)) return { problems: ["prompts must be a list of prompt declarations"], agentIds, instructions };
  for (const prompt of prompts ?? []) {
    const found = promptDeclarationProblems(prompt, "plugin");
    problems.push(...found);
    if (found.length) continue;
    const declared = prompt as PromptDeclaration;
    if (seen.has(declared.prompt_id)) problems.push(`Prompt ${declared.prompt_id}: declared twice`);
    seen.add(declared.prompt_id);
    if (declared.kind === "agent") agentIds.add(declared.prompt_id);
    else instructions.push(declared);
  }
  return { problems, agentIds, instructions };
}

/** An instruction that works for a role works for one this Manifest declares. */
function instructionRoleProblems(instructions: readonly PromptDeclaration[], roleIds: ReadonlySet<string>): string[] {
  return instructions.filter(prompt => prompt.role_id !== undefined && !roleIds.has(prompt.role_id))
    .map(prompt => `Prompt ${prompt.prompt_id}: role ${prompt.role_id} is not declared`);
}

function reviewRoles(agent: AgentManifest, promptIds: ReadonlySet<string>): ReviewedRoles {
  const problems: string[] = [];
  const ids = new Set<string>();
  const workspaceParents = new Set<string>();
  if (!Array.isArray(agent.roles) || agent.roles.length === 0) {
    problems.push("An Agent needs at least one role");
  }
  for (const role of agent.roles ?? []) {
    if (!validToken(role.role_id)) {
      problems.push("An Agent role's role_id must be lower-case letters, digits, dots and dashes");
      continue;
    }
    if (ids.has(role.role_id)) {
      problems.push(`Agent role ${role.role_id} is declared twice`);
      continue;
    }
    ids.add(role.role_id);
    problems.push(...agentRoleProblems(role, promptIds));
    if (role.subagent_workspaces === "required") {
      if (role.execution !== undefined && role.execution !== "read-only") {
        problems.push(`Agent role ${role.role_id} gives each sub-agent a directory of its own, so it must be read-only`);
      }
      workspaceParents.add(role.role_id);
    }
  }
  return { problems, ids, workspaceParents };
}

const isExecution = (value: unknown): value is AgentRoleExecution => value === "read-only" || value === "text-edit" || value === "operate";

/**
 * The tools of a role or a sub-agent: names there are, and none its execution rules out. Either would refuse every round. A role that only
 * reads may still name writing tools, which it holds for its sub-agents and is never given itself (`subagent_workspaces`).
 */
function hostToolProblems(who: string, { host_tools: tools, execution = "read-only" }: Pick<AgentRoleDeclaration, "host_tools" | "execution">, child = false): string[] {
  if (tools === undefined) return [];
  if (!Array.isArray(tools)) return [`${who}: host_tools must be a list of tool names`];
  return tools.flatMap(tool => !isAgentHostTool(tool) ? [`${who}: host_tools names ${String(tool)}, which is not a tool to name (AGENT_HOST_TOOLS lists them)`]
    : !isExecution(execution) || hostToolWithin(tool, execution) || !child && execution === "read-only" && tool !== "suggest-action" ? []
      : [`${who}: its execution is ${execution}, which does not allow ${tool}`]);
}

/** One role that passed the identity check: its execution, tools and prompts. */
function agentRoleProblems(role: AgentRoleDeclaration, promptIds: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  if (Boolean(role.host_tools?.includes(SUBMIT_RESULT_TOOL)) !== (role.result_schema !== undefined)
    || (role.result_schema !== undefined && role.result_schema?.type !== "object")) {
    problems.push(`Agent role ${role.role_id}: submit-result and a result_schema of an object are declared together`);
  } else if (role.result_schema) {
    try { assertJsonSchema(role.result_schema, (_kind, reason) => { throw new Error(reason); }); }
    catch (error) { problems.push(`Agent role ${role.role_id}: result_schema is not valid: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (role.skills !== undefined && (!Array.isArray(role.skills) || !role.skills.every(ref => ref?.source?.kind === "plugin"
    && typeof ref.source.plugin_id === "string" && Boolean(ref.source.plugin_id) && validToken(ref.skill_id)))) {
    problems.push(`Agent role ${role.role_id}: skills must be a list of { source: { kind: "plugin", plugin_id }, skill_id }`);
  }
  if (role.execution !== undefined && !isExecution(role.execution)) {
    problems.push(`Agent role ${role.role_id}: execution must be read-only, text-edit or operate`);
  }
  problems.push(...hostToolProblems(`Agent role ${role.role_id}`, role));
  // A role must resolve to at least one prompt: either the ones it names, or
  // — for a role that names none — a prompt sharing its id. A role running
  // with no prompt at all would be an agent with no instructions.
  const named = role.prompts ?? [];
  if (named.length === 0 && !promptIds.has(role.role_id)) {
    problems.push(`Agent role ${role.role_id} names no prompts, and no agent prompt has its id`);
  }
  return problems;
}

function agentSkillProblems(agent: AgentManifest): Array<string | PluginDeclarationProblem> {
  const problems: Array<string | PluginDeclarationProblem> = [];
  const skills = new Set<string>();
  for (const skill of agent.skills ?? []) {
    if (!validToken(skill.skill_id)) {
      problems.push("An Agent skill's skill_id must be lower-case letters, digits, dots and dashes");
      continue;
    }
    if (skills.has(skill.skill_id)) problems.push({ skill_id: skill.skill_id, reason: `Agent skill ${skill.skill_id} is declared twice` });
    skills.add(skill.skill_id);
    if (!Array.isArray(skill.tools) || skill.tools.length === 0) {
      problems.push({ skill_id: skill.skill_id, reason: `Agent skill ${skill.skill_id} must name the tools it uses` });
    }
    problems.push(...skillFieldProblems(skill, "agent"));
  }
  return problems;
}

/**
 * One `skill_id` both in `agent.skills` (the plugin's own Agent) and in `methods` (offered to other Agents through the shared catalog).
 * A plugin's own round reads its own Skills without the catalog's states, so a shared id would let it read, as its own, a method the
 * person keeps `off` or `manual` there (specs/capability-pack/contract-design.md §2.2). `methods` is the Manifest's, unchecked.
 */
function agentSkillMethodProblems(agent: AgentManifest, methods: unknown): PluginDeclarationProblem[] {
  if (!Array.isArray(methods)) return [];
  const offered = new Set(methods.map((method: { skill_id?: unknown } | null) => method?.skill_id).filter(validToken));
  return [...new Set((agent.skills ?? []).map(skill => skill.skill_id))].filter(skillId => offered.has(skillId))
    .map(skill_id => ({ skill_id, reason: `Agent skill ${skill_id} has the skill_id of one of methods: a Skill of the plugin's own Agent and one it offers to others cannot share it` }));
}

function agentSubagentProblems(
  agent: AgentManifest,
  roleIds: ReadonlySet<string>,
  promptIds: ReadonlySet<string>,
  workspaceParents: ReadonlySet<string>,
): string[] {
  const subagents = agent.subagents;
  if (!subagents) return [];
  const problems: string[] = [];
  for (const parent of subagents.parent_role_ids ?? []) {
    if (!roleIds.has(parent)) problems.push(`Sub-agent parent role ${parent} is not declared`);
  }
  const childRoles = new Set<string>();
  for (const child of subagents.roles ?? []) {
    // The platform's own helper has its name for good; a plugin's child cannot stand in for it.
    if (!validToken(child.role_id) || child.role_id === HELPER_ROLE_ID) {
      problems.push("A sub-agent role's role_id must be lower-case letters, digits, dots and dashes, and not helper");
      continue;
    }
    if (childRoles.has(child.role_id)) {
      problems.push(`Sub-agent role ${child.role_id} is declared twice`);
      continue;
    }
    if (child.host_tools?.includes(SUBMIT_RESULT_TOOL)) problems.push(`Sub-agent role ${child.role_id} cannot hold submit-result: it has no result_schema of its own`);
    childRoles.add(child.role_id);
    problems.push(...subagentRoleProblems(subagents, child, promptIds, workspaceParents));
  }
  return problems;
}

/** One sub-Agent role that passed the identity check: its prompt, its parents and where it may write. */
function subagentRoleProblems(
  subagents: AgentSubagentsDeclaration,
  child: AgentSubagentRoleDeclaration,
  promptIds: ReadonlySet<string>,
  workspaceParents: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  if (!promptIds.has(child.role_id)) {
    problems.push(`Sub-agent role ${child.role_id} has no agent prompt with its id`);
  }
  for (const parent of child.parent_role_ids ?? []) {
    if (!(subagents.parent_role_ids ?? []).includes(parent)) {
      problems.push(`Sub-agent role ${child.role_id} names parent role ${parent}, which subagents.parent_role_ids does not have`);
    }
  }
  problems.push(...hostToolProblems(`Sub-agent role ${child.role_id}`, child, true));
  // A child that can write files works only in its own directory. One that only runs commands (each a Host review)
  // may work in the main workspace, as a reviewer running the checks does.
  const writesFiles = Array.isArray(child.host_tools) ? child.host_tools.some((tool) => tool === "write" || tool === "edit-file") : child.host_tools === undefined;
  if ((child.execution ?? "read-only") !== "read-only" && writesFiles) {
    const parents = child.parent_role_ids ?? subagents.parent_role_ids ?? [];
    const allOwnWorkspaces = parents.length > 0
      && parents.every((parent) => workspaceParents.has(parent));
    if (!allOwnWorkspaces) {
      problems.push(`Sub-agent role ${child.role_id} writes files, so each of its parents must have subagent_workspaces: "required"`);
    }
  }
  return problems;
}
