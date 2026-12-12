import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEvidenceContentStore, LocalSqliteStorage, LOCAL_OPAQUE_BLOB_SCHEMA_SQL, type SecretStore,
} from "@molis-ai/molis-work-storage";
import { buildSourcePullIntent, createSourcePullRuntime, type IntelligenceCollectRequest } from "@molis-ai/molis-work-app-local-host";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";

const CATALOG_FEED = listTestFeedSourceCatalog()[0]!;

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "shared-search-"));
  const dbPath = join(directory, "search.sqlite");
  const storage = new LocalSqliteStorage(dbPath);
  storage.db.exec(LOCAL_OPAQUE_BLOB_SCHEMA_SQL);
  const keys = new Map<string, string>();
  const secrets: SecretStore = {
    get: ref => keys.get(ref) ?? null,
    put: (ref, value) => { keys.set(ref, value); },
    delete: ref => { keys.delete(ref); },
    createIfAbsent(ref, value) { if (keys.has(ref)) return false; keys.set(ref, value); return true; },
    deleteIfPresent: ref => keys.delete(ref),
    backend: () => ({ kind: "aes-gcm-file", label: "explicit test memory", masterKeyExternal: false, formatVersion: 1 }),
  };
  const content = createEvidenceContentStore({ secretStore: secrets, rootDirectory: join(directory, "content") });
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, storage, secrets, content };
}
// The platform's search layer composition (SEL), which since 113-5 ⑥ serves only the public feeds: a web query goes through the default
// web search source instead (`tests/anysearch-single-owner.test.ts`).
function request(): IntelligenceCollectRequest {
  return buildSourcePullIntent({ kind: "public_feed", operation_id: crypto.randomUUID(), source_name: "Research", definition_id: CATALOG_FEED.id });
}
const FEED = `<?xml version="1.0"?><rss version="2.0"><channel><title>Research</title><link>https://example.com/</link>
  <item><guid>https://example.com/posts/interviews</guid><title>Interview research</title><link>https://example.com/posts/interviews</link>
  <description>Users review interviews by linking each conclusion to the original words.</description><pubDate>Sat, 30 Aug 2026 08:00:00 GMT</pubDate></item>
</channel></rss>`;

test("a feed pull executes and replays persisted SEL evidence", { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const fetched: string[] = [];
  const fetch = async (input: string | URL) => { fetched.push(String(input)); return new Response(FEED, { status: 200, headers: { "content-type": "application/rss+xml" } }); };
  const options = { db: f.storage.db, secretStore: f.secrets, content: f.content, fetch };
  let runtime = createSourcePullRuntime(options);
  try {
    const input = request();
    const result = await runtime.intelligenceCollect.executeExact(input);
    assert.equal(result.materials[0]?.canonicalUrl, "https://example.com/posts/interviews");
    assert.match(f.content.read(result.materials[0]!.contentRef), /linking each conclusion/);
    assert.deepEqual(fetched, [CATALOG_FEED.feed_url]);
    await runtime.shutdown();
    runtime = createSourcePullRuntime(options);
    const replay = await runtime.intelligenceCollect.executeExact(input);
    assert.deepEqual(replay.materials, result.materials);
    assert.equal(fetched.length, 1, "terminal intent is replayed from the same persistent ledger");
    await assert.rejects(runtime.intelligenceCollect.executeExact({ ...request(), principalRef: "another-user" } as never), /must not include principalRef/);
    const denied = await runtime.intelligenceCollect.executeExact({ ...request(), sourcePolicy: { required: [], allowed: [] } });
    assert.equal(denied.materials.length, 0);
    assert.equal(fetched.length, 1, "an unpinned feed cannot perform provider I/O");
  } finally { await runtime.shutdown(); }
});

