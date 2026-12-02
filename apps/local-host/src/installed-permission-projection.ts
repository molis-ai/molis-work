/**
 * The rows a sandboxed installation has beyond its signed Manifest's (BL-701, user decision 2026-11-09 A). The Host works them out once,
 * from the verified release it builds the definition from (`sandboxProjectedPermissions`), and holds them beside that definition: the
 * install preview and the settings pages list them, and the Runtime counts them in every grant ceiling (install, start, recovery, upgrade,
 * rollback). Install means grant (user decision 2026-11-28): the one consent at installation covers them with the Manifest's rows, so an
 * installation holds them all while it is enabled. Nothing a plugin or an install request sends reaches this.
 */
import type { PluginDefinition, PluginInstanceRecord, PluginPermissionDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxPluginContract } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { effectsFromContract, sandboxProjectedPermissions } from '@molis-ai/molis-work-plugin-sdk';

/**
 * By release identity (plugin, publisher signature, version): the Runtime holds one implementation per identity (`register` refuses a
 * second), and the same verified release always projects the same rows, so a stopped installation's settings list finds them too.
 */
const byRelease = new Map<string, readonly PluginPermissionDeclaration[]>();
const releaseKey = (pluginId: string, signature: string, version: string) => JSON.stringify([pluginId, signature, version]);

/** What the Host's sandboxed definition builders call on the definition they return: the rows its release's operations ask for. */
export function projectInstalledPermissions(definition: PluginDefinition, release: { design: { contract: SandboxPluginContract } }): void {
  const { plugin_uuid: plugin_id, publisher, version } = definition.manifest;
  byRelease.set(releaseKey(plugin_id, publisher.signature, version),
    Object.freeze(sandboxProjectedPermissions(definition.manifest, effectsFromContract(release.design.contract), release.design.contract.permission_reasons).map(row => Object.freeze(row))));
}

/** The Runtime's `permissionDeclarations` port: only for a sandboxed definition, the only kind the Host projects rows for. */
export const projectedPermissionDeclarations = (definition: PluginDefinition): readonly PluginPermissionDeclaration[] | undefined =>
  definition.execution === 'sandbox' ? byRelease.get(releaseKey(definition.manifest.plugin_uuid, definition.manifest.publisher.signature, definition.manifest.version)) : undefined;

/** The rows a settings list shows for an installation beyond its Manifest's; none when its release was not built in this process. */
export const projectedPermissionsOf = (record: Pick<PluginInstanceRecord, 'execution' | 'plugin_id' | 'publisher_signature' | 'version'>): readonly PluginPermissionDeclaration[] =>
  record.execution === 'sandbox' ? byRelease.get(releaseKey(record.plugin_id, record.publisher_signature, record.version)) ?? [] : [];
