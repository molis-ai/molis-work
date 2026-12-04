import {
  AGENT_PROMPT_LAYERS, BUSINESS_HOST_TOOLS, BUSINESS_SUBAGENT_HOST_TOOLS,
  type AgentManifest, type AgentPromptDeclaration, type AgentRoleDeclaration, type AgentSubagentRoleDeclaration, type AgentSubagentsDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PluginDeclarationProblem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { validToken, validVersion } from "./declaration-problems.js";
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

/**
 * Validate the Agent block against the Plugin's own ports. Returns every
 * problem so an author sees the whole contract at once.
 */
export function inspectAgentDeclaration(
  agent: AgentManifest | undefined,
  declaredInputPorts: readonly string[],
  methods: unknown,
): Array<string | PluginDeclarationProblem> {
  if (!agent) return [];
  const prompts = reviewPrompts(agent);
  const roles = reviewRoles(agent, prompts.ids);
  return [
    ...agentFieldProblems(agent),
    ...agentPortProblems(agent, declaredInputPorts),
    ...agentRolePromptProblems(agent),
    ...prompts.problems,
    ...roles.problems,
    ...agentCharacterProblems(agent, roles.ids),
    ...agentCompactionProblems(agent, prompts.ids),
    ...(agent.ending_review && !prompts.ids.has(agent.ending_review.prompt_id) ? [`Agent 收尾核对 Prompt ${agent.ending_review.prompt_id} 未声明`] : []),
    ...agentSkillProblems(agent),
    ...agentSkillMethodProblems(agent, methods),
    ...agentSubagentProblems(agent, roles.ids, prompts.ids, roles.workspaceParents),
  ];
}

/** The fields the block, its role and prompt entries may have: one the contracts do not know is refused, for every plugin alike (S-105). */
const AGENT_FIELDS: readonly (keyof AgentManifest)[] = ["directory_input_port", "text_sources", "roles", "prompts", "compaction",
  "ending_review", "skills", "mcp", "characters", "subagents"];
const ROLE_FIELDS: readonly (keyof AgentRoleDeclaration)[] = ["role_id", "version", "name", "execution", "workspace", "prompts",
  "host_tools", "subagent_workspaces"];
const PROMPT_FIELDS: readonly (keyof AgentPromptDeclaration)[] = ["prompt_id", "version", "layer", "override_policy"];
const SUBAGENT_FIELDS: readonly (keyof AgentSubagentsDeclaration)[] = ["parent_role_ids", "roles"];
const SUBAGENT_ROLE_FIELDS: readonly (keyof AgentSubagentRoleDeclaration)[] = ["role_id", "version", "name", "execution", "host_tools",
  "parent_role_ids"];

function strayFields(value: unknown, allowed: readonly string[], path: string): PluginDeclarationProblem[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).filter(key => !allowed.includes(key))
    .map(key => ({ path: `${path}.${key.slice(0, 40)}`, reason: `不认识字段 ${JSON.stringify(key.slice(0, 40))}` }));
}

function agentFieldProblems(agent: AgentManifest): PluginDeclarationProblem[] {
  const entries = (list: unknown, allowed: readonly string[], path: string) =>
    Array.isArray(list) ? list.flatMap((item, index) => strayFields(item, allowed, `${path}[${index}]`)) : [];
  return [
    ...strayFields(agent, AGENT_FIELDS, "agent"),
    ...entries(agent.roles, ROLE_FIELDS, "agent.roles"),
    ...entries(agent.prompts, PROMPT_FIELDS, "agent.prompts"),
    ...strayFields(agent.subagents, SUBAGENT_FIELDS, "agent.subagents"),
    ...entries(agent.subagents?.roles, SUBAGENT_ROLE_FIELDS, "agent.subagents.roles"),
  ];
}

/** The input ports the block points at: the directory port and the text sources. */
function agentPortProblems(agent: AgentManifest, declaredInputPorts: readonly string[]): string[] {
  const problems: string[] = [];
  if (agent.directory_input_port !== undefined
    && !declaredInputPorts.includes(agent.directory_input_port)) {
    problems.push(`Agent 的 directory_input_port ${agent.directory_input_port} 不是已声明输入端口`);
  }

  for (const source of agent.text_sources ?? []) {
    if (!declaredInputPorts.includes(source.input_port)) {
      problems.push(`Agent 文本来源引用了未声明输入端口 ${source.input_port}`);
    }
    if (!validVersion(source.schema_version)) {
      problems.push(`Agent 文本来源 ${source.input_port} 的 schema_version 无效`);
    }
  }
  return problems;
}

