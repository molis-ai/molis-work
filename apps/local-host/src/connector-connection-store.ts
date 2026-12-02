import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { existsSync } from "node:fs";
import { createFileSecretStore, homeSqlitePath, peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { readConnectorsStore, withConnectorsStore, type ConnectorsDatabase } from "./connectors-store.js";
import { ConnectorProtocolStore, type ConnectorProtocolConfiguration } from "./connector-protocol-store.js";
import { ConnectorConnectionStore, ConnectorObservationStore, forgetPluginBindings, hasPluginBindings, snapshotPluginBindings, type ConnectorCheckObservation, type ConnectorConnectionSecrets } from "@molis-ai/molis-work-service-connector-host";
import { invalidateConnectorBindingRequests, invalidateConnectorRequests } from "./connector-lifecycle.js";
import { settleConnectionNotices } from "./assistant/assistant-connection-notices.js";

export { ConnectorConnectionStore } from "@molis-ai/molis-work-service-connector-host";

type ReadProtocol = <T extends ConnectorProtocolConfiguration>(id: string) => T | null;

/** Borrows the Home's held connection to its registry for one synchronous operation. */
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T): T;
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T, existingOnly: true): T | undefined;
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T, existingOnly: "required"): T;
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T, existingOnly: boolean | "required" = false): T | undefined {
  const run = (db: ConnectorsDatabase) => {
    const secrets: ConnectorConnectionSecrets = {
      has: (ref) => runWithMolisWorkHome(homeDirectory, () => peekSealedEntry(ref) !== null),
      get: (ref) => runWithMolisWorkHome(homeDirectory, () => createFileSecretStore().get(ref)),
      put: (ref, value) => runWithMolisWorkHome(homeDirectory, () => createFileSecretStore().put(ref, value)),
      delete: (ref) => runWithMolisWorkHome(homeDirectory, () => createFileSecretStore().delete(ref)),
    };
    // A reconnect, a replaced key, enabling or disabling, disconnecting or removing ends whatever the connection's notices said (ASC-58).
    const store = new ConnectorConnectionStore(db, secrets, undefined, id => { invalidateConnectorRequests(homeDirectory, id); settleConnectionNotices(homeDirectory, id); },
      binding => invalidateConnectorBindingRequests(homeDirectory, binding));
    observationsOf.set(store, new ConnectorObservationStore(db));
    return operation(store, <Protocol extends ConnectorProtocolConfiguration>(id: string) => new ConnectorProtocolStore(db).get<Protocol>(id));
  };
  if (!existingOnly) return withConnectorsStore(homeDirectory, run);
  const found = withConnectorsStore(homeDirectory, db => ({ value: run(db) }), true);
  if (!found && existingOnly === "required") throw connectorErrors["connector.connection.not_found"]("连接不存在");
  return found?.value;
}

/** Each open store's checks, on the same database handle: the observations live in the same file, so a read inside needs no second open. */
const observationsOf = new WeakMap<ConnectorConnectionStore, ConnectorObservationStore>();

/**
 * A connection's last check, read through the handle `store` holds (S-70 reads it on every plugin request). `undefined` for a store this
 * module did not open, so the caller reads it itself rather than taking "no check" for "not refused".
 */
export function lastConnectorCheck(store: ConnectorConnectionStore, connectionId: string): ConnectorCheckObservation | null | undefined {
  const observations = observationsOf.get(store);
  return observations ? observations.read(connectionId).check ?? null : undefined;
}

/** Unbinds every slot one plugin name holds in one scope (a sandboxed installation's image namespace, BL-491); the accounts stay. A Home without connectors is left as it is. */
export function forgetConnectorPluginBindings(homeDirectory: string, scopeId: string, pluginId: string): number {
  if (!existsSync(homeSqlitePath(homeDirectory, "connectors"))) return 0;
  return withConnectorsStore(homeDirectory, db => forgetPluginBindings(db, scopeId, pluginId, binding => invalidateConnectorBindingRequests(homeDirectory, binding)));
}

/** Whether a scope holds any binding of the plugin's slots; reads only (a Home that never saved an account has none). */
export function hasConnectorPluginBindings(homeDirectory: string, scopeId: string, pluginId: string): boolean {
  return readConnectorsStore(homeDirectory, false, db => hasPluginBindings(db, scopeId, pluginId));
}

/** Temporarily unbind an installation's image slots before starting a clean replacement. */
export function stageConnectorPluginBindings(home: string, scopeId: string, pluginId: string) {
  const restore = withConnectorsStore(home, db => snapshotPluginBindings(db, scopeId, pluginId), true);
  forgetConnectorPluginBindings(home, scopeId, pluginId);
  return { restore() {
    forgetConnectorPluginBindings(home, scopeId, pluginId);
    if (restore && existsSync(homeSqlitePath(home, "connectors"))) withConnectorsStore(home, restore);
  } };
}
