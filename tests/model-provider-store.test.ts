import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { ModelProviderStore, createModelProviderTables, modelProvidersChanged, onModelProvidersChanged } from "@molis-ai/molis-work-service-models";
import { resolveModelPrice, type ModelSecretPort } from "@molis-ai/molis-work-service-models/testing";
import { UNMARKED_IMAGES } from "@molis-ai/molis-work-service-agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelRecord } from "@molis-ai/molis-work-contracts/services/models";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { KeychainUnavailableError } from "@molis-ai/molis-work-storage";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ISSUES_PLUGIN_ID, type Issue, type IssueListResult, type IssueNamed } from "@molis-ai/molis-work-plugin-issues";

import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { issueModel } from "./fixtures/issue-model.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

/** C6 的存储层：记录进目录库，密钥在服务连接里，记录只带连接的引用。 */

/** The key of a model-api connection, as the connection store keeps it. */
const REF = "connector-connection:11111111-1111-4111-8111-111111111111:token";

function secretsDouble(): ModelSecretPort & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return { entries, get(ref) { return entries.get(ref) ?? null; } };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "model-providers-"));
  const db = new DatabaseSync(join(directory, "catalog.db"));
  createModelProviderTables(db);
  const secrets = secretsDouble();
  return { directory, db, secrets, store: new ModelProviderStore({ db, secrets }) };
}

