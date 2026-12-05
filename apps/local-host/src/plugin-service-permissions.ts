// Manifest permission names the Host's plugin services are built for.

export const AGENT_RUN_PERMISSION = "agent:run";
export const SCHEDULE_READ_PERMISSION = "schedule:read";
export const SCHEDULE_WRITE_PERMISSION = "schedule:write";
export const NOTIFICATIONS_WRITE_PERMISSION = "notifications:write";
export const PLUGINS_READ_PERMISSION = "plugins:read";
export const TERMINAL_RUN_PERMISSION = "terminal:run";
export const DIRECTORY_READ_PERMISSION = "directory:read";
/** The Manifest permission that gives a plugin `services.actions.directory`. Declared and granted like any other; never implied by who published the plugin. */
export const ACTIONS_DELEGATE_PERMISSION = "actions:delegate";

/** What a platform service does with the work it is asked to do (batch 113 P3): whether the Host's permission service lets a plugin through on its scope's default, or only on what the plugin holds. */
export type HostServiceEffect = "read" | "local_write" | "exec" | "external_send";

/**
 * One table of the Host's plugin services, by Manifest permission string (batch 113 P3; the capability is `service:<string>`, no new names).
 * Reading and ordinary local writes follow the scope's default like any action. Running a command or a local tool, or sending out, passes only
 * on what the plugin holds: declared in its Manifest and granted at install. A string the table does not list is no platform service.
 */
export const HOST_SERVICE_EFFECTS: Readonly<Record<string, HostServiceEffect>> = {
  "artifact:read": "read", "projects:exist": "read", [PLUGINS_READ_PERMISSION]: "read", [DIRECTORY_READ_PERMISSION]: "read",
  [SCHEDULE_READ_PERMISSION]: "read", "attention:read": "read", "context-ledger:read": "read", "model:read": "read",
  "materials:read": "read", "materials:original": "read",
  "artifact:write": "local_write", [SCHEDULE_WRITE_PERMISSION]: "local_write", [NOTIFICATIONS_WRITE_PERMISSION]: "local_write",
  "attention:write": "local_write", "context-ledger:write": "local_write", "storage:private": "local_write",
  "model:invoke": "local_write", [AGENT_RUN_PERMISSION]: "local_write", "evidence:collect": "local_write",
  "materials:fetch_local": "exec", [TERMINAL_RUN_PERMISSION]: "exec", "vcs:run": "exec", "local-tools:read": "exec",
  "materials:fetch": "external_send", "connections:use": "external_send", "sources:read_repository": "external_send",
  "sources:pull_public_feed": "external_send", "sources:pull_query": "external_send", "sources:pull_connector": "external_send",
};

/**
 * The effect a platform service string is asked with; none for a string the table does not list (one a plugin names itself for its own
 * actions or slots, such as `notes:read` of a plugin named notes), which is no platform service and is answered from the installation's grants as before.
 */
export function hostServiceEffect(permission: string): HostServiceEffect | undefined {
  return Object.hasOwn(HOST_SERVICE_EFFECTS, permission) ? HOST_SERVICE_EFFECTS[permission] : undefined;
}

/** Whether a service's effect passes only on what the plugin holds (running a command or a local tool, sending out), never on the scope's default. */
export const isHeldEffect = (effect: HostServiceEffect | undefined): effect is "exec" | "external_send" => effect === "exec" || effect === "external_send";

/** Every service of the table a plugin uses only on a stored allow: the strings the install sheet's agreement is recorded for. */
export const HELD_SERVICES: readonly string[] = Object.keys(HOST_SERVICE_EFFECTS).filter(permission => isHeldEffect(HOST_SERVICE_EFFECTS[permission]));

/**
 * The held services that reach this computer itself rather than the space's work (reading a page served on this computer, reading its local
 * tools): their allow is kept in the Home scope, like the plugin's own `local_access`, and holds in every space it is enabled in. Every other
 * held service is kept in the space the plugin was installed or enabled in.
 */
export const THIS_COMPUTER_SERVICES: readonly string[] = ["materials:fetch_local", "local-tools:read"];
