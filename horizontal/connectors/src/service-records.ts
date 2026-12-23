import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginAuthMethodDeclaration, PluginConnectionServiceDeclaration, PluginRemoteMcpMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { type ConnectorAddressFacts, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { oauthPublicHostName } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { pluginTextOwner, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFileSecretStore, createLazyFileSecretStore, runWithMolisWorkHome, type SecretStore } from "@molis-ai/molis-work-storage";
import { publicAddress } from "@molis-ai/molis-work-host-base";
import { connectorHost } from "./connector-host.js";
import { connectorWords, type RegisteredConnectionService, serviceDeclaration } from "./integration-declarations.js";
import { type ConnectorsDatabase, inConnectorTransaction } from "./store-connections.js";
import { hasConnectorsStore, invalidateConnectorRequests, readConnectorsStore, withConnectorProtocols, withConnectorsStore } from "./store-lifecycle.js";

// ---------------------------------------------------------------------------
// Authorization presentation (encrypted UI state per setup request)
// ---------------------------------------------------------------------------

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

function presentationReference(id: string): string {
  if (!isUuid(id)) throw connectorErrors["connector.connection.invalid"]("Invalid setup request ID", { key: "common.error.invalid" });
  return presentationKey(id);
}

function parseStoredPresentation(raw: string): StoredPresentation | undefined {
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

function readStoredPresentation(secrets: SecretStore, key: string): StoredPresentation | undefined {
  const raw = secrets.get(key);
  return raw === null ? undefined : parseStoredPresentation(raw);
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
  const key = presentationReference(id);
  const secrets = createLazyFileSecretStore(home);
  secrets.put(key, JSON.stringify({ ...readStoredPresentation(secrets, key), ...value }));
}

export function bindConnectorAuthorizationProtocol(home: string, id: string, state: string, service: string): void {
  const key = presentationReference(id);
  const secrets = createLazyFileSecretStore(home);
  secrets.put(key, JSON.stringify({ ...readStoredPresentation(secrets, key), protocol: { state, service } }));
}

export function readConnectorAuthorizationPresentation(home: string, id: string): ConnectorAuthorizationPresentation | undefined {
  const value = readStoredPresentation(createLazyFileSecretStore(home), presentationReference(id));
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
  const state = protocolStateOf(parseStoredPresentation(raw));
  if (state && hasConnectorsStore(home)) withConnectorProtocols(home, store => store.discard(state));
  secrets.deleteIfPresent(key);
}

// ---------------------------------------------------------------------------
// Installed authentication pins & keychain check
// ---------------------------------------------------------------------------

export const OAUTH_CALLBACK = "/api/settings/connectors/methods/oauth/callback";
export const MCP_CALLBACK = "/api/settings/connectors/methods/mcp/callback";

export function mcpOAuthOrigins(method: PluginRemoteMcpMethodDeclaration): readonly string[] {
  return method.oauth_origins?.length ? method.oauth_origins : [new URL(method.endpoint).origin];
}

function publicOrigin(address: string, service: string): string {
  // The SDK already validates endpoint templates. Here the origin must also be fixed at install.
  const url = URL.parse(address);
  const host = url?.hostname.replace(/^\[|\]$/gu, "") ?? "";
  if (!url || url.protocol !== "https:" || url.username || url.password || (isIP(host) ? !publicAddress(host) : !oauthPublicHostName(host))) {
    throw pluginErrors.declaration_invalid(`Service ${service} requires a fixed public HTTPS authorization origin`, { key: "common.error.invalid" });
  }
  return url.origin;
}

// C-06: a program name alone cannot authorize different arguments, destinations or a different child environment.
function pinnedLaunch(method: PluginAuthMethodDeclaration): boolean {
  return connectorHost().release.manifests().some(manifest => manifest.connection_services?.some(service =>
    service.auth.methods.some(candidate => candidate.kind === method.kind && isDeepStrictEqual(candidate, method))));
}

/** The same declarations are checked at preview and attachment. The confirmed package digest fixes their contents. */
export function installedAuthPins(manifest: PluginManifest) {
  return (manifest.connection_services ?? []).flatMap(service => service.auth.methods.flatMap(method => {
    const { service_id } = service;
    const checkedOrigin = (address: string) => publicOrigin(address, service_id);
    const callback = (path: string, host = "<local-host>") => `http://${host}:<port>${path}`;
    if (method.kind === "oauth") {
      if (service.tenant || method.keep?.length || (method.grant === "authorization_code" && (method.pkce !== "S256" || method.quirks?.omit_token_params?.includes("redirect_uri")))) {
        throw pluginErrors.declaration_invalid("OAuth method violates installed service restrictions", { key: "common.error.invalid" });
      }
      const registered = method.callback;
      if (registered && (registered.path !== `/api/settings/connectors/${service_id}/oauth/callback` || registered.path === OAUTH_CALLBACK || registered.project)) {
        throw pluginErrors.declaration_invalid("OAuth callback does not match the service path", { key: "common.error.invalid" });
      }
      const endpoints = [method.authorize_url, method.device_authorization_url, method.token_url, method.refresh_url, method.issuer]
        .filter((url): url is string => url !== undefined);
      for (const endpoint of endpoints) checkedOrigin(endpoint);
      const addresses = [...new Set([...endpoints, ...(service.origins ?? []).map(checkedOrigin), ...(service.account_origins ?? []).map(checkedOrigin),
        ...(method.grant === "authorization_code" ? [callback(registered?.path ?? OAUTH_CALLBACK, registered?.host)] : [])])];
      return [{ service_id, method: `OAuth · ${method.grant}`, addresses }];
    }
    if (method.kind === "cli") {
      if (!pinnedLaunch(method)) throw pluginErrors.declaration_invalid("Command-line sign-in must match a method shipped with this build",
        { key: "workbench.connector-methods.cli-unpinned" });
      const commands = [method.login, method.setup, method.version, method.identity, method.read, ...method.account.map(shape => shape.follow_up?.args), method.api?.args];
      const addresses = [
        ...commands.flatMap(args => args ? [[method.binary, ...args].join(" ")] : []),
        ...Object.entries(method.environment ?? {}).map(([key, value]) => key + "=" + value),
        ...method.login_environment?.map(field => field.name) ?? [],
        ...method.api ? [method.api.origin, ...method.api.paths, method.api.params] : [],
        ...method.powershell_module ? [method.powershell_module] : [],
      ];
      return [{ service_id, method: "cli", addresses }];
    }
    if (method.kind !== "mcp") return [];
    if ("stdio" in method) {
      if (!pinnedLaunch(method)) throw pluginErrors.declaration_invalid("MCP command does not match a bundled launch", { key: "common.error.invalid" });
      const { package: name, entry, args } = method.stdio;
      return [{ service_id, method: "stdio", addresses: [[`${name}/${entry}`, ...args].join(" "), method.endpoint] }];
    }
    const local = "loopback" in method && method.loopback ? [{ service_id, method: "loopback", addresses: [method.loopback] }] : [];
    if (!("endpoint" in method)) return local;
    const origin = checkedOrigin(method.endpoint);
    const origins = [...new Set(mcpOAuthOrigins(method).map(checkedOrigin))].filter(candidate => candidate !== origin);
    const addresses = [method.endpoint, ...origins,
      ...(method.auth === "oauth" || method.auth === "either" ? [callback(MCP_CALLBACK)] : [])];
    return [...local, { service_id, method: `MCP · ${method.auth}`, addresses }];
  }));
}

export function assertConnectorCredentialVault(home: string): void {
  const { kind } = runWithMolisWorkHome(home, () => createFileSecretStore().backend());
  if (kind !== "keychain+aes-gcm" && !(process.env.NODE_ENV === "test" && kind === "aes-gcm-file")) {
    throw pluginErrors.declaration_invalid("Service authorization requires the system keychain", { key: "workbench.connectors.error.keychain" });
  }
}

// ---------------------------------------------------------------------------
// Home connection service records
// ---------------------------------------------------------------------------

type Service = PluginConnectionServiceDeclaration;
type ServiceRow = {
  plugin_id: string; install_id: string; generation: string; installed: number; declaration: string; facts: string; words: string; mark: string | null;
};
export type HomeConnectionService = RegisteredConnectionService & { readonly installed: boolean };
type Words = {
  name: string; name_text: PluginManifest["name_text"]; owner: TextOwner; default?: string;
  packs: Record<string, ReturnType<PluginLocaleReader["pack"]>>;
};

function stable(value: unknown): string {
  return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

/** The address and credential contract. Labels, the card's artwork and the order of JSON object keys carry no authority. */
function facts(service: Service): string {
  const { origins, account_origins, tenant, request_credential, refresh, card, auth } = service;
  const credential = request_credential ?? { token: "bearer", oauth: "bearer" };
  const oauth: string[] = [], mcp: string[] = [], cli: string[] = [];
  for (const method of auth.methods) {
    if (method.kind === "oauth") {
      const { grant, callback, authorize_url, token_url, refresh_url, device_authorization_url, issuer, identity, context } = method;
      for (const [name, address] of Object.entries({ authorize_url, token_url, refresh_url, device_authorization_url, issuer,
        callback: callback && stable(callback), identity: identity.url })) if (address) oauth.push(grant + " · " + name + " = " + address);
      for (const request of context ?? []) oauth.push(grant + " · " + stable(request));
      const options = { client_auth: method.client_auth, client_secret: method.client_secret, token_format: method.token_format, pkce: method.pkce,
        method: identity.method, headers: identity.headers, query: identity.query, body: identity.body,
        settings: method.settings?.map(({ label, placeholder, ...setting }) => setting) };
      for (const [name, value] of Object.entries(options)) if (value !== undefined) oauth.push(grant + " · " + name + " = " + stable(value));
    }
    if (method.kind === "cli") {
      const { note, login_environment, ...commands } = method;
      cli.push("cli · " + stable({ ...commands, login_environment: login_environment?.map(({ name, secret }) => ({ name, secret })) }));
    }
    if (method.kind === "mcp") {
      if ("loopback" in method && method.loopback) mcp.push(method.loopback);
      if ("endpoint" in method) mcp.push(method.endpoint);
      if ("auth" in method) mcp.push(...method.oauth_origins ?? [], stable({ auth: method.auth, registration: method.registration,
        token_scheme: method.token_scheme, endpoint_pattern: method.endpoint_pattern }));
      if ("stdio" in method) mcp.push(stable(method.stdio));
    }
  }
  return stable({ origins: [...origins ?? []].sort(), account_origins: [...account_origins ?? []].sort(),
    tenant: tenant ? [tenant.domain, ...tenant.site_keys, ...(tenant.gateway ? [tenant.gateway.origin + tenant.gateway.path] : [])] : [],
    credential: [...Object.entries(credential).sort().map(([kind, scheme]) => kind + " · " + (typeof scheme === "string" ? scheme : "header " + scheme.header)),
      "refresh · " + (refresh ?? "none"), ...cli,
      ...(service.account_reader ? [stable(service.account_reader)] : []),
      ...(card?.credential ? [stable({ separator: card.credential.separator, fields: card.credential.fields.map(({ type, role }) => ({ type, role })),
        exchange: card.credential.exchange })] : [])],
    oauth, mcp } satisfies ConnectorAddressFacts);
}

/** Keep only the entries read by the service and its provenance, never a plugin's whole dictionary. */
function serviceWords(manifest: PluginManifest, service: Service, reader: PluginLocaleReader | null): string {
  const keys = new Set<string>();
  JSON.stringify([manifest.name_text, service, manifest.integrations?.filter(item => item.service_id === service.service_id)], (_, value) => {
    if (value && typeof value.key === "string") keys.add(value.key);
    return value;
  });
  const packs: Words["packs"] = {};
  for (const locale of reader?.available ?? []) {
    const pack = reader!.pack(locale)!;
    packs[locale] = { ...pack, messages: Object.fromEntries(Object.entries(pack.messages).filter(([key]) => keys.has(key))) };
  }
  return JSON.stringify({ name: manifest.name, name_text: manifest.name_text, owner: pluginTextOwner(manifest), default: reader?.default, packs });
}

function registered(row: ServiceRow): HomeConnectionService {
  const words: Words = JSON.parse(row.words);
  const word = connectorWords(words.owner, words.default ? {
    owner: row.plugin_id, textOwner: words.owner, default: words.default, pack: locale => words.packs[locale] ?? null,
  } : null);
  return { owner: row.plugin_id, installId: row.install_id, installed: row.installed === 1, ...JSON.parse(row.declaration), facts: JSON.parse(row.facts), textOwner: words.owner, word,
    pluginName: words.name_text ? word(words.name_text) : words.name, generation: row.generation, markUri: row.mark ?? undefined };
}

/** A partition closing releases its executable contributions only. A service lasts until both its installation and its accounts are gone. */
export class HomeServices {
  constructor(private readonly home: string) {}

  get(id: string): HomeConnectionService | undefined {
    return readConnectorsStore(this.home, undefined, db => {
      const row = db.prepare("SELECT * FROM connector_services WHERE service_id=?").get(id) as ServiceRow | undefined;
      return row && registered(row);
    });
  }

  list(): HomeConnectionService[] {
    return readConnectorsStore(this.home, [], db => (db.prepare("SELECT * FROM connector_services ORDER BY rowid").all() as ServiceRow[]).map(registered));
  }

  register(manifest: PluginManifest, installId: string, reader: PluginLocaleReader | null, icons?: Readonly<Record<string, string>>,
    displaced?: ReadonlyMap<string, string>): void {
    const entries = (manifest.connection_services ?? []).map(service => ({ service, words: serviceWords(manifest, service, reader),
      mark: service.mark && icons?.[service.mark.svg_path] }));
    this.change(manifest.plugin_uuid, (db, held, changed) => {
      for (const { service, words, mark } of entries) {
        const id = service.service_id, declaration = stable(serviceDeclaration(manifest, service));
        const old = held.get(id);
        held.delete(id);
        if (old?.declaration === declaration && old.installed && old.install_id === installId) {
          if (words !== old.words || (mark ?? null) !== old.mark) db.prepare("UPDATE connector_services SET words=?,mark=? WHERE service_id=?").run(words, mark ?? null, id);
          continue;
        }
        const result = db.prepare(`INSERT INTO connector_services(service_id,plugin_id,install_id,declaration,words,mark,generation,installed,facts)
          VALUES (?,?,?,?,?,?,?,1,?) ON CONFLICT(service_id) DO UPDATE SET plugin_id=excluded.plugin_id,install_id=excluded.install_id,
          declaration=excluded.declaration,words=excluded.words,mark=excluded.mark,generation=excluded.generation,installed=1,facts=excluded.facts
          WHERE plugin_id=excluded.plugin_id OR plugin_id=?`)
          .run(id, manifest.plugin_uuid, installId, declaration, words, mark ?? null, randomUUID(), facts(service), displaced?.get(id) ?? null);
        if (!result.changes) {
          const holder = db.prepare("SELECT * FROM connector_services WHERE service_id=?").get(id) as ServiceRow | undefined, name = holder && registered(holder).pluginName;
          throw pluginErrors.integration_declaration_conflict("Another plugin already registered this service", name === undefined ? { key: "workbench.connectors.error.duplicate-service" }
            : { key: "workbench.integration.error.already-registered-by", args: { plugin: name } }, name === undefined ? undefined : { holder: name });
        }
        changed.push(id);
      }
    });
  }

  uninstall(pluginId: string): void {
    this.change(pluginId);
  }

  private change(pluginId: string, register?: (db: ConnectorsDatabase, held: Map<string, ServiceRow & { service_id: string }>, changed: string[]) => void): void {
    const { invalidated, cancelled } = withConnectorsStore(this.home, db => inConnectorTransaction(db, () => {
      const rows = db.prepare("SELECT * FROM connector_services WHERE plugin_id=?").all(pluginId) as (ServiceRow & { service_id: string })[];
      const held = new Map(rows.map(row => [row.service_id, row]));
      const changed: string[] = [];
      register?.(db, held, changed);
      for (const [id, row] of held) {
        if (!row.installed) continue;
        db.prepare("UPDATE connector_services SET installed=0,generation=? WHERE service_id=?").run(randomUUID(), id);
        changed.push(id);
      }
      // Declaration or owner changes invalidate prepared plans, retryable CLI checks, and pending token/CLI submissions
      // (which have no protocol session pinning generation); pending OAuth/MCP sessions remain checked against their pinned generation.
      const cancelled = changed.flatMap(id => (db.prepare(`UPDATE connector_authorization_results SET status='cancelled'
        WHERE service_id=? AND (
          status='prepared'
          OR (status='failed' AND json_extract(setup_json,'$.method')='cli')
          OR (status='pending' AND json_extract(setup_json,'$.method') IN ('token','cli'))
        ) RETURNING id`).all(id) as Array<{ id: string }>).map(row => row.id));
      const invalidated = changed.flatMap(id => {
        const active = db.prepare("SELECT connection_id FROM connector_connections WHERE service_id=? AND removed_at IS NULL AND disconnected_at IS NULL").all(id);
        if (!active.length) db.prepare("DELETE FROM connector_services WHERE service_id=? AND installed=0").run(id);
        return active.map(row => String(row.connection_id));
      });
      return { invalidated, cancelled };
    }));
    for (const id of invalidated) invalidateConnectorRequests(this.home, id);
    for (const id of cancelled) {
      invalidateConnectorRequests(this.home, id);
      clearConnectorAuthorizationPresentation(this.home, id);
    }
    if (cancelled.length > 0) connectorHost().tellPages(this.home);
  }
}
