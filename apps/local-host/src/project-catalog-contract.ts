import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectCatalogErrors } from "@molis-ai/molis-work-contracts/modules/projects";

export const CATALOG_SCHEMA_VERSION = 1;
export const CATALOG_OWNER = "molis-work-project-catalog-v1";

export function isOwnedCatalogOwner(owner: string | null | undefined): boolean {
  return owner === CATALOG_OWNER;
}

/**
 * The project catalog's own error codes, every one `catalog.<reason>`. The kind is the sort of failure, and every edge turns it into the
 * status (SDK `actionHttpStatus`), so the catalog keeps no status table of its own: what is not there is `not_found`, a terminal that is
 * still running is a `conflict` the person can resolve, and everything else is the caller's mistake (`invalid`), as the class this
 * replaced answered at every edge.
 */
const hostCatalogErrors = defineErrorCodes("catalog", {
  project_recovery_unsupported_schema: "invalid",
  unknown_database: "invalid",
  unsupported_schema: "invalid",
  database_invalid: "invalid",
  delete_confirmation_required: "invalid",
  project_terminal_live: "conflict",
  project_task_live: "conflict",
  deletion_idempotency_conflict: "invalid",
  demo_confirmation_required: "invalid",
  demo_not_found: "invalid",
  not_demo: "invalid",
  personal_deletion_unavailable: "unavailable",
});
export const catalogErrors = {
  ...hostCatalogErrors,
  invalid_name: projectCatalogErrors.invalid_name,
  project_not_found: projectCatalogErrors.project_not_found,
  plugin_not_found: projectCatalogErrors.plugin_not_found,
  project_storage_invalid: projectCatalogErrors.project_storage_invalid,
  personal_space: projectCatalogErrors.personal_space,
};

import type { ProjectRecord as MolisWorkProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";
export interface CreateMolisWorkProjectInput {
  /** Stable Host-owned identity for recoverable creation. */
  project_id?: string;
  display_name: string;
  actor_id: string;
}

export interface ManageMolisWorkDemoProjectInput {
  actor_id: string;
  user_confirmed: boolean;
  display_name?: string;
}

export interface MolisWorkDemoProjectResult {
  status: "created" | "existing" | "reset";
  project: MolisWorkProjectRecord;
  /**
   * A rebuild only: the owners of project data whose service is another process's for good, so this process left the old
   * demo's data with them (a CLI has no Agent runtime or search index; the running Molis Work clears them when it rebuilds).
   */
  owners_left?: string[];
}
