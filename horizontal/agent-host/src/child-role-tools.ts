import type { AgentRoleExecution } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { CONVERSATION_CHILD_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentErrors } from "./errors.js";

const REACH: Readonly<Record<AgentRoleExecution, number>> = { "read-only": 0, "text-edit": 1, operate: 2 };

/** Whether `execution` acts no further than `ceiling` (read-only < text-edit < operate). */
export function executionWithin(execution: AgentRoleExecution, ceiling: AgentRoleExecution): boolean {
  return REACH[execution] <= REACH[ceiling];
}

/** The parent round a child is handed out from: the tools it holds, how far it may act, and whether it works in a folder. */
export interface ChildParent {
  readonly tools: readonly string[];
  readonly execution: AgentRoleExecution;
  readonly folder: boolean;
}

/**
 * What a child role may hold, written once because both places that freeze one need it: the Host checks the declaration before
 * the runtime is asked (`run-start.ts`), and the Prologue adapter makes the character from the frozen input later
 * (`adapters/prologue-child-setup.ts`). A child shares what its parent was given: the conversation tools its parent holds, and the
 * folder tools when there is a folder to work in. A child in its own folder (one of the Host's worktrees) may write there within its
 * declared execution; any other child stays within its parent's tools and execution (`C-11`, narrowing only).
 */
export function childRoleTools(execution: AgentRoleExecution, ownFolder: boolean, parent: ChildParent): readonly string[] {
  const held = (tool: string) => parent.tools.includes(tool);
  const folder = ownFolder || parent.folder;
  return [
    ...CONVERSATION_CHILD_HOST_TOOLS.filter(tool => tool === "context-remaining" || held(tool)),
    ...(folder ? ["read-file", "list", "search"] : []),
    ...(folder && execution !== "read-only" && (ownFolder || held("write") || held("edit-file")) ? ["write", "edit-file"] : []),
    ...(folder && execution === "operate" ? ["run-command"] : []),
    ...(held("await-commands") ? ["command-output", "await-commands"] : []),
  ];
}

/** Whether a child role stays within what its own folder and its parent allow. */
export function childRoleToolsFit(execution: AgentRoleExecution, tools: readonly string[], ownFolder: boolean, parent: ChildParent): boolean {
  const allowed = childRoleTools(execution, ownFolder, parent);
  return (ownFolder || executionWithin(execution, parent.execution))
    && tools.every(tool => allowed.includes(tool) && (ownFolder || parent.tools.includes(tool)));
}

/** Refuse a child role that reaches past what its own folder and its parent allow (BL-305: one cap, one message). */
export function assertChildRoleTools(execution: AgentRoleExecution, tools: readonly string[], ownFolder: boolean, parent: ChildParent): void {
  if (!childRoleToolsFit(execution, tools, ownFolder, parent)) throw agentErrors.role_execution_exceeded("Child role exceeds the parent tool or directory scope", { key: "workbench.agent-host.error.child-tools" });
}
