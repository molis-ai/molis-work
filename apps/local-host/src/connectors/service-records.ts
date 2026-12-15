import { randomUUID } from "node:crypto";
import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ConnectorAddressFacts } from "@molis-ai/molis-work-contracts/services/connector-host";
import { pluginTextOwner, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { connectorWords, serviceDeclaration, type RegisteredConnectionService } from "../integration-declarations.js";
import { platformChanged } from "../platform-changes.js";
import { inConnectorTransaction, invalidateConnectorRequests, readConnectorsStore, withConnectorProtocols, withConnectorsStore, type ConnectorsDatabase } from "./store.js";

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

function clearAuthorizationPresentation(home: string, id: string): void {
  if (!isUuid(id)) return;
  const key = `connector-authorization:${id}:presentation`;
  const raw = runWithMolisWorkHome(home, () => createFileSecretStore().get(key));
  if (raw === null) return;
  const protocol = (JSON.parse(raw) as { protocol?: { state: string } }).protocol;
  if (protocol?.state) withConnectorProtocols(home, store => store.discard(protocol.state));
  runWithMolisWorkHome(home, () => createFileSecretStore().delete(key));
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
        if (!result.changes) throw pluginErrors.integration_declaration_conflict(`连接服务 ${id} 已由其他插件登记`);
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
      clearAuthorizationPresentation(this.home, id);
    }
    if (cancelled.length > 0) platformChanged(this.home, "connections");
  }
}
