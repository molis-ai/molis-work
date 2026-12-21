// Manifest permission names the Host's plugin services are built for.
import { PROMPT_COMMANDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { PLUGIN_CONTEXT_ITEM_IDS, pluginContextPermission } from "@molis-ai/molis-work-contracts/platform/plugin-context";

export const AGENT_RUN_PERMISSION = "agent:run";
export const NOTIFICATIONS_WRITE_PERMISSION = "notifications:write";
export const PLUGINS_READ_PERMISSION = "plugins:read";
export const TERMINAL_RUN_PERMISSION = "terminal:run";
export const DIRECTORY_READ_PERMISSION = "directory:read";
/** The Manifest permission that gives a plugin `services.actions.directory`. Declared and granted like any other; never implied by who published the plugin. */
export const ACTIONS_DELEGATE_PERMISSION = "actions:delegate";

/**
 * What a platform service does with the work it is asked to do (batch 113 P3): whether the Host's permission service lets a plugin through on its scope's default, or only on what the plugin holds.
 * `local_read` only looks at this computer (which of its declared command-line tools are installed) and runs nothing: it is asked as a read,
 * yet held like running a command, since what it sees is the machine rather than the space's work (12-05 review).
 */
export type HostServiceEffect = "read" | "local_write" | "local_read" | "exec" | "external_send";

/**
 * One table of the Host's plugin services, by Manifest permission string (batch 113 P3; the capability is `service:<string>`, no new names).
 * Reading and ordinary local writes follow the scope's default like any action. Looking at this computer, running a command, or sending out, passes only
 * on what the plugin holds: declared in its Manifest and granted at install. A string the table does not list is no platform service.
 */
export const HOST_SERVICE_EFFECTS: Readonly<Record<string, HostServiceEffect>> = {
  "artifact:read": "read", "artifacts:read": "read", "projects:exist": "read", [PLUGINS_READ_PERMISSION]: "read", [DIRECTORY_READ_PERMISSION]: "read",
  "attention:read": "read", "context-ledger:read": "read", "model:read": "read",
  "materials:read": "read", "materials:original": "read",
  // What the person is working on (62-4B-2c): an ordinary read, so every enabled plugin has it until the person turns it off. No Manifest names it.
  ...Object.fromEntries(PLUGIN_CONTEXT_ITEM_IDS.map(id => [pluginContextPermission(id), "read" as const])),
  "artifact:write": "local_write", [NOTIFICATIONS_WRITE_PERMISSION]: "local_write",
  "attention:write": "local_write", "context-ledger:write": "local_write", "storage:private": "local_write",
  "model:invoke": "local_write", [AGENT_RUN_PERMISSION]: "local_write", "evidence:collect": "local_write",
  "materials:fetch_local": "exec", [TERMINAL_RUN_PERMISSION]: "exec", "vcs:run": "exec", "local-tools:read": "local_read",
  // The person's own command files in their home folder (~/.molis/commands, ~/.claude/commands): reading this computer itself, so only the
  // person's agreement lets a plugin read them (统筹 12-05 security review, 口径二十四「读这台电脑本身的不放开」).
  [PROMPT_COMMANDS_READ_PERMISSION]: "local_read",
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

/**
 * The permissions a call carries for a plugin's installation (perm-11b): what it declares (`declared`, its installation's list), less each
 * permission of its own (no platform service) the permission service refuses it now (`holds`), so a target needing one is not reached at all.
 * A platform service of the Host's table stays on the call: the permission service answers it where it is used, the service's own check or
 * the action's door (`actions.plugin_permission`, 统筹 12-05 ruling A; S-103), never by leaving it off the call.
 */
export function carriedPermissions(declared: readonly string[], holds: (permission: string) => boolean): string[] {
  return declared.filter(permission => carries(permission, holds));
}

/** Whether one declared permission stays on the call (`carriedPermissions`). */
export function carries(permission: string, holds: (permission: string) => boolean): boolean {
  return hostServiceEffect(permission) !== undefined || holds(permission);
}

/** Whether a service's effect passes only on what the plugin holds (looking at this computer, running a command, sending out), never on the scope's default. */
export const isHeldEffect = (effect: HostServiceEffect | undefined): effect is "local_read" | "exec" | "external_send" => effect === "local_read" || effect === "exec" || effect === "external_send";

/** The effect class the permission service is asked with: looking at this computer is a read (its hold comes from `THIS_COMPUTER_SERVICES`). */
export const serviceEffectClass = (effect: HostServiceEffect): "read" | "local_write" | "exec" | "external_send" => effect === "local_read" ? "read" : effect;

/** Every service of the table a plugin uses only on a stored allow: the strings the install sheet's agreement is recorded for. */
export const HELD_SERVICES: readonly string[] = Object.keys(HOST_SERVICE_EFFECTS).filter(permission => isHeldEffect(HOST_SERVICE_EFFECTS[permission]));
