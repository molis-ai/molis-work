import type { ImportedDocumentWarning } from "../modules/artifacts.js";
import type { ConnectorCallControl } from "../services/connector-host.js";
import type { MaterialExtraction, MaterialSource, MaterialSourceContent } from "../services/materials.js";
import type { WebSearchResult } from "../services/web-search.js";
import type { TextArg } from "./ui-surface-types.js";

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

/**
 * A provider returns a structured refusal across the ExtensionHost boundary. `rate_limited` passes by itself after a while;
 * `quota_exhausted` means nothing is left to search with, so the same search is refused until the person does something about it.
 */
export type WebSearchReaderResult =
  | { readonly ok: true; readonly results: WebSearchResult[] }
  | { readonly ok: false; readonly kind: "needs_auth" | "provider" | "network" | "rate_limited" | "quota_exhausted" | "configuration"; readonly status?: number; readonly retryAfterAt?: string };

export interface WebSearchReader {
  search(input: { readonly query: string; readonly count: number }, control: ConnectorCallControl): Promise<WebSearchReaderResult>;
}
