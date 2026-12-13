import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { roundTextReader } from "./prologue-text-reader.js";
import type { DynamicTool, ExactRef } from "@prologue/sdk";
import { skillAutoChars } from "@molis-ai/molis-work-contracts/services/skills";
import { agentErrors } from "../errors.js";
import { roundGateway } from "./prologue-round-gateway.js";
import { businessChildTools } from "./prologue-action-gateway.js";
import { packToDynamicTools } from "./prologue-action-tools.js";
import { prologueToolName } from "./prologue-node-kit.js";
import { ensureStopGuard } from "./prologue-stop-guard.js";
import type { PrologueStartInput } from "./prologue-ports.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";
import type { RunDeps } from "./prologue-run.js";

/** Bind the actual child Session's business tools before its first model dispatch. */
export async function bindBusinessSubagent(deps: Pick<RunDeps, "runtime" | "state" | "options" | "index">, ref: ExactRef<"session">,
  role: NonNullable<PrologueStartInput["subagents"]>[number], gateway: NonNullable<PrologueStartInput["action_gateway"]>, requested: readonly string[], authority: { assertCurrent(): void; stopping(): boolean; work?: PrologueWorkDelegation; windowTokens?: number; selectPrompt?: PrologueStartInput["selectPrompt"] }, promptReader?: DynamicTool) {
  // The child is a round of its own on the parent's model: it gets that window's text budget for the Skills it picks (D-15), counted
  // apart from the parent's. Without a known window there is no budget, and the child reads no Skill of its own choice.
  if (authority.windowTokens) gateway.client.budgetSkills?.(skillAutoChars(authority.windowTokens));
  const parts = roundGateway(deps, { session_id: ref.id, action_gateway: gateway, selectPrompt: authority.selectPrompt,
    assertBeforeDispatch: authority.assertCurrent, character: { tools: role.host_tools } }, false, authority.stopping, authority.work, undefined);
  const tools = parts.actionTools;
  if (!tools) throw agentErrors.capability_unavailable("业务子任务缺少动作工具绑定");
  // The SDK grants these two for the child's assigned step, independently of the Character's own tool declaration.
  const allowed = [...role.host_tools.map(prologueToolName), ...businessChildTools(tools.names, role.execution), "board-read", "board-report", ...(promptReader ? [promptReader.registration.name] : [])];
  if (requested.some(tool => !allowed.includes(tool))) throw agentErrors.role_execution_exceeded("子任务请求了当前未授权的业务工具");
  // Never bind the parent's original-text reader. Each child can only read the results of its own grants.
  const readers = promptReader ? [promptReader] : [];
  if (requested.includes(ROUND_TEXT_READER)) readers.push(roundTextReader(async (id, offset, length) => {
    authority.assertCurrent();
    const page = await parts.results.read(id, offset, length);
    authority.assertCurrent();
    if (!page) throw new Error("This child does not have the requested original.");
    return page;
  }, ref.id));
  const session = await deps.runtime.sessions.open(ref, { tools: [...packToDynamicTools(tools.pack, tools.executors, parts.parameterBranches), ...readers] });
  if (!session) throw agentErrors.session_unknown("业务子会话不存在");
  deps.state.sessions.set(ref.id, ref);
  deps.state.actionToolSessions.add(ref.id);
  deps.state.childActionControllers.get(ref.id)?.abort();
  deps.state.childActionControllers.set(ref.id, parts.actionController);
  ensureStopGuard(deps.runtime, deps.state, ref.id);
  deps.state.stopGuards.set(ref.id, { writing: role.execution === "operate", business: true, reader: "work", task: "", materials: [],
    signal: parts.actionController.signal, runs: new Map() });
  return tools.effects;
}
