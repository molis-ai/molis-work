import type { HomeStoreDeclaration } from "@molis-ai/molis-work-storage";

/** @deprecated Plugin local-directory grants migrated into `UnifiedPermissionService` (`permission_grants` in `home.db`); deleted once `home-stores.ts` drops this import. */
export const DIRECTORY_GRANTS_HOME_STORE: HomeStoreDeclaration = { path: "plugin-directories" };
