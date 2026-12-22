import "./fixtures/host-provisions.js";
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ClientRequest, type IncomingHttpHeaders, type IncomingMessage, type RequestOptions as HttpRequestOptions, type Server } from "node:http";
import type { RequestOptions as HttpsRequestOptions } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { listProviderModels } from "@molis-ai/molis-work-service-agent-host";
import { fetchModelList, modelListRequest, readModelListPage, type ModelListTransport } from "@molis-ai/molis-work-service-agent-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// ASC-56: the settings page asks a model service for its models (spec assistant-service-connections §13.2, PF-A04).

function fakeClientRequest(onEnd: (request: EventEmitter & { reusedSocket: boolean; destroy(error?: Error): void }) => void): ClientRequest {
  const req = Object.assign(new EventEmitter(), {
    reusedSocket: false,
    destroy(error?: Error) {
      if (error) queueMicrotask(() => req.emit("error", error));
    },
    end() { onEnd(req); },
  });
  return req as unknown as ClientRequest;
}

function fakeResponseMessage(statusCode: number, body: string | Buffer, headers: IncomingHttpHeaders = {}): IncomingMessage {
  const stream = Object.assign(new PassThrough(), { statusCode, headers, complete: true });
  queueMicrotask(() => stream.end(body));
  return stream as unknown as IncomingMessage;
}

test("list connection failures follow the cause code even when the diagnostic says the same thing", async () => {
  let code: string | undefined;
  const transport: ModelListTransport = {
    https: ((_options: HttpsRequestOptions) => fakeClientRequest(req => {
      queueMicrotask(() => req.emit("error", new TypeError("ECONNREFUSED", { cause: Object.assign(new Error("ECONNREFUSED"), { code }) })));
    })) as unknown as NonNullable<ModelListTransport["https"]>,
  };
  for (const [cause, reason, text_key] of [
    ["ENOTFOUND", "dns", "workbench.model-provider-setup.host-address-could-not-be-found-check-base"],
    ["ECONNREFUSED", "refused", "workbench.model-provider-setup.could-not-connect-nothing-listening-there-check-base"],
    [undefined, "unreachable", "workbench.model-provider-setup.could-not-connect-address-check-base-url-network"],
  ] as const) {
    code = cause;
    await assert.rejects(fetchModelList({ url: new URL("https://example.com"), headers: {} }, new AbortController().signal, async () => ["93.184.216.34"], transport),
      { code: "agent.model_list.unreachable", text_key, details: { reason } });
  }
});

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
};

test("Anthropic model listing keeps the gateway prefix and exactly one API version on every page", () => {
  for (const suffix of ["/v1", "/v1/", "/v1/messages", ""]) {
    const { url } = modelListRequest(`https://proxy.example/anthropic${suffix}`, "anthropic-messages", "", "next/id");
    assert.equal(url.pathname, "/anthropic/v1/models");
    assert.equal(url.searchParams.get("limit"), "1000");
    assert.equal(url.searchParams.get("after_id"), "next/id");
  }
});

