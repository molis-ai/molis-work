import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPermissionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** Attach a plugin's explicit locale keys to its catalog actions, in declaration order. */
export function localizeManifestActions<const Keys extends Readonly<Record<string, readonly [title: string, description: string]>>>(
  definitions: readonly ActionDefinition[],
  keys: Keys,
): ActionDefinition[] {
  return definitions.map(definition => {
    const pair = Object.hasOwn(keys, definition.capability_id) ? keys[definition.capability_id] : undefined;
    if (!pair) return definition;
    return { ...definition, action: { ...definition.action, title_text: { key: pair[0] }, description_text: { key: pair[1] } } };
  });
}

/** Apply the owner's default reason and translation key without changing which permissions are requested. */
export function localizeManifestPermissions<const Reasons extends Readonly<Record<string, { readonly reason: string; readonly key: string }>>>(
  permissions: readonly PluginPermissionDeclaration[],
  reasons: Reasons,
): PluginPermissionDeclaration[] {
  return permissions.map(item => {
    const text = Object.hasOwn(reasons, item.permission) ? reasons[item.permission] : undefined;
    if (!text) return item;
    return { ...item, reason: text.reason, reason_text: { key: text.key } };
  });
}
