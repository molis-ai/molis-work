import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// Exercise the production route, catalog lifetime and encrypted secret store.
test("模型设置经正式 HTTP 保存、验证、重开与隔离，凭据不返回给页面", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "molis-model-settings-"));
  const controlToken = "model-settings-control-token-0123456789abcdef";
  const servers: Server[] = [];
  async function start(home: string) {
    const server = createMolisWorkWebServer({ homeDirectory: path.join(root, home), controlToken });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return `http://127.0.0.1:${address.port}`;
  }
  const secret = "synthetic-model-settings-secret-12345";
  const record = { display_name: "测试模型", base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
    prompt_cache: "off", enabled: true, models: [{ model_id: "MiniMax-M3", enabled: true, context_tokens: 200000, max_output_tokens: 16384, compact_at_percent: 80, vision: true, thinking_off: true }] };
  try {
    let origin = await start("a");
    const setup = await (await fetch(origin + "/api/settings/models?setup=1")).json() as { templates: Array<{ template_id: string; fills_model: boolean }>; draft?: unknown };
    assert.equal(setup.templates.some(item => item.template_id === "deepseek" && item.fills_model && !("base_url" in item)), true);
    assert.equal(setup.draft, undefined);
    const drafted = await (await fetch(origin + "/api/settings/models?setup=1&template=deepseek")).json() as { draft: { template_id: string; provider: { base_url: string; models: Array<{ model_id: string; price?: unknown }> } } };
    assert.equal(drafted.draft.template_id, "deepseek");
    assert.equal(drafted.draft.provider.base_url, "https://api.deepseek.com");
    assert.equal(drafted.draft.provider.models[0]?.model_id, "deepseek-flash");
    assert.equal(JSON.stringify(drafted).includes("api_key"), false);
    assert.deepEqual(drafted.draft.provider.models[0]?.price, { currency: "CNY", input: 1, output: 4, cache_read: 0.02 });
    const mini = await (await fetch(origin + "/api/settings/models?setup=1&template=minimax")).json();
    assert.deepEqual(mini.draft.provider.models[0].price, { currency: "CNY", input: 2.1, output: 8.4, cache_read: 0.42 });
    const mutate = (body: unknown, method = "POST", authorized = true) => fetch(origin + "/api/settings/models/minimax", {
      method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        ...(authorized ? { "x-molis-work-control-token": controlToken } : {}) },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal((await mutate(record, "POST", false)).status, 403);
    assert.equal((await mutate({ ...record, base_url: "https://username:password@example.com" })).status, 400);
    const inline = await mutate({ ...record, api_key: secret });
    assert.equal(inline.status, 200);
    assert.equal((await inline.text()).includes(secret), false);
    assert.equal((await (await fetch(origin + "/api/settings/models")).json()).health[0].status, "ready");
    const created = await fetch(origin + "/api/settings/connectors/connections", {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
        "x-molis-work-control-token": controlToken },
      body: JSON.stringify({ service_id: "model-api", display_name: "模型测试账号", token: secret }),
    });
    assert.equal(created.status, 201);
    const connection = (await created.json() as { connection: { connection_id: string } }).connection;
    let response = await mutate({ ...record, connection_id: connection.connection_id });
    assert.equal(response.status, 200);
    assert.equal((await response.text()).includes(secret), false);
    response = await mutate({ ...record, display_name: "重新命名" });
    assert.equal(response.status, 200);
    // The person moves the address on the page: the saved key follows it, nothing else uses it (user decision 108); moving back takes it back.
    assert.equal((await mutate({ ...record, display_name: "重新命名", base_url: "https://other.example/v1" })).status, 200);
    assert.equal((await mutate({ ...record, display_name: "重新命名" })).status, 200);
    // Saving a normal form keeps the price, including a zero tier. Leaving it out clears it again.
    const price = { currency: "USD", input: 1.5, output: 9, cache_read: 0, cache_write: 1.75 };
    const priced = { ...record, display_name: "重新命名", models: [{ ...record.models[0], price }] };
    const choices = async () => (await fetch(origin + "/api/settings/models?prices=1")).json();
    const fill = (choice: object, rate: object) => fetch(origin + "/api/settings/models/minimax/price", {
      method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
      body: JSON.stringify({ ...choice, price: rate }),
    });
    const [first] = await choices();
    assert.equal("credential_ref" in first || "base_url" in first, false);
    assert.equal((await mutate(priced)).status, 200);
    assert.deepEqual((await choices())[0].price, price);
    assert.equal((await mutate({ ...priced, models: [{ ...record.models[0], price: { ...price, cache_read: -1 } }] })).status, 400);
    assert.equal((await fill(first, { ...price, input: 4 })).status, 400);
    assert.deepEqual((await choices())[0].price, price);
    assert.equal((await mutate({ ...record, display_name: "重新命名" })).status, 200);
    const [blank] = await choices();
    assert.equal(blank.price, undefined);
    assert.equal((await fill(blank, { ...price, input: null })).status, 400);
    assert.equal((await fill({ ...blank, updated_at: "old" }, price)).status, 400);
    assert.equal((await fill(blank, price)).status, 200);
    assert.equal((await mutate({ ...record, expected_updated_at: first.updated_at })).status, 400, "an older form cannot silently erase the price");
    assert.equal((await mutate({ expected_updated_at: blank.updated_at }, "DELETE")).status, 400, "an older form cannot remove a newly priced provider");
    assert.equal((await mutate({ expected_updated_at: null }, "DELETE")).status, 400);
    assert.deepEqual((await choices())[0].price, price);
    const beforeRestart = await (await fetch(origin + "/api/settings/models")).json();
    assert.equal(beforeRestart.health[0].status, "ready");
    assert.equal(beforeRestart.providers[0].models[0].context_tokens, 200000);
    assert.equal(beforeRestart.providers[0].models[0].max_output_tokens, 16384);
    assert.equal(beforeRestart.providers[0].models[0].compact_at_percent, 80);
    assert.equal(beforeRestart.providers[0].models[0].thinking_off, true);
    assert.equal((await mutate({ ...record, models: [{ ...record.models[0], thinking_off: "yes" }] })).status, 400);
    for (const compact_at_percent of [0, 96, 50.5, "80"]) {
      assert.equal((await mutate({ ...record, models: [{ ...record.models[0], compact_at_percent }] })).status, 400, `${compact_at_percent} is refused`);
    }
    for (const max_output_tokens of [0, -1, 16.5, "16384"]) {
      assert.equal((await mutate({ ...record, models: [{ ...record.models[0], max_output_tokens }] })).status, 400, `max_output_tokens=${max_output_tokens} is refused`);
    }
    assert.equal(beforeRestart.providers[0].base_url, record.base_url);
    const list = await (await fetch(origin + "/settings/models")).text();
    assert.match(list, /data-model-provider="minimax"/);
    assert.ok(list.includes("重新命名") && list.includes("MiniMax-M3"));
    assert.equal(list.includes(secret), false);
    const html = await (await fetch(origin + "/settings/models?provider=minimax")).text();
    assert.ok(html.includes("data-model-save") && html.includes("重新命名"));
    assert.equal(html.includes(secret), false);
    assert.equal((await readFile(path.join(root, "a/security/secrets.json"), "utf8")).includes(secret), false);
    await new Promise<void>((resolve) => servers[0]!.close(() => resolve()));
    origin = await start("a");
    const reopened = await (await fetch(origin + "/api/settings/models")).json();
    assert.equal(reopened.health[0].status, "ready");
    assert.equal(reopened.providers[0].display_name, "重新命名");
    assert.deepEqual(reopened.providers[0].models[0].price, price);
    const otherOrigin = await start("b");
    assert.deepEqual((await (await fetch(otherOrigin + "/api/settings/models")).json()).providers, []);
    assert.equal((await mutate({ expected_updated_at: reopened.providers[0].updated_at }, "DELETE")).status, 200);
    const undo = { ...priced, expected_updated_at: null };
    assert.equal((await mutate(undo)).status, 200);
    assert.deepEqual((await choices())[0].price, price);
    assert.equal((await mutate(null, "DELETE")).status, 200);
    assert.equal((await mutate({ ...record, display_name: "重建的服务商" })).status, 200);
    assert.equal((await mutate(undo)).status, 400, "undo cannot replace another provider created under the same ID");
    const replacement = (await (await fetch(origin + "/api/settings/models")).json()).providers[0];
    assert.equal(replacement.display_name, "重建的服务商");
    assert.equal(replacement.models[0].price, undefined);
    assert.equal((await mutate(null, "DELETE")).status, 200);
    assert.deepEqual((await (await fetch(origin + "/api/settings/models")).json()).providers, []);
  } finally {
    await Promise.all(servers.filter((server) => server.listening).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    await rm(root, { recursive: true, force: true });
  }
});

