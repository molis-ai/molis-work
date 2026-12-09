import { createHash } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialSourceContent } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePullMaterial, SourcePullRequest, SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { isMaterialProxyConfigurationError } from "@molis-ai/molis-work-contracts/services/materials";
import type { WebSearchQueryResponse } from "@molis-ai/molis-work-contracts/services/web-search";
import { evidenceContentRef, type EvidenceContentStore } from "@molis-ai/molis-work-storage";
import { runWebSearch } from "./connectors/access.js";
import { readMaterialSource } from "./material-source-providers.js";

// A plugin's web query (`services.sourcePull`, kind `web_query`; 113-5 ⑥, B-15): one search through the person's default web search
// source (`runWebSearch`, the same entry as `web_search.query@1`), then the page of each of the first `read_pages` results read by the Host's
// public link reader (`readMaterialSource`, C-04: public addresses only, every redirect checked again). How many pages is the plugin's
// own declaration. Each body is told to the plugin (`run.hold`) before it is written. No search record is kept: the pull is not replayed.

type WebQueryRequest = Extract<SourcePullRequest, { kind: "web_query" }>;

export interface WebQueryRun {
  readonly signal: AbortSignal;
  current(): void;
  beforeEffect(): Promise<void>;
  hold(contentRefs: readonly string[]): Promise<void>;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * The query as it is searched: as written, only trimmed (decision 91). At least two characters, as `web_search.query@1` asks; how long
 * a query may be is the search service's own declared limit (`max_query_characters`), refused by name in `runWebSearch`.
 */
export function webQuery(value: string): string {
  const query = value.trim();
  if (Array.from(query).length < 2) throw new ActionError("actions.input_invalid", "网页查询至少需要 2 个字符");
  return query;
}

/** The fingerprint of the pull the request would make, with nothing fetched or written: the query and how many pages the plugin asked to be read. */
export function webQueryFingerprint(request: WebQueryRequest): string {
  // The intent's identity folds spaces, as the Feed does, so the same search spaced differently is one pull; the search itself sends the query as written.
  return `sha256:${sha256(JSON.stringify({ kind: "web_query", query: webQuery(request.query).replace(/\s+/gu, " "), read_pages: request.read_pages }))}`;
}

/** Only what the search service itself refused (its default source unusable, its key refused, not reached) ends the pull as failed. */
const searchRefusal = (error: unknown): error is ActionError => error instanceof ActionError && error.code.startsWith("connector.web_search.");

/** A page the reader would not or could not read is left out; a stopped call, a proxy that cannot be used or anything else stops the pull. */
const pageRefusal = (error: unknown): error is ActionError => error instanceof ActionError && error.code.startsWith("material.")
  && !isMaterialProxyConfigurationError(error) && error.kind !== "forbidden" && error.kind !== "cancelled";

export async function pullWebQuery(home: string, request: WebQueryRequest, run: WebQueryRun, ports: {
  readonly content: EvidenceContentStore;
}): Promise<SourcePullResult> {
  const query = webQuery(request.query);
  const base = { operation_id: request.operation_id, intent_fingerprint: webQueryFingerprint(request), http_receipt: null, warnings: [] };
  let found: WebSearchQueryResponse;
  try {
    found = await runWebSearch(home, { query, count: request.read_pages }, { signal: run.signal, audience: "plugin", beforeEffect: () => run.beforeEffect() });
  } catch (error) {
    run.current();
    if (!searchRefusal(error)) throw error;
    return { ...base, outcome: "failed", requirement_met: false, materials: [], receipts: [{ step: "search", errorCode: error.code }],
      budget: { read_pages: request.read_pages, pages_read: 0 } };
  }
  run.current();
  // Asked for and answered, as they are: a service whose own API returns fewer answers with fewer, and nothing here cuts.
  const receipts: Record<string, unknown>[] = [{ step: "search", source_id: found.source.source_id, requested: request.read_pages, returned: found.results.length }];
  const materials: SourcePullMaterial[] = [];
  for (const result of found.results.slice(0, request.read_pages)) {
    let page: MaterialSourceContent;
    try {
      page = await readMaterialSource(result.url, { signal: run.signal, beforeEffect: () => run.beforeEffect() });
    } catch (error) {
      run.current(); run.signal.throwIfAborted();
      if (!pageRefusal(error)) throw error;
      receipts.push({ step: "page", url: result.url, errorCode: error.code });
      continue;
    }
    run.current();
    const text = page.text.trim();
    if (!text) { receipts.push({ step: "page", url: result.url, errorCode: "material.source.empty" }); continue; }
    const contentRef = evidenceContentRef(text);
    await run.beforeEffect();
    await run.hold([contentRef]);
    run.current();
    ports.content.write(text);
    const candidate = sha256(result.url);
    materials.push({
      id: `web_query:${candidate}`, candidate_id: candidate, canonical_url: result.url, title: result.title || page.title || result.url,
      source_name: result.site ?? new URL(result.url).hostname,
      ...(result.published ? { published_at: result.published } : {}),
      preview: result.snippet, content_ref: contentRef, content_hash: `sha256:${contentRef.slice(contentRef.lastIndexOf("/") + 1)}`,
      content_type: "text/markdown", character_count: Array.from(text).length, captured_at: new Date().toISOString(),
      provenance: { search_source: found.source.source_id, reader: page.extractor },
      content_available: ports.content.has(contentRef),
    });
    receipts.push({ step: "page", url: result.url, content_ref: contentRef });
  }
  const read = Math.min(found.results.length, request.read_pages);
  const outcome = materials.length === read ? "completed" : materials.length > 0 ? "partial" : "failed";
  return { ...base, outcome, requirement_met: outcome !== "failed", materials, receipts, budget: { read_pages: request.read_pages, pages_read: materials.length } };
}
