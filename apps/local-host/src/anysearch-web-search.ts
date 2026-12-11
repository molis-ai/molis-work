import { SearchError } from "@adeptify/search-evidence-layer";
import { createAnySearchProvider } from "@adeptify/search-evidence-layer/providers/anysearch";
import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { WEB_SEARCH_BUILTIN_SOURCE } from "@molis-ai/molis-work-contracts/services/web-search";
import { ANYSEARCH_TRANSPORT_PROFILE_ID, createAnySearchTransport } from "./anysearch-transport.js";
import type { RegisteredWebSearch } from "./integration-registry.js";

const provider = createAnySearchProvider();
const driver: WebSearchDriver = {
  async search({ query, count }, control) {
    let proxyError: ActionError | undefined;
    const transport = createAnySearchTransport({
      beforeDispatch: control.beforeEffect, assertCurrent: control.current, onProxyError: error => { proxyError = error; },
    });
    try {
      const { candidates } = await provider.search!({ lane: { id: "web", query }, limit: count, signal: control.signal }, {
        execute: request => transport.execute({ appId: "molis-work", signal: control.signal,
          binding: { providerId: provider.descriptor.id, providerVersion: provider.descriptor.version, bindingRevision: 1,
            transportProfileFingerprint: ANYSEARCH_TRANSPORT_PROFILE_ID, transportProfileId: ANYSEARCH_TRANSPORT_PROFILE_ID },
          request: { providerId: request.providerId, operation: request.operation, body: request.body } }),
      });
      return { ok: true, results: candidates.filter(item => /^https?:\/\//iu.test(item.url)).slice(0, count)
        .map(({ title, url, snippet }) => ({ title, url, snippet })) };
    } catch (error) {
      if (proxyError) throw proxyError;
      if (!(error instanceof SearchError)) throw error;
      const status = error.safeContext?.status;
      if (error.code === "rate_limited") return { ok: false, kind: "rate_limited", status };
      if (error.code === "provider_unavailable" || error.code === "deadline_exceeded") return { ok: false, kind: "network", status };
      return { ok: false, kind: "provider", status };
    } finally {
      await transport.shutdown?.().catch(() => undefined);
    }
  },
};

export const anonymousWebSearch: RegisteredWebSearch = {
  id: WEB_SEARCH_BUILTIN_SOURCE, title: "AnySearch", resolve: async () => driver,
};
