import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createLazyFileSecretStore, HOME_SECURITY_DIRNAME, peekSealedEntry, resolveHomeDirectory, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { actionGatewayHomeId } from "./action-call-log.js";

/**
 * Each MCP client's connection credential is one entry of the Home's secret store (`C-02`): sealed in `security/secrets.json` under the
 * Home's master key, never a plaintext file. A Home snapshot carries the sealed vault and never the key, so a restore brings the credentials
 * back to the snapshot's moment together with the installation records (batch 129-3).
 */
const CREDENTIAL_VERSION = 1;
const CREDENTIAL_REF_PREFIX = "mcp-client-credential:";
const PROOF_TTL_MS = 60_000;
interface ClientCredential { schema_version: number; home_id: string; client_id: string; key_id: string; secret: string }
interface ClientProof { client_id: string; key_id: string; home_id: string; instance_id: string | null; expires_at: number }
const refused = () => new ActionError("actions.forbidden", "Client credential invalid or revoked", { text_key: "workbench.mcp-access.error.reconnect" });

function validClient(clientId: string): boolean {
  return typeof clientId === "string" && clientId.length > 0 && clientId.length <= 200 && clientId === clientId.trim()
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(clientId) && !clientId.startsWith("agent:");
}

/** The secret store entry that holds one client's credential. */
export function mcpClientCredentialRef(clientId: string): string {
  if (!validClient(clientId)) throw refused();
  return CREDENTIAL_REF_PREFIX + clientId;
}

/** Where an installation plan says the credential is written: the Home's sealed secret store, not a file of the credential's own. */
export const mcpClientCredentialStorePath = (home: string): string => path.join(resolveHomeDirectory(home), HOME_SECURITY_DIRNAME, "secrets.json");

const secrets = (home: string) => createLazyFileSecretStore(home);

function parseCredential(home: string, clientId: string, sealed: string): ClientCredential {
  let value: ClientCredential;
  try { value = JSON.parse(sealed) as ClientCredential; } catch { throw refused(); }
  if (!value || typeof value !== "object" || value.schema_version !== CREDENTIAL_VERSION || value.home_id !== actionGatewayHomeId(home) || value.client_id !== clientId
    || typeof value.key_id !== "string" || !/^[a-f0-9]{32}$/.test(value.key_id) || typeof value.secret !== "string" || !/^[a-f0-9]{64}$/.test(value.secret)
    || Object.keys(value).some(key => !["schema_version", "home_id", "client_id", "key_id", "secret"].includes(key))) throw refused();
  return value;
}

/** An entry that cannot be opened or does not hold this Home's credential for this client is refused, never repaired. */
function readCredential(home: string, clientId: string): ClientCredential | null {
  const ref = mcpClientCredentialRef(clientId);
  let sealed: string | null;
  try { sealed = secrets(home).get(ref); } catch { throw refused(); }
  return sealed === null ? null : parseCredential(home, clientId, sealed);
}

const sameCredential = (left: ClientCredential | null, right: ClientCredential | null) =>
  (left?.key_id ?? null) === (right?.key_id ?? null) && (left?.secret ?? null) === (right?.secret ?? null);

/**
 * Whether the client has a credential entry, asked without opening it: listing Runtimes (settings, uninstall) never unlocks the Keychain.
 * A store this build cannot read counts as none, so the Runtime is offered a reconnect and an uninstall goes on; every use of the
 * credential still opens and checks it (`readCredential`).
 */
export function hasMcpClientCredential(home: string, clientId: string): boolean {
  const ref = mcpClientCredentialRef(clientId);
  try { return runWithMolisWorkHome(home, () => peekSealedEntry(ref)) !== null; } catch { return false; }
}