test("ASC-56 每种格式按自己的地址和头要列表，读出去重、排序的模型名", async () => {
  const anthropic = modelListRequest("https://api.anthropic.com/", "anthropic-messages", "k-anthropic");
  assert.equal(anthropic.url.href, "https://api.anthropic.com/v1/models?limit=1000");
  assert.equal(anthropic.headers["x-api-key"], "k-anthropic");
  assert.equal(anthropic.headers["anthropic-version"], "2023-06-01");
  assert.equal("authorization" in anthropic.headers, false);
  const openai = modelListRequest("https://api.openai.com/v1", "openai-chat-completions", "k-openai");
  assert.equal(openai.url.href, "https://api.openai.com/v1/models");
  assert.equal(openai.headers.authorization, "Bearer k-openai");
  assert.equal("x-api-key" in openai.headers, false);
  for (const bad of ["http://example.com", "https://u:p@example.com", "https://example.com/?a=1", "not a url"]) {
    assert.throws(() => modelListRequest(bad, "anthropic-messages", "k"), (error: { code?: string }) => error.code === "agent.model_list.invalid_url");
  }
  assert.equal(modelListRequest("http://127.0.0.1:11434/v1", "openai-chat-completions", "k").url.href, "http://127.0.0.1:11434/v1/models");
  // BLIND-18 / D-30: a model served on this machine is asked without a key, and the request names none.
  assert.deepEqual(modelListRequest("http://127.0.0.1:11434/v1", "openai-chat-completions", "").headers, { accept: "application/json" });
  assert.equal("x-api-key" in modelListRequest("http://127.0.0.1:1234", "anthropic-messages", "").headers, false);

  const listed = await listProviderModels({ base_url: "https://example.com", api_format: "openai-chat-completions", api_key: "k" }, { send: async () => ({ status: 200, body: JSON.stringify({ data: [
    { id: "b-model", display_name: "B" }, { id: "a-model" }, { id: "b-model" }, { id: "" }, { id: 7 }, null, { id: "c", display_name: "c" },
  ] }) }) });
  assert.deepEqual(listed, [{ model_id: "a-model" }, { model_id: "b-model", display_name: "B" }, { model_id: "c" }]);
  assert.throws(() => readModelListPage("<html>"), (error: { code?: string }) => error.code === "agent.model_list.response_invalid");
  assert.throws(() => readModelListPage(JSON.stringify({ models: [] })), (error: { code?: string }) => error.code === "agent.model_list.response_invalid");

  const answers: Array<[number, string]> = [[401, "agent.model_list.key_rejected"], [403, "agent.model_list.key_rejected"], [404, "agent.model_list.unsupported"],
    [405, "agent.model_list.unsupported"], [429, "agent.model_list.rate_limited"], [500, "agent.model_list.provider_failed"], [302, "agent.model_list.provider_failed"]];
  for (const [status, code] of answers) {
    await assert.rejects(listProviderModels({ base_url: "https://example.com", api_format: "anthropic-messages", api_key: "secret-key-value" },
      { send: async () => ({ status, body: "" }) }), (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, code);
        assert.doesNotMatch(error.message, /secret-key-value/);
        if (status === 401 || status === 403) {
          assert.equal(error.text_key, "workbench.model-provider-list.service-rejected-api-key-status-check-key-correct");
          assert.deepEqual(error.text_args, { status });
          assert.deepEqual(error.details, { status });
        }
        return true;
      });
  }
});

