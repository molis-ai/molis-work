import { randomUUID } from "node:crypto";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentStartExecution, AgentFrozenStart, AgentFrozenSubagentRole } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { AgentStartAuthority } from "./index.js";
import { agentErrors } from "./errors.js";
import { currentCharacterMatches } from "./character-import.js";

/** Current Host authority, never the parent's Work-specific tool closures. `context`: the parent turn's, which a child started in it works on too. */
export function subagentExecution(authority: AgentStartAuthority, runtimeId: string,
  parent: Pick<AgentFrozenStart, "role_id" | "execution" | "host_tools" | "character">, owner: { actor_id: string; project_id: string },
  context?: PluginContextReader): AgentStartExecution {
  const assertParent = () => {
    const role = authority.manifest.roles.find(one => one.role_id === parent.role_id);
    if (!role || (role.execution ?? "read-only") !== parent.execution || parent.host_tools.some(tool => !role.host_tools?.includes(tool))) {
      throw agentErrors.role_execution_exceeded("Parent role or tool permission is no longer available", { key: "workbench.agent-host.error.parent-unavailable" });
    }
    const character = parent.character;
    if (character) {
      const declared = authority.manifest.characters;
      if (declared?.selection !== "optional-role" || declared.scope !== "owner" || !declared.role_ids.includes(parent.role_id) || !authority.readCharacter) {
        throw agentErrors.role_execution_exceeded("Original role is no longer available", { key: "workbench.agent-host.error.role-unavailable" });
      }
      const current = authority.readCharacter(character.ref, owner.actor_id);
      if (!currentCharacterMatches(character, current, owner.project_id, owner.actor_id)) {
        throw agentErrors.role_execution_exceeded("Original role is no longer available", { key: "workbench.agent-host.error.role-unavailable" });
      }
    }
  };
  const assertSubagent = (role: Pick<AgentFrozenSubagentRole, "role_id" | "execution" | "host_tools">) => {
    assertParent();
    const declaration = authority.manifest.subagents;
    const current = declaration?.parent_role_ids.includes(parent.role_id)
      ? declaration.roles.find(one => one.role_id === role.role_id && (!one.parent_role_ids || one.parent_role_ids.includes(parent.role_id))) : undefined;
    if (!current || (current.execution ?? "read-only") !== role.execution || role.host_tools.some(tool => !current.host_tools?.includes(tool))) {
      throw agentErrors.role_execution_exceeded("Child role or tool permission is no longer available", { key: "workbench.agent-host.error.child-unavailable" });
    }
  };
  return {
    beforeStart: async () => { await authority.beforeStart?.(); assertParent(); },
    assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous"); assertParent(); },
    beforeDispatch: async () => { const fence = await authority.beforeDispatch?.(); assertParent(); return () => { requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); assertParent(); }; },
    assertBeforeDispatch: () => { requireSynchronous(authority.assertBeforeDispatch?.()); assertParent(); },
    assertSubagent,
    async subagentGateway(role, session) {
      assertSubagent(role);
      if (!["read-only", "operate"].includes(role.execution) || !authority.actions) {
        throw agentErrors.role_execution_exceeded("Child role or tool permission is no longer available", { key: "workbench.agent-host.error.child-unavailable" });
      }
      const granted = await authority.actions(runtimeId, { session, skillRound: { consumer: "agent", named: structuredClone(authority.skillCatalog?.named ?? []), round: randomUUID() }, context });
      // The child has its own session context and may use ordinary authorized actions/reviews. The parent's delegation,
      // delivery and memory tools are bound to its Work and cannot become a child's authority by object inheritance.
      // `budgetSkills` stays: the child's round gets its own text budget for Skills it picks (D-15), set by the adapter that binds it.
      const { discover, invoke, check, offer, direct, prepareReview, budgetSkills } = granted;
      // A child's gateway requests changes only where both it and its parent may (C-11: narrowing only, its own folder notwithstanding).
      return { operate: role.execution === "operate" && parent.execution === "operate", client: {
        discover: () => discover.call(granted), invoke: (...args) => invoke.call(granted, ...args),
        ...(check ? { check: (...args: Parameters<NonNullable<typeof check>>) => check.call(granted, ...args) } : {}),
        ...(offer ? { offer: (...args: Parameters<NonNullable<typeof offer>>) => offer.call(granted, ...args) } : {}),
        ...(prepareReview ? { prepareReview: (...args: Parameters<NonNullable<typeof prepareReview>>) => prepareReview.call(granted, ...args) } : {}),
        ...(direct ? { direct: (...args: Parameters<NonNullable<typeof direct>>) => direct.call(granted, ...args) } : {}),
        ...(budgetSkills ? { budgetSkills: (autoChars: number) => budgetSkills.call(granted, autoChars) } : {}),
      } };
    },
  };
}
