import { createSearchRuntime } from "@adeptify/search-evidence-layer";
import { createPortBackedNodeSearchHost, type SearchHostContentPort, type SearchHostTransportPort } from "@adeptify/search-evidence-layer/host/node";
import { createRssProvider } from "@adeptify/search-evidence-layer/providers/rss";
import {
  createEvidenceContentStore, createFileSecretStore, evidenceContentRef,
  type EvidenceContentStore, type SecretStore, type SqliteDatabase,
} from "@molis-ai/molis-work-storage";
import type { RssFetchReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { builtinPublicFeedDriver } from "./builtin-drivers.js";
import type { PublicFeedDriver } from "./public-feed-driver.js";
import { createIntelligenceCollectAdapter, type IntelligenceCollectAdapter } from "./search-intelligence-client.js";
import { PRODUCT_VERSION } from "./product-version.js";

const APP_ID = "molis-work";

type FetchPort = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface SourcePullRuntime {
  intelligenceCollect: IntelligenceCollectAdapter;
  content: EvidenceContentStore;
  shutdown(): Promise<void>;
  publicFeedReceipt(): RssFetchReceipt | null;
  /** Evidence bodies this runtime has written, whether or not its pull reached a result. */
  writtenContentRefs(): readonly string[];
}

/**
 * The platform's public-feed pull over the search layer (SEL): the public-feed driver's transport, routes and HTTP cursor (M10), and the
 * search records kept in the project's library. SEL serves only the feeds: a web query goes through the default web search source
 * (`web-query-pull.ts`, 113-5 ⑥).
 */
export function createSourcePullRuntime(options: {
  db: SqliteDatabase;
  fetch?: FetchPort;
  secretStore?: SecretStore;
  content?: EvidenceContentStore;
  sourceCursor?: unknown;
  /** Asked before anything is sent: the call is still allowed. */
  beforeDispatch?: () => Promise<void>;
  /** Asked between steps: the call is still current. */
  assertCurrent?: () => void;
  /** The platform's pull service: told each evidence body's reference before the body is written, and stops the pull when the call is no longer current. */
  beforeContentWrite?: (contentRef: string) => Promise<void>;
  /** The public-feed driver; absent: the one the built-in integrations register. */
  driver?: PublicFeedDriver;
  /** Test seam. Production never passes it: the transport is the public-feed driver's. */
  transport?: SearchHostTransportPort;
}): SourcePullRuntime {
  const driver = options.driver ?? builtinPublicFeedDriver();
  const secretStore = options.secretStore ?? createFileSecretStore();
  const store = options.content ?? createEvidenceContentStore({ secretStore });
  const written = new Set<string>();
  const content: EvidenceContentStore = {
    ...store,
    write(markdown) {
      const stored = store.write(markdown);
      written.add(stored.contentRef);
      return stored;
    },
  };
  let publicFeedReceipt: RssFetchReceipt | null = null;
  const transport = options.transport ?? driver.createTransport(options.fetch ?? globalThis.fetch, {
    userAgent: `Molis Work/${PRODUCT_VERSION} (+local feed ingest)`,
    conditional: driver.conditional(options.sourceCursor),
    onReceipt(receipt) { publicFeedReceipt = receipt; },
  });
  // Own fallible transport cleanup here: SEL memoizes a rejected host shutdown permanently.
  const rssHost = createPortBackedNodeSearchHost({
    appId: APP_ID,
    transport: {
      async execute(call) {
        await options.beforeDispatch?.();
        options.assertCurrent?.();
        return transport.execute(call);
      },
    },
    content: createSearchContentPort(content, options.assertCurrent, options.beforeContentWrite),
  });
  const rssRuntime = createSearchRuntime({
    app: { id: APP_ID, version: PRODUCT_VERSION, dataCompatibilityVersion: 1 },
    host: rssHost.host,
    providers: [{ revision: 1, provider: createRssProvider({ appId: APP_ID }), transportProfileId: "molis-work-rss-allowlist-v1" }],
  });
  const intelligenceCollect = createIntelligenceCollectAdapter({
    db: options.db, secretStore, searchRuntime: rssRuntime, assertCurrent: options.assertCurrent, routeResolver: driver.routeResolver(),
  });
  let closing: Promise<void> | undefined;
  const pending = new Set([intelligenceCollect, rssRuntime, { shutdown: async () => { await transport.shutdown?.(); } }]);
  return {
    intelligenceCollect, content,
    shutdown() {
      return closing ??= (async () => {
        const results = await Promise.allSettled([...pending].map(async resource => {
          await resource.shutdown(); pending.delete(resource);
        }));
        const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failure) throw failure.reason;
      })().catch(error => { closing = undefined; throw error; });
    },
    publicFeedReceipt() { return publicFeedReceipt; },
    writtenContentRefs() { return [...written]; },
  };
}

/**
 * `beforeWrite` is told each body's reference before the body is written and the write waits for it: the caller records that it holds
 * the body first (the Feed content ledger's order, so a body is never on disk with nobody having said it holds it).
 */
function createSearchContentPort(store: EvidenceContentStore, assertCurrent?: () => void, beforeWrite?: (contentRef: string) => Promise<void>): SearchHostContentPort {
  return {
    async write({ appId, markdown }) {
      if (appId !== APP_ID || typeof markdown !== "string") {
        throw new Error("search evidence content rejected");
      }
      assertCurrent?.();
      if (beforeWrite) { await beforeWrite(evidenceContentRef(markdown)); assertCurrent?.(); }
      return store.write(markdown);
    },
    async read({ appId, contentRef }) {
      if (appId !== APP_ID || !/^molis-work-evidence\/sha256\/[0-9a-f]{64}$/u.test(contentRef)) {
        throw new Error("search evidence content reference rejected");
      }
      return store.read(contentRef);
    },
  };
}