test("ASC-56 服务分页时取完每一页，不设条数上限；没说还有下一页就不再取；游标指回已取过的页就报错", async () => {
  const ids = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({ id: `m-${String(from + index).padStart(4, "0")}`, display_name: `${"名".repeat(300)}${from + index}` }));
  const pages = [ids(0, 1000), ids(1000, 1000), ids(2000, 3)];
  const asked: URL[] = [];
  const listed = await listProviderModels({ base_url: "https://example.com", api_format: "anthropic-messages", api_key: "k" }, { send: async ({ url }) => {
    asked.push(url);
    const index = asked.length - 1, data = pages[index];
    return { status: 200, body: JSON.stringify({ data, has_more: index < pages.length - 1, first_id: data[0].id, last_id: data.at(-1)?.id }) };
  } });
  assert.deepEqual(asked.map((url) => url.searchParams.get("after_id")), [null, pages[0].at(-1)?.id, pages[1].at(-1)?.id]);
  assert.equal(listed.length, pages.flat().length, "every page's models come back, none dropped");
  assert.equal(listed.at(-1)?.model_id, pages[2].at(-1)?.id);
  assert.equal(listed[0].display_name, pages[0][0].display_name, "a provider's long display name comes back whole");

  // An OpenAI-style list pages with `after`, falling back to the last entry when the page names no `last_id`.
  const openaiAsked: URL[] = [];
  const openai = await listProviderModels({ base_url: "https://example.com/v1", api_format: "openai-chat-completions", api_key: "k" }, { send: async ({ url }) => {
    openaiAsked.push(url);
    return { status: 200, body: JSON.stringify(openaiAsked.length === 1 ? { data: [{ id: "x-1" }, { id: "x-2" }], has_more: true } : { data: [{ id: "x-3" }], has_more: false }) };
  } });
  assert.deepEqual(openaiAsked.map((url) => url.searchParams.get("after")), [null, "x-2"]);
  assert.deepEqual(openai.map((model) => model.model_id), ["x-1", "x-2", "x-3"]);

  // Looks like paging but is not: a `last_id` without `has_more: true` ends the list after one request.
  let sent = 0;
  await listProviderModels({ base_url: "https://example.com", api_format: "anthropic-messages", api_key: "k" }, { send: async () => {
    sent += 1;
    return { status: 200, body: JSON.stringify({ data: [{ id: "only" }], has_more: "true", last_id: "only" }) };
  } });
  assert.equal(sent, 1);

  // A cursor that points back at a page already asked for is a broken answer, not a reason to ask forever.
  await assert.rejects(listProviderModels({ base_url: "https://example.com", api_format: "anthropic-messages", api_key: "k" }, {
    send: async () => ({ status: 200, body: JSON.stringify({ data: [{ id: "loop" }], has_more: true, last_id: "loop" }) }),
  }), { code: "agent.model_list.response_invalid", text_key: "workbench.model-provider-list.error.paging", details: { reason: "paging" } });
  // A later page refused by the service is refused like the first.
  let call = 0;
  await assert.rejects(listProviderModels({ base_url: "https://example.com", api_format: "anthropic-messages", api_key: "k" }, {
    send: async () => (call += 1) === 1 ? { status: 200, body: JSON.stringify({ data: [{ id: "a" }], has_more: true, last_id: "a" }) } : { status: 429, body: "" },
  }), (error: { code?: string }) => error.code === "agent.model_list.rate_limited");
});

test("a slow provider list arrives intact, and a separate caller can cancel its own read", async t => {
  const elapsed = new AbortController(), person = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => elapsed.signal);
  let arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const server = createServer(async (_request, response) => {
    arrived.resolve();
    await release.promise;
    response.end(JSON.stringify({ data: [{ id: "late-model" }] }));
  });
  const base_url = await listen(server);
  t.after(() => { release.resolve(); server.closeAllConnections(); server.close(); });
  const input = { base_url, api_format: "openai-chat-completions" as const, api_key: "" };
  const late = listProviderModels(input);
  await arrived.promise;
  arrived = Promise.withResolvers<void>();
  const cancelled = listProviderModels(input, { signal: person.signal });
  await arrived.promise;
  const refused = assert.rejects(cancelled, { name: "AbortError" });
  person.abort();
  await refused;
  elapsed.abort();
  release.resolve();
  assert.deepEqual((await late).map(model => model.model_id), ["late-model"]);
});