/** A role may only name prompts the block declares. */
function agentRolePromptProblems(agent: AgentManifest): string[] {
  const problems: string[] = [];
  const declaredPromptIds = new Set((agent.prompts ?? []).map((prompt) => prompt.prompt_id));
  for (const role of agent.roles ?? []) {
    for (const promptId of role.prompts ?? []) {
      if (!declaredPromptIds.has(promptId)) {
        problems.push(`角色 ${role.role_id} 引用了未声明的 Prompt ${promptId}`);
      }
    }
  }
  return problems;
}

function reviewPrompts(agent: AgentManifest): Reviewed {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const prompt of agent.prompts ?? []) {
    if (!validToken(prompt.prompt_id) || !validVersion(prompt.version)) {
      problems.push("Agent Prompt 声明不合法");
      continue;
    }
    if (ids.has(prompt.prompt_id)) problems.push(`Agent Prompt 重复：${prompt.prompt_id}`);
    if (prompt.layer !== undefined && !AGENT_PROMPT_LAYERS.includes(prompt.layer)) {
      problems.push(`Agent Prompt ${prompt.prompt_id} 的层级不合法：${String(prompt.layer)}`);
    }
    if (prompt.layer === "task") {
      // The task is what the user typed this time. A package that ships one is
      // putting words in their mouth, and the surface that shows "your task"
      // would be showing somebody else's.
      problems.push(`Agent Prompt ${prompt.prompt_id} 不能声明为 task 层：任务是用户这一次写的`);
    }
    ids.add(prompt.prompt_id);
  }
  return { problems, ids };
}

function reviewRoles(agent: AgentManifest, promptIds: ReadonlySet<string>): ReviewedRoles {
  const problems: string[] = [];
  const ids = new Set<string>();
  const workspaceParents = new Set<string>();
  if (!Array.isArray(agent.roles) || agent.roles.length === 0) {
    problems.push("Agent 至少需要一个角色");
  }
  for (const role of agent.roles ?? []) {
    if (!validToken(role.role_id) || !validVersion(role.version)) {
      problems.push("Agent 角色声明不合法");
      continue;
    }
    if (ids.has(role.role_id)) {
      problems.push(`Agent 角色重复：${role.role_id}`);
      continue;
    }
    ids.add(role.role_id);
    problems.push(...agentRoleProblems(agent, role, promptIds));
    if (role.subagent_workspaces === "required") {
      if (role.execution !== undefined && role.execution !== "read-only") {
        problems.push(`Agent 角色 ${role.role_id} 要求独立子目录时必须是只读父角色`);
      }
      workspaceParents.add(role.role_id);
    }
  }
  return { problems, ids, workspaceParents };
}

/** One role that passed the identity check: its workspace, execution and prompts. */
function agentRoleProblems(agent: AgentManifest, role: AgentRoleDeclaration, promptIds: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  if (role.workspace !== undefined && role.workspace !== "required" && role.workspace !== "none" && role.workspace !== "business") {
    problems.push(`Agent 角色 ${role.role_id} 的工作区声明无效`);
  }
  if (role.workspace === "business" && (!["read-only", "operate"].includes(role.execution ?? "read-only")
    || role.host_tools?.some(tool => !([...BUSINESS_HOST_TOOLS, ...(agent.subagents?.parent_role_ids.includes(role.role_id) ? BUSINESS_SUBAGENT_HOST_TOOLS : [])] as readonly string[]).includes(tool))
    || role.subagent_workspaces)) {
    problems.push(`业务角色 ${role.role_id} 只能只读或经审查操作，工具限于无目录业务工具；派发须显式声明子角色`);
  }
  if (role.execution === "operate" && role.workspace !== "business") {
    problems.push(`Agent 角色 ${role.role_id} 的 operate 执行方式只用于业务角色`);
  }
  if (role.workspace === "none" && ((role.execution ?? "read-only") !== "read-only" || role.host_tools?.length
    || role.subagent_workspaces || agent.subagents?.parent_role_ids.includes(role.role_id))) {
    problems.push(`无工作区角色 ${role.role_id} 必须为不使用工具或子任务的只读推理`);
  }
  // A role must resolve to at least one prompt: either the ones it names, or
  // — for a role that names none — a prompt sharing its id. A role running
  // with no prompt at all would be an agent with no instructions.
  const named = role.prompts ?? [];
  if (named.length === 0 && !promptIds.has(role.role_id)) {
    problems.push(`Agent 角色 ${role.role_id} 既没有声明 prompts，也没有同名 Prompt`);
  }
  return problems;
}

