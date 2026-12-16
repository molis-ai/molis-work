import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { READ_ROLE_PROMPT, promptInstruction, rolePromptDelivery } from "./prologue-role-materials.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";
import { createHash } from "node:crypto";
import path from "node:path";
import type { DynamicTool, ExactRef, Runtime, SubagentHandle } from "@prologue/sdk";
import { AGENT_TOOLS } from "../tool-catalog.js";
import { agentErrors } from "../errors.js";
import { assertChildRoleTools } from "../child-role-tools.js";
import { childGatewayTools } from "./prologue-action-gateway.js";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { roundTextReader } from "./prologue-text-reader.js";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { roundGateway } from "./prologue-round-gateway.js";
import { bindRoundTools } from "./prologue-action-tools.js";
import { ensureStopGuard } from "./prologue-stop-guard.js";
import type { PrologueSubagentRoot } from "./prologue-subagents.js";
import { prologueToolName, sameRef, stageInstructions } from "./prologue-node-kit.js";
import type { RunDeps } from "./prologue-run.js";
import type { PrologueStartInput } from "./prologue.js";
import { TASKBOARD_PROMPT } from "../taskboard-prompt.js";
import { CHILD_NO_FOLDER, CHILD_SHARED, CHILD_ISOLATED, CHILD_ROLES, DUTIES, modelPersona } from "../run-prompts.js";
import { composePrompt, fillPrompt, instructionBudgetText } from "@molis-ai/molis-work-service-prompts";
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
  const instructions = role.prompts.filter(prompt => !isChildTailPrompt(prompt)).map(promptInstruction);
  const tail = role.prompts.filter(isChildTailPrompt);
  return rolePromptDelivery([...instructions, TASKBOARD_PROMPT], windowTokens, tail.map(instructionBudgetText), false, budgets);
}

/**
 * Deterministic content-addressed Character id for a frozen child role: stays byte-identical across rounds
 * (preserving the parent's static KV-cache prefix) while remaining collision-free across distinct role prompts or tool sets.
 */
