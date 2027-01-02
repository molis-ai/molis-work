import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { checkCandidateKey, resolveApiConnection, withAccount, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { startService } from "./fixtures/integration-plugins.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";
import { createServer } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { CATALOG_CONNECTORS } from "@molis-ai/molis-work-integration-catalog";
import {
  type ExternalDocumentSource,
} from "@molis-ai/molis-work-integration-catalog";

/** Sign at the actual Host port and intercept only the socket. Each test controls the service replies. */
function documentReader(t: TestContext) {
  let respond: OAuthNetworkAnswer;
  oauthNetwork(t, (url, init) => respond(url, init));
  return async (input: { source: ExternalDocumentSource; url: string }, options: {
    token: string; fetch?: OAuthNetworkAnswer; signal?: AbortSignal; beforeDispatch?(): void | Promise<void>;
  }) => {
    const home = mkdtempSync(join(tmpdir(), "document-provider-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const service = input.source === "google-docs" ? "google-drive" : input.source;
    await startService(home, service);
    const registry = await homeIntegrationRegistry(home);
    const entry = registry.listIntegrations("document_import").find(item => item.declaration.document_source === input.source)!;
    const { reader, scope, service: owner } = registry.accountRead("documents", entry.declaration.integration_id);
    const signal = options.signal ?? new AbortController().signal;
    const control = { signal, current() { signal.throwIfAborted(); }, async beforeEffect() { await options.beforeDispatch?.(); } };
    if (!options.token) return reader.read({ url: input.url }, control);
    respond = options.fetch!;
    return runWithMolisWorkHome(home, async () => {
      const row = withConnectorConnections(home, store => store.createToken({ serviceId: service, displayName: "Document", token: options.token }));
      const access = await resolveApiConnection(home, row.connection_id, control, service);
      return withAccount(home, owner.declaration, { kind: "document_import", access }, scope, control,
        call => reader.read({ url: input.url }, call));
    });
  };
}

const NOTION_ID = "12345678-1234-1234-1234-123456789abc";
const NOTION_URL = `https://team.notion.site/Notes-${NOTION_ID.replaceAll("-", "")}?shared=private#heading`;
const DOC_ID = "DocToken1234567890";
const GOOGLE_ID = "GoogleDocument_1234567890";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" },
});
const page = () => ({ object: "page", properties: { title: { type: "title", title: [{ plain_text: "项目" }, { plain_text: "说明" }] } } });
const markdown = (overrides: Record<string, unknown> = {}) => ({
  object: "page_markdown", markdown: "# 项目\n\n这是正文。", truncated: false, unknown_block_ids: [], ...overrides,
});

/** The failure's reason under the integration's owner name, and (when given) the status of its kind. */
function errorCode(code: string, status?: number, key?: string) {
  return (error: unknown) => error instanceof ActionError && error.code === `catalog_integration.${code}`
    && (status === undefined || actionHttpStatus(error) === status) && (key === undefined || error.text_key === key);
}

test("Notion import uses fixed API endpoints, current markdown version, complete title and no sharing secrets", async t => {
  const readDocument = documentReader(t);
  const requested: string[] = [];
  const result = await readDocument({ source: "notion", url: NOTION_URL }, {
    token: "notion-secret",
    fetch: async (input, init) => {
      requested.push(String(input));
      assert.ok(init?.signal);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer notion-secret");
      assert.equal(new Headers(init?.headers).get("Notion-Version"), "2026-12-01");
      return json(String(input).endsWith("/markdown") ? markdown() : page());
    },
  });
  assert.deepEqual(requested, [`https://api.notion.com/v1/pages/${NOTION_ID}`, `https://api.notion.com/v1/pages/${NOTION_ID}/markdown`]);
  assert.equal(result.source_id, NOTION_ID);
  assert.equal(result.title, "项目说明");
  assert.equal(result.content, "# 项目\n\n这是正文。");
  assert.equal(result.format, "markdown");
  assert.doesNotMatch(result.source_url, /shared|private|heading/u);
});

test("Notion import never combines a title with another page's content", async t => {
  const readDocument = documentReader(t);
  const id = NOTION_ID.toUpperCase().replaceAll("-", "");
  const read = (pageId: string, bodyId: string) => readDocument({ source: "notion", url: NOTION_URL }, {
    token: "notion-secret", fetch: async (url) => json(String(url).endsWith("/markdown")
      ? markdown({ id: bodyId }) : { ...page(), id: pageId }),
  });
  assert.equal((await read(id, id)).source_id, NOTION_ID);
  for (const ids of [[id, "other"], ["other", id]] as const) {
    await assert.rejects(read(ids[0], ids[1]), errorCode("provider", 502, "common.error.upstream"));
  }
});

test("Notion import refuses truncated, inaccessible and empty page content", async t => {
  const readDocument = documentReader(t);
  for (const [body, code] of [
    [markdown({ truncated: true }), "incomplete_content"],
    [markdown({ unknown_block_ids: [NOTION_ID] }), "incomplete_content"],
    [markdown({ markdown: " \n\t" }), "empty_content"],
    [{ markdown: "apparently successful" }, "provider"],
  ] as const) {
    await assert.rejects(readDocument({ source: "notion", url: NOTION_URL }, {
      token: "notion-secret", fetch: async (input) => json(String(input).endsWith("/markdown") ? body : page()),
    }), errorCode(code));
  }
});

test("Notion unsupported blocks remain visible with an explicit warning", async t => {
  const readDocument = documentReader(t);
  const result = await readDocument({ source: "notion", url: NOTION_URL }, {
    token: "notion-secret", fetch: async (input) => json(String(input).endsWith("/markdown")
      ? markdown({ markdown: "正文\n<unknown url=\"https://notion.so/block\"/>" }) : page()),
  });
  assert.deepEqual(result.warnings, [{ key: "common.import.warning-notion-snapshot" }, { key: "common.import.warning-notion-unknown-blocks" }]);
  assert.match(result.content, /<unknown/u);
});

test("invalid provider hosts and non-document paths fail before any credentialed request", async t => {
  const readDocument = documentReader(t);
  const inputs: { source: ExternalDocumentSource; url: string }[] = [
    { source: "notion", url: "https://notion.so.attacker.invalid/12345678123412341234123456789abc" },
    { source: "notion", url: "https://user:secret@notion.so/12345678123412341234123456789abc" },
    { source: "notion", url: "http://notion.so/12345678123412341234123456789abc" },
    { source: "notion", url: "https://notion.so:444/12345678123412341234123456789abc" },
    { source: "feishu", url: `https://team.larksuite.com/docx/${DOC_ID}` },
    { source: "lark", url: `https://team.feishu.cn/docx/${DOC_ID}` },
    { source: "feishu", url: "https://127.0.0.1/docx/DocToken1234567890" },
    { source: "feishu", url: "https://team.feishu.cn/docx/%2Fsecret" },
    { source: "google-docs", url: "https://docs.google.com/spreadsheets/d/GoogleDocument_1234567890/edit" },
    { source: "google-docs", url: "https://docs.google.com/document/d/e/publishedDocument123/pub" },
  ];
  for (const input of inputs) {
    await assert.rejects(readDocument(input, { token: "fixture-secret", fetch: async () => { throw new Error("must not fetch"); } }), errorCode("invalid_url", 400));
  }
});

test("Feishu and Lark wiki imports resolve to the underlying document using isolated API origins", async t => {
  const readDocument = documentReader(t);
  for (const source of ["feishu", "lark"] as const) {
    const base = source === "feishu" ? "feishu.cn" : "larksuite.com";
    const urls: string[] = [];
    const result = await readDocument({ source, url: `https://team.${base}/wiki/WikiToken1234567890?from=private` }, {
      token: `cli_${source}:private-${source}-secret`,
      fetch: async (input, init) => {
        const url = String(input);
        urls.push(url);
        assert.equal(new URL(url).origin, `https://open.${base}`);
        if (url.endsWith("/internal")) {
          assert.equal(init?.method, "POST");
          assert.deepEqual(JSON.parse(String(init?.body)), { app_id: `cli_${source}`, app_secret: `private-${source}-secret` });
          return json({ code: 0, tenant_access_token: `${source}-access`, expire: 7200 });
        }
        assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${source}-access`);
        if (url.includes("/get_node?")) return json({ code: 0, data: { node: { obj_type: "docx", obj_token: DOC_ID } } });
        if (url.endsWith("/raw_content")) return json({ code: 0, data: { content: "真实文档的正文\n第二段。" } });
        return json({ code: 0, data: { document: { document_id: DOC_ID, title: "工作说明", revision_id: 12 } } });
      },
    });
    assert.deepEqual(urls.map(url => new URL(url).pathname), [
      "/open-apis/auth/v3/tenant_access_token/internal",
      "/open-apis/wiki/v2/spaces/get_node",
      `/open-apis/docx/v1/documents/${DOC_ID}`,
      `/open-apis/docx/v1/documents/${DOC_ID}/raw_content`,
    ]);
    assert.equal(result.source_id, DOC_ID);
    assert.equal(result.source_url, `https://team.${base}/wiki/WikiToken1234567890`);
    assert.equal(result.content, "真实文档的正文\n第二段。");
    assert.equal(result.format, "text");
    assert.deepEqual(result.warnings, [{ key: "common.import.warning-lark-snapshot" }]);
  }
});

test("Feishu refuses unsupported wiki objects and upstream business errors without exposing payloads", async t => {
  const readDocument = documentReader(t);
  for (const [body, code] of [
    [{ code: 0, data: { node: { obj_type: "sheet", obj_token: DOC_ID } } }, "unsupported_document"],
    [{ code: 131006, msg: "permission denied SECRET BODY" }, "permission_denied"],
    [{ code: 1770002, msg: "SECRET BODY" }, "not_found"],
  ] as const) {
    await assert.rejects(readDocument({ source: "feishu", url: "https://team.feishu.cn/wiki/WikiToken1234567890" }, {
      token: "cli_example:secret", fetch: async (input) => json(String(input).endsWith("/internal") ? { code: 0, tenant_access_token: "access" } : body),
    }), (error: unknown) => errorCode(code)(error) && !String(error).includes("SECRET"));
  }
});

test("Google Docs import verifies type and downloads plain text using Drive scope", async t => {
  const readDocument = documentReader(t);
  const urls: string[] = [];
  const result = await readDocument({ source: "google-docs", url: `https://docs.google.com/document/d/${GOOGLE_ID}/edit?usp=sharing` }, {
    token: "google-secret", fetch: async (input, init) => {
      const url = String(input);
      urls.push(url);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer google-secret");
      if (url.includes("/export?")) return new Response("Google 正文", { headers: { "content-type": "text/plain" } });
      return json({ id: GOOGLE_ID, name: "Google 说明", mimeType: "application/vnd.google-apps.document", capabilities: { canDownload: true } });
    },
  });
  assert.equal(result.title, "Google 说明");
  assert.equal(result.content, "Google 正文");
  assert.equal(urls[1], `https://www.googleapis.com/drive/v3/files/${GOOGLE_ID}/export?mimeType=text%2Fplain`);
  assert.equal(result.source_url, `https://docs.google.com/document/d/${GOOGLE_ID}/edit`);
});

test("Drive distinguishes a disabled API and rate limits from a document access denial", async t => {
  const readDocument = documentReader(t);
  for (const [reason, code, status, key] of [
    ["insufficientPermissions", "permission_denied", 403, "google-drive.import.error.read-permission"],
    ["rateLimitExceeded", "rate_limited", 429, "common.service.rate-limited"],
    ["SERVICE_DISABLED", "provider", 502, "google-drive.import.error.api-disabled"],
  ] as const) {
    await assert.rejects(readDocument({ source: "google-docs", url: `https://docs.google.com/document/d/${GOOGLE_ID}/edit` }, {
      token: "google-secret", fetch: async () => json({ error: { details: [{ reason }] } }, 403),
    }), errorCode(code, status, key));
  }
});

test("an unknown document error is not a reason to change sharing permissions", async t => {
  const readDocument = documentReader(t);
  await assert.rejects(readDocument({ source: "lark", url: "https://team.larksuite.com/wiki/WikiToken1234567890" }, {
    token: "cli_example:secret", fetch: async (input) => json(String(input).endsWith("/internal")
      ? { code: 0, tenant_access_token: "access" } : { code: 54321, msg: "unknown" }),
  }), errorCode("provider", 502, "common.error.upstream"));
});

test("Google Docs download restrictions fail before requesting document content", async t => {
  const readDocument = documentReader(t);
  let calls = 0;
  await assert.rejects(readDocument({ source: "google-docs", url: `https://docs.google.com/document/d/${GOOGLE_ID}/edit` }, {
    token: "google-secret", fetch: async () => {
      calls += 1;
      return json({ id: GOOGLE_ID, mimeType: "application/vnd.google-apps.document", capabilities: { canDownload: false } });
    },
  }), errorCode("permission_denied", 403, "google-drive.import.error.download-disabled"));
  assert.equal(calls, 1);
});

test("provider auth, rate-limit, redirect and network failures cannot become successful imports", async t => {
  const readDocument = documentReader(t);
  for (const [status, code] of [[401, "needs_auth"], [403, "permission_denied"], [404, "not_found"], [429, "rate_limited"], [302, "provider"], [503, "provider"]] as const) {
    await assert.rejects(readDocument({ source: "notion", url: NOTION_URL }, {
      token: "private-token", fetch: async () => new Response("SENSITIVE ERROR BODY", { status }),
    }), (error: unknown) => errorCode(code)(error) && !String(error).includes("SENSITIVE"));
  }
  await assert.rejects(readDocument({ source: "notion", url: NOTION_URL }, {
    token: "private-token", fetch: async () => { throw new Error("private-token in exception"); },
  }), (error: unknown) => errorCode("network", 502, "notion.import.error.network")(error) && !String(error).includes("private-token"));
  await assert.rejects(readDocument({ source: "notion", url: NOTION_URL }, { token: "" }), (error: unknown) =>
    error instanceof ActionError && errorCode("needs_auth", 503, "notion.import.document-tool-not-connected-yet-connect-capabilities-connections")(error)
    && error.recovery === "reconnect" && error.details?.credential_refused === true);
});

test("document reads reject oversized declared and streamed responses", async t => {
  const readDocument = documentReader(t);
  for (const declared of [true, false]) {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
      cancel() { cancelled = true; },
    });
    await assert.rejects(readDocument({ source: "notion", url: NOTION_URL }, {
      token: "private-token", fetch: async () => new Response(stream, {
        headers: { "content-type": "text/event-stream", ...declared ? { "content-length": String(2 * 1024 * 1024 + 1) } : {} },
      }),
    }), errorCode("too_large", 413, "notion.import.error.too-large"));
    assert.equal(cancelled, true);
  }
});

test("document reads preserve cancellation during a real HTTP body and close the stream", { timeout: 10_000 }, async t => {
  const readDocument = documentReader(t);
  const started = Promise.withResolvers<void>(), closed = Promise.withResolvers<void>();
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" }); response.write("{"); started.resolve();
    const timer = setInterval(() => response.write(" "), 10);
    response.on("close", () => { clearInterval(timer); closed.resolve(); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const controller = new AbortController(), reason = new Error("cancelled document read");
  let calls = 0;
  try {
    const pending = readDocument({ source: "notion", url: NOTION_URL }, { token: "fixture-token", signal: controller.signal,
      fetch: () => { calls++; return fetch(`http://127.0.0.1:${address.port}/`, { signal: controller.signal }); } });
    const rejected = assert.rejects(pending, error => error === reason);
    await started.promise; controller.abort(reason); await rejected; await closed.promise;
    assert.equal(calls, 1);
  } finally { controller.abort(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("a cancelled asynchronous document dispatch guard does not send a late request", { timeout: 10_000 }, async t => {
  const readDocument = documentReader(t);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
  const reason = new Error("guard cancelled"), calls: string[] = [];
  const pending = readDocument({ source: "notion", url: NOTION_URL }, { token: "fixture-token", signal: controller.signal,
    beforeDispatch: async () => { entered.resolve(); await release.promise; },
    fetch: async url => { calls.push(String(url)); return json(page()); } });
  const rejected = assert.rejects(pending, error => error === reason);
  try { await entered.promise; controller.abort(reason); await rejected; }
  finally { controller.abort(); release.resolve(); await Promise.allSettled([pending, rejected]); }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
});

test("document authority is rechecked before each API read and refusal stays distinct from network failure", async t => {
  const readDocument = documentReader(t);
  const reason = Object.assign(new Error("permission revoked"), { code: "actions.forbidden" });
  let calls = 0;
  await assert.rejects(readDocument({ source: "notion", url: NOTION_URL }, { token: "fixture-token",
    beforeDispatch: () => { if (calls) throw reason; },
    fetch: async () => { calls++; return json(page()); },
  }), error => error === reason);
  assert.equal(calls, 1);
});

test("Lark has a separate catalog credential and identity API", async t => {
  const spec = CATALOG_CONNECTORS.find((entry) => entry.id === "lark");
  assert.equal(spec?.permission_host, "open.larksuite.com");
  assert.equal(spec?.setup_links[0]?.url, "https://open.larksuite.com/app");
  const home = mkdtempSync(join(tmpdir(), "lark-account-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await startService(home, "lark");
  const requests = oauthNetwork(t, (url, init) => {
    assert.equal(new URL(url).origin, "https://open.larksuite.com");
    assert.deepEqual(JSON.parse(init.body), { app_id: "cli_lark", app_secret: "secret_lark" });
    return json({ code: 0, tenant_access_token: "lark-access" });
  });
  const result = await checkCandidateKey(home, { serviceId: "lark", token: "cli_lark:secret_lark" });
  assert.equal(result?.account?.login, "cli_lark");
  assert.deepEqual(requests, ["https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal"]);
});
