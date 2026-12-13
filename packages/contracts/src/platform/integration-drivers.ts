import type { MaterialExtraction, MaterialSource, MaterialSourceContent } from "../services/materials.js";
import type { TextArg } from "./ui-text.js";
import type { WebSearchResult } from "../services/web-search.js";
import type { ImportedDocumentWarning } from "../modules/artifacts.js";
import type { IntegrationProviderPort, PluginDefinition } from "./plugin.js";
import type { IntegrationBinding } from "./plugin-integrations.js";

import type { ConnectorCallControl } from "../services/connector-host.js";

/** Definitions for the catalog build and its provider fixtures. */
export interface IntegrationDrivers {
  readonly integrations: (ports: IntegrationHostPorts) => readonly IntegrationDriverDefinition[];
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

export interface SiteResponse {
  readonly final_url: string;
  readonly status: number;
  readonly type: string;
  readonly data: Uint8Array;
}

export interface SiteReadPorts {
  readonly locale: string;
  readonly signal: AbortSignal;
  fetch(url: string, options?: { headers?: Record<string, string>; maxBytes?: number }): Promise<SiteResponse>;
  extract(material: MaterialSource): Promise<MaterialExtraction>;
  text(key: string, args?: readonly TextArg[]): string;
}

export interface SiteReader {
  /** Return null for paths the ordinary article reader should handle. */
  read(source: string, response: SiteResponse, ports: SiteReadPorts): Promise<MaterialSourceContent | null>;
}

export interface DocumentReader {
  /** Report a refused credential with ActionError details { credential_refused: true }. */
  read(input: { url: string }, control: ConnectorCallControl): Promise<{
    source_id: string; source_url: string; title: string; content: string; format: "markdown" | "text"; warnings: ImportedDocumentWarning[];
  }>;
}

export interface MailFile { path: string; text?: string; reason?: string }
export interface RecentMailReader {
  read(input: { days: 7 | 30 }, control: ConnectorCallControl): Promise<MailFile[]>;
}

/** A provider returns a structured refusal across the ExtensionHost boundary. */
export type WebSearchDriverResult =
  | { readonly ok: true; readonly results: WebSearchResult[] }
  | { readonly ok: false; readonly kind: "needs_auth" | "provider" | "network" | "rate_limited" | "configuration"; readonly status?: number; readonly retryAfterAt?: string };

export interface WebSearchDriver {
  search(input: { readonly query: string; readonly count: number }, control: ConnectorCallControl): Promise<WebSearchDriverResult>;
}
