import type { MaterialExtraction, MaterialSource, MaterialSourceContent } from "../services/materials.js";
import type { TextArg } from "./ui-text.js";
import type { WebSearchResult } from "../services/web-search.js";
import type { ImportedDocumentWarning } from "../modules/artifacts.js";
import type { IntegrationProviderPort, PluginDefinition } from "./plugin.js";
import type { IntegrationBinding } from "./plugin-integrations.js";
import type { PublicFeedAddressedDefinition, RepositoryReadRequest, RepositoryReadResult, RssFetchReceipt, SourceCatalogEntry } from "./plugin-source-pull.js";

/**
 * Connector drivers (D3 A, M11, specs/plugin-specials-demotion): what an integration package declares the Host does for it. Each
 * built-in integration exports `drivers` from its `./drivers` entry; the generated registry (`apps/local-host/src/plugin-registry.generated.ts`)
 * lists them, and the Host reads only these declarations, never a service's name. Their order is the order they are listed in: the
 * registry's (the generator lists packages by name), then each package's own (there is no order field).
 */
export interface IntegrationDrivers {
  /** The integrations themselves, built over the Host's ports: what an installed package hands over from its own instance. */
  readonly integrations?: (ports: IntegrationHostPorts) => readonly IntegrationDriverDefinition[];
  /** Importing one document from a connected service. */
  readonly documents?: DocumentDriver;
  /** Public site readers supplied by a trusted host-driver bundle (C-10). */
  readonly material_sites?: Readonly<Record<string, MaterialSiteDriver>>;
  /** A public-feed pull (`services.sourcePull` `public_feed`). */
  readonly public_feed?: () => PublicFeedDriver;
  /** Reads one source of a published research library at a pinned revision (`services.sourcePull.repository`). */
  readonly repository?: RepositoryDriver;
  /** Recent mail, for onboarding. */
  readonly mailbox?: MailboxDriver;
}

/** What the Host gives the integrations it builds: a provider override slot (for tests), and the clock. */
export interface IntegrationHostPorts {
  /**
   * The provider of one source's binding: answered by a Host that brings its own provider override (a test), asked by the
   * integration's id. Production official integrations run confined in ExtensionHost (`extension-entry.ts`) over `control.account`.
   */
  provider(integration_id: string): (binding: IntegrationBinding) => IntegrationProviderPort;
  readonly now?: () => Date;
}
/** An integration as the Host starts it, with the words of its connection guides. */
export type IntegrationDriverDefinition = PluginDefinition & { readonly connectionText?: IntegrationConnectionText };
export interface IntegrationConnectionText {
  readonly readLocale: (path: string) => string | null;
}
export interface MaterialSiteResponse {
  readonly final_url: string;
  readonly status: number;
  readonly type: string;
  readonly data: Uint8Array;
}

/** The caller's transport and extractor. A follow-up can neither expand allowed domains nor inherit a private paste. */
export interface MaterialSitePorts {
  readonly locale: string;
  fetch(url: string, options: { headers?: Record<string, string>; maxBytes?: number }): Promise<MaterialSiteResponse>;
  extract(material: MaterialSource): Promise<MaterialExtraction>;
  publicHttps(value: unknown): string | null;
  decodeEntities(html: string): string;
  text(key: string, args?: readonly TextArg[]): string;
  errorMessage(error: Error): string;
  checkAborted(): void;
  rethrowControlFailure(error: unknown): void;
}

export interface MaterialSiteDriver {
  matches(url: URL): boolean;
  readonly headers?: Readonly<Record<string, string>>;
  read(source: string, response: MaterialSiteResponse, ports: MaterialSitePorts): Promise<MaterialSourceContent>;
}

/** One document read once from a connected service, as a copy. */
export interface DocumentDriver {
  read(input: { readonly source: string; readonly url: string }, ports: { readonly token: string; readonly fetch?: typeof fetch; readonly tokenKind?: "access_token" | "app_credentials";
    readonly signal?: AbortSignal; beforeDispatch?(): void | Promise<void> }): Promise<{ source: string; source_id: string; source_url: string; title: string; content: string; format: "markdown" | "text"; warnings: ImportedDocumentWarning[] }>;
  /** Whether a read failed because the service refused the credential. */
  refused(error: unknown): boolean;
}

/** A provider returns a structured refusal across the ExtensionHost boundary. */
export type WebSearchDriverResult =
  | { readonly ok: true; readonly results: WebSearchResult[] }
  | { readonly ok: false; readonly kind: "needs_auth" | "provider" | "network" | "rate_limited" | "configuration"; readonly status?: number; readonly retryAfterAt?: string };

export interface WebSearchDriver {
  search(input: { readonly query: string; readonly count: number }, control: import("../services/connector-host.js").ConnectorCallControl): Promise<WebSearchDriverResult>;
}

type FetchPort = (input: string | URL, init?: RequestInit) => Promise<Response>;
/**
 * A public-feed driver (M10): the plan, the vocabulary a plugin is answered with, the transport and the exact routes are all the
 * driver's, and every allowlist a pull is held to is the driver's own. The transport and route resolver are the search layer's
 * types, which the Host names (`Transport`, `Routes`).
 */
export interface PublicFeedDriver<Transport = unknown, Routes = unknown> {
  catalog(): readonly SourceCatalogEntry[];
  addressed(): readonly PublicFeedAddressedDefinition[];
  normalizeAddress(definition_id: string, value: string): string;
  target(definition_id: string, address?: string): { readonly feed_url: string; readonly definition_id: string; readonly domain: string };
  failureCount(cursor: unknown): number;
  cursorAfterFailure(cursor: unknown): { readonly cursor: unknown; readonly failures: number };
  cursorAfterSuccess(cursor: unknown, receipt: RssFetchReceipt | null, completed_at: string): unknown;
  conditional(cursor: unknown): { etag?: string; lastModified?: string };
  createTransport(fetch: FetchPort, options: { userAgent: string; conditional: { etag?: string; lastModified?: string }; onReceipt(receipt: RssFetchReceipt): void }): Transport;
  routeResolver(): Routes;
}

/**
 * Git as a repository snapshot runs it: the arguments after `-C <directory>`, resolving to its standard output. The Host starts it (no
 * shell, its own environment, C-06); a driver never starts a program itself. Tests pass their own.
 */
export type RepositoryGit = (directory: string, args: readonly string[]) => Promise<string>;
export interface RepositoryDriver {
  read(home: string, request: RepositoryReadRequest, options: { readonly signal?: AbortSignal; readonly git: RepositoryGit }): Promise<RepositoryReadResult>;
}

/**
 * The mailbox driver: which service's connection it needs, the addresses it reads, and how a message becomes a readable document. The
 * Host owns the connection, the token refresh and the request guard.
 */
export interface MailboxDriver {
  readonly service: string;
  readonly title: string;
  /** The account the person signs in with to connect it (a Google account for Gmail). */
  readonly account_title: string;
  /** Every address `readRecent` asks for starts with this. */
  readonly origin: string;
  readRecent(get: (url: string) => Promise<Record<string, unknown>>, input: { days: 7 | 30; account: string }): Promise<MailboxFile[]>;
}
export interface MailboxFile { path: string; text?: string; reason?: string }
