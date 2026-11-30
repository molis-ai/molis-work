import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProjectDeletedOwner } from "../project-deleted-hooks.js";

/**
 * What Plugin Studio keeps in the Home for a project: the builds, releases, design drafts and runner storage under
 * `plugin-builder/<project>`. The secrets saved for an installed package are the installation's, kept at the Home level
 * (batch 109-3, `installed-plugin-secrets.ts`): deleting a partition leaves them for the installation's other partitions,
 * and uninstalling removes them. Stopping the runners is the project runtime's closing; this removes what they ran from.
 */
export function pluginBuilderProjectOwner(home: string): ProjectDeletedOwner {
  return {
    id: "plugin-builder",
    label: { key: "workbench.project-deletion.studio" },
    async clear(projectId) {
      // A project id names one directory; anything that could name another is not an id this Home ever made.
      if (!projectId || projectId === "." || projectId === ".." || basename(projectId) !== projectId) return;
      await rm(join(home, "plugin-builder", projectId), { recursive: true, force: true });
    },
  };
}