/** Trusted local registration only: no gateway request or MCP action can call this to claim an identity. */
export function changeMcpClientCredential(home: string, clientId: string, action: "connect" | "remove", assertCurrent: () => void = () => {}) {
  assertCurrent();
  const ref = mcpClientCredentialRef(clientId), before = readCredential(home, clientId);
  if (action === "connect" && before || action === "remove" && !before) return { changed: false, rollback: () => true };
  const after: ClientCredential | null = action === "connect" ? { schema_version: CREDENTIAL_VERSION, home_id: actionGatewayHomeId(home), client_id: clientId,
    key_id: randomBytes(16).toString("hex"), secret: randomBytes(32).toString("hex") } : null;
  const store = secrets(home);
  // Unlock the store (a Keychain read, or the first key) before the last check, so a withdrawal during that wait writes nothing (C-09).
  store.backend();
  assertCurrent();
  // Create-if-absent and delete-if-present: a registration that changed since `before` was read is never overwritten.
  const changed = after ? store.createIfAbsent(ref, JSON.stringify(after)) : store.deleteIfPresent(ref);
  if (!changed) throw refused();
  return { changed: true, rollback(): boolean {
    try {
      const current = readCredential(home, clientId);
      if (!sameCredential(current, after)) return false;
      assertCurrent();
      return before ? store.createIfAbsent(ref, JSON.stringify(before)) : store.deleteIfPresent(ref);
    } catch { return false; }
  } };
}

/** A short-lived transport proof. Its key stays in the secret store, never in a Runtime's config or HTTP body. */
export function createMcpClientProof(credentialHome: string, clientId: string, targetHome: string, instanceId: string | null): string {
  const credential = readCredential(credentialHome, clientId);
  if (!credential) throw new ActionError("actions.connection_required", "No Runtime connection credential", { text_key: "workbench.mcp-access.error.not-connected" });
  const claims: ClientProof = { client_id: clientId, key_id: credential.key_id, home_id: actionGatewayHomeId(targetHome), instance_id: instanceId, expires_at: Date.now() + PROOF_TTL_MS };
  const encoded = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `mcp1.${encoded}.${createHmac("sha256", Buffer.from(credential.secret, "hex")).update(encoded).digest("hex")}`;
}

/** Returns only the registered identity. Caller-controlled body fields do not participate. */
export function authenticateMcpClientProof(credentialHome: string, targetHome: string, instanceId: string, proof: unknown, invoking: boolean) {
  if (typeof proof !== "string" || proof.length > 2048) throw refused();
  const match = /^mcp1\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/.exec(proof);
  if (!match) throw refused();
  let claims: ClientProof;
  try { claims = JSON.parse(Buffer.from(match[1]!, "base64url").toString("utf8")) as ClientProof; } catch { throw refused(); }
  if (!claims || !validClient(claims.client_id) || typeof claims.key_id !== "string" || claims.home_id !== actionGatewayHomeId(targetHome)
    || !(claims.instance_id === null || typeof claims.instance_id === "string") || !Number.isSafeInteger(claims.expires_at)
    || claims.expires_at <= Date.now() || claims.expires_at > Date.now() + PROOF_TTL_MS + 1000
    || Object.keys(claims).some(key => !["client_id", "key_id", "home_id", "instance_id", "expires_at"].includes(key))) throw refused();
  const credential = readCredential(credentialHome, claims.client_id);
  if (!credential || credential.key_id !== claims.key_id) throw refused();
  const expected = createHmac("sha256", Buffer.from(credential.secret, "hex")).update(match[1]!).digest();
  if (!timingSafeEqual(expected, Buffer.from(match[2]!, "hex"))) throw refused();
  if (invoking && claims.instance_id !== instanceId || claims.instance_id !== null && claims.instance_id !== instanceId)
    throw new ActionError("actions.host_replaced", "System service restarted", { text_key: "workbench.mcp-access.error.rediscover" });
  return { clientId: credential.client_id, assertCurrent() {
    const current = readCredential(credentialHome, credential.client_id);
    if (!current || !sameCredential(current, credential)) throw refused();
  } };
}
