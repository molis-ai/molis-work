import type { SearchIntentRouteResolverV1 } from "@adeptify/search-evidence-layer/intent";
import { SearchError } from "@adeptify/search-evidence-layer";
import { SEARCH_PROVIDER_UNAVAILABLE } from "@molis-ai/molis-work-contracts/services/search";

interface RssExactCatalogEntry { sourceId: string; feedUrl: string; enabled: boolean }
export interface RssExactSourceDefinitions {
  listCatalog(): readonly RssExactCatalogEntry[];
  readonly customRss: { id: string; acceptsUrl(url: string): boolean; host(url: string): string };
  readonly youtube: { id: string; host: string; acceptsUrl(url: string): boolean };
}
// R8: SEL exact-compiler-v1 and the RSS provider currently accept 1–60 s and at most 20 materials per batch.
// The host reports a full, constrained batch as partial until the provider exposes a continuation.
const ROUTE_MAX_DEADLINE_MS = 60_000;
const ROUTE_MAX_MATERIALS = 20;

export function createRssExactRouteResolver(definitions: RssExactSourceDefinitions): SearchIntentRouteResolverV1 {
  return {
    async resolveExact(input) {
      if (input.input.kind !== "feed") {
        throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);
      }
      const feedUrl = normalizeCatalogUrl(input.input.url);
      if (definitions.youtube.acceptsUrl(feedUrl)) {
        return resolveExactYouTubeChannel(definitions.youtube, {
          feedUrl,
          sourcePolicy: input.sourcePolicy,
        });
      }
      const catalog = definitions.listCatalog().filter((source) => source.enabled);
      const byUrl = catalog.find(
        (source) => normalizeCatalogUrl(source.feedUrl) === feedUrl,
      );
      if (byUrl) {
        return resolveExactCatalogRss({
          source: byUrl,
          feedUrl,
          sourcePolicy: input.sourcePolicy,
        });
      }
      if (definitions.customRss.acceptsUrl(feedUrl)) {
        return resolveExactCustomRss(definitions.customRss, {
          feedUrl,
          sourcePolicy: input.sourcePolicy,
        });
      }
      throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);
    },
  };
}

function resolveExactCatalogRss(input: {
  readonly source: RssExactCatalogEntry;
  readonly feedUrl: string;
  readonly sourcePolicy: {
    readonly required?: readonly {
      kind: string;
      value?: string;
      namespace?: string;
    }[];
    readonly allowed?: readonly {
      kind: string;
      value?: string;
      namespace?: string;
    }[];
  };
}): Awaited<ReturnType<SearchIntentRouteResolverV1["resolveExact"]>> {
  const domain = domainOf(input.source);
  const required = input.sourcePolicy.required ?? [];
  const allowed = input.sourcePolicy.allowed ?? [];
  const requiredUrl = required.find((selector) => selector.kind === "url");
  if (
    requiredUrl?.kind !== "url"
    || typeof requiredUrl.value !== "string"
    || normalizeCatalogUrl(requiredUrl.value) !== input.feedUrl
  ) {
    throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);
  }
  const requiredDef = required.find(
    (selector) =>
      selector.kind === "source_definition"
      && selector.namespace === "app"
      && selector.value === input.source.sourceId,
  );
  if (!requiredDef) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const allowedDomain = allowed.find(
    (selector) =>
      selector.kind === "domain"
      && (selector.value === domain || domain.endsWith(`.${selector.value}`)),
  );
  if (!allowedDomain) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const allowedDef = allowed.find(
    (selector) =>
      selector.kind === "source_definition"
      && selector.namespace === "app"
      && selector.value === input.source.sourceId,
  );
  if (!allowedDef) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const matchedSelectors = Object.freeze([
    Object.freeze({ kind: "url" as const, value: input.source.feedUrl }),
    Object.freeze({
      kind: "source_definition" as const,
      namespace: "app" as const,
      value: input.source.sourceId,
    }),
    Object.freeze({ kind: "domain" as const, value: domain }),
  ]);

  return Object.freeze({
    providerId: "rss",
    routeKind: "feed" as const,
    channel: "rss" as const,
    matchedSelectors,
    capabilities: Object.freeze({
      hardDomainFilter: false,
      hardUrlPin: true,
      maxDeadlineMs: ROUTE_MAX_DEADLINE_MS,
      maxMaterials: ROUTE_MAX_MATERIALS,
      sourceDefinition: Object.freeze({
        namespace: "app" as const,
        id: input.source.sourceId,
      }),
    }),
    decisionReason: "required_route" as const,
  });
}

