import { pageCaller } from "@molis-ai/molis-work-plugin-sdk";
import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDueClient, PluginDueEntry, PluginManifest, PluginPersonSettingsClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertPluginActionCurrent, assertPluginReadCurrent, currentPluginInvocation, inPluginInstance, platformClient } from "@molis-ai/molis-work-plugin-runtime";
import { openDueRegistry, type DueEntryOwner } from "@molis-ai/molis-work-service-scheduler";
import { outlivesCall } from "./extension-host/handle-lifetimes.js";
import { openPersonSettings, type PersonSettingsCaller } from "./person-settings/index.js";
import type { PartitionPluginScope } from "./partition-plugin-scope.js";
import { registerPartitionDue, runningPartitionPlatformServices } from "./partition-platform-services.js";
import { dropHomeTable, homeListeners, homeSlot, homeTable } from "./home-tables.js";

/**
 * The two services a plugin reaches through the unified partitions (specs/unified-partition-plugins §4.1, §4.2 第 4 条, batch 108): the person
 * settings its Manifest declares, and a per-partition instance's own due entries. Both stamp the owner from the Host's trusted context (the
 * installation, the plugin, the partition the assembly started it for); the plugin names only its keys.
 */

type Instance = Pick<PluginStartContext, "install_id" | "installation_generation">;

/**
 * Who is asking, as the person settings store checks it (S-person-settings-private): inside one of this instance's own calls, that call's
 * caller; outside every call (`start`, a timer, a due delivery), this plugin's own background. Inside another instance's call, nobody.
 */
function settingsCaller(instance: Instance, pluginUuid: string): PersonSettingsCaller {
  const scope = currentPluginInvocation();
  // The plugin's own background is the plugin's call (113 W1-e), never the Host's.
  if (scope === undefined) return { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: pluginUuid }, plugin_install_id: instance.install_id };
  if (!inPluginInstance(scope, instance)) throw new ActionError("actions.forbidden", "Another plugin instance cannot access personal settings", { text_key: "common.error.forbidden" });
  return scope.caller;
}

// Each installation's subscribers and the one notice waiting for them: they leave with their subscribers, never with a Host.
const settingsListeners = homeListeners<{ readonly installId: string; readonly notify: () => void | Promise<void> }>("person-settings-listeners");
const pendingSettings = homeSlot("person-settings-pending", () => new Set<string>(), { lifetime: "process" });

/** Read after the owner's transaction has returned, including the sync receiver's surrounding transaction. */
export function personSettingsChanged(home: string, installId: string): void {
  if (!settingsListeners.of(home).some(listener => listener.installId === installId)) return;
  const pending = homeTable(home, pendingSettings);
  if (pending.has(installId)) return;
  pending.add(installId);
  queueMicrotask(() => {
    pending.delete(installId);
    if (!pending.size) dropHomeTable(home, pendingSettings, pending);
    for (const { notify: listener } of settingsListeners.of(home).filter(listener => listener.installId === installId)) {
      try { void Promise.resolve(listener()).catch(() => {}); } catch { /* A subscriber cannot prevent another instance from refreshing. */ }
    }
  });
}

