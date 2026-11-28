import type { HomePluginDatabaseDeclaration, PluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openBaselineHomeSqlite } from "@molis-ai/molis-work-storage";

/** The single typed declaration bridge used by the authorized Host client and the bounded SQL worker. */
function openPluginDatabaseConnection(home: string, declaration: PluginDatabaseDeclaration): ReturnType<typeof openBaselineHomeSqlite> {
  return openBaselineHomeSqlite(home, declaration.store_name, declaration);
}

export function openHomePluginDatabaseConnection(home: string, declaration: HomePluginDatabaseDeclaration): ReturnType<typeof openBaselineHomeSqlite> {
  return openPluginDatabaseConnection(home, declaration);
}
