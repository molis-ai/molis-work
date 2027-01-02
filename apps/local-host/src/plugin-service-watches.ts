import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { homeSlot, homeTable, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { pullMessages } from "@molis-ai/molis-work-service-connectors";
import { installedPluginDeclaration } from "./effective-plugin-manifests.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { platformDueEntries, runningPartitionPlatformServices } from "./partition-platform-services.js";
import { withDeclaringPlugins } from "./partition-plugin-hosts.js";
import { servicePermission } from "./permission-host.js";
import { askedIn, mayBeAsked, SERVICE_WATCH, serviceKinds, watchedByService } from "./service-kinds.js";

/**
 * What a plugin waits for in an outside service (`services.due.watch` with `thing`, S-97, 120-4): the platform asks the service about that one thing, with the account the
 * person bound to the plugin's own slot, and tells the change register when it stands otherwise, so that the plugin is woken for it like for any other change. It is asked along
 * with everybody else who waits for the same with that account. The plugin is not told what the service said, nor with which account.
 */
/** How far each was heard. After a restart it is asked where it stands now, and the register knows what was told of that last. */
const heard = homeSlot("plugin-service-watches", () => new Map<string, unknown>());
const failures = repeatingFailure("plugins", "service_watch_not_heard");

/** Asks once about each thing a plugin waits for. Nothing is asked while no plugin waits, for one that may not use the account now, or where the person holds back what runs by itself. */
export async function hearForPlugins(home: string, permissions: Parameters<typeof servicePermission>[0], signal: AbortSignal): Promise<void> {
  const services = runningPartitionPlatformServices(home), cursors = homeTable(home, heard), waiting = new Map((services?.due.watched(SERVICE_WATCH) ?? []).map(one => [JSON.stringify([one.install_id, one.partition_id, one.subject]), one]));
  for (const key of cursors.keys()) if (!waiting.has(key)) cursors.delete(key);
  await Promise.all([...waiting].map(async ([key, { install_id, plugin_id, partition_id, subject }]) => {
    const of = serviceKinds(home).find(one => one.plugin_uuid === subject.plugin_uuid && one.kind === subject.kind), { slot_id, name } = watchedByService(subject.id);
    if (!of || services!.due.heldUntil(partition_id) !== null || !mayBeAsked(home, permissions, of.plugin_uuid, partition_id)) return;
    const permits = servicePermission(permissions, partition_id), record = { plugin_id, grants: installedPluginDeclaration(home, plugin_id)?.manifest?.permissions.map(one => one.permission) ?? [] }, partitionId = askedIn(home, permissions, of.plugin_uuid, partition_id), first = !cursors.has(key);
    const may = () => { if (!mayBeAsked(home, permissions, of.plugin_uuid, partition_id)) throw new ActionError("actions.forbidden", "The service's plugin is not on in this project", { kind: "forbidden", text_key: "common.error.forbidden" }); for (const permission of [PLUGIN_CONNECTIONS_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION]) if (!permits(record, permission)) throw new ActionError("actions.forbidden", "The plugin may not use the account now", { kind: "forbidden", text_key: "common.error.forbidden" }); };
    try {
      may();
      const { result } = await withDeclaringPlugins(home, partitionId, one => one.integration_id === of.integration_id, () => pullMessages({ home, registry: () => homeIntegrationRegistry(home) },
        { integration_id: of.integration_id, service_id: of.use.service_id, partitionId, slot: { plugin_id, install_id, slot_id }, settings: { kind: of.kind, target: name } },
        { cursor: cursors.get(key) ?? null, by: key, ...(first ? { first } : {}) }, { signal, may }));
      // The plugin's own page says what is wrong with its account.
      if (!result.ok) { if (result.failure === "stale_history") cursors.delete(key); return; }
      const message = result.events.flatMap(one => one.message?.kind === of.kind && one.message.id === name ? [{ ...one.message, revision: one.message.revision ?? one.raw_event_id }] : []).at(-1);
      // Given up, or turned off, while the service was asked: it is told nothing more.
      if (!services!.due.watched(SERVICE_WATCH).some(one => one.install_id === install_id && one.partition_id === partition_id && one.subject.id === subject.id)) return;
      if (message) platformDueEntries(home, plugin_id).report(partition_id, { subject, revision: message.revision, ...(message.what === "gone" ? { gone: true } : {}), ...(message.state === undefined ? {} : { state: message.state }) });
      cursors.set(key, result.cursor_after);
      failures.worked(key);
    } catch (error) {
      if (signal.aborted || (error as { kind?: unknown }).kind === "forbidden" || (error as { code?: unknown }).code === "connector.source_pull.connection_changed") return;
      failures.failed(key, error);
    }
  }));
}
