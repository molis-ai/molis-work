import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { assertPassiveProjectAvailable } from "./passive-sync-execution.js";
import { onboardingTakers, type OnboardingTaker } from "./onboarding-takers.js";

/**
 * The plugins the project enabled that keep a text the platform hands them as a document (the `documents` material,
 * contract-design §2.5), by their own declaration: the report is saved by whichever one it is, and no plugin is named here.
 */
export function projectDocumentTakers(catalog: MolisWorkProjectCatalog, projectId: string): OnboardingTaker<"documents">[] {
  const enabled = new Set(catalog.projectPluginMembership(projectId).plugins);
  for (const id of catalog.disabledPartitionPlugins(projectId)) enabled.delete(id);
  return onboardingTakers("documents", { id: projectId, home: catalog.homeDirectory }).filter(taker => enabled.has(taker.plugin_id));
}

export function automationProjectSnapshot(home: string, catalog: MolisWorkProjectCatalog, reference: LocalHostProjectReference, scan: boolean) {
  assertPassiveProjectAvailable(home, reference.project_id);
  const project = catalog.getProject(reference.project_id);
  if (resolve(project.database_path) !== reference.storage_key || catalog.recycle.isRecycled(reference.project_id)) {
    throw new ActionError("actions.conflict", "Project identity changed", { text_key: "workbench.automation.error.project-changed" });
  }
  const incarnation = JSON.stringify([project.created_at, reference.storage_key]);
  if (!scan) return { incarnation, folders: [], revision: null, plugins: null };
  return { incarnation, ...catalog.personInputDirectories(project.project_id), plugins: catalog.projectPluginMembershipWithRevision(project.project_id).revision };
}

type ProjectObservation = ReturnType<typeof automationProjectSnapshot>;
export function assertAutomationProject(seen: ProjectObservation, current: ProjectObservation): void {
  if (!isDeepStrictEqual(seen, current)) throw new ActionError("actions.conflict", "Project or directory access changed", { text_key: "workbench.automation.error.access-changed" });
}
