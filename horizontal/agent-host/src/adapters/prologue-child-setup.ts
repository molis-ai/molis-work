import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { READ_ROLE_PROMPT, promptInstruction, rolePromptDelivery } from "./prologue-role-materials.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";
import { createHash } from "node:crypto";
import path from "node:path";
import type { ExactRef, Runtime, SubagentHandle } from "@prologue/sdk";
import { AGENT_TOOLS } from "../tool-catalog.js";
import { agentErrors } from "../errors.js";
import { assertChildRoleTools } from "../child-role-tools.js";
import { businessChildTools } from "./prologue-action-gateway.js";
import { exactCharacterKey, type PrologueSubagentRoot } from "./prologue-subagents.js";
import { prologueToolName, sameRef, stageInstructions } from "./prologue-node-kit.js";
import type { RunDeps } from "./prologue-run.js";
import type { PrologueStartInput } from "./prologue.js";
import { TASKBOARD_PROMPT_TEXT } from "../taskboard-prompt.js";
type ChildRole = NonNullable<PrologueStartInput["subagents"]>[number];

/** What a parent that hands its children their own directories may hold: reading, dispatching, asking the person, the board (its plan included),
 * the project's sessions, and the tools its children write with. A child is never handed a tool its parent does not hold (the
 * runtime's narrowing-only cap), so the parent holds them; its own directory is read-only in the runtime (`prologue-run.ts`),
 * which refuses any write, edit or command of the parent there.
 * The names are read from the Agent Host's one tool set (`AGENT_TOOLS`), so this can never name a tool the set no longer has. */
const WORKSPACE_PARENT_TOOL_NAMES: readonly string[] = ["read-file", "list", "search", "find-symbol", "context-remaining", "dispatch-subagent", "await-subagents", "steer-subagent", "ask-user", "board-read", "board-open", "board-plan", "board-report", "session-send", "write", "edit-file", "run-command"];
const WORKSPACE_PARENT_TOOLS: readonly string[] = WORKSPACE_PARENT_TOOL_NAMES.map(name => {
  const entry = AGENT_TOOLS.find(tool => tool.name === name);
  if (!entry) throw new Error(`workspace parent tool ${name} is not in AGENT_TOOLS`);
  return entry.name;
});

const isChildTailPrompt = (prompt: ChildRole["prompts"][number]): boolean =>
  ("position" in prompt && prompt.position === "round_tail") || prompt.prompt_id === "reply-language";

/**
 * Static child role instructions (for the cached prefix) and per-round dynamic tail (e.g. `reply-language`, Decision 92 ⑤).
 * Keeping `reply-language` out of the static character instructions keeps the child's cached prefix invariant across language changes.
 */
export function childPromptDelivery(role: ChildRole, windowTokens?: number, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const staticPrompts = role.prompts.filter(prompt => !isChildTailPrompt(prompt));
  const tail = role.prompts.filter(isChildTailPrompt).map(prompt => prompt.body).filter(Boolean);
  return {
    ...rolePromptDelivery([...staticPrompts.map(promptInstruction), TASKBOARD_PROMPT_TEXT], windowTokens, [], false, budgets),
    tail,
  };
}

/**
 * Deterministic content-addressed Character id for a frozen child role (`P1-16`): stays byte-identical across rounds
 * (preserving the parent's static KV-cache prefix) while remaining collision-free across distinct role prompts or tool sets.
 */
