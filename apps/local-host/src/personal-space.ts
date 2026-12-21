import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { canReachPersonalSpaceAsset, type PersonalSpaceAssetMode } from "@molis-ai/molis-work-service-permissions";

/**
 * The personal space (specs/archive/work-placement §3.1): where things go when they belong to no project. It is an ordinary
 * project partition with a reserved identity, so every plugin works in it unchanged; it is never listed, renamed or
 * deleted as a project, and it is kept like user data.
 */
export const PERSONAL_SPACE_TITLE = "Personal space";
export const personalSpaceTitle = (locale?: string | null) => readWorkbenchText("workbench.project-arrival-http.personal-space", locale);

export function isPersonalSpace(project: { project_id: string }): boolean {
  return project.project_id === PERSONAL_SPACE_PROJECT_ID;
}

export { PERSONAL_SPACE_PROJECT_ID };

/**
 * Delegates to the single authoritative UPS personal-space asset policy (`canReachPersonalSpaceAsset` in `horizontal/permissions`,
 * Decision 88 D4, user 2026-12-08): person and AI callers (assistant, workflow, external MCP) are exempt; only plugin callers are gated.
 * Defaults to `"tick_shared"` (reverse direction of the personal-space switch: Home-wide Skills and connected services).
 */
export function pluginReachesPersonalSpace(
  service: Pick<UnifiedPermissionService, "check"> | undefined,
  caller: ActionCallContext,
  capabilityId: string,
  mode: PersonalSpaceAssetMode = "tick_shared",
): boolean {
  return canReachPersonalSpaceAsset(service, caller, capabilityId, mode);
}
