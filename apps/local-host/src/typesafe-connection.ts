import type { JudgmentRuleCredentialSource } from "@molis-ai/molis-work-contracts/modules/functions";
import { allowsEnvironmentModelCredentials } from "./active-release-profile.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TYPESAFE_SYSTEMONE_URL } from "@molis-ai/molis-work-module-judgment-rules";
import { peekSealedEntry, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { configuredTypeSafeProvider, createModelSecretPort } from "./configured-models.js";
import { withConnectorConnections } from "./connectors/store.js";

/** R8 (catalog): the Functions settings page binds its Home-scoped TypeSafe slot on the model-api service. */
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

interface TypeSafeSource {
  source: JudgmentRuleCredentialSource;
  connection_id: string | null;
  endpoint: string;
  /** Identity/revision checked at dispatch. Never includes the plaintext credential. */
  configuration: unknown;
  resolveCredential(): string | null;
}

/** Discovery, settings and execution select the same source. Only execution opens its secret. */
export function typeSafeSource(home: string, env: NodeJS.ProcessEnv = process.env): TypeSafeSource {
  const model = configuredTypeSafeProvider(home);
  if (model?.available) {
    const { provider, connection_id, sealed } = model;
    return { source: "ui", connection_id, endpoint: provider.base_url,
      configuration: { provider_id: provider.provider_id, base_url: provider.base_url, auth_mode: provider.auth_mode, updated_at: provider.updated_at, connection_id, sealed },
      resolveCredential: () => provider.auth_mode === "none" ? "" : createModelSecretPort(home).get(provider.credential_ref, provider) };
  }
  const connection = selectedTypeSafeConnection(home);
  if (connection) {
    const ref = connection.service_id === "model-api" && connection.enabled && !connection.disconnected_at ? connection.credential_ref : null;
    const sealed = ref ? runWithMolisWorkHome(home, () => peekSealedEntry(ref)) : null;
    return { source: sealed ? "ui" : "none", connection_id: connection.connection_id, endpoint: TYPESAFE_SYSTEMONE_URL,
      configuration: { connection, sealed }, resolveCredential: () => sealed ? boundCredential(home, connection.connection_id) : null };
  }
  // R8 (R7, H): only dev/test may supply the named provider key, and only with no saved TypeSafe choice.
  const key = !model && allowsEnvironmentModelCredentials(env) ? env.TYPESAFE_API_KEY?.trim() : undefined;
  const source = key ? "env" : "none";
  return { source, connection_id: null, endpoint: TYPESAFE_SYSTEMONE_URL, configuration: source, resolveCredential: () => key || null };
}

function boundCredential(home: string, connectionId: string): string | null {
  return withConnectorConnections(home, (store) => {
    // A disconnected or missing connection is no key; a locked Keychain is reported as itself.
    try { return store.resolveToken(connectionId, "model-api"); } catch (error) {
      if ((error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code))) return null;
      throw error;
    }
  }, true) ?? null;
}