export function childRoleId(role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([role.role_id, role.name, role.execution, tools, delivery.instructions, delivery.materials.length > 0]))
    .digest("hex");
  return `molis-child-${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

async function registerChildRole(runtime: Runtime, id: string, role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  if (delivery.instructions.length > budgets.instructionChars) {
    throw agentErrors.capability_unavailable(`本轮指令超过设置的 ${budgets.instructionChars} 字符预算，未启动执行。`);
  }
  try {
    const existing = runtime.characters.resolve({ kind: "character", id, revision: 1 });
    if (existing.input.role === role.role_id
      && (!existing.input.instructionsRef || runtime.resources.inspect(existing.input.instructionsRef))) {
      return existing;
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "CHARACTER_NOT_FOUND")) throw error;
  }
  // Every sub-task holds a step on the board, so it is told once how the board is used.
  const instructionsRef = await stageInstructions(runtime, delivery.instructions, budgets.instructionChars);
  // A child reads no memory: the Host chose the parent round's memories for that round alone. Said explicitly, since an
  // undeclared policy now follows the parent's.
  return runtime.characters.create({ id, name: role.name, role: role.role_id,
    ...(instructionsRef ? { instructionsRef } : {}), tools: delivery.materials.length ? [...tools, READ_ROLE_PROMPT] : tools, memoryPolicy: { recall: false, write: false } });
}

/** The Host can re-register only the frozen role it originally registered for this exact child. */
export function childRoleRestorer(runtime: Runtime, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const preparing = new Map<string, Promise<void>>();
  return async (ref: ExactRef<"character">, role: ChildRole, child: SubagentHandle, business: boolean, delivery: ReturnType<typeof childPromptDelivery>): Promise<void> => {
    if (ref.revision !== 1 || !ref.id.startsWith("molis-child-")) throw agentErrors.role_not_declared("原子角色不可核验");
    try {
      const one = runtime.characters.resolve(ref);
      if (!sameRef(one.ref, ref) || one.input.role !== role.role_id) throw agentErrors.role_not_declared("原子角色登记不可用");
      return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "CHARACTER_NOT_FOUND")) throw error;
    }
    const existing = preparing.get(ref.id);
    if (existing) return existing;
    const tools = [...role.host_tools.map(prologueToolName), ...(business ? businessChildTools(child.tools ?? [], role.execution) : [])];
    const publication = registerChildRole(runtime, ref.id, role, tools, delivery, budgets).then(one => {
      if (!sameRef(one.ref, ref)) throw agentErrors.role_not_declared("原子角色引用不一致");
    });
    preparing.set(ref.id, publication);
    try { await publication; } finally { preparing.delete(ref.id); }
  };
}

/** The round's child directories and fixed child roles, each a registered Character, and what the round is told of them. */
export async function childSetup(deps: RunDeps, input: PrologueStartInput, actionNames: readonly string[], work?: PrologueWorkDelegation) {
  const { runtime } = deps;
  const childRoots: PrologueSubagentRoot[] = [];
  if (input.subagent_workspaces?.length && input.character.tools.some(tool => !WORKSPACE_PARENT_TOOLS.includes(tool))) throw agentErrors.role_execution_exceeded("独立目录协调者只能读取和分派，不能持有其他执行工具");
  for (const grant of input.subagent_workspaces ?? []) {
    const overlaps = (a: string, b: string) => { const relative = path.relative(a, b); return !relative || !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative); };
    // Allow isolated worktrees nested inside the main workspace (e.g. `.worktrees/`, `.claude/worktrees/`), while still
    // forbidding a child root that equals or contains the main workspace or overlaps another sibling child root.
    const sameOrContainsMain = grant.directory.canonical_path === input.root_path || overlaps(grant.directory.canonical_path, input.root_path!);
    const overlapsSibling = childRoots.some(other => overlaps(other.path, grant.directory.canonical_path) || overlaps(grant.directory.canonical_path, other.path));
    if (sameOrContainsMain || overlapsSibling) throw new Error("子任务目录必须与主目录及其他子目录互不包含");
    const authorized = await runtime.workspace.authorize({ path: grant.directory.canonical_path });
    childRoots.push({ id: grant.worktree_id, rootRef: authorized.ref, path: grant.directory.canonical_path });
  }
  const childRoles = new Map<string, ChildRole>();
  const childMaterials = new Map<string, ReturnType<typeof childPromptDelivery>>();
  const childTails = new Map<string, readonly string[]>();
  for (const role of input.subagents ?? []) {
    if (work && work.permission.mode !== "original" && (role.execution !== "read-only" || role.host_tools.some(tool => AGENT_TOOLS.some(entry => entry.name === tool && entry.writes)))) continue;
    assertChildRoleTools(role.execution, role.host_tools, childRoots.length > 0, input.character.tools, input.workspace === "business");
    const tools = [...role.host_tools.map(prologueToolName), ...(input.workspace === "business" ? businessChildTools(actionNames, role.execution) : [])];
    const delivery = childPromptDelivery(role, input.provenance.frozen.model_context?.window_tokens, deps.options.budgets);
    const registered = await registerChildRole(runtime, childRoleId(role, tools, delivery), role, tools, delivery, deps.options.budgets);
    if (delivery.materials.length) childMaterials.set(registered.ref.id, delivery);
    if (delivery.tail.length) childTails.set(registered.ref.id, delivery.tail);
    childRoles.set(exactCharacterKey(registered.ref), role);
  }
  const childScope = input.workspace === "business" ? "子任务没有目录，只能使用自己获准的业务能力。不能读取文件、运行命令、调用 MCP 或再次派发。业务改动仍经原确认入口。"
    : childRoots.length
    ? "每个子任务必须选择一个不同的 workspace 标识：" + JSON.stringify(childRoots.map(root => ({ id: root.id, path: root.path }))) + "。主任务只读，不能直接修改主工作区。子任务只在自己的目录里执行，修改仍经过宿主审查。"
      + "核对子任务成果时，可以给 read、list、search 加 workspace 参数（上面的标识）只读查看对应目录；不加就是主工作区。你的查看不代替子任务自己的先读后改，也不能在这些目录里写入或运行命令。"
    : "本轮没有分配独立子目录，不得填写 workspace 参数；所有子任务沿用当前授权目录，在父级已授权工具与边界内执行，每项写入与命令均按宿主权限与审查规则处理。";
  // Facts only: a named role brings the tools it declares, whatever `tools` says; runTools below always holds them all.
  const childInstructions = childRoles.size ? childScope + "可分派的固定子角色（character 用这里的引用，别的会被拒绝）：\n" + [...childRoles].map(([ref, role]) => `${ref}: ${role.name}; tools=${JSON.stringify(role.host_tools.map(prologueToolName))}`).join("\n") + "\n子任务不能再次分派。需要用户信息且子角色获准 ask-user 时使用原问卷；没有该能力时将缺少的信息作为阻塞回报父任务。普通消息不代替问题答案或审批。" : "";
  return { childRoots, childRoles, childInstructions, childMaterials, childTails };
}