export function childRoleId(role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([role.role_id, role.name, role.execution, tools, delivery.instructions, delivery.materials.length > 0]))
    .digest("hex");
  return `molis-child-${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

export function childTail(role: ChildRole, instructions?: string) {
  // Without a Character the SDK has no instructionsRef. Supply the same frozen instructions directly.
  return [...(instructions ? [{ role: "system" as const, zone: "static" as const, text: instructions }] : []),
    ...role.prompts.filter(isChildTailPrompt).filter(prompt => prompt.body).map(prompt => ({ role: "system" as const, zone: "dynamic" as const, text: prompt.body }))];
}

/** The SDK builds a first child's messages itself. Add only this admitted session's frozen tail at its public submit hook.
 * A continuation submits its own messages directly. No parent messages or user text are inspected. */
export function attachChildTail(runtime: Runtime, session: string, role: ChildRole, done: AbortSignal, select?: SelectPrompt, instructions?: string): void {
  const tail = childTail(role, instructions);
  if (!tail.length) return;
  done.throwIfAborted();
  const id = `molis-child-tail-${session}`;
  const release = () => { runtime.hooks.unregister(id); done.removeEventListener("abort", release); };
  runtime.hooks.register({ id, event: "prompt-submit", blocking: true, forSession: session, handler: ({ input }) => {
    release();
    const original = (input as { messages?: unknown })?.messages;
    if (!Array.isArray(original)) return { kind: "deny", why: toolReply(TOOL_PROMPTS.childMessages, select) };
    return { kind: "rewrite", input: [...original.filter(m => m.role === "system"), ...tail, ...original.filter(m => m.role !== "system")] };
  } }, { replace: true });
  done.addEventListener("abort", release, { once: true });
}

/** Child roles being published, per Runtime: rounds and restores asking for the same role at once share one publication. */
const publishing = new WeakMap<Runtime, Map<string, ReturnType<typeof publishChildRole>>>();

function ensurePublishedChildRole(runtime: Runtime, id: string, role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const inFlight = publishing.get(runtime) ?? new Map<string, ReturnType<typeof publishChildRole>>();
  publishing.set(runtime, inFlight);
  const pending = inFlight.get(id);
  if (pending) return pending;
  const publication = publishChildRole(runtime, id, role, tools, delivery, budgets).finally(() => inFlight.delete(id));
  inFlight.set(id, publication);
  return publication;
}

async function publishChildRole(runtime: Runtime, id: string, role: ChildRole, tools: readonly string[], delivery: ReturnType<typeof childPromptDelivery>, budgets: typeof DEFAULT_ASSISTANT_BUDGETS) {
  if (delivery.instructions.length > budgets.instructionChars) {
    throw agentErrors.capability_unavailable(`本轮指令超过设置的 ${budgets.instructionChars} 字符预算，未启动执行。`);
  }
  const expected = modelPersona(role.execution);
  try {
    const existing = runtime.characters.resolve({ kind: "character", id, revision: 1 });
    if (existing.input.name === expected.name && existing.input.role === expected.role
      && existing.input.instructionsRef && runtime.resources.inspect(existing.input.instructionsRef)) {
      return existing;
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "CHARACTER_NOT_FOUND")) throw error;
  }
  // Every sub-task holds a step on the board, so it is told once how the board is used.
  const instructionsRef = await stageInstructions(runtime, delivery.instructions, budgets.instructionChars);
  // Named Characters never recall. An omitted Character uses the SDK's read-only parent recipe.
  return runtime.characters.create({ id, ...expected,
    ...(instructionsRef ? { instructionsRef } : {}), tools: delivery.materials.length ? [...tools, READ_ROLE_PROMPT] : tools, memoryPolicy: { recall: false, write: false } });
}

/** The Host can re-register only the frozen role it originally registered for this exact child. */
export function childRoleRestorer(runtime: Runtime, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  return async (ref: ExactRef<"character">, role: ChildRole, child: SubagentHandle, gateway: boolean, delivery: ReturnType<typeof childPromptDelivery>): Promise<void> => {
    if (ref.revision !== 1 || !ref.id.startsWith("molis-child-")) throw agentErrors.role_not_declared("原子角色不可核验");
    try {
      const one = runtime.characters.resolve(ref);
      const expected = modelPersona(role.execution);
      if (!sameRef(one.ref, ref) || one.input.name !== expected.name || one.input.role !== expected.role) throw agentErrors.role_not_declared("原子角色登记不可用");
      if (one.input.instructionsRef && runtime.resources.inspect(one.input.instructionsRef)) return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "CHARACTER_NOT_FOUND")) throw error;
    }
    const tools = [...role.host_tools.map(prologueToolName), ...(gateway ? childGatewayTools(child.tools ?? [], role.execution) : [])];
    const one = await ensurePublishedChildRole(runtime, ref.id, role, tools, delivery, budgets);
    if (!sameRef(one.ref, ref)) throw agentErrors.role_not_declared("原子角色引用不一致");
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
    if (sameOrContainsMain || overlapsSibling) throw agentErrors.directory_unauthorized("子任务目录必须与主目录及其他子目录互不包含");
    const authorized = await runtime.workspace.authorize({ path: grant.directory.canonical_path });
    childRoots.push({ id: grant.worktree_id, rootRef: authorized.ref, path: grant.directory.canonical_path });
  }
  const childRoles = new Map<string, ChildRole>();
  const childMaterials = new Map<ChildRole, ReturnType<typeof childPromptDelivery>>();
  let roleless: { tools: readonly string[]; instructions: string } | undefined;
  const prepared = await Promise.all((input.subagents ?? []).map(async role => {
    if (work && work.permission.mode !== "original" && (role.execution !== "read-only" || role.host_tools.some(tool => AGENT_TOOLS.some(entry => entry.name === tool && entry.writes)))) return;
    assertChildRoleTools(role.execution, role.host_tools, childRoots.length > 0, { tools: input.character.tools, execution: input.provenance.frozen.execution, folder: input.root_path !== undefined });
    // Through the gateway a child changes nothing its parent may not change, even in its own folder (C-11).
    const tools = [...role.host_tools.map(prologueToolName), ...(input.action_gateway ? childGatewayTools(actionNames, input.provenance.frozen.execution === "operate" ? role.execution : "read-only") : [])];
    const delivery = childPromptDelivery(role, input.provenance.frozen.model_context?.window_tokens, deps.options.budgets);
    const id = childRoleId(role, tools, delivery);
    return { role, delivery, registered: await ensurePublishedChildRole(runtime, id, role, tools, delivery, deps.options.budgets) };
  }));
  for (const entry of prepared) {
    if (!entry) continue;
    const { role, delivery, registered } = entry;
    if (delivery.materials.length) childMaterials.set(role, delivery);
    if (role.allow_roleless) roleless = { tools: registered.input.tools!, instructions: delivery.instructions };
    childRoles.set(registered.ref.id, role);
  }
  let childInstructions = "";
  if (childRoles.size) {
    const scope = childRoots.length ? CHILD_ISOLATED : input.root_path !== undefined ? CHILD_SHARED : CHILD_NO_FOLDER;
    input.selectPrompt?.(scope);
    input.selectPrompt?.(CHILD_ROLES);
    const roles = [...childRoles].map(([character, role]) => {
      const duty = DUTIES[role.execution];
      input.selectPrompt?.(duty);
      return { character, ...(role.allow_roleless ? { character_optional: true } : {}), duty: duty.body, tools: role.host_tools.map(prologueToolName) };
    });
    childInstructions = composePrompt(scope.body, fillPrompt(CHILD_ROLES.body, {
      turns: (deps.options.budgets ?? DEFAULT_ASSISTANT_BUDGETS).childTurns,
    }), JSON.stringify({ workspaces: childRoots.map(root => root.id), roles }));
  }
  return { childRoots, childRoles, childInstructions, childMaterials, roleless };
}

/** Before the SDK computes the envelope, narrow an omitted Character's default (all parent tools) to the child grant. */
export function limitRolelessTools(runtime: Runtime, session: string, tools: readonly string[], done: AbortSignal) {
  const id = `molis-child-tools-${session}`;
  runtime.hooks.register({ id, event: "tool-before", blocking: true, forSession: session, handler: context => {
    const args = context.input as { character?: unknown; tools?: unknown };
    if (context.toolName !== "dispatch-subagent" || args.character !== undefined) return { kind: "allow" };
    const requested = args.tools;
    if (requested !== undefined && !Array.isArray(requested)) return { kind: "allow" }; // The SDK rejects malformed requests.
    return { kind: "rewrite", input: { ...args, tools: requested ? tools.filter(name => requested.includes(name)) : tools } };
  } });
  done.addEventListener("abort", () => runtime.hooks.unregister(id), { once: true });
}

/** Bind a gateway round's child Session to a gateway of its own before its first model dispatch. */
export async function bindChildGateway(deps: Pick<RunDeps, "runtime" | "state" | "options" | "index">, ref: ExactRef<"session">,
  role: NonNullable<PrologueStartInput["subagents"]>[number], gateway: NonNullable<PrologueStartInput["action_gateway"]>, requested: readonly string[], authority: { assertCurrent(): void; stopping(): boolean; work?: PrologueWorkDelegation; windowTokens?: number; selectPrompt?: PrologueStartInput["selectPrompt"] }, promptReader?: DynamicTool) {
  // The child is a round of its own on the parent's model: it gets that window's text budget for the Skills it picks (D-15), counted
  // apart from the parent's. Without a known window there is no budget, and the child reads no Skill of its own choice.
  if (authority.windowTokens) gateway.client.budgetSkills?.(skillAutoChars(authority.windowTokens));
  const parts = roundGateway(deps, { session_id: ref.id, action_gateway: gateway, selectPrompt: authority.selectPrompt,
    assertBeforeDispatch: authority.assertCurrent, character: { tools: role.host_tools } }, false, authority.stopping, authority.work, undefined);
  const tools = parts.actionTools;
  if (!tools) throw agentErrors.capability_unavailable("子任务缺少能力网关绑定");
  // The SDK grants these two for the child's assigned step, independently of the Character's own tool declaration.
  const allowed = [...role.host_tools.map(prologueToolName), ...childGatewayTools(tools.names, role.execution), "board-read", "board-report", ...(promptReader ? [promptReader.registration.name] : [])];
  if (requested.some(tool => !allowed.includes(tool))) throw agentErrors.role_execution_exceeded("子任务请求了当前未授权的能力工具");
  // Never bind the parent's original-text reader. Each child can only read the results of its own grants.
  const readers = promptReader ? [promptReader] : [];
  if (requested.includes(ROUND_TEXT_READER)) readers.push(roundTextReader(async (id, offset, length) => {
    authority.assertCurrent();
    const page = await parts.results.read(id, offset, length);
    authority.assertCurrent();
    return page;
  }, ref.id, authority.selectPrompt));
  const session = await deps.runtime.sessions.open(ref, { tools: [...bindRoundTools(tools.tools, tools.executors, parts.parameterBranches), ...readers] });
  if (!session) throw agentErrors.session_unknown("子会话不存在");
  deps.state.sessions.set(ref.id, ref);
  deps.state.actionToolSessions.add(ref.id);
  deps.state.childActionControllers.get(ref.id)?.abort();
  deps.state.childActionControllers.set(ref.id, parts.actionController);
  ensureStopGuard(deps.runtime, deps.state, ref.id);
  deps.state.stopGuards.set(ref.id, { writing: role.execution === "operate", actions: true, reader: "work", task: "", materials: [],
    signal: parts.actionController.signal, runs: new Map() });
  return tools.effects;
}
