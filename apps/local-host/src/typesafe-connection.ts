import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TYPESAFE_SYSTEMONE_URL } from "@molis-ai/molis-work-module-judgment-rules";
import { peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { configuredTypeSafeProvider, resolveTypeSafeProviderCredential } from "./configured-models.js";
import { withConnectorConnections } from "./connector-connection-store.js";

/** The binding is stored once per Home under the plugin-slot id `functions`, which the judgment-rules service (modules/judgment-rules) reads; every caller uses that one binding. */
const CONSUMER = "functions";

type ConnectionStore = Parameters<Parameters<typeof withConnectorConnections>[1]>[0];

/** The Functions binding as an already open store holds it, for a caller that reads the connection it names in the same opening. */
export const typeSafeBinding = (store: ConnectionStore) => store.binding("home", CONSUMER, "typesafe");

export function selectedTypeSafeConnection(home: string) {
  return withConnectorConnections(home, typeSafeBinding, true) ?? null;
}

export function bindTypeSafeConnection(home: string, connectionId: string): void {
  withConnectorConnections(home, (store) => store.bind({ scopeId: "home", pluginId: CONSUMER,
    slotId: "typesafe", serviceId: "model-api", connectionId }));
}

export function unbindTypeSafeConnection(home: string): void {
  withConnectorConnections(home, (store) => store.unbind("home", CONSUMER, "typesafe"));
}

/** Configured TypeSafe endpoint from the unified ModelProviderStore, falling back to the default hosted endpoint. */
export function typeSafeEndpoint(home: string): string {
  return configuredTypeSafeProvider(home)?.provider.base_url || TYPESAFE_SYSTEMONE_URL;
}

/** The key of the TypeSafe provider (unified ModelProviderRecord) or bound `model-api` connection; null when none is usable. */
export function typeSafeCredential(home: string): string | null {
  const fromModel = resolveTypeSafeProviderCredential(home);
  if (fromModel) return fromModel.api_key;
  const selected = selectedTypeSafeConnection(home);
  if (!selected) return null;
  return withConnectorConnections(home, (store) => {
    // A disconnected or missing connection is no key; a locked Keychain is reported as itself.
    try { return store.resolveToken(selected.connection_id, "model-api"); } catch (error) {
      if ((error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code))) return null;
      throw error;
    }
  }, true) ?? null;
}

/** Source identity and sealed revision for a single inference; never returns plaintext. */
export function typeSafeConfiguration(home: string): unknown {
  const modelProvider = configuredTypeSafeProvider(home);
  const bound = withConnectorConnections(home, store => {
    const binding = store.binding("home", CONSUMER, "typesafe");
    const connection = binding && store.get(binding.connection_id);
    const ref = connection?.credential_ref;
    return { binding, connection, sealed: ref ? runWithMolisWorkHome(home, () => peekSealedEntry(ref)) : null };
  }, true) ?? { binding: null, connection: null, sealed: null };
  return {
    provider: modelProvider ? {
      provider_id: modelProvider.provider.provider_id,
      base_url: modelProvider.provider.base_url,
      auth_mode: modelProvider.provider.auth_mode ?? "key",
      updated_at: modelProvider.provider.updated_at,
      connection_id: modelProvider.connection_id,
      sealed: modelProvider.sealed,
    } : null,
    ...bound,
  };
}
