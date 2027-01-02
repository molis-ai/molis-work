import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { homeSlot, homeTable, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { pullMessages, slotAccount } from "@molis-ai/molis-work-service-connectors";
import { installedPluginDeclaration } from "./effective-plugin-manifests.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { platformDueEntries, runningPartitionPlatformServices } from "./partition-platform-services.js";
import { withDeclaringPlugins } from "./partition-plugin-hosts.js";
import { onHomePermissionRevoked, servicePermission, type serviceSwitchedOff } from "./permission-host.js";
import { askedIn, askingForPlugins, mayBeAsked, serviceKinds, watchedByService } from "./service-kinds.js";

/**
 * What a plugin waits for in an outside service (`services.due.watch` with `thing`, S-97, 120-4): the platform asks the service about that one thing, with the account the
 * person bound to the plugin's own slot, and tells the change register when it stands otherwise, so that the plugin is woken for it like for any other change. It is asked along
 * with everybody else who waits for the same with that account. The plugin is not told what the service said, nor with which account.
 */
interface Before {
  readonly cursor: unknown;
  /** With which account it was asked. */
  readonly account: string | undefined;
  /** What had become of it until then was heard. */
  readonly at: string;
  /** The plugin was woken as the account could not be asked with any more. */
  readonly lost?: true;
}
/** How far each was heard. After a restart it is asked what has become of it since it was heard last (`DueRegistry.asked`), and the register knows what was told of that. */
const heard = homeSlot("plugin-service-watches", () => new Map<string, Before>());
/** That is kept so often: what is heard twice for it is told once. */
const KEPT_EVERY_MS = 10 * 60_000;
const failures = repeatingFailure("plugins", "service_watch_not_heard");
const refused = (message: string) => new ActionError("actions.forbidden", message, { kind: "forbidden", text_key: "common.error.forbidden" });

/** Asks once about each thing a plugin waits for. Nothing is asked while no plugin waits, for one that may not use the account now, or where the person holds back what runs by itself. */
export async function hearForPlugins(home: string, permissions: Parameters<typeof serviceSwitchedOff>[0], signal: AbortSignal): Promise<void> {
  const services = runningPartitionPlatformServices(home), places = homeTable(home, heard), waiting = new Map((services?.due.asked() ?? []).map(one => [JSON.stringify([one.install_id, one.partition_id, one.subject]), one]));
  for (const key of places.keys()) if (!waiting.has(key)) places.delete(key);
  await Promise.all([...waiting].map(async ([key, { install_id, plugin_id, partition_id, entry_key, subject, since }]) => {
    const over = new AbortController(), asking = AbortSignal.any([signal, over.signal]), before = places.get(key), at = new Date().toISOString(), heard_at = before?.at ?? since;
    const waits = () => services!.due.asked().some(one => one.install_id === install_id && one.partition_id === partition_id && one.subject.id === subject.id);
    let may = () => {}, unwatch = () => {};
    // Given up, or taken from it, while the service is asked: that is broken off (C-09).
    const check = () => { try { may(); if (waits()) return; } catch { /* It may not any more. */ } over.abort(); };
    try {
      const of = serviceKinds(home).find(one => one.plugin_uuid === subject.plugin_uuid && one.kind === subject.kind), { slot_id, name } = watchedByService(subject.id);
      if (!of || services!.due.heldUntil(partition_id) !== null || !mayBeAsked(home, permissions, of.plugin_uuid, partition_id)) return;
      const permits = servicePermission(permissions, partition_id), record = { plugin_id, grants: installedPluginDeclaration(home, plugin_id)?.manifest?.permissions.map(one => one.permission) ?? [] }, partitionId = askedIn(home, permissions, of.plugin_uuid, partition_id);
      may = () => {
        if (!mayBeAsked(home, permissions, of.plugin_uuid, partition_id)) throw refused("The service's plugin is not on in this project");
        for (const permission of [PLUGIN_CONNECTIONS_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION]) if (!permits(record, permission)) throw refused("The plugin may not use the account now");
      };
      may();
      askingForPlugins(home).add(check);
      unwatch = onHomePermissionRevoked(home, check);
      const tell = (became: { readonly revision?: string; readonly state?: string } = {}) => platformDueEntries(home, plugin_id).report(partition_id, { subject, ...became });
      // It is woken once, and finds out as it reads for itself why nothing is heard (S-97): that is not nothing new.
      const lose = (account: string | undefined) => { if (!before?.lost) tell(); places.set(key, { cursor: before?.account === account ? before?.cursor ?? null : null, account, at: heard_at, lost: true }); };
      const slot = { plugin_id, install_id, slot_id }, account = slotAccount(home, { ...slot, service_id: of.use.service_id });
      if (account === undefined) { lose(account); return; }
      // With another account than before, whose word counts there may be another: the plugin is told at once.
      const first = before?.account !== account || before.cursor === null;
      const { result } = await withDeclaringPlugins(home, partitionId, one => one.integration_id === of.integration_id, () => pullMessages({ home, registry: () => homeIntegrationRegistry(home) },
        { integration_id: of.integration_id, service_id: of.use.service_id, partitionId, slot, settings: { kind: of.kind, target: name } },
        { cursor: first ? null : before.cursor, by: key, since: heard_at, ...(first ? { first } : {}) }, { signal: asking, may }));
      if (!waits()) return;
      if (!result.ok) {
        if (result.failure === "needs_auth") lose(account);
        else if (result.failure === "stale_history") places.delete(key);
        return;
      }
      if (before && before.account !== account) tell();
      // That it is not there may be all a service says of what it does not show to the account: the plugin sees for itself which.
      const message = result.events.flatMap(one => one.message?.kind === of.kind && one.message.id === name ? [{ ...one.message, revision: one.message.revision ?? one.raw_event_id }] : []).at(-1);
      if (message) tell({ revision: message.revision, ...(message.state === undefined ? {} : { state: message.state }) });
      // With more to read, only what its place says is heard.
      places.set(key, { cursor: result.cursor_after, account, at: result.more ? heard_at : at });
      if (!result.more && Date.parse(at) - Date.parse(since) >= KEPT_EVERY_MS) services!.due.askedUntil({ install_id, partition_id }, entry_key, at);
      failures.worked(key);
    } catch (error) {
      if (asking.aborted || (error as { kind?: unknown }).kind === "forbidden" || (error as { code?: unknown }).code === "connector.source_pull.connection_changed") return;
      failures.failed(key, error);
    } finally { askingForPlugins(home).delete(check); unwatch(); }
  }));
}