test("PR-08 / P0-14: model settings write routes refuse revoked account authority via webEffectControl", async () => {
  const { handleModelSettingsHttp } = await import("../apps/local-host/dist/web-model-settings.js");
  const { ActionError } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const { Readable } = await import("node:stream");
  const { ServerResponse } = await import("node:http");
  const { IncomingMessage } = await import("node:http");
  let revoked = false;
  let wrote = 0;
  const withCatalog = async <T>(_opts: unknown, fn: (catalog: never) => T | Promise<T>) => {
    wrote += 1;
    return fn({} as never);
  };
  const makeReq = (method: string, urlPath: string, body: unknown) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method,
      url: urlPath,
      headers: { "content-type": "application/json" },
      aborted: false,
    }) as unknown as InstanceType<typeof IncomingMessage>;
    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      chunks.push(Buffer.from(chunk as string | Buffer));
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;
    const origEnd = res.end.bind(res);
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk) chunks.push(Buffer.from(chunk as string | Buffer));
      return (origEnd as (...args: unknown[]) => InstanceType<typeof ServerResponse>)(chunk, ...rest);
    }) as typeof res.end;
    return { req, res, bodyText: () => Buffer.concat(chunks).toString("utf8") };
  };
  revoked = true;
  for (const [method, urlPath, body] of [
    ["DELETE", "/api/settings/models/minimax", { expected_updated_at: "x" }],
    ["POST", "/api/settings/models/minimax", { display_name: "x", base_url: "https://example.com", api_format: "openai-chat", enabled: true, models: [] }],
    ["POST", "/api/settings/models/minimax/test", { model_id: "m" }],
    ["POST", "/api/settings/models/minimax/price", { model_id: "m", protocol: "openai-chat", updated_at: "u", price: { currency: "USD", input: 1, output: 1 } }],
  ] as const) {
    const { req, res } = makeReq(method, urlPath, body);
    const handled = await handleModelSettingsHttp(req, res, new URL(`http://127.0.0.1${urlPath}`), withCatalog, undefined, {
      assertAccountCurrent: () => {
        if (revoked) throw new ActionError("space.changed", "ACCOUNT_CHANGED", { kind: "forbidden", text_key: "common.error.forbidden" });
      },
    });
    assert.equal(handled, true);
    assert.equal(res.statusCode, 403, `${method} ${urlPath} should refuse revoked account`);
  }
  assert.equal(wrote, 0, "revoked account must never touch catalog");
});
