import { PrologueInferenceError } from "@molis-ai/molis-work-service-agent-host";
import { createHash } from "node:crypto";
import type { ConnectorCheckObservation } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ModelProviderCheck, ModelProviderCheckReason, ModelProviderHealth, ModelProviderRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { withConnectorConnections } from "./connectors/store.js";
import { rememberConnectorCheck, withConnectorObservations } from "./connectors/store.js";

/**
 * A model provider's last real check (batch 13, PF-A04): not a second record of the provider or its key. The key is held by a `model-api`
 * connection, so the check is remembered as that connection's last check, with `subject` naming the provider and the version of it that
 * was checked. A key two providers share keeps the later check only; the other provider then reads as not checked, never as verified.
 */

/**
 * The version of a provider a check speaks for: how it is reached (address, format and the two request modes), not its name or which
 * models are switched on, so renaming it or switching a model off does not make a verified provider look unchecked. A model switched on
 * is checked by the save itself (`planConnectionCheck`).
 */
export function modelCheckRevision(provider: ModelProviderRecord): string {
  const reached = [provider.base_url, provider.api_format, provider.thinking ?? "off", provider.prompt_cache];
  return createHash("sha256").update(JSON.stringify(reached)).digest("hex").slice(0, 16);
}

/**
 * Why a check of a provider failed (`model_provider.<reason>`, the codes in contracts). Provider detail stays in the redacted error
 * message. Only structured outcomes affect stored connection health.
 */
export function modelCheckReason(error: unknown): ModelProviderCheckReason {
  return error instanceof PrologueInferenceError && error.reason ? error.reason : "check_failed";
}

/** The connection holding the provider's key, and its version, read before the check runs; none when the key has no connection. */
export interface ModelCheckTarget { connection_id: string; revision: string }
export function modelCheckTarget(home: string, provider: ModelProviderRecord): ModelCheckTarget | undefined {
  const connection = withConnectorConnections(home, store => store.list("model-api").find(row => row.credential_ref === provider.credential_ref), true);
  return connection ? { connection_id: connection.connection_id, revision: connection.updated_at } : undefined;
}

/**
 * Remember a check against the key's version read before it ran (`modelCheckTarget`): a key replaced while the model answered is a
 * new version, and `rememberConnectorCheck` writes nothing for an older one, so the old key's result never lands on the new key.
 */
export function rememberModelCheck(home: string, provider: ModelProviderRecord, target: ModelCheckTarget | undefined, outcome: "connected" | "failed", reason?: ModelProviderCheckReason): void {
  if (!target) return;
  rememberConnectorCheck(home, target.connection_id, { at: new Date().toISOString(), revision: target.revision, outcome,
    authorization: outcome === "connected" ? "verified" : reason === "key_rejected" || reason === "permission_denied" ? "required" : "unknown",
    ...(reason ? { code: `model_provider.${reason}` } : {}), subject: { kind: "model-provider", id: provider.provider_id, revision: modelCheckRevision(provider) } });
}

function checkOf(provider: ModelProviderRecord, check: ConnectorCheckObservation | undefined, connectionRevision: string | undefined): ModelProviderCheck | undefined {
  if (!check?.subject || check.subject.kind !== "model-provider" || check.subject.id !== provider.provider_id) return undefined;
  return { at: check.at, outcome: check.outcome, ...(check.code ? { code: check.code } : {}), ...(check.retry_at ? { retry_at: check.retry_at } : {}),
    current: check.subject.revision === modelCheckRevision(provider) && check.revision === connectionRevision };
}

/** Health with each provider's last check, read in one pass over the connections and their checks. */
export function withModelChecks(home: string | undefined, providers: readonly ModelProviderRecord[], health: readonly ModelProviderHealth[]): ModelProviderHealth[] {
  if (!home || providers.length === 0) return [...health];
  const connections = withConnectorConnections(home, store => store.list("model-api"), true) ?? [];
  const checks = withConnectorObservations(home, store => new Map(connections.map(row => [row.connection_id, store.read(row.connection_id).check])), true) ?? new Map();
  return health.map(entry => {
    const provider = providers.find(one => one.provider_id === entry.provider_id);
    const connection = provider && connections.find(row => row.credential_ref === provider.credential_ref);
    const last = provider && connection ? checkOf(provider, checks.get(connection.connection_id), connection.updated_at) : undefined;
    return last ? { ...entry, last_check: last } : entry;
  });
}