test("ASC-56 设置页取模型：填的密钥、已存的连接都能取；已存密钥去它绑定的地址或本人在表单上改的地址，别处在用就拒；什么都不写", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "molis-model-list-"));
  const controlToken = "model-list-control-token-0123456789abcdef";
  const seen: Array<{ origin: string; url: string; headers: IncomingHttpHeaders }> = [];
  let answer: { status: number; body: string } = { status: 200, body: "" };
  const service = () => {
    const server = createServer((request, response) => {
      const address = server.address();
      seen.push({ origin: `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`, url: request.url ?? "", headers: request.headers });
      response.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body);
    });
    return server;
  };
  const first = service(), second = service();
  const web = createMolisWorkWebServer({ homeDirectory: path.join(root, "home"), controlToken });
  // A fresh made-up key per run: it is only ever compared, never a real credential.
  const secret = `model-list-test-${randomUUID()}`;
  try {
    const [serviceA, serviceB, origin] = [await listen(first), await listen(second), await listen(web)];
    const headers = (authorized = true) => ({ origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      ...(authorized ? { "x-molis-work-control-token": controlToken } : {}) });
    const ask = (body: unknown, authorized = true) => fetch(`${origin}/api/settings/models/listed/models`, { method: "POST", headers: headers(authorized), body: JSON.stringify(body) });
    answer = { status: 200, body: JSON.stringify({ data: [{ id: "model-b", display_name: "Model B" }, { id: "model-a" }] }) };

    // Without the page's token nothing is sent to the service.
    assert.equal((await ask({ base_url: serviceA, api_format: "anthropic-messages", api_key: secret }, false)).status, 403);
    assert.equal(seen.length, 0);

    // D0276: a list with no key or an unknown connection rejects without creating or changing the registry.
    const registryPath = path.join(root, "home", "home", "home.db");
    const registrySnapshot = () => existsSync(registryPath) ? readFileSync(registryPath) : null;
    const registryBefore = registrySnapshot();
    for (const form of [{ base_url: serviceA, api_format: "anthropic-messages" },
      { base_url: serviceA, api_format: "anthropic-messages", connection_id: "missing-connection" }]) {
      assert.equal((await ask(form)).status, 400);
      assert.equal(seen.length, 0, "a missing key never contacts a service");
      assert.deepEqual(registrySnapshot(), registryBefore, "a failed read never creates or changes the registry");
    }

    for (const form of [{ api_format: ["anthropic-messages"] }, { api_format: "openai-images" },
      { api_format: "openai-chat-completions", auth_mode: ["key"] }]) {
      assert.equal((await ask({ base_url: serviceA, api_key: secret, ...form })).status, 400);
      assert.equal(seen.length, 0, "invalid form values never reach the service");
      assert.deepEqual(registrySnapshot(), registryBefore);
    }

    // A typed key goes to the address on the form, in the format's own header.
    let response = await ask({ base_url: serviceA, api_format: "anthropic-messages", api_key: secret });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { models: [{ model_id: "model-a" }, { model_id: "model-b", display_name: "Model B" }] });
    assert.equal(seen.at(-1)?.url, "/v1/models?limit=1000");
    assert.equal(seen.at(-1)?.headers["x-api-key"], secret);
    response = await ask({ base_url: serviceA, api_format: "openai-chat-completions", api_key: secret });
    assert.equal(response.status, 200);
    assert.equal(seen.at(-1)?.url, "/models");
    assert.equal(seen.at(-1)?.headers.authorization, `Bearer ${secret}`);

    // Listing wrote nothing: no provider, no connection.
    const settings = async () => await (await fetch(`${origin}/api/settings/models`)).json() as { providers: unknown[] };
    const connections = async () => (await (await fetch(`${origin}/api/settings/connectors/connections`)).json() as { connections: unknown[] }).connections.length;
    assert.equal((await settings()).providers.length, 0);
    assert.equal(await connections(), 0);

    // Save the provider with its key: the key becomes a connection pinned to service A.
    const saved = await fetch(`${origin}/api/settings/models/listed`, { method: "POST", headers: headers(), body: JSON.stringify({
      display_name: "列表测试", base_url: serviceA, api_format: "anthropic-messages", enabled: true, prompt_cache: "off",
      models: [{ model_id: "model-a", enabled: true }], api_key: secret,
    }) });
    assert.equal(saved.status, 200);
    const pinned = await connections();
    assert.equal(pinned, 1);

    // The saved key, with nothing typed, goes to the address it is pinned to.
    const before = seen.length;
    response = await ask({ base_url: serviceA, api_format: "anthropic-messages" });
    assert.equal(response.status, 200);
    assert.equal(seen.length, before + 1);
    assert.equal(seen.at(-1)?.headers["x-api-key"], secret);

    // ...and to the address the person typed on the form, since saving would take the key there (user decision 108). Read-only.
    response = await ask({ base_url: serviceB, api_format: "anthropic-messages" });
    assert.equal(response.status, 200);
    assert.equal(seen.at(-1)?.origin, serviceB);
    assert.equal(seen.at(-1)?.headers["x-api-key"], secret);
    assert.equal(await connections(), pinned);

    // Once another provider uses the same key, it is refused before it is read: nothing more reaches service B.
    const [{ connection_id }] = (await (await fetch(`${origin}/api/settings/connectors/connections`)).json() as { connections: { connection_id: string }[] }).connections;
    const twin = await fetch(`${origin}/api/settings/models/twin`, { method: "POST", headers: headers(), body: JSON.stringify({
      display_name: "同一把密钥", base_url: serviceA, api_format: "anthropic-messages", enabled: true, prompt_cache: "off",
      models: [{ model_id: "model-a", enabled: true }], connection_id,
    }) });
    assert.equal(twin.status, 200);
    const reachedB = seen.filter((row) => row.origin === serviceB).length;
    response = await ask({ base_url: serviceB, api_format: "anthropic-messages" });
    assert.equal(response.status, 400);
    const refused = await response.text();
    const refusal = (text: string, code: string, text_key: string, text_args?: Record<string, string | number>) => {
      const body = JSON.parse(text);
      assert.deepEqual([body.code, body.text_key, body.text_args], [code, text_key, text_args]);
      assert.equal(body.error, resolveActionErrorText({ text_key, text_args }, "zh"));
    };
    refusal(refused, "model_provider.connection_pinned", "workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", { pinned: serviceA, origin: serviceB });
    assert.equal(refused.includes(secret), false);
    assert.equal(seen.filter((row) => row.origin === serviceB).length, reachedB);
    assert.equal(await connections(), pinned);

    // A typed key and a chosen connection together are refused. A short key is the service's to judge, not ours (113 asset ⑧).
    assert.equal((await ask({ base_url: serviceA, api_format: "anthropic-messages", api_key: secret, connection_id: "x" })).status, 400);
    assert.equal((await ask({ base_url: serviceA, api_format: "anthropic-messages", api_key: "short" })).status, 200);
    assert.equal(seen.at(-1)?.url, "/v1/models?limit=1000");
    assert.equal(seen.at(-1)?.headers["x-api-key"], "short");
    // A provider with nothing saved and nothing typed has no key to ask with.
    const unsaved = await fetch(`${origin}/api/settings/models/other/models`, { method: "POST", headers: headers(), body: JSON.stringify({ base_url: serviceA, api_format: "anthropic-messages" }) });
    assert.equal(unsaved.status, 400);
    refusal(await unsaved.text(), "model_provider.list_invalid", "workbench.model-provider-list.enter-api-key-choose-saved-connection");

    // Each refusal from the service is told in words the page shows, never with the key.
    for (const [status, key] of [
      [401, "workbench.model-provider-setup.service-rejected-api-key-status-check-key-correct"],
      [403, "workbench.model-provider-setup.service-rejected-api-key-status-check-key-correct"],
      [404, "workbench.model-provider-list.service-does-not-list-its-models-type-model"],
      [429, "workbench.model-provider-setup.service-says-there-too-many-requests-quota-used"],
      [503, "workbench.model-provider-list.service-did-not-return-model-list-status-try"],
    ] as const) {
      answer = { status, body: "{}" };
      response = await ask({ base_url: serviceA, api_format: "anthropic-messages", api_key: secret });
      assert.equal(response.status, 400);
      const text = await response.text();
      refusal(text, "model_provider.list_failed", key, status === 401 || status === 403 || status === 503 ? { status } : undefined);
      assert.equal(text.includes(secret), false);
    }
    answer = { status: 200, body: "<html>not json</html>" };
    response = await ask({ base_url: serviceA, api_format: "anthropic-messages", api_key: secret });
    refusal(await response.text(), "model_provider.list_failed", "workbench.model-provider-list.service-s-answer-not-model-list-check-base");
    // A service that is not there.
    await new Promise<void>((resolve) => second.close(() => resolve()));
    response = await ask({ base_url: serviceB, api_format: "openai-chat-completions", api_key: secret });
    assert.equal(response.status, 400);
    refusal(await response.text(), "model_provider.list_failed", "workbench.model-provider-setup.could-not-connect-nothing-listening-there-check-base");
    assert.equal(await connections(), pinned);
  } finally {
    for (const server of [first, second, web]) if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("discovery reads a streaming body past the old deadline and still stops on caller cancellation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const opened = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  let phase = 0;
  const server = createServer(async (_request, response) => {
    phase += 1;
    response.writeHead(200, { "content-type": "application/json" });
    if (phase === 1) {
      response.write('{"data":[');
      opened.resolve();
      await release.promise;
      response.end('{"id":"last"}]}');
    } else {
      response.write('{"data":[');
      reading.resolve();
    }
  });
  const base_url = await listen(server);
  t.after(() => { release.resolve(); server.closeAllConnections(); server.close(); });
  const ask = { base_url, api_format: "openai-chat-completions", api_key: "" } as const;
  const pending = listProviderModels(ask);
  await opened.promise;
  t.mock.timers.tick(60_000);
  release.resolve();
  assert.deepEqual(await pending, [{ model_id: "last" }]);

  const cancelled = new AbortController();
  const stopped = listProviderModels(ask, { signal: cancelled.signal });
  await reading.promise;
  const reason = new Error("closed settings");
  cancelled.abort(reason);
  await assert.rejects(stopped, error => error === reason);
});