function agentCharacterProblems(agent: AgentManifest, roleIds: ReadonlySet<string>): string[] {
  const selection = agent.characters;
  if (!selection) return [];
  if (selection.selection !== "optional-role" || selection.scope !== "owner"
    || !Array.isArray(selection.role_ids) || !selection.role_ids.length
    || new Set(selection.role_ids).size !== selection.role_ids.length
    || selection.role_ids.some(id => !roleIds.has(id))) return ["Agent Character 必须声明本人范围、角色选择和已声明的角色"];
  return [];
}

function agentCompactionProblems(agent: AgentManifest, promptIds: ReadonlySet<string>): string[] {
  const compaction = agent.compaction;
  if (!compaction) return [];
  const problems: string[] = [];
  if (!promptIds.has(compaction.prompt_id)) {
    problems.push(`Agent 压缩 Prompt ${compaction.prompt_id} 未声明`);
  }
  if (!Number.isSafeInteger(compaction.above_tokens) || compaction.above_tokens < 1) {
    problems.push("Agent 压缩阈值无效");
  }
  if (compaction.window_ratio !== undefined && (typeof compaction.window_ratio !== "number" || !Number.isFinite(compaction.window_ratio) || compaction.window_ratio <= 0 || compaction.window_ratio >= 1)) {
    problems.push("Agent 压缩窗口比例无效");
  }
  return problems;
}

function agentSkillProblems(agent: AgentManifest): Array<string | PluginDeclarationProblem> {
  const problems: Array<string | PluginDeclarationProblem> = [];
  const skills = new Set<string>();
  for (const skill of agent.skills ?? []) {
    if (!validToken(skill.skill_id) || !validVersion(skill.version)) {
      problems.push("Agent 方法声明不合法");
      continue;
    }
    if (skills.has(skill.skill_id)) problems.push({ skill_id: skill.skill_id, reason: `Agent 方法重复：${skill.skill_id}` });
    skills.add(skill.skill_id);
    if (!Array.isArray(skill.tools) || skill.tools.length === 0) {
      problems.push({ skill_id: skill.skill_id, reason: `Agent 方法 ${skill.skill_id} 必须声明可用工具` });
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
    .map(skill_id => ({ skill_id, reason: `Agent 方法 ${skill_id} 与 methods 里的方法同名：自己的方法和给别的 Agent 的方法不能用同一个 skill_id` }));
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
    if (!roleIds.has(parent)) problems.push(`子 Agent 父角色 ${parent} 未声明`);
  }
  const childRoles = new Set<string>();
  for (const child of subagents.roles ?? []) {
    if (!validToken(child.role_id) || !validVersion(child.version)) {
      problems.push("子 Agent 角色声明不合法");
      continue;
    }
    if (childRoles.has(child.role_id)) {
      problems.push(`子 Agent 角色重复：${child.role_id}`);
      continue;
    }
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
    problems.push(`子 Agent 角色 ${child.role_id} 没有对应 Prompt 声明`);
  }
  for (const parent of child.parent_role_ids ?? []) {
    if (!(subagents.parent_role_ids ?? []).includes(parent)) {
      problems.push(`子 Agent 角色 ${child.role_id} 引用了未登记的父角色 ${parent}`);
    }
  }
  // A child that can write files works only in its own directory. One that only runs commands (each a Host review)
  // may work in the main workspace, as a reviewer running the checks does.
  const writesFiles = child.host_tools === undefined || child.host_tools.some((tool) => tool === "write" || tool === "edit-file");
  if (child.execution === "workspace-write" && writesFiles) {
    const parents = child.parent_role_ids ?? subagents.parent_role_ids ?? [];
    const allOwnWorkspaces = parents.length > 0
      && parents.every((parent) => workspaceParents.has(parent));
    if (!allOwnWorkspaces) {
      problems.push(`可写子 Agent ${child.role_id} 只能属于要求独立子目录的父角色`);
    }
  }
  return problems;
}
