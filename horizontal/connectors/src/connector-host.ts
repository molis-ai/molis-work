import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BoundSource, PluginContribution, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  ConnectorRequestService, IntegrationKind, IntegrationSourceBinding, IntegrationSourceReadMethod, OAuthGrant, PluginAuthMethodDeclaration,
  PluginMcpMethodDeclaration, SourceReadPost,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { WebSearchReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import type { ConnectorCallObservation } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { McpClient } from "@molis-ai/molis-work-contracts/services/mcp-client";
import type { ManifestTextResolver } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ObservationLayer } from "@molis-ai/molis-work-service-observation";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import type { ConnectorWordReader, IntegrationDeclarationsView, RegisteredConnectionService, RegisteredIntegration } from "./integration-declarations.js";

export interface OAuthServiceOwner {
  readonly additionalScopes?: readonly string[];
  readonly plugin_id: string;
  readonly install_id: string;
  readonly method: PluginAuthMethodDeclaration | null;
  readonly word?: ConnectorWordReader;
  readonly installation_generation: string;
  readonly requestService?: ConnectorRequestService;
  readonly accountOrigins?: readonly string[];
}

/** The service record that authorizes a remote MCP operation. */
export interface McpServiceOwner {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly installation_generation: string;
  readonly method: PluginMcpMethodDeclaration;
  /** The Home whose install table says which package the owner's installation runs (a product client asks it is the release's). */
  readonly home?: string;
}

/**
 * What one source call's account may reach (S-95, C7), read from the Home's registry and never from anything the integration says:
 * the service it pulls, its Manifest-declared request profile (`origins` / `tenant` / `request_credential` / `refresh`) and allowed
 * read methods, the installation the call runs as, and whether that
 * installation holds a permission now.
 */
export interface SourceAccountScope {
  readonly service_id: string;
  readonly origins?: readonly string[];
  readonly requestService?: ConnectorRequestService;
  readonly readMethods?: readonly IntegrationSourceReadMethod[];
  /** The reads by POST that the service's own plugin declares for this source. */
  readonly readPosts?: readonly SourceReadPost[];
  /** Only a service's own source can recover a routing selection made at sign-in. */
  readonly oauthRoute?: (grant?: OAuthGrant) => OAuthServiceOwner | undefined;
  readonly install_id: string;
  /** Whether the integration this scope was read for still runs: the same driver, its instance not let go (stopped, disabled, uninstalled). */
  live(): boolean;
  granted(permission: string): boolean;
}

/** A search source advertised by this registry. Account sources use a call-scoped handle to the selected connection. */
export interface RegisteredWebSearch {
  readonly id: string;
  readonly title: string;
  readonly max_query_characters?: number;
  readonly account?: SourceAccountScope;
  resolve(): Promise<WebSearchReader>;
}

/**
 * The services a Home's plugins declare and what their running instances bring, as the connections read them. The Host's registry of
 * running plugins answers it (`apps/local-host/src/integration-registry.ts`); without a partition, for the personal space.
 */
export interface ConnectorIntegrations extends IntegrationDeclarationsView {
  listIntegrations<K extends IntegrationKind = IntegrationKind>(kind?: K, partitionId?: string): readonly RegisteredIntegration<K>[];
  /** Authorizations follow the service in the Home, independently of the partitions providing executable code. */
  oauthOwner(serviceId: string, grant?: OAuthGrant): OAuthServiceOwner | undefined;
  mcpOwner(serviceId: string): McpServiceOwner | undefined;
  sourceAccount(integrationId: string, partitionId?: string): SourceAccountScope | undefined;
  accountProvider(serviceId: string, partitionId?: string): {
    readonly service: RegisteredConnectionService;
    current(): PluginContribution;
    granted(permission: string): boolean;
  };
  accountSource(serviceId: string, partitionId?: string): RegisteredIntegration<"source">["declaration"] | undefined;
  mailboxes(partitionId?: string): readonly { service_id: string; integration_id: string; title: string; account_title: string }[];
  webSearchProviders(partitionId?: string): RegisteredWebSearch[];
  bind(integrationId: string, kind: IntegrationKind, binding: IntegrationSourceBinding, retain?: (validate: () => void) => void, partitionId?: string): Promise<BoundSource>;
}