test("model listing blocks metadata, private and ULA endpoints (C-04), allows loopback, and bounds pagination (R8 L5)", async () => {
  let transportCalls = 0;
  const respond = ((_options: HttpRequestOptions | HttpsRequestOptions, callback?: (response: IncomingMessage) => void) => {
    transportCalls += 1;
    return fakeClientRequest(() => {
      callback?.(fakeResponseMessage(200, JSON.stringify({ data: [{ id: "ok" }] })));
    });
  });
  const transport: ModelListTransport = {
    http: respond as unknown as NonNullable<ModelListTransport["http"]>,
    https: respond as unknown as NonNullable<ModelListTransport["https"]>,
  };
  for (const blocked of [
    "https://169.254.169.254/v1",
    "https://[fd20:ce::254]/v1",
    "https://[fd00::1]/v1",
    "https://10.0.0.1/v1",
    "https://192.168.1.1/v1",
    "https://[::ffff:169.254.169.254]/v1",
    "https://metadata.google.internal/v1",
    "https://198.18.0.1/v1",
  ]) {
    assert.throws(() => modelListRequest(blocked, "openai-chat-completions", "secret-key"),
      { code: "agent.model_list.invalid_url" }, blocked);
    await assert.rejects(fetchModelList({ url: new URL(blocked), headers: { authorization: "Bearer secret-key" } }, new AbortController().signal, undefined, transport),
      { code: "agent.model_list.invalid_url" }, blocked);
  }
  for (const resolved of [["169.254.169.254"], ["10.0.0.5"], ["fd20:ce::254"], []]) {
    await assert.rejects(
      fetchModelList({ url: new URL("https://rebind.example/v1/models"), headers: { authorization: "Bearer secret-key" } }, new AbortController().signal, async () => resolved, transport),
      { code: "agent.model_list.invalid_url" },
    );
  }
  await assert.rejects(
    fetchModelList({ url: new URL("http://localhost:11434/v1/models"), headers: {} }, new AbortController().signal, async () => ["169.254.169.254"], transport),
    { code: "agent.model_list.invalid_url" },
  );
  assert.equal(transportCalls, 0, "blocked SSRF targets never reach transport");

  // Local loopback models (IPv4, IPv6, localhost resolving to loopback) and public DNS answers remain allowed.
  await fetchModelList({ url: new URL("http://127.0.0.1:11434/v1/models"), headers: {} }, new AbortController().signal, undefined, transport);
  await fetchModelList({ url: new URL("http://[::1]:11434/v1/models"), headers: {} }, new AbortController().signal, undefined, transport);
  await fetchModelList({ url: new URL("http://localhost:11434/v1/models"), headers: {} }, new AbortController().signal, async () => ["127.0.0.1", "::1"], transport);
  await fetchModelList({ url: new URL("https://api.example/v1/models"), headers: {} }, new AbortController().signal, async () => ["93.184.216.34"], transport);
  assert.equal(transportCalls, 4);

  // R8 L5: pagination refuses past MAX_PAGES (100) and past MAX_MODELS (10,000) instead of looping forever.
  let pageCount = 0;
  await assert.rejects(listProviderModels({ base_url: "https://example.com", api_format: "openai-chat-completions", api_key: "k" }, {
    send: async () => {
      pageCount += 1;
      return { status: 200, body: JSON.stringify({ data: [{ id: `m-${pageCount}` }], has_more: pageCount < 250, last_id: `m-${pageCount}` }) };
    },
  }), { code: "agent.model_list.response_invalid", text_key: "workbench.model-provider-list.error.paging", details: { reason: "paging" } });
  assert.equal(pageCount, 100, "stops before sending page 101");

  let modelPage = 0;
  await assert.rejects(listProviderModels({ base_url: "https://example.com", api_format: "openai-chat-completions", api_key: "k" }, {
    send: async () => {
      const start = modelPage * 1000;
      modelPage += 1;
      const data = Array.from({ length: 1000 }, (_, index) => ({ id: `big-${start + index}` }));
      return { status: 200, body: JSON.stringify({ data, has_more: true, last_id: data.at(-1)!.id }) };
    },
  }), { code: "agent.model_list.response_invalid", text_key: "workbench.model-provider-list.model-list-service-too-large-type-model-name", details: { reason: "too_large" } });
  assert.equal(modelPage, 11, "refuses as soon as distinct model count exceeds 10,000");
});

