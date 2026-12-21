import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { promises as fs } from "node:fs";
import path from "node:path";
import { LocalCatalogMetadata, LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { MolisWorkUninstallService } from "./installer/uninstall.js";
import type { MolisWorkUninstallServiceOptions, UninstallProjectAccess } from "./installer/uninstall-contract.js";
import { listCatalogProjectsForUninstall } from "@molis-ai/molis-work-module-projects";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { resolveConfiguredHome } from "./product-home.js";
import { isOwnedCatalogOwner } from "./project-catalog-contract.js";

/** Read-only Catalog inspection for local uninstall. */
export function createLocalUninstallService(options: Omit<MolisWorkUninstallServiceOptions, "projects">, _withMolisWorkProjectCatalog?: LocalWebCatalogRunner): MolisWorkUninstallService {
  const homeDirectory = resolveConfiguredHome(options.homeDirectory);
  const projects: UninstallProjectAccess = {
    async inspect() {
      const databasePath = path.join(homeDirectory, "projects", "catalog.db");
      try { await fs.stat(databasePath); } catch { return { projects: [], conflict: null }; }
      let storage: LocalSqliteStorage | null = null;
      try {
        storage = new LocalSqliteStorage(databasePath, { readonly: true });
        // The catalog's metadata table is storage's; only a catalog that names this product as its owner has its project list read.
        if (!isOwnedCatalogOwner(new LocalCatalogMetadata(storage.db).owner())) return { projects: [], conflict: readWorkbenchText("workbench.local.error.foreign-catalog", undefined, textArgs({ path: databasePath })) };
        return { projects: listCatalogProjectsForUninstall(storage.db, path.join(homeDirectory, "projects")), conflict: null };
      } catch {
        return { projects: [], conflict: readWorkbenchText("workbench.local.error.catalog-unreadable") };
      } finally { storage?.close(); }
    },
  };
  return new MolisWorkUninstallService({ ...options, homeDirectory, projects });
}
