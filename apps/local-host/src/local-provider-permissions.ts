import { PLUGIN_INSTALL_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_INSTALL_WRITE } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { DRAFT_REFERENCE_PERMISSION } from "./contextual/contextual-service.js";

/**
 * Pure leaf provider ID and permission constants for Host-registered services.
 * Kept separate from action handler modules so `local-owner-permissions.ts` can materialize
 * `LOCAL_OWNER_PERMISSIONS` as a plain cloneable array with zero circular TDZ.
 */
/** The provider of the Host's own actions: a capability registered with an `action` and no provider of its own (the workspace reads, for one). */
export const HOST_PROVIDER_ID = "platform";
export const HOME_PROVIDER_ID = "system.home";
export const HOME_ACTION_PERMISSIONS = ["home:read", "home:write", "model:invoke", "functions:invoke", DRAFT_REFERENCE_PERMISSION] as const;

export const WEB_SEARCH_QUERY = "web_search:query";
export const WEB_SEARCH_MANAGE = "web_search:manage";

export { PLUGIN_INSTALL_PROVIDER_ID };
export const PLUGIN_INSTALL_READ = "plugin-install:read";
export { PLUGIN_INSTALL_WRITE };
export const PLUGIN_INSTALL_PERMISSIONS = [PLUGIN_INSTALL_READ, PLUGIN_INSTALL_WRITE];