test("C-04 S-10 fetchModelList pins lookup #1 IP, preserves TLS servername, refuses redirects, enforces 4 MiB body cap, and never re-queries DNS", async t => {
  // 1. HTTPS DNS-rebinding TOCTOU: resolveHost returns a public IP on call #1 and a metadata/loopback IP on call #2+.
  let httpsResolveCalls = 0;
  const rebindingResolve = async () => {
    httpsResolveCalls += 1;
    return httpsResolveCalls === 1 ? ["93.184.216.34"] : ["169.254.169.254", "127.0.0.1"];
  };
  const captured: HttpsRequestOptions[] = [];
  const spyTransport: ModelListTransport = {
    https: ((options: HttpsRequestOptions, callback?: (response: IncomingMessage) => void) => {
      captured.push(options);
      return fakeClientRequest(() => {
        callback?.(fakeResponseMessage(200, JSON.stringify({ data: [{ id: "pinned" }] })));
      });
    }) as unknown as NonNullable<ModelListTransport["https"]>,
  };
  const answer = await fetchModelList(
    { url: new URL("https://rebind.example/v1/models"), headers: { authorization: "Bearer secret-key" } },
    new AbortController().signal,
    rebindingResolve,
    spyTransport,
  );
  assert.equal(answer.status, 200);
  assert.equal(httpsResolveCalls, 1, "DNS resolver must be called exactly once");
  assert.equal(captured.length, 1);
  const httpsOptions = captured[0]!;
  assert.equal(httpsOptions.servername, "rebind.example", "HTTPS hostname request must pass TLS SNI servername");
  assert.equal((httpsOptions.agent as { keepAlive?: boolean }).keepAlive, false, "connections must never be pooled");
  assert.equal(typeof httpsOptions.lookup, "function", "request must provide a pinned lookup callback");

  // Invoke the pinned lookup in both `{ all: true }` and single-address modes: it must return lookup #1 IP and never re-query DNS.
  const lookup = httpsOptions.lookup as unknown as (
    host: string,
    opts: { all?: boolean } | undefined,
    cb: (error: Error | null, address: unknown, family?: number) => void,
  ) => void;
  const allRows = await new Promise<unknown>((resolve, reject) => {
    lookup("rebind.example", { all: true }, (error, rows) => error ? reject(error) : resolve(rows));
  });
  assert.deepEqual(allRows, [{ address: "93.184.216.34", family: 4 }]);
  const singleRow = await new Promise<[unknown, number | undefined]>((resolve, reject) => {
    lookup("rebind.example", undefined, (error, address, family) => error ? reject(error) : resolve([address, family]));
  });
  assert.deepEqual(singleRow, ["93.184.216.34", 4]);
  assert.equal(httpsResolveCalls, 1, "pinned lookup must never re-query DNS");

  // IP-literal HTTPS request omits TLS SNI servername per RFC 6066 and skips DNS resolution.
  let literalResolveCalls = 0;
  await fetchModelList(
    { url: new URL("https://93.184.216.34/v1/models"), headers: {} },
    new AbortController().signal,
    async () => { literalResolveCalls += 1; return ["127.0.0.1"]; },
    spyTransport,
  );
  assert.equal(literalResolveCalls, 0);
  assert.equal(captured[1]!.servername, undefined);

  // 2. Real local HTTP socket (no transport mock): loopback DNS-rebinding pins lookup #1, manual redirects never follow, and 4 MiB / gzip caps hold.
  let trapHits = 0;
  const trap = createServer((_req, res) => { trapHits += 1; res.writeHead(200).end("stolen"); });
  const trapOrigin = await listen(trap);
  t.after(() => { trap.closeAllConnections(); trap.close(); });

  const local = createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "local-pinned" }] }));
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: `${trapOrigin}/steal` }).end("redirecting");
      return;
    }
    if (req.url === "/gzip-ok") {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }).end(gzipSync(Buffer.from('{"data":[{"id":"gz-model"}]}')));
      return;
    }
    if (req.url === "/too-large") {
      res.writeHead(200, { "content-type": "application/json" }).end("a".repeat(4 * 1024 * 1024 + 64));
      return;
    }
    if (req.url === "/gzip-bomb") {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }).end(gzipSync(Buffer.alloc(4 * 1024 * 1024 + 64, "a")));
      return;
    }
    res.writeHead(404).end();
  });
  const localOrigin = await listen(local);
  const localPort = new URL(localOrigin).port;
  t.after(() => { local.closeAllConnections(); local.close(); });

  let loopbackResolveCalls = 0;
  const localAnswer = await fetchModelList(
    { url: new URL(`http://localhost:${localPort}/v1/models`), headers: { authorization: "Bearer secret-key" } },
    new AbortController().signal,
    async () => {
      loopbackResolveCalls += 1;
      return loopbackResolveCalls === 1 ? ["127.0.0.1"] : ["169.254.169.254"];
    },
  );
  assert.equal(loopbackResolveCalls, 1, "loopback socket request resolves DNS once and pins 127.0.0.1");
  assert.deepEqual(localAnswer, { status: 200, body: '{"data":[{"id":"local-pinned"}]}' });

  const redirected = await fetchModelList(
    { url: new URL(`${localOrigin}/redirect`), headers: { authorization: "Bearer secret-key" } },
    new AbortController().signal,
  );
  assert.deepEqual(redirected, { status: 302, body: "" });
  assert.equal(trapHits, 0, "302 redirect must never be followed");

  const gzipOk = await fetchModelList(
    { url: new URL(`${localOrigin}/gzip-ok`), headers: {} },
    new AbortController().signal,
  );
  assert.deepEqual(gzipOk, { status: 200, body: '{"data":[{"id":"gz-model"}]}' });

  for (const oversized of ["/too-large", "/gzip-bomb"]) {
    await assert.rejects(
      fetchModelList({ url: new URL(`${localOrigin}${oversized}`), headers: {} }, new AbortController().signal),
      { code: "agent.model_list.response_invalid", text_key: "workbench.model-provider-list.model-list-service-too-large-type-model-name", details: { reason: "too_large" } },
      oversized,
    );
  }
});
