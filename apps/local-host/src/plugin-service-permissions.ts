// Manifest permission names the Host's plugin services are built for.

export const MODEL_PERMISSIONS: readonly string[] = ["model:read", "model:invoke"];
export const MATERIAL_PERMISSIONS: readonly string[] = ["materials:read", "materials:fetch", "materials:fetch_local", "materials:original"];
export const AGENT_RUN_PERMISSION = "agent:run";
export const SCHEDULE_READ_PERMISSION = "schedule:read";
export const SCHEDULE_WRITE_PERMISSION = "schedule:write";
export const NOTIFICATIONS_WRITE_PERMISSION = "notifications:write";
export const PLUGINS_READ_PERMISSION = "plugins:read";
export const TERMINAL_RUN_PERMISSION = "terminal:run";
export const DIRECTORY_READ_PERMISSION = "directory:read";
/** The Manifest permission that gives a plugin `services.actions.directory`. Declared and granted like any other; never implied by who published the plugin. */
export const ACTIONS_DELEGATE_PERMISSION = "actions:delegate";
