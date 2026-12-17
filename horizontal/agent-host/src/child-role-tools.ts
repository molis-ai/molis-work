import type { AgentRoleExecution } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { BUSINESS_CHILD_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentErrors } from "./errors.js";

/**
 * What a child role may hold, written once because both places that freeze one need it: the Host checks the declaration
 * before the runtime is asked (`run-start.ts`), and the Prologue adapter makes the character from the frozen input later
 * (`adapters/prologue-run.ts`). A child in the main workspace stays strictly within the parent's tools (`C-11` narrowing only);
 * when given its own worktree directory it may write there within its declared execution level.
 */
export function childRoleTools(execution: AgentRoleExecution, hasOwnWorkspace: boolean, parentTools: readonly string[]): readonly string[] {
  const canWriteFiles = execution !== "read-only"
    && (hasOwnWorkspace || parentTools.includes("write") || parentTools.includes("edit-file"));
  return ["read-file", "list", "search", "context-remaining",
    ...(parentTools.includes("ask-user") ? ["ask-user"] : []),
    ...(canWriteFiles ? ["write", "edit-file"] : []),
    ...(execution === "workspace-write" ? ["run-command"] : []),
    ...(parentTools.includes("await-commands") ? ["command-output", "await-commands"] : [])];
}

/** Whether a child role stays within what its own workspace and its parent's tools allow. */
export function childRoleToolsFit(execution: AgentRoleExecution, tools: readonly string[], hasOwnWorkspace: boolean, parentTools: readonly string[], business = false): boolean {
  const allowed: readonly string[] = business ? BUSINESS_CHILD_HOST_TOOLS : childRoleTools(execution, hasOwnWorkspace, parentTools);
  return !(business && (hasOwnWorkspace || !["read-only", "operate"].includes(execution))
    || tools.some(tool => !allowed.includes(tool) || !hasOwnWorkspace && !parentTools.includes(tool)));
}

/** Refuse a child role that reaches past what its own workspace and its parent's tools allow (BL-305: one cap, one message). */
export function assertChildRoleTools(execution: AgentRoleExecution, tools: readonly string[], hasOwnWorkspace: boolean, parentTools: readonly string[], business = false): void {
  if (!childRoleToolsFit(execution, tools, hasOwnWorkspace, parentTools, business)) throw agentErrors.role_execution_exceeded("Child role exceeds the parent tool or directory scope", { key: "workbench.agent-host.error.child-tools" });
}