/** `services.personSettings`: given when the Manifest declares `person_settings` and the platform has a Home; each call opens the Home store once. */
export function pluginPersonSettingsFor(home: string | undefined, manifest: PluginManifest, instance: Instance, assertActive: () => void, lifetime: AbortSignal): PluginPersonSettingsClient | undefined {
  const declarations = manifest.person_settings;
  if (!declarations || home === undefined) return undefined;
  const owner = { install_id: instance.install_id, plugin_id: manifest.plugin_uuid };
  const useRead = <T>(run: (store: ReturnType<typeof openPersonSettings>, caller: PersonSettingsCaller) => T): T => {
    assertActive();
    assertPluginReadCurrent(instance);
    const caller = settingsCaller(instance, manifest.plugin_uuid);
    const store = openPersonSettings(home);
    try { return run(store, caller); } finally { store.close(); }
  };
  const useWrite = <T>(run: (store: ReturnType<typeof openPersonSettings>, caller: PersonSettingsCaller) => T): T => {
    assertActive();
    assertPluginActionCurrent(instance);
    const caller = settingsCaller(instance, manifest.plugin_uuid);
    const store = openPersonSettings(home);
    try { return run(store, caller); } finally { store.close(); }
  };
  const lifetimeEnded = new Promise<void>(resolve => {
    if (lifetime.aborted) resolve();
    else lifetime.addEventListener("abort", () => resolve(), { once: true });
  });
  return Object.freeze<PluginPersonSettingsClient>({
    get: key => useRead((store, caller) => store.get(caller, owner.install_id, declarations, key)),
    list: () => useRead((store, caller) => store.list(caller, owner.install_id)),
    onChange(listener) {
      assertActive();
      if (currentPluginInvocation()) throw new ActionError("actions.forbidden", "Personal settings subscriptions must be registered at startup", { text_key: "common.error.forbidden" });
      // A remote apply can roll back after writing its business row. Compare committed records once its transaction ends.
      const stamp = () => useRead((store, caller) => JSON.stringify(store.list(caller, owner.install_id)));
      let previous = stamp();
      const notify = AsyncLocalStorage.bind(() => {
        const current = stamp();
        if (current === previous) return;
        previous = current;
        return listener();
      });
      const leave = settingsListeners.add(home, { installId: owner.install_id, notify });
      const stop = () => {
        lifetime.removeEventListener("abort", stop);
        leave();
      };
      lifetime.addEventListener("abort", stop, { once: true });
      return stop;
    },
    snapshot: () => useRead((store, caller) => {
      const read = (source: typeof store, who: PersonSettingsCaller) => source.list(who, owner.install_id);
      const records = read(store, caller);
      const version = (rows: typeof records) => JSON.stringify(rows.map(row => [row.key, row.revision, row.updated_at, row.value]));
      const stamp = version(records);
      const ownBackground: PersonSettingsCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: manifest.plugin_uuid }, plugin_install_id: instance.install_id };
      // `useRead` enforces the live invocation's cancellation/revocation; the boolean stamp check itself reads as this instance's own background so cached-snapshot callers (e.g. an Agent generation) never reuse a stale `assert_authority_current` handle.
      return outlivesCall(platformClient({ records, current: () => useRead(source => version(read(source, ownBackground)) === stamp) }), lifetimeEnded);
    }),
    setMany: changes => useWrite((store, caller) => {
      const records = store.setMany(caller, owner, declarations, changes);
      if (records.length) personSettingsChanged(home, owner.install_id);
      return records;
    }),
    set: (key, value, options = {}) => useWrite((store, caller) => {
      const record = store.set(caller, owner, declarations, key, value, options);
      personSettingsChanged(home, owner.install_id);
      return record;
    }),
    remove: key => useWrite((store, caller) => {
      const removed = store.remove(caller, owner.install_id, declarations, key);
      if (removed) personSettingsChanged(home, owner.install_id);
      return removed;
    }),
  });
}

/**
 * `services.due`: only a per-partition instance has it, for the entries it registers itself (its overview table's reminder times are the
 * platform's, never registered here). Through the Host's running services when there are some, so the timer is armed at once; else straight
 * to the registry, armed when the Host next starts.
 */
export function pluginDueFor(home: string | undefined, scope: PartitionPluginScope | undefined, manifest: PluginManifest, instance: Instance, assertActive: () => void): PluginDueClient | undefined {
  if (!scope || home === undefined) return undefined;
  const matchesScope = scope.plugin_id === manifest.plugin_uuid && scope.install_id === instance.install_id;
  if (!matchesScope) {
    if (!manifest.databases?.partition) return undefined;
    throw new ActionError("actions.forbidden", "Due registration requires the owning plugin instance", { text_key: "common.error.forbidden" });
  }
  const owner: DueEntryOwner = { install_id: scope.install_id, plugin_id: scope.plugin_id, partition_id: scope.partition_id };
  const withRegistry = <T>(run: (registry: ReturnType<typeof openDueRegistry>) => T): T => {
    const registry = openDueRegistry(home);
    try { return run(registry); } finally { registry.close(); }
  };
  const entry = (record: { readonly entry_key: string; readonly due_at: string }): PluginDueEntry => ({ entry_key: record.entry_key, due_at: record.due_at });
  return Object.freeze<PluginDueClient>({
    register(input) {
      assertActive();
      assertPluginActionCurrent(instance);
      return entry(registerPartitionDue(home, owner, input));
    },
    cancel(entryKey) {
      assertActive();
      assertPluginActionCurrent(instance);
      const services = runningPartitionPlatformServices(home);
      return services ? services.cancelDue(owner, entryKey) : withRegistry(registry => registry.cancel(owner, entryKey));
    },
    list(request) {
      assertActive();
      assertPluginReadCurrent(instance);
      return withRegistry(registry => {
        const invocation = currentPluginInvocation();
        const reader = invocation ? pageCaller(invocation.caller) : instance.install_id;
        const page = registry.entries({ ...request, partition_id: owner.partition_id, install_id: owner.install_id, source: "plugin" }, reader);
        return { ...page, items: page.items.map(entry) };
      });
    },
  });
}