test("shared search shutdown aborts in-flight work and waits for transport cleanup before releasing storage", { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const entered = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let requests = 0, transportStopped = false, closed = false;
  const runtime = createSourcePullRuntime({ db: f.storage.db, secretStore: f.secrets, content: f.content, transport: {
    async execute(call) {
      requests++; entered.resolve();
      call.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      if (call.signal.aborted) aborted.resolve();
      await release.promise;
      call.signal.throwIfAborted();
      throw new Error("shutdown must cancel the provider call");
    },
    async shutdown() { await release.promise; transportStopped = true; },
  } });
  const result = runtime.intelligenceCollect.executeExact(request());
  const rejected = assert.rejects(result, /Search service stopped/);
  try {
    await entered.promise;
    const closing = runtime.shutdown().then(() => { closed = true; });
    await aborted.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closed, false, "storage owner cannot close until pending transport cleanup finishes");
    assert.equal(transportStopped, false);
    assert.ok(f.storage.db.prepare("SELECT COUNT(*) AS count FROM opaque_blobs").get());
    await assert.rejects(runtime.intelligenceCollect.executeExact(request()), /Search service stopped/);
    assert.equal(requests, 1);
    release.resolve(); await closing; await rejected;
    assert.equal(transportStopped, true);
    assert.equal(closed, true);
  } finally { release.resolve(); await runtime.shutdown(); await rejected; }
});


test("W5-01-ALC-LIFE-08: real SEL composition retries failed transport cleanup without repeating successful children", async t => {
  const f = fixture(t);
  let attempts = 0;
  const runtime = createSourcePullRuntime({ db: f.storage.db, secretStore: f.secrets, content: f.content, transport: {
    async execute() { throw new Error("no request expected"); },
    async shutdown() { if (++attempts === 1) throw new Error("transport close failed once"); },
  } });
  const intelligenceClose = t.mock.method(runtime.intelligenceCollect, "shutdown");
  await assert.rejects(runtime.shutdown(), /transport close failed once/);
  assert.equal(attempts, 1);
  assert.ok(f.storage.db.prepare("SELECT COUNT(*) FROM opaque_blobs").get());
  await runtime.shutdown(); await runtime.shutdown();
  assert.equal(attempts, 2);
  assert.equal(intelligenceClose.mock.callCount(), 1);
  await assert.rejects(runtime.intelligenceCollect.executeExact(request()), /Search service stopped/);
});

test("a full capped RSS batch keeps usable evidence without claiming the feed ended", async t => {
  const f = fixture(t);
  const items = Array.from({ length: 21 }, (_, index) =>
    `<item><guid>https://example.com/posts/${index}</guid><title>Story ${index}</title><link>https://example.com/posts/${index}</link><description>Read the whole story numbered ${index}.</description></item>`).join("");
  let calls = 0;
  const runtime = createSourcePullRuntime({ db: f.storage.db, secretStore: f.secrets, content: f.content, fetch: async () => {
    calls++;
    return new Response(`<rss version="2.0"><channel><title>Research</title><link>https://example.com/</link>${items}</channel></rss>`, { headers: { "content-type": "application/rss+xml" } });
  } });
  try {
    const input = request();
    await assert.rejects(runtime.intelligenceCollect.executeExact({ ...input, budget: { ...input.budget, deadlineMs: 999 } }), { code: "request_invalid" });
    assert.equal(calls, 0, "the external protocol declines sub-second requests before fetching");
    for (const more of [{}, { maxMaterials: 21, deadlineMs: 90_000 }]) {
      const next = request();
      const result = await runtime.intelligenceCollect.executeExact({ ...next, budget: { ...next.budget, ...more } });
      assert.equal(result.outcome, "partial");
      assert.ok(result.warnings.includes("provider_limit_applied"));
      assert.equal(result.requirementMet, true);
      assert.equal(result.materials.length, result.budget.effective.materials);
      assert.match(f.content.read(result.materials.at(-1)!.contentRef), /Read the whole story/);
    }
  } finally { await runtime.shutdown(); }
});
