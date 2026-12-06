import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionSubjectOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PERSONAL_OWNER } from "@molis-ai/molis-work-contracts/services/assistant";

/**
 * The personal space (specs/archive/work-placement §3.1): where things go when they belong to no project. It is an ordinary
 * project partition with a reserved identity, so every plugin works in it unchanged; it is never listed, renamed or
 * deleted as a project, and it is kept like user data.
 */
export const PERSONAL_SPACE_TITLE = "个人空间";

export function isPersonalSpace(project: { project_id: string }): boolean {
  return project.project_id === PERSONAL_SPACE_PROJECT_ID;
}

export { PERSONAL_SPACE_PROJECT_ID };

/** The Assistant's personal work is owned by `home`; as a space it is the personal space, so the personal-space switch governs it (C-11). */
export const spaceOf = (projectId: string) => projectId === ASSISTANT_PERSONAL_OWNER ? PERSONAL_SPACE_PROJECT_ID : projectId;

/**
 * Whether a plugin's read of the person's Home-wide things (the Skills installed at Home and the person's own, a connected service) reaches
 * the personal space: a person, an agent, a Home plugin and a plugin of the personal space itself are not this question. A plugin working in
 * another space is asked twice of the service: in its own space, where it must be enabled (C-09), and across into the personal space, where
 * the cross-space floor answers whether the personal space ticked that space (C-11; 统筹 12-05 ruling 2, the switch's reverse direction names
 * Skills and connected services). The second is asked for the space's AI, whose reach is exactly the tick: the plugin itself is not enabled
 * in the personal space, and the service's own cross-space answer for a plugin stays the refusal everything the switch does not name keeps
 * (a board, say). No service is a refusal.
 */
export function pluginReachesPersonalSpace(service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext, capabilityId: string): boolean {
  const principal = caller.principal;
  if (caller.audience !== "plugin" || principal?.kind !== "plugin" || !caller.project_id) return true;
  const own = spaceOf(caller.project_id);
  if (own === PERSONAL_SPACE_PROJECT_ID) return true;
  if (!service) return false;
  const read = capability.action(capabilityId);
  const enabledHere = service.check({ scope: { kind: "partition", partitionId: own }, subject: permissionSubjectOf(principal),
    caller: { principal, project_id: own, call_id: caller.call_id }, capability: read, effect: "read" }).verdict === "allow";
  const spaceAI = { kind: "assistant" } as const;
  return enabledHere && service.check({ scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subject: permissionSubjectOf(spaceAI),
    caller: { principal: spaceAI, project_id: own, call_id: caller.call_id }, capability: read, effect: "read" }).verdict === "allow";
}
