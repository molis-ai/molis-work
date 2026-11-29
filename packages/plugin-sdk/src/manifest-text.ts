import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPermissionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** Attach a plugin's explicit locale keys to its catalog actions, in declaration order. */
export function localizeManifestActions(
  definitions: readonly ActionDefinition[],
  keys: Readonly<Record<string, readonly [title: string, description: string]>>,
): ActionDefinition[] {
  return definitions.map(definition => {
    const pair = Object.hasOwn(keys, definition.capability_id) ? keys[definition.capability_id] : undefined;
    if (!pair) return definition;
    return { ...definition, action: { ...definition.action, title_text: { key: pair[0] }, description_text: { key: pair[1] } } };
  });
}

/** Apply the owner's default reason and translation key without changing which permissions are requested. */
export function localizeManifestPermissions(
  permissions: readonly PluginPermissionDeclaration[],
  reasons: Readonly<Record<string, { readonly reason: string; readonly key: string }>>,
): PluginPermissionDeclaration[] {
  return permissions.map(item => {
    const text = Object.hasOwn(reasons, item.permission) ? reasons[item.permission] : undefined;
    if (!text) return item;
    return { ...item, reason: text.reason, reason_text: { key: text.key } };
  });
}
