import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { createLazyFileSecretStore, type SecretStore } from "@molis-ai/molis-work-storage";
import { hasConnectorsStore, withConnectorProtocols } from "./store.js";

/** Protocol UI state is never part of the model-facing status. Codes stay inside the protected form. */
export interface ConnectorAuthorizationPresentation {
  authorization_url?: string;
  user_code?: string;
  device_state?: string;
  origin?: string;
  cli_job?: string;
}

interface StoredPresentation extends ConnectorAuthorizationPresentation {
  protocol?: { state: string; service: string };
}

const presentationKey = (id: string): string => `connector-authorization:${id}:presentation`;

function reference(id: string): string {
  if (!isUuid(id)) throw connectorErrors["connector.connection.invalid"]("Invalid setup request ID", { key: "common.error.invalid" });
  return presentationKey(id);
}

function parseStored(raw: string): StoredPresentation | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as StoredPresentation;
  } catch {
    return undefined;
  }
}

function protocolStateOf(stored: StoredPresentation | undefined): string | undefined {
  const protocol = stored?.protocol;
  if (!protocol || typeof protocol !== "object" || Array.isArray(protocol)) return undefined;
  return typeof protocol.state === "string" && protocol.state.length > 0 ? protocol.state : undefined;
}

function readStored(secrets: SecretStore, key: string): StoredPresentation | undefined {
  const raw = secrets.get(key);
  return raw === null ? undefined : parseStored(raw);
}

export function saveConnectorAuthorizationPresentation(home: string, id: string, value: ConnectorAuthorizationPresentation): void {
  if (value.authorization_url) {
    let url: URL;
    try {
      url = new URL(value.authorization_url);
    } catch {
      throw connectorErrors["connector.connection.invalid"]("Invalid authorization URL from service", { key: "workbench.connectors-settings.service-returned-invalid-authorization-address-please-retry" });
    }
    if ((url.protocol !== "https:" && !isLoopbackHttpUrl(url)) || url.username || url.password) {
      throw connectorErrors["connector.connection.invalid"]("Invalid authorization URL from service", { key: "workbench.connectors-settings.service-returned-invalid-authorization-address-please-retry" });
    }
  }
  const key = reference(id);
  const secrets = createLazyFileSecretStore(home);
  secrets.put(key, JSON.stringify({ ...readStored(secrets, key), ...value }));
}

export function bindConnectorAuthorizationProtocol(home: string, id: string, state: string, service: string): void {
  const key = reference(id);
  const secrets = createLazyFileSecretStore(home);
  secrets.put(key, JSON.stringify({ ...readStored(secrets, key), protocol: { state, service } }));
}

export function readConnectorAuthorizationPresentation(home: string, id: string): ConnectorAuthorizationPresentation | undefined {
  const value = readStored(createLazyFileSecretStore(home), reference(id));
  if (!value) return undefined;
  const { protocol: _protocol, ...presentation } = value;
  return presentation;
}

/** Discards any bound protocol session and removes the presentation secret; non-UUID IDs and corrupt JSON clean up safely. */
export function clearConnectorAuthorizationPresentation(home: string, id: string): void {
  if (!isUuid(id)) return;
  const key = presentationKey(id);
  const secrets = createLazyFileSecretStore(home);
  const raw = secrets.get(key);
  if (raw === null) return;
  const state = protocolStateOf(parseStored(raw));
  if (state && hasConnectorsStore(home)) withConnectorProtocols(home, store => store.discard(state));
  secrets.deleteIfPresent(key);
}
