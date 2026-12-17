import { projectCatalogErrors as errors } from "@molis-ai/molis-work-contracts/modules/projects";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";

const personalSpaceWords = {
  create: "workbench.projects.error.personal-reserved",
  rename: "workbench.projects.error.personal-rename",
  delete: "workbench.projects.error.personal-delete",
  recycle: "workbench.projects.error.personal-recycle",
  copy: "workbench.projects.error.personal-copy",
} as const;

/**
 * S-personal-partition-reserved (specs/unified-partition-plugins §4.1, C2): `personal` is the personal space, which Home initialization makes and
 * nothing else may. Creating a project, importing or copying one, receiving one by sync, sharing one, renaming, recycling and deleting all ask
 * this one guard; the personal space's own provisioning is the single caller that passes `reserved`.
 */
export function assertOrdinaryPartition(partitionId: string | undefined, operation: keyof typeof personalSpaceWords): void {
  if (partitionId?.trim() === PERSONAL_SPACE_PROJECT_ID)
    throw errors.personal_space(`Reserved personal partition rejects project ${operation}`, { key: personalSpaceWords[operation] });
}
