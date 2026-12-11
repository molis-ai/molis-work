import { fingerprintSearchIntentExactV1, validateSearchIntentExactV1 } from "@adeptify/intelligence-client";
import type { PublicFeedPullLimits, SourcePullRequest } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { builtinPublicFeedDriver } from "./builtin-drivers.js";
import type { PublicFeedDriver } from "./public-feed-driver.js";
import type { IntelligenceCollectRequest } from "./search-intelligence-client.js";

// The request a plugin's public-feed pull becomes (`services.sourcePull`, S-97 provisional). The plugin names an address, a channel or a
// catalog entry; the source policy is made here, and where a public feed may go is the public-feed driver's answer (M10).
// A web query does not come here: it goes through the default web search source (`web-query-pull.ts`).
// The platform owns the plan used by both the pure fingerprint query and the actual pull.
// The budget is the caller's (R2): the request's own value, else the plugin's Manifest default, else none of the platform's.

/** R8: the external search protocol requires a safe integer for every budget, even when the caller leaves one open. */
const NO_LIMIT = Number.MAX_SAFE_INTEGER;

type PublicFeedRequest = Extract<SourcePullRequest, { kind: "public_feed" }>;

/** `defaults` is the plugin's Manifest `limits.public_feed_pull`, whoever made the plugin. */
export function buildSourcePullIntent(request: PublicFeedRequest, defaults: PublicFeedPullLimits = {}, driver: PublicFeedDriver = builtinPublicFeedDriver()): IntelligenceCollectRequest {
  const limit = (field: keyof PublicFeedPullLimits): number => request[field] ?? defaults[field] ?? NO_LIMIT;
  // R8: exact RSS ingest uses a single provider call and no extraction or model calls. The route runs serially.
  const budget = {
    maxProviderCalls: 1,
    maxFetchExtractCalls: 0,
    maxModelInputTokens: 0,
    maxModelOutputTokens: 0,
    maxMaterials: limit("max_items"),
    maxBytes: limit("max_bytes"),
    maxConcurrency: 1,
    deadlineMs: limit("deadline_ms"),
  };
  const { feed_url: feedUrl, definition_id: definitionId, domain } = driver.target(request.definition_id, request.address);
  return validateSearchIntentExactV1({
    schema: "search-intent-v1",
    operationId: request.operation_id,
    goal: `同步公开来源「${request.source_name}」到 Molis Work`,
    taskProfile: "exact_rss_ingest",
    mode: "exact",
    input: { kind: "feed", url: feedUrl },
    sourcePolicy: {
      required: [
        { kind: "url", value: feedUrl },
        { kind: "source_definition", namespace: "app", value: definitionId },
      ],
      allowed: [
        { kind: "domain", value: domain },
        { kind: "source_definition", namespace: "app", value: definitionId },
      ],
    },
    budget,
    partialPolicy: "allow_partial",
    resultProfile: "materials_v1",
  });
}

/** The fingerprint of the pull the request would make, with nothing fetched or written. */
export function sourcePullFingerprint(request: PublicFeedRequest, defaults?: PublicFeedPullLimits, driver?: PublicFeedDriver): string {
  return fingerprintSearchIntentExactV1(buildSourcePullIntent(request, defaults, driver));
}
