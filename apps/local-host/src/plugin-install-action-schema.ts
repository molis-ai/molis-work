import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { PROJECT_INSTALLATION } from "@molis-ai/molis-work-contracts/services/surface-composition";

const pluginId = { type: "string", pattern: UUID_PATTERN } as const;

/** What a preview checks: a package handed in whole, or one this release ships, named by the UUID and digest the person saw. */
export const previewInput = { type: "object", properties: { bundle: { type: "object" },
  bundled: { type: "object", properties: { plugin_id: pluginId, package_digest: { type: "string", minLength: 64, maxLength: 64 } }, required: ["plugin_id", "package_digest"] } },
oneOf: [{ required: ["bundle"] }, { required: ["bundled"] }] } as const;
export type PluginInstallPreviewInput = InferActionInput<typeof previewInput>;

/** `inherit_predecessor_grants`: opt-in; copy lasting grants from `manifest.supersedes` intersected with this package's declared capabilities (default `false`, S14/C-11). */
export const confirmInput = { type: "object", properties: { preview_id: { type: "string", minLength: 1, maxLength: 80 }, consent: { type: "boolean" }, inherit_predecessor_grants: { type: "boolean" } },
  required: ["preview_id", "consent"] } as const;
export type PluginInstallConfirmInput = InferActionInput<typeof confirmInput>;

/** The installation an uninstall names (BL-915): the `uninstall_target` of the row the person acted on, checked against the trusted row under its lock. */
export const uninstallTarget = { type: "object", required: ["install_id", "installation_generation", "manifest_digest"],
  properties: { install_id: { type: "string", minLength: 1, maxLength: 200 }, installation_generation: { type: "string", minLength: 1, maxLength: 200 }, manifest_digest: { type: "string", minLength: 1, maxLength: 200 } } } as const;

export const noInput = { type: "object", properties: {} } as const;
export const restoreInput = { type: "object", required: ["plugin_id", "target", "package_digest"],
  properties: { plugin_id: pluginId, target: uninstallTarget, package_digest: { type: "string", pattern: "^[0-9a-f]{64}$" } } } as const;
export type PluginRestoreInput = InferActionInput<typeof restoreInput>;

export const repairInput = { type: "object", required: ["plugin_id", "target"],
  properties: { plugin_id: pluginId, target: uninstallTarget, bundle: { type: "object" } } } as const;
export const disableInput = { type: "object", properties: { plugin_id: pluginId }, required: ["plugin_id"] } as const;
export const enableInput = { type: "object", required: ["plugin_id", "expected_installation"], properties: {
  plugin_id: pluginId, expected_installation: PROJECT_INSTALLATION,
} } as const;
export const uninstallInput = { type: "object", properties: { plugin_id: pluginId, keep_data: { type: "boolean" }, target: uninstallTarget }, required: ["plugin_id", "keep_data", "target"] } as const;