test("补单价与打开的模型表单相隔不到一毫秒也会改变版本", async () => {
  const item = await fixture();
  try {
    const store = new ModelProviderStore({ db: item.db, secrets: item.secrets, now: () => new Date("2026-12-19T10:00:00Z") });
    const model = { model_id: "example", enabled: true };
    const initial = store.upsert({ provider_id: "fast", display_name: "Fast", base_url: "https://example.com",
      api_format: "anthropic-messages", models: [model] });
    const priced = store.upsert({ ...initial, models: [{ ...model, price: { currency: "USD", input: 1, output: 2 } }] });
    assert.equal(priced.created_at, initial.created_at);
    assert.ok(priced.updated_at > initial.updated_at);
    assert.equal(store.get("fast")?.updated_at, priced.updated_at);
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("一家服务怎么读请求，只对试过的那个地址和格式算数；同一种协议的别家不带", async () => {
  const item = await fixture();
  try {
    item.secrets.entries.set(REF, "sk-example");
    const wireOf = (base_url: string, api_format: "openai-chat-completions" | "anthropic-messages") => {
      item.store.upsert({ provider_id: "one", display_name: "One", base_url, api_format, models: [{ model_id: "example", enabled: true }], credential_ref: REF });
      return item.store.resolveConfiguration({ provider_id: "one" })?.wire;
    };
    const known = { replay_reasoning: true };
    assert.deepEqual(wireOf("https://api.deepseek.com", "openai-chat-completions"), known);
    assert.deepEqual(wireOf("https://api.deepseek.com/", "openai-chat-completions"), known);
    assert.deepEqual(wireOf("https://api.deepseek.com/v1", "openai-chat-completions"), known);
    for (const [address, format] of [["https://api.deepseek.com/anthropic", "anthropic-messages"], ["https://api.deepseek.com.example.net", "openai-chat-completions"], ["https://gateway.example.com/v1", "openai-chat-completions"]] as const) {
      assert.equal(wireOf(address, format), undefined, address);
    }
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("密钥从不进表：行里只有一个指向密钥库的引用", async () => {
  const item = await fixture();
  try {
    item.secrets.entries.set(REF, "sk-super-secret-value");
    item.store.upsert({
      provider_id: "minimax",
      display_name: "minimax",
      base_url: "https://api.minimaxi.com/anthropic",
      api_format: "anthropic-messages",
      models: [{ model_id: "MiniMax-M3", enabled: true }],
      credential_ref: REF,
    });

    const rows = item.db.prepare("SELECT * FROM model_providers").all() as Array<Record<string, unknown>>;
    const dumped = JSON.stringify(rows);
    assert.equal(dumped.includes("sk-super-secret-value"), false, "整行序列化都不该出现密钥");
    assert.equal(rows[0]?.credential_ref, REF, "记录只带连接的引用");
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("编辑已绑定的模型供应商保留 Connector 引用，删除供应商也不删除共享密钥", async () => {
  const item = await fixture();
  try {
    const ref = REF;
    item.secrets.entries.set(ref, "shared-secret");
    item.store.upsert({ provider_id: "shared", display_name: "Shared", base_url: "https://models.example/v1",
      api_format: "openai-chat-completions", models: [{ model_id: "model-a", enabled: true }], credential_ref: ref });
    const edited = item.store.upsert({ provider_id: "shared", display_name: "Shared edited", base_url: "https://models.example/v2",
      api_format: "openai-chat-completions", models: [{ model_id: "model-b", enabled: true }] });
    assert.equal(edited.credential_ref, ref);
    assert.equal(item.store.resolveConfiguration({ provider_id: "shared" })?.api_key, "shared-secret");
    assert.equal(item.store.remove("shared"), true);
    assert.equal(item.store.get("shared"), null);
    assert.equal(item.secrets.get(ref), "shared-secret", "密钥属于连接，留在 Connectors 里");
    assert.equal(item.store.remove("shared"), false);
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("「有没有密钥」是问密钥库的，删掉密钥后状态立刻变", async () => {
  const item = await fixture();
  try {
    item.store.upsert({
      provider_id: "minimax", display_name: "minimax",
      base_url: "https://x.test", api_format: "anthropic-messages",
      models: [{ model_id: "m", enabled: true }], credential_ref: REF,
    });
    assert.equal(item.store.hasCredential("minimax"), false);
    assert.equal(item.store.health()[0]?.status, "needs-credential");

    item.secrets.entries.set(REF, "sk-1");
    assert.equal(item.store.hasCredential("minimax"), true);
    assert.equal(item.store.health()[0]?.status, "ready");

    item.secrets.entries.delete(REF);
    assert.equal(item.store.health()[0]?.status, "needs-credential", "记录没变，但状态必须跟着真实情况走");
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("配置解析宁可返回 null，也不给一个填不全的配置", async () => {
  const item = await fixture();
  try {
    assert.equal(item.store.resolveConfiguration({ provider_id: "minimax" }), null, "什么都没配时是 null");

    item.store.upsert({
      provider_id: "minimax", display_name: "minimax",
      base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
      models: [{ model_id: "MiniMax-M3", enabled: true }], credential_ref: REF,
    });
    assert.equal(item.store.resolveConfiguration({ provider_id: "minimax" }), null, "没密钥不算可用");

    item.secrets.entries.set(REF, "sk-1");
    const resolved = item.store.resolveConfiguration({ provider_id: "minimax" });
    assert.equal(resolved?.model.model_id, "MiniMax-M3");
    assert.equal(resolved?.api_key, "sk-1");
    assert.equal(resolved?.provider.api_format, "anthropic-messages");

    item.store.upsert({
      provider_id: "minimax", display_name: "minimax",
      base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
      enabled: false,
      models: [{ model_id: "MiniMax-M3", enabled: true }],
    });
    assert.equal(item.store.resolveConfiguration({ provider_id: "minimax" }), null, "关掉的供应商不参与");
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("不合法的 id、格式和空 Base URL 都被挡住", async () => {
  const item = await fixture();
  try {
    const base = { display_name: "x", base_url: "https://x.test", api_format: "anthropic-messages", credential_ref: REF } as const;
    // SYSERR-01: invalid provider configuration does not save or alter a provider.
    const before = item.store.list();
    assert.throws(() => item.store.upsert({ ...base, provider_id: "Bad Id" }),
      (error: unknown) => error instanceof ActionError && error.code === "model_provider.invalid" && error.text_key === "common.error.invalid");
    assert.throws(() => item.store.upsert({ ...base, provider_id: "ok", api_format: "grpc" as never }),
      (error: unknown) => error instanceof ActionError && error.code === "model_provider.invalid" && error.text_key === "common.error.invalid");
    assert.throws(() => item.store.upsert({ ...base, provider_id: "ok", base_url: "   " }),
      (error: unknown) => error instanceof ActionError && error.code === "model_provider.invalid" && error.text_key === "workbench.model-provider-list.base-url-must-be-full-address");
    assert.deepEqual(item.store.list(), before);
    const model_id = "namespace/".repeat(32) + "モデル";
    const saved = item.store.upsert({ ...base, provider_id: "long-id", models: [{ model_id, enabled: true }] });
    assert.equal(item.store.get(saved.provider_id)?.models[0]?.model_id, model_id);
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

// BLIND-16 / D-30: a provider is kept without a key (the page says it still needs one), and one reached without a key holds none.
test("BLIND-16 D-30 没有密钥也能保存；免密钥的供应商不留任何密钥引用", async () => {
  const item = await fixture();
  try {
    const base = { display_name: "x", base_url: "http://127.0.0.1:11434/v1", api_format: "openai-chat-completions", models: [{ model_id: "qwen3", enabled: true }] } as const;
    const pending = item.store.upsert({ ...base, provider_id: "pending" });
    assert.equal(pending.credential_ref, "");
    assert.equal(item.store.health().find(entry => entry.provider_id === "pending")?.status, "needs-credential");
    assert.equal(pending.prompt_cache, "best-effort", "D-53：没选就是上游默认的尽力缓存");
    const local = item.store.upsert({ ...base, provider_id: "ollama", auth_mode: "none", credential_ref: REF });
    assert.equal(local.auth_mode, "none");
    assert.equal(local.credential_ref, "", "免密钥的供应商不保存递来的密钥引用");
    assert.equal(item.store.resolveConfiguration({ provider_id: "ollama" })?.api_key, "");
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

// 75-A (decision 99 ⑥): the product's one price table is the person's model settings. A price is kept only whole, and a lookup never picks
// one of two prices or charges for a model on this machine.
test("75-A 单价只存完整的；查价只认设置里对得上且唯一的那个，本机免密钥的算免费", async () => {
  const item = await fixture();
  try {
    const base = { display_name: "x", api_format: "anthropic-messages", credential_ref: REF } as const;
    const price = { currency: "USD", input: 3, output: 15, cache_read: 0.3 };
    for (const bad of [{ ...price, currency: "usd" }, { ...price, input: -1 }, { currency: "USD", input: 3 }, { ...price, output: Number.NaN }, { ...price, note: "x" }]) {
      assert.throws(() => item.store.upsert({ ...base, provider_id: "bad", base_url: "https://a.test", models: [{ model_id: "m", enabled: true, price: bad as never }] }),
        (error: unknown) => error instanceof ActionError && error.code === "model_provider.invalid" && error.text_key === "workbench.model-provider-setup.error.model-price");
    }
    item.store.upsert({ ...base, provider_id: "a", base_url: "https://a.test/v1", models: [{ model_id: "m", enabled: true, price }, { model_id: "plain", enabled: true }] });
    item.store.upsert({ ...base, provider_id: "b", base_url: "https://b.test/v1", models: [{ model_id: "m", enabled: true, price: { ...price, input: 4 } }] });
    item.store.upsert({ display_name: "local", provider_id: "ollama", base_url: "http://127.0.0.1:11434/v1", api_format: "openai-chat-completions", auth_mode: "none",
      models: [{ model_id: "qwen3", enabled: true, price }] });
    item.store.upsert({ display_name: "remote", provider_id: "remote", base_url: "https://remote.test", api_format: "openai-chat-completions", auth_mode: "none",
      models: [{ model_id: "external", enabled: true }] });
    const providers = item.store.list(), anthropic = "anthropic-compatible";
    assert.deepEqual(item.store.get("a")?.models[0]?.price, price, "kept as written");
    assert.deepEqual(resolveModelPrice(providers, { protocol: anthropic, model: "m", origin: "https://a.test" }), { kind: "priced", price });
    assert.deepEqual(resolveModelPrice(providers, { protocol: anthropic, model: "m" }), { kind: "unknown" }, "two services, two prices: neither is picked");
    assert.deepEqual(resolveModelPrice(providers, { protocol: anthropic, model: "plain", origin: "https://a.test" }), { kind: "unpriced" });
    assert.deepEqual(resolveModelPrice(providers, { protocol: "openai-compatible", model: "external" }), { kind: "unpriced" });
    assert.deepEqual(resolveModelPrice(providers, { protocol: "openai-compatible", model: "qwen3" }), { kind: "local" }, "on this machine with no key: free, whatever was typed");
    assert.deepEqual(resolveModelPrice(providers, { protocol: "openai-compatible", model: "m" }), { kind: "unknown" }, "the same name in another protocol is another service");
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("重开数据库后供应商还在，Base URL 末尾斜杠已归一", async () => {
  const directory = await mkdtemp(join(tmpdir(), "model-providers-"));
  const path = join(directory, "catalog.db");
  try {
    const first = new DatabaseSync(path);
    createModelProviderTables(first);
    new ModelProviderStore({ db: first, secrets: secretsDouble() }).upsert({
      provider_id: "minimax", display_name: "minimax", credential_ref: REF,
      base_url: "https://api.minimaxi.com/anthropic///", api_format: "anthropic-messages",
      models: [{ model_id: "MiniMax-M3", context_tokens: 1_000_000, vision: true, enabled: true }],
    });
    first.close();

    const second = new DatabaseSync(path);
    const reopened = new ModelProviderStore({ db: second, secrets: secretsDouble() }).get("minimax");
    assert.equal(reopened?.base_url, "https://api.minimaxi.com/anthropic");
    assert.equal(reopened?.models[0]?.context_tokens, 1_000_000);
    assert.equal(reopened?.models[0]?.vision, true);
    second.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("设置里配好的模型，能变成 Runtime 的启动配置", async () => {
  const { prologueModelConfiguration } = await import("@molis-ai/molis-work-service-agent-host");
  const { createModelConfigurationPort } = await import("@molis-ai/molis-work-service-agent-host/testing");
  const item = await fixture();
  try {
    // 什么都没配时，端口返回 null —— adapter 会据此报 needs_setup，而不是拿空密钥去撞供应商
    const port = createModelConfigurationPort({ resolve: () => item.store.resolveConfiguration({ provider_id: "minimax" }) });
    assert.equal(await port(), null);

    item.store.upsert({
      provider_id: "minimax", display_name: "minimax",
      base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
      models: [{ model_id: "MiniMax-M3", enabled: true }], credential_ref: REF,
    });
    item.secrets.entries.set(REF, "sk-super-secret-value");

    const configuration = await port();
    // Prologue 的名字，不是设置页的名字。原来这里断言的是 `"anthropic-messages"`——
    // 我们自己的写法——所以它只证明了我们和自己一致，而对面从来不认这个名字。
    // 一一对应关系由 `tests/model-protocol-mapping.test.ts` 钉在 Prologue 的适配器表上。
    assert.equal(configuration?.protocol, "anthropic-compatible");
    assert.equal(configuration?.endpoint, "https://api.minimaxi.com/anthropic/v1/messages");
    assert.equal(configuration?.model, "MiniMax-M3");
    // 传出去的是引用，不是密钥本身
    assert.equal(configuration?.credential_ref, REF);
    assert.equal(JSON.stringify(configuration).includes("sk-super-secret-value"), false,
      "启动配置里绝不能出现密钥明文");

    assert.equal(prologueModelConfiguration(null), null);
  } finally {
    item.db.close();
    await rm(item.directory, { recursive: true, force: true });
  }
});


test("密钥库不可访问时保留供应商并明确不可用；移除供应商不碰密钥库", async () => {
  const item = await fixture();
  try {
    item.store.upsert({ provider_id: "locked", display_name: "Locked provider", base_url: "https://example.test", api_format: "anthropic-messages", credential_ref: REF });
    const unavailable = new ModelProviderStore({ db: item.db, secrets: { get() { throw new Error("keychain locked"); } } });
    assert.equal(unavailable.health()[0]?.status, "credential-unavailable");
    assert.equal(unavailable.health()[0]?.credential_status, "unavailable");
    assert.equal(unavailable.get("locked")?.display_name, "Locked provider");
    const stopped = new ModelProviderStore({ db: item.db, secrets: { get() { throw new KeychainUnavailableError(); } } });
    assert.equal(stopped.health()[0]?.status, "credential-unavailable");
    assert.equal(stopped.health()[0]!.detail, readWorkbenchText("workbench.model-provider-setup.error.keychain-stopped"));
    assert.equal(stopped.get("locked")?.credential_ref, REF);
    assert.equal(unavailable.remove("locked"), true, "密钥属于连接，移除供应商不用解锁密钥库");
    assert.equal(item.store.get("locked"), null);
  } finally { item.db.close(); await rm(item.directory, { recursive: true, force: true }); }
});

test("SLIM-11: ModelProviderStore unifies openai-images, gemini-images, typesafe, and keyless local providers without exposing secrets", async () => {
  const item = await fixture();
  try {
    const imageRef = "connector-connection:image-1:token";
    const tsRef = "connector-connection:typesafe-1:token";
    item.secrets.entries.set(imageRef, "sk-image-secret-value");
    item.secrets.entries.set(tsRef, "sk-typesafe-secret-value");

    const openaiImg = item.store.upsert({
      provider_id: "img-openai",
      display_name: "OpenAI Images",
      base_url: "https://api.openai.com/v1",
      api_format: "openai-images",
      credential_ref: imageRef,
      models: [{ model_id: "gpt-image-1", enabled: true }],
    });
    const geminiImg = item.store.upsert({
      provider_id: "img-gemini",
      display_name: "Gemini Images",
      base_url: "https://generativelanguage.googleapis.com/v1beta",
      api_format: "gemini-images",
      credential_ref: imageRef,
      models: [{ model_id: "imagen-3.0-generate-002", enabled: true }],
    });
    const typesafe = item.store.upsert({
      provider_id: "judgment-typesafe",
      display_name: "TypeSafe Judgment",
      base_url: "https://api.typesafe.example/v1",
      api_format: "typesafe",
      credential_ref: tsRef,
      models: [{ model_id: "typesafe-judge", enabled: true }],
    });
    const localOllama = item.store.upsert({
      provider_id: "local-ollama",
      display_name: "Local Ollama",
      base_url: "http://127.0.0.1:11434/v1",
      api_format: "openai-chat-completions",
      auth_mode: "none",
      models: [{ model_id: "llama3.2", enabled: true }],
    });

    assert.equal(openaiImg.api_format, "openai-images");
    assert.equal(geminiImg.api_format, "gemini-images");
    assert.equal(typesafe.api_format, "typesafe");
    assert.equal(localOllama.auth_mode, "none");
    assert.equal(localOllama.credential_ref, "");

    const all = item.store.list();
    assert.deepEqual(all.map(row => row.provider_id).sort(), ["img-gemini", "img-openai", "judgment-typesafe", "local-ollama"]);
    const health = item.store.health();
    assert.ok(health.every(row => row.status === "ready"), JSON.stringify(health));
    const serialized = JSON.stringify([all, health]);
    assert.equal(serialized.includes("sk-image-secret-value"), false, "C-02: image secret must not appear in store records or health");
    assert.equal(serialized.includes("sk-typesafe-secret-value"), false, "C-02: typesafe secret must not appear in store records or health");
  } finally { item.db.close(); await rm(item.directory, { recursive: true, force: true }); }
});

// Minimal valid 1x1 PNG data URL accepted by Issue image validation and vision intake.
const TINY_PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("SYS-12 ISSUE-54 /api/settings/models preserves all three image-capability states and Issue uses the saved declaration", { timeout: 60_000 }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "model-vision-")));
  const { requests, namings } = await issueModel(t, home);
  let baseUrl = "";
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const provider = catalog.models.get("issue-fixture")!;
    baseUrl = provider.base_url;
    catalog.models.upsert({ ...provider, models: provider.models.map(({ vision: _vision, ...model }) => model) });
  });
  const f = await serveHomeRuntime(t, { homeDirectory: home, completeText: undefined });
  await f.personal([builtinPluginUuid("issues")]);
  const issuesApi = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/${ISSUES_PLUGIN_ID}`;

  // Decision 51 ③: only "cannot read images" holds the screenshot back; unmarked sends it and tells the model to say so if it cannot see.
  const states = ["", "false", "true", ""] as const;
  let issues = 0;
  for (const [index, value] of states.entries()) {
    const last = index === states.length - 1;
    const modelPayload: Record<string, unknown> = {
      model_id: "fixture",
      enabled: true,
      ...(value === "" ? {} : { vision: value === "true" }),
    };
    const save = await f.request("/api/settings/models/issue-fixture", {
      method: "POST",
      body: {
        display_name: index === 0 ? "只修改供应商名称" : "Issue 本机测试",
        base_url: baseUrl,
        api_format: "anthropic-messages",
        enabled: true,
        models: [modelPayload],
      },
    });
    assert.equal(save.status, 200, await save.clone().text());
    const saved = await (await f.request("/api/settings/models")).json() as { providers: Array<{ provider_id: string; models: ModelRecord[] }> };
    const model = saved.providers.find(p => p.provider_id === "issue-fixture")!.models[0]!;
    assert.equal(model.vision, value === "" ? undefined : value === "true");
    assert.equal(Object.hasOwn(model, "vision"), value !== "", "saving an unrelated field must not turn an absent declaration into false");
    if (last) break; // The last change clears a previously saved true declaration.

    const draftId = randomUUID();
    const prep = await f.request(`${issuesApi}/prepare`, {
      method: "POST",
      body: { draft_id: draftId, description: "", images: [{ name: "shot.png", data_url: TINY_PNG_DATA_URL }] },
    });
    assert.equal(prep.status, 200, await prep.clone().text());
    const previousCalls = requests.length, previousNamings = namings.length;
    const namedResp = await f.request(`${issuesApi}/name-draft`, { method: "POST", body: { draft_id: draftId } });
    assert.equal(namedResp.status, 200, await namedResp.clone().text());
    const named = await namedResp.json() as IssueNamed;

    if (value !== "false") {
      assert.equal(named.status, "saved");
      issues++;
      assert.equal(namings.length, previousNamings + 1);
      assert.match(namings.at(-1)!, /"type":"image"/u, "the screenshot goes with the naming call unless the model is marked as not reading images");
      assert.equal(namings.at(-1)!.includes(UNMARKED_IMAGES.body), value === "", "only an unmarked model is told to say when it cannot see");
      const list = await (await f.request(`${issuesApi}/list`)).json() as IssueListResult;
      assert.equal(list.items.length, issues);
      const read = await (await f.request(`${issuesApi}/read?id=${encodeURIComponent(named.issue.id)}`)).json() as Issue;
      assert.equal(read.images.length, 1);
    } else {
      assert.equal(named.status, "needs_input");
      const question = shippedPagePack("issues", "zh").messages["issues.naming.screenshots-unread"];
      assert.ok(typeof question === "string" && question.trim().length > 0);
      assert.equal(named.question, question);
      assert.equal(namings.length, previousNamings, "model is not asked when marked vision:false with image-only input");
      assert.equal(requests.length, previousCalls);
      const list = await (await f.request(`${issuesApi}/list`)).json() as IssueListResult;
      assert.equal(list.items.length, issues, "nothing is saved when screenshot cannot be sent");
      const cancelled = await f.request(`${issuesApi}/cancel-capture`, { method: "POST", body: { draft_id: draftId } });
      assert.equal(cancelled.status, 200);
      assert.deepEqual(await cancelled.json(), { saved_id: null });
    }
  }
});

test("manual provider setup preserves every enabled model and its complete ID", async () => {
  const item = await fixture();
  try {
    const models = Array.from({ length: 201 }, (_, i) => ({ model_id: "model-" + i, enabled: true }));
    models[200]!.model_id = "extended/".repeat(25) + "tail";
    const provider = { provider_id: "many", display_name: "Many", base_url: "https://models.example", api_format: "openai-chat-completions", auth_mode: "none", models } as const;
    item.store.upsert(provider);
    assert.deepEqual(item.store.get("many")?.models, models);
    assert.equal(item.store.resolveConfiguration({ provider_id: "many", model_id: models[200]!.model_id })?.model.model_id, models[200]!.model_id);
    for (const invalid of [" ", models[200]!.model_id]) {
      assert.throws(() => item.store.upsert({ ...provider, models: [...models, { model_id: invalid, enabled: true }] }), { code: "model_provider.invalid" });
      assert.deepEqual(item.store.get("many")?.models, models);
    }
  } finally { item.db.close(); await rm(item.directory, { recursive: true, force: true }); }
});

test("onModelProvidersChanged returns an unsubscribe disposer and iterates a snapshot safely", () => {
  const seenA: string[] = [];
  const seenB: string[] = [];
  let stopA: () => void = () => {};
  stopA = onModelProvidersChanged(home => {
    seenA.push(home);
    stopA();
  });
  const stopB = onModelProvidersChanged(home => {
    seenB.push(home);
  });
  try {
    modelProvidersChanged("/home/one");
    modelProvidersChanged("/home/two");
    assert.deepEqual(seenA, ["/home/one"]);
    assert.deepEqual(seenB, ["/home/one", "/home/two"]);
  } finally {
    stopA();
    stopB();
  }
});
