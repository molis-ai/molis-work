import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginProjectsClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginProjectsClient, type PluginProjectsPort } from "@molis-ai/molis-work-plugin-runtime";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { pluginCatalogFor } from "./home-side.js";

/**
 * `services.projects` (BL-680, S-96; 用户 2026-10-26 弹窗决定): a plugin the permission service lets use `projects:exist` (a read service, batch 113 P3) is told,
 * for the project ids it passes in, whether each is still a project of this Home. It is read from the Home's project catalog on every
 * call and kept nowhere; a sandbox activation uses this same client through its broker (S-60).
 * `port` stands in for the catalog in a test that has no Home.
 */
export function pluginProjectsFor(context: PluginStartContext, home: string | null | undefined, assertActive: () => void,
  port?: PluginProjectsPort): PluginProjectsClient | undefined {
  const source = port ?? (home ? pluginProjectsPort(home) : undefined);
  if (!source) return undefined;
  return createPluginProjectsClient(source, { assertActive, requireGrant: permission => context.requireGrant(permission) });
}

/** A catalog that cannot be read says nothing: an id is never reported gone because the Host could not look. */
export function pluginProjectsPort(home: string): PluginProjectsPort {
  return {
    async existing(ids) {
      const catalog = pluginCatalogFor(home);
      if (!catalog) throw new ActionError("actions.unavailable", "Project catalog service is unavailable", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
      try {
        return await catalog({ homeDirectory: home }, projects => projects.existingPartitionIds(ids));
      } catch (error) {
        // The preflight diagnostic carries internal schema details. Treat it like an unreadable database and keep it in the Host log.
        if (error instanceof ActionError && error.code !== "catalog.database_invalid") throw error;
        hostLog.warn("plugins", "projects_catalog_unreadable", error);
        throw new ActionError("actions.unavailable", "Cannot read the project catalog", { text_key: "workbench.chooser.can-t-read-project-list-right-now" });
      }
    },
  };
}