/** Where a person returns to once a sign-in ends: the onboarding they started it from. */
export interface OAuthReturn {
  readonly onboarding?: { readonly id: string; readonly first_run?: true };
}

/** What the connections need of the Host that runs them. */
export interface ConnectorHost {
  readonly integrations: {
    /** A Home's registry, made when it is first asked for. */
    of(home: string): ConnectorIntegrations;
    /** The same registry, only when something has asked for it before. */
    known(home: string): ConnectorIntegrations | undefined;
    /** The same registry with the personal space's plugins running. */
    running(home: string): Promise<ConnectorIntegrations>;
    /** What the release's own packages declare, whoever is running. */
    built(): IntegrationDeclarationsView;
  };
  readonly release: {
    readonly version: string;
    /** The Manifests of the packages the release carries. */
    manifests(): readonly PluginManifest[];
    /** Whether an installation of a Home runs the release's own package of that plugin. */
    runsOwnPackage(home: string, installId: string, pluginId: string): boolean;
    /** The sign-in broker this release is deployed with, and the services it answers for. */
    broker(): { readonly origin: string | null; readonly services: readonly string[] };
  };
  readonly text: {
    /** Installs the process's text context, which a card's words are drawn in. */
    install(): void;
    /** The words of a declaration, in the language of the request under way. */
    words(reader: PluginTextReader | null): ManifestTextResolver;
    /** Draws a plugin's own Manifest words from its language files. */
    plugin<T>(manifest: PluginManifest, draw: (resolve?: ManifestTextResolver) => T): T;
    /** One operation without a page, in the Home's most recent language. */
    background<T>(home: string, operation: () => T): T;
  };
  /** The onboarding a sign-in was started from: it waits for the sign-in and hears how it ended. */
  readonly signInReturns: {
    begin(home: string, back: OAuthReturn | undefined, state: string, expiresAt: number): void;
    assertPending(home: string, back: OAuthReturn | undefined, state: string): void;
    finish(home: string, back: OAuthReturn | undefined, state: string, outcome: { connected: string; service?: string } | { ended: "cancelled" | "failed" }): void;
    expired(home: string, state: string): OAuthReturn | undefined;
  };
  /** The one MCP client of this machine. */
  readonly mcp: McpClient;
  /** Hears every permission revoked in a Home; the returned function stops it. */
  onPermissionRevoked(home: string, listener: () => void): () => void;
  /** The Home's running observation layer, if any. */
  observation(home: string): Pick<ObservationLayer, "sink"> | undefined;
  /** What the person is told when one of their connections needs them, and when that is over. */
  readonly notices: {
    raise(home: string, input: {
      connection_id: string; revision: string; failure_class: NonNullable<ConnectorCallObservation["failure_class"]>; failing_since: string; name: string; settings_path: string;
    }): boolean;
    settle(home: string, connectionId: string, keepRevision?: string): void;
  };
  /** Tells the running plugins that a connection changed. */
  tellPlugins(home: string, connectionId: string): void;
  /** Tells the open pages that a Home's connections changed. */
  tellPages(home: string): void;
  /** The plugin whose page set off a person's call, if one did. */
  setOffByPluginPage(caller: Pick<ActionCallContext, "user_action">): string | undefined;
}

let provided: ConnectorHost | undefined;

/** The Host hands itself over once, when it loads (`apps/local-host/src/connector-host.ts`). */
export function provideConnectorHost(host: ConnectorHost): void {
  provided = host;
}

export function connectorHost(): ConnectorHost {
  if (!provided) throw new Error("The connections have no Host: the Host provides itself when it loads (connector-host)");
  return provided;
}

/** A service's Manifest-declared outbound request profile, from the Home's registry (attached packages included) or the release's Manifests. */
export function declaredRequestService(serviceId: string, home?: string): ConnectorRequestService | undefined {
  const { integrations } = connectorHost();
  return (home ? integrations.of(home) : integrations.built()).requestService(serviceId);
}