function resolveExactCustomRss(definition: RssExactSourceDefinitions["customRss"], input: {
  readonly feedUrl: string;
  readonly sourcePolicy: {
    readonly required?: readonly {
      kind: string;
      value?: string;
      namespace?: string;
    }[];
    readonly allowed?: readonly {
      kind: string;
      value?: string;
      namespace?: string;
    }[];
  };
}): Awaited<ReturnType<SearchIntentRouteResolverV1["resolveExact"]>> {
  const domain = definition.host(input.feedUrl);
  const required = input.sourcePolicy.required ?? [];
  const allowed = input.sourcePolicy.allowed ?? [];
  const requiredUrl = required.find((selector) => selector.kind === "url");
  if (
    requiredUrl?.kind !== "url"
    || typeof requiredUrl.value !== "string"
    || normalizeCatalogUrl(requiredUrl.value) !== input.feedUrl
  ) {
    throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);
  }
  const requiredDef = required.find(
    (selector) =>
      selector.kind === "source_definition" &&
      selector.namespace === "app" &&
      selector.value === definition.id,
  );
  if (!requiredDef) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const allowedDomain = allowed.find(
    (selector) =>
      selector.kind === "domain" &&
      (selector.value === domain || domain.endsWith(`.${selector.value}`)),
  );
  if (!allowedDomain) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const allowedDef = allowed.find(
    (selector) =>
      selector.kind === "source_definition" &&
      selector.namespace === "app" &&
      selector.value === definition.id,
  );
  if (!allowedDef) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const matchedSelectors = Object.freeze([
    Object.freeze({ kind: "url" as const, value: input.feedUrl }),
    Object.freeze({
      kind: "source_definition" as const,
      namespace: "app" as const,
      value: definition.id,
    }),
    Object.freeze({ kind: "domain" as const, value: domain }),
  ]);

  return Object.freeze({
    providerId: "rss",
    routeKind: "feed" as const,
    channel: "rss" as const,
    matchedSelectors,
    capabilities: Object.freeze({
      hardDomainFilter: false,
      hardUrlPin: true,
      maxDeadlineMs: ROUTE_MAX_DEADLINE_MS,
      maxMaterials: ROUTE_MAX_MATERIALS,
      sourceDefinition: Object.freeze({
        namespace: "app" as const,
        id: definition.id,
      }),
    }),
    decisionReason: "required_route" as const,
  });
}

function resolveExactYouTubeChannel(definition: RssExactSourceDefinitions["youtube"], input: {
  readonly feedUrl: string;
  readonly sourcePolicy: {
    readonly required?: readonly {
      kind: string;
      value?: string;
      namespace?: string;
    }[];
    readonly allowed?: readonly {
      kind: string;
      value?: string;
      namespace?: string;
    }[];
  };
}): Awaited<ReturnType<SearchIntentRouteResolverV1["resolveExact"]>> {
  const required = input.sourcePolicy.required ?? [];
  const allowed = input.sourcePolicy.allowed ?? [];
  const requiredUrl = required.find((selector) => selector.kind === "url");
  if (
    requiredUrl?.kind !== "url"
    || typeof requiredUrl.value !== "string"
    || normalizeCatalogUrl(requiredUrl.value) !== input.feedUrl
  ) {
    throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);
  }
  const requiredDef = required.find(
    (selector) =>
      selector.kind === "source_definition" &&
      selector.namespace === "app" &&
      selector.value === definition.id,
  );
  if (!requiredDef) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const allowedDomain = allowed.find(
    (selector) =>
      selector.kind === "domain" &&
      (selector.value === definition.host ||
        definition.host.endsWith(`.${selector.value}`)),
  );
  if (!allowedDomain) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const allowedDef = allowed.find(
    (selector) =>
      selector.kind === "source_definition" &&
      selector.namespace === "app" &&
      selector.value === definition.id,
  );
  if (!allowedDef) throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);

  const matchedSelectors = Object.freeze([
    Object.freeze({ kind: "url" as const, value: input.feedUrl }),
    Object.freeze({
      kind: "source_definition" as const,
      namespace: "app" as const,
      value: definition.id,
    }),
    Object.freeze({ kind: "domain" as const, value: definition.host }),
  ]);

  return Object.freeze({
    providerId: "rss",
    routeKind: "feed" as const,
    channel: "rss" as const,
    matchedSelectors,
    capabilities: Object.freeze({
      hardDomainFilter: false,
      hardUrlPin: true,
      maxDeadlineMs: ROUTE_MAX_DEADLINE_MS,
      maxMaterials: ROUTE_MAX_MATERIALS,
      sourceDefinition: Object.freeze({
        namespace: "app" as const,
        id: definition.id,
      }),
    }),
    decisionReason: "required_route" as const,
  });
}

function domainOf(source: RssExactCatalogEntry): string {
  return new URL(source.feedUrl).hostname.toLowerCase();
}

function normalizeCatalogUrl(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || url.hash
  ) {
    throw new SearchError(SEARCH_PROVIDER_UNAVAILABLE);
  }
  return url.toString();
}
