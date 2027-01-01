import "./fixtures/own-home.js";
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { isImageModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { type HostTextOptions } from "@molis-ai/molis-work-service-models";
import { hostCompleteText, MINIMAX_ANTHROPIC_BASE_URL, MODEL_PROVIDER_TEMPLATES, modelProviderTemplate } from "@molis-ai/molis-work-service-models/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { storedSecretRefs } from "./fixtures/secret-refs.js";

/**
 * First-time model setup, through the production routes: the templates the settings page offers, and the one connectivity
 * check a save runs. The provider is a stand-in on 127.0.0.1 that the Host's real check (the Prologue path a Run takes)
 * talks to; nothing here reaches the internet.
 */

const controlToken = "model-first-setup-control-token-0123456789abcdef";
const goodKey = "stand-in-good-key-0123456789";
const wrongKey = "stand-in-wrong-key-0123456789";

interface SettingsList { providers: { provider_id: string; display_name: string; models: { model_id: string }[] }[];
  health: { provider_id: string; status: string; last_check?: { at: string; outcome: string; code?: string; current: boolean } }[] }

function refusal(body: Record<string, unknown>, code: string, text_key: string, text_args?: Record<string, string | number>) {
  assert.deepEqual([body.code, body.text_key, body.text_args], [code, text_key, text_args]);
  assert.equal(body.error, resolveActionErrorText({ text_key, text_args }, "zh"));
}

async function withHost(run: (host: {
  origin: string;
  root: string;
  html(search: string, locale?: string): Promise<string>;
  save(id: string, body: Record<string, unknown>): Promise<{ status: number; text: string; json: Record<string, unknown> }>;
  providers(): Promise<SettingsList>;
  connections(): Promise<{ connection_id: string }[]>;
}) => Promise<void>, prepareHome?: (home: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "molis-first-model-"));
  let server: Server | undefined;
  try {
    await prepareHome?.(path.join(root, "home"));
    const started = createMolisWorkWebServer({ homeDirectory: path.join(root, "home"), controlToken });
    server = started;
    await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    await run({
      origin, root,
      html: async (search, locale) => (await fetch(`${origin}/settings/models${search}`, { headers: locale ? { cookie: `molis_work_locale=${locale}` } : {} })).text(),
      save: async (id, body) => {
        const response = await fetch(`${origin}/api/settings/models/${id}`, {
          method: "POST",
          headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, text, json: JSON.parse(text) as Record<string, unknown> };
      },
      providers: async () => (await (await fetch(`${origin}/api/settings/models`)).json()) as SettingsList,
      connections: async () => ((await (await fetch(`${origin}/api/settings/connectors/connections?service_id=model-api`)).json()) as { connections: { connection_id: string }[] }).connections,
    });
  } finally {
    if (server) await new Promise<void>((resolve) => { server!.close(() => resolve()); server!.closeAllConnections(); });
    await rm(root, { recursive: true, force: true });
  }
}

const form = (baseUrl: string, models: { model_id: string; enabled: boolean }[], extra: Record<string, unknown> = {}) => ({
  display_name: "测试供应商", base_url: baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off", models, ...extra,
});

test("没有模型时设置页给出一键模板；模板只预填地址、格式和稳定的模型名，不带密钥", async () => {
  await withHost(async ({ html }) => {
    const empty = await html("");
    for (const template of MODEL_PROVIDER_TEMPLATES) assert.match(empty, new RegExp(`data-model-template="${template.template_id}"`), template.template_id);
    assert.equal((empty.match(/data-model-template=/g) ?? []).length, MODEL_PROVIDER_TEMPLATES.length, "每个模板一个按钮，没有别的");
    for (const template of MODEL_PROVIDER_TEMPLATES) if (template.base_url !== "") assert.ok(!empty.includes(new URL(template.base_url).host), `${template.template_id}: 页面数据只带显示名，厂商地址留在宿主`);
    assert.match(empty, /data-model-add-provider/, "空状态下仍可以手填一个");
    for (const label of ["云端供应商", "本机模型", "兼容接口", "生图服务", "手动配置"]) assert.ok(empty.includes(label), label);
    assert.doesNotMatch(empty, /data-model-detail=|data-model-provider-remove/, "选择供应商前没有正在编辑的表单");
    assert.ok(MODEL_PROVIDER_TEMPLATES.some((t) => t.api_format === "anthropic-messages") && MODEL_PROVIDER_TEMPLATES.some((t) => t.api_format === "openai-chat-completions"), "Prologue 支持的两种格式都有模板");
    // 模板只写供应商现行文档列出的名字和地址：停用的名字在一键流程里要到保存时才被发现，太晚。
    const retired = new Set(["deepseek-chat", "deepseek-reasoner"]);
    for (const template of MODEL_PROVIDER_TEMPLATES) {
      for (const { model_id: id } of template.models) assert.ok(!retired.has(id), `${template.template_id}: ${id} 已被供应商停用`);
      // A model served on this machine is the one plain-HTTP, keyless address (BLIND-18, D-30); every other is HTTPS.
      assert.match(template.base_url, template.auth_mode === "none" ? /^http:\/\/127\.0\.0\.1:\d+\/v1$/ : /^(https:\/\/[^/]+(\/.*[^/])?)?$/, `${template.template_id}: https（本机免密钥为回环 http），末尾没有斜杠`);
    }
    assert.equal(modelProviderTemplate("minimax")?.base_url, "https://api.minimax.cn/anthropic", "MiniMax 国内端点按它自己现行文档写");
    // 预填的模型名只有供应商文档当作现行名字列出的才留（2026-10-09 核对）：通义千问的文档只把 qwen-plus 当示例和系列名，
    // 现行列表是带版本号的名字，所以那一行留空让人填。新增一个预填名要先对照文档，再改这张表。
    assert.deepEqual(Object.fromEntries(MODEL_PROVIDER_TEMPLATES.filter((t) => t.models.length > 0).map((t) => [t.template_id, t.models.map((m) => [m.model_id, m.context_tokens])])),
      { deepseek: [["deepseek-flash", 1_000_000]], minimax: [["MiniMax-M3", 512_000]],
        "openai-images": [["gpt-image-1.5", undefined]], "gemini-images": [["gemini-3.1-flash-image", undefined]] });

    const deepseek = await html("?new=1&template=deepseek");
    assert.match(deepseek, /data-model-base-url="deepseek-[0-9a-f]{8}"/, "模板每次换一个新 id，选两次不会覆盖已有的供应商");
    assert.match(deepseek, /value="https:\/\/api\.deepseek\.com"/);
    assert.match(deepseek, /value="openai-chat-completions" selected/);
    assert.match(deepseek, /data-model-id value="deepseek-flash"/);
    assert.match(deepseek, /data-model-no-thinking checked/, "DeepSeek thinks unless told not to, so its template says it can be told");
    assert.match(deepseek, /aria-pressed="true"[^>]*data-model-template="deepseek"/, "选中的模板亮着");
    assert.equal((deepseek.match(/aria-pressed="true"[^>]*data-model-template=/g) ?? []).length, 1);
    assert.match(deepseek, /仍需填写 API Key。/);
    assert.doesNotMatch(deepseek, /type="password"[^>]*value=/, "密钥框是空的");
    const again = await html("?new=1&template=deepseek");
    assert.notEqual(deepseek.match(/data-model-base-url="([^"]+)"/)?.[1], again.match(/data-model-base-url="([^"]+)"/)?.[1]);

    const anthropic = await html("?new=1&template=anthropic");
    assert.match(anthropic, /href="https:\/\/console\.anthropic\.com\/settings\/keys" target="_blank" rel="noopener noreferrer"/);
    const openai = await html("?new=1&template=openai");
    assert.match(openai, /href="https:\/\/platform\.openai\.com\/api-keys" target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(openai, /console\.anthropic\.com\/settings\/keys/);
    assert.match(anthropic, /value="anthropic-messages" selected/);
    assert.match(anthropic, /data-model-id value=""/, "没有稳定模型名的模板留一行空的，让缺的东西看得见");
    assert.match(anthropic, /仍需填写 API Key 和模型 ID。/);

    const generic = await html("?new=1&template=openai-compatible");
    assert.doesNotMatch(generic, /data-model-key-page/);
    assert.match(generic, /value="" data-model-base-url="openai-compatible-[0-9a-f]{8}"/, "通用格式不带地址");
    assert.match(generic, /仍需填写 Base URL、API Key 和模型 ID。/);

    const unknown = await html("?new=1&template=nope");
    assert.doesNotMatch(unknown, /aria-pressed="true"[^>]*data-model-template=/, "不认识的模板按空白表单打开，不报错");
    assert.match(unknown, /data-model-base-url="custom-/);

    const english = await html("?new=1&template=deepseek", "en");
    assert.match(english, /address, format and model are filled in\. Still needed: API key\./);
    assert.match(english, /Start from a common provider/);
  });
});

test("设置页的「生图」一行：没有时给出添加，存好带密钥的生图服务就用它，没有密钥的不算", async () => {
  await withHost(async ({ html, save }) => {
    assert.equal((await save("text-fixture", form("https://text.example.com/v1", [{ model_id: "text-1", enabled: true }], { api_key: goodKey }))).status, 200);
    assert.match(await html(""), /data-model-choose="image"/);
    const image = { api_format: "openai-images", display_name: "生图甲" }, models = [{ model_id: "draw-1", enabled: true }];
    assert.equal((await save("image-keyless", form("https://images.example.com/v1", models, image))).status, 200);
    assert.doesNotMatch(await html(""), /data-model-image-choice/);
    assert.equal((await save("image-fixture", form("https://images.example.com/v1", models, { ...image, api_key: goodKey }))).status, 200);
    const page = await html("");
    assert.match(page, /data-model-image-choice[^>]*>\s*<option value="[^"]*image-fixture[^"]*" selected>生图甲 · draw-1/);
    assert.doesNotMatch(page, /<option value="[^"]*image-keyless/);
    assert.doesNotMatch(page.slice(page.indexOf("data-model-default-choice"), page.indexOf("data-model-image")), /draw-1/, "a text use never offers an image model");
  });
});

test("MiniMax 在设置页的模板和开发环境的默认是同一个国内地址", async () => {
  await withHost(async ({ html }) => {
    const page = await html("?new=1&template=minimax");
    const templateAddress = /value="([^"]*)" data-model-base-url="minimax-[0-9a-f]{8}"/.exec(page)?.[1];
    assert.ok(templateAddress, "the MiniMax template pre-fills an address");
    type Resolver = NonNullable<HostTextOptions["resolveInference"]>;
    const seen: string[] = [];
    const resolveInference: Resolver = async () => ({ completeTextResult: async (input: { endpoint: string; model: string }) => {
      seen.push(input.endpoint);
      return { value: "ok", configuredModel: input.model, state: "completed", run_ref: { kind: "run", id: "fixture", revision: 1 }, reportedModels: [], usage: [] };
    } }) as unknown as Awaited<ReturnType<Resolver>>;
    const complete = hostCompleteText({ env: { MINIMAX_API_KEY: "dev-environment-fixture-key" }, resolveInference });
    assert.ok(complete, "MINIMAX_API_KEY alone configures MiniMax for development");
    assert.equal(await complete("prompt"), "ok");
    assert.deepEqual(seen, [`${templateAddress}/v1/messages`], "one address for MiniMax, whether the person starts from the template or a developer sets the environment key");
  });
});

test("the network reference (NETWORK.md) names the development default address the code reads", async () => {
  // The page lists where Molis Work connects; the MINIMAX_API_KEY development default is one entry, so its text follows the address.
  for (const file of ["NETWORK.md"]) {
    const text = await readFile(new URL(`../docs/platform/${file}`, import.meta.url), "utf8");
    const line = text.split("\n").find((candidate) => candidate.includes("MINIMAX_API_KEY"));
    assert.ok(line, `${file} names the MINIMAX_API_KEY development path`);
    assert.ok(line.includes(MINIMAX_ANTHROPIC_BASE_URL), `${file}: the development default address must read ${MINIMAX_ANTHROPIC_BASE_URL}, the constant both the settings template and the environment path read`);
  }
});

test("每个模板都是一份存得下的供应商配置", async () => {
  await withHost(async ({ save, providers }) => {
    for (const template of MODEL_PROVIDER_TEMPLATES) {
      assert.equal(modelProviderTemplate(template.template_id), template);
      assert.match(template.template_id, /^[a-z][a-z0-9-]*$/);
      assert.ok(template.base_url === "" || template.base_url.startsWith("https://") || template.auth_mode === "none", `${template.template_id}：只用 HTTPS 地址`);
      if (template.base_url === "") continue;
      const saved = await save(`${template.template_id}-fixture`, form(template.base_url, template.models.map((model) => ({ ...model, enabled: true })), {
        api_format: template.api_format, ...(template.auth_mode === "none" ? { auth_mode: "none" } : { api_key: "template-fixture-key-0123456789" }),
      }));
      assert.equal(saved.status, 200, `${template.template_id}：${saved.text}`);
    }
    const named = MODEL_PROVIDER_TEMPLATES.filter((t) => t.base_url !== "");
    assert.equal((await providers()).providers.length, named.length);
    assert.equal(new Set(MODEL_PROVIDER_TEMPLATES.map((t) => t.template_id)).size, MODEL_PROVIDER_TEMPLATES.length, "模板 id 不重复");
    // A maker's text and image models may stand at one address; within one kind an address has one template.
    assert.equal(new Set(named.map((t) => `${isImageModelApiFormat(t.api_format)} ${t.base_url}`)).size, named.length, "一个地址一个模板");
  });
});

test("保存时检查连接：没通过什么都不留；通过才保存，并告诉页面这是第一个能用的模型", async () => {
  const standIn = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ save, providers, connections, root }) => {
      const models = [{ model_id: "stand-in-model", enabled: true }];
      // The key the provider rejects: a reason the person can act on, and nothing saved as working.
      const failed = await save("first", form(standIn.baseUrl, models, { api_key: wrongKey, check_connection: true }));
      assert.equal(failed.status, 400);
      refusal(failed.json, "model_provider.key_rejected", "workbench.model-provider-setup.error.save-key", { status: 401 });
      assert.equal(failed.text.includes(wrongKey), false, "错误里不带密钥");
      assert.deepEqual((await providers()).providers, [], "供应商没有保存");
      assert.deepEqual(await connections(), [], "输入的密钥没有变成连接");
      const secretsFile = path.join(root, "home/security/secrets.json");
      assert.equal((await readFile(secretsFile, "utf8").catch(() => "")).includes(wrongKey), false, "密钥没有落到密钥库");
      assert.equal(standIn.requests.length, 1, "只检查一次");
      assert.equal(standIn.requests[0]!.model, "stand-in-model");
      assert.equal(standIn.requests[0]!.offeredKey, wrongKey, "检查用的就是输入框里的密钥");

      // The right key: saved, and this is the first provider that can run.
      const passed = await save("first", form(standIn.baseUrl, models, { api_key: goodKey, check_connection: true }));
      assert.equal(passed.status, 200, passed.text);
      assert.equal(passed.json.checked, true);
      assert.equal(passed.json.first_model_ready, true);
      assert.equal(passed.text.includes(goodKey), false, "响应里不带密钥");
      const saved = await providers();
      assert.equal(saved.health.find((entry) => entry.provider_id === "first")?.status, "ready");
      assert.equal((await connections()).length, 1);
      assert.equal(standIn.requests.length, 2);

      // A second provider is not "the first": the page does not take anyone anywhere.
      const second = await save("second", form(standIn.baseUrl, models, { api_key: goodKey, check_connection: true }));
      assert.equal(second.status, 200, second.text);
      assert.equal(second.json.first_model_ready, false);
      assert.equal(second.json.checked, true);
    });
  } finally { await standIn.close(); }
});

test("检查只在到达供应商的方式变了的时候做：改名、关掉一个模型不联网；新加或重新打开一个模型只试那一个", async () => {
  const standIn = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ save, providers }) => {
      const base = form(standIn.baseUrl, [{ model_id: "model-a", enabled: true }], { api_key: goodKey, check_connection: true });
      assert.equal((await save("p", base)).status, 200);
      assert.equal(standIn.requests.length, 1);

      const renamed = await save("p", { ...base, api_key: undefined, display_name: "改了名字" });
      assert.equal(renamed.status, 200, renamed.text);
      assert.equal(renamed.json.checked, false);
      assert.equal(standIn.requests.length, 1, "只改名字，不联网");

      const both = await save("p", { ...base, api_key: undefined, display_name: "改了名字", models: [{ model_id: "model-a", enabled: true }, { model_id: "model-b", enabled: true }] });
      assert.equal(both.status, 200, both.text);
      assert.equal(both.json.checked, true);
      assert.equal(standIn.requests.length, 2);
      assert.equal(standIn.requests[1]!.model, "model-b", "只试新加的那个");
      assert.equal(standIn.requests[1]!.offeredKey, goodKey, "没填新密钥时用已保存的那把");

      // 开关一个模型：关掉不联网；再打开，它就是新启用的那个，只试它。
      const twoModels = (second: boolean) => [{ model_id: "model-a", enabled: true }, { model_id: "model-b", enabled: second }];
      const modelOff = await save("p", { ...base, api_key: undefined, models: twoModels(false) });
      assert.equal(modelOff.status, 200, modelOff.text);
      assert.equal(modelOff.json.checked, false, "关掉一个模型，不联网");
      assert.equal(standIn.requests.length, 2);
      const modelOn = await save("p", { ...base, api_key: undefined, models: twoModels(true) });
      assert.equal(modelOn.status, 200, modelOn.text);
      assert.equal(modelOn.json.checked, true, "重新打开一个模型，它是新启用的，要检查");
      assert.equal(standIn.requests.length, 3);
      assert.equal(standIn.requests[2]!.model, "model-b", "只试重新打开的那个");

      const off = await save("p", { ...base, api_key: undefined, enabled: false });
      assert.equal(off.json.checked, false, "关掉的供应商不检查");
      const on = await save("p", { ...base, api_key: undefined, enabled: true });
      assert.equal(on.json.checked, true, "重新打开等于重新开始用，要检查");
      assert.equal(standIn.requests.length, 4);
      assert.equal((await providers()).providers.length, 1);
    });
  } finally { await standIn.close(); }
});

test("本人在设置页改了地址：已存的密钥跟着去新地址并改钉（第 108 条）；别的供应商也用这把密钥时检查之前就拒，新地址收不到", async () => {
  const pinned = await startModelStandIn(goodKey);
  const other = await startModelStandIn(goodKey);
  const third = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ save, providers, connections }) => {
      const models = [{ model_id: "m", enabled: true }];
      assert.equal((await save("p", form(pinned.baseUrl, models, { api_key: goodKey, check_connection: true }))).status, 200);
      const connectionId = (await connections())[0]!.connection_id;
      const moved = await save("p", form(other.baseUrl, models, { connection_id: connectionId, check_connection: true }));
      assert.equal(moved.status, 200, moved.text);
      assert.equal(moved.json.checked, true);
      assert.deepEqual(other.requests.map((request) => request.offeredKey), [goodKey], "检查去了新地址");
      assert.equal(pinned.requests.length, 1, "旧地址只收到第一次保存时的检查");
      assert.equal((await providers()).providers[0]!.provider_id, "p");

      // 第二个供应商用同一把密钥（同一地址，不改钉）；此后谁也不能把它带去别的地址。
      assert.equal((await save("q", form(other.baseUrl, models, { connection_id: connectionId, check_connection: true }))).status, 200);
      const shared = await save("p", form(third.baseUrl, models, { connection_id: connectionId, check_connection: true }));
      assert.equal(shared.status, 400);
      refusal(shared.json, "model_provider.connection_pinned", "workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new",
        { pinned: other.origin, origin: third.origin });
      assert.equal(third.requests.length, 0, "没有任何请求到过新地址");
      // 钉还在原处：在原地址保存照常。
      assert.equal((await save("p", form(other.baseUrl, models, { connection_id: connectionId, display_name: "原地址", check_connection: true }))).status, 200);
    });
  } finally { await pinned.close(); await other.close(); await third.close(); }
});

test("连不上、没填模型 ID、没要求检查：各自的结果", async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const closedPort = (closed.address() as { port: number }).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const standIn = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ save, providers }) => {
      const refused = await save("p", form(`http://127.0.0.1:${closedPort}/v1`, [{ model_id: "m", enabled: true }], { api_key: goodKey, check_connection: true }));
      assert.equal(refused.status, 400);
      refusal(refused.json, "model_provider.unreachable", "workbench.model-provider-setup.error.save-offline");

      const blank = await save("p", form(standIn.baseUrl, [{ model_id: "  ", enabled: true }], { api_key: goodKey, check_connection: true }));
      assert.equal(blank.status, 400);
      refusal(blank.json, "model_provider.setup_invalid", "workbench.model-provider-setup.enter-model-id-model-name-provider-s-documentation");

      const none = await save("p", form(standIn.baseUrl, [], { api_key: goodKey, check_connection: true }));
      assert.equal(none.status, 400);
      refusal(none.json, "model_provider.setup_invalid", "workbench.model-provider-setup.no-model-yet-add-model-id-model-name");

      assert.deepEqual((await providers()).providers, [], "以上都没有留下供应商");
      assert.equal(standIn.requests.length, 0, "没填模型 ID 时不联网");

      // Callers that only store a provider (no page) are unchanged: no network, saved as before.
      const stored = await save("api-caller", form("https://provider.invalid/v1", [{ model_id: "m", enabled: true }], { api_key: goodKey }));
      assert.equal(stored.status, 200, stored.text);
      assert.equal(stored.json.checked, false);
      assert.equal(stored.json.first_model_ready, true, "没有检查也照实说这是第一个能用的");
      assert.equal(standIn.requests.length, 0);
    });
  } finally { await standIn.close(); }
});

test("a model key is not left available for another site when its address cannot be saved", async () => {
  await withHost(async ({ root, save, connections, providers }) => {
    const home = path.join(root, "home"), url = "http://127.0.0.1:9/v1";
    const request = form(url, [{ model_id: "m", enabled: true }], { api_key: goodKey, check_connection: false });
    const keys = () => withConnectorConnections(home, store => store.list("model-api"));
    const before = keys(), initial = (await providers()).providers;
    const entries = storedSecretRefs(home);
    const db = new DatabaseSync(homeSqlitePath(home, "home"));
    try {
      db.exec("CREATE TRIGGER refuse_pin BEFORE INSERT ON connector_connection_targets BEGIN SELECT RAISE(ABORT,'fixture refuses pin'); END");
      const failed = await save("pin-test", request);
      assert.equal(failed.status, 500);
      assert.equal(failed.text.includes(goodKey), false);
      assert.deepEqual((await providers()).providers, initial);
      assert.deepEqual(keys(), before);
      assert.deepEqual(storedSecretRefs(home), entries);
      db.exec("DROP TRIGGER refuse_pin");
      assert.equal((await save("pin-test", request)).status, 200);
      const saved = await connections();
      assert.equal(saved.length, 1);
      assert.ok(storedSecretRefs(home).length > entries.length);
      assert.equal(withConnectorConnections(home, store => store.targetOrigin(saved[0]!.connection_id)), new URL(url).origin);
    } finally { db.close(); }
  });
});

test("没有连接的供应商不能借检查把旧密钥发到新地址：改了地址就要重新填 API Key，没有任何请求发出", async () => {
  const pinned = await startModelStandIn(goodKey);
  const other = await startModelStandIn(goodKey);
  try {
    const prepareHome = async (home: string) => {
      // A provider from before connections: its key sits under its own reference and no connection holds it.
      const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
      const { runWithMolisWorkHome, createFileSecretStore } = await import("@molis-ai/molis-work-storage");
      await runWithMolisWorkHome(home, () => withMolisWorkProjectCatalog({ homeDirectory: home }, (catalog) => {
        createFileSecretStore().put("legacy-slot-key", goodKey);
        catalog.models.upsert({ credential_ref: "legacy-slot-key", provider_id: "legacy", display_name: "旧供应商", base_url: pinned.baseUrl,
          api_format: "openai-chat-completions", prompt_cache: "off", models: [{ model_id: "m", enabled: true }] });
      }));
    };
    await withHost(async ({ save, providers, connections, root }) => {
      const home = path.join(root, "home");
      assert.deepEqual(await connections(), [], "the provider has no connection");
      const models = [{ model_id: "m", enabled: true }];

      // The address changes and no key is typed: the old key is not read, not sent, and the form says what to do.
      const moved = await save("legacy", form(other.baseUrl, models, { check_connection: true }));
      assert.equal(moved.status, 400);
      refusal(moved.json, "model_provider.setup_invalid", "workbench.model-provider-setup.saved-key-could-not-be-read-enter-api");
      assert.equal(moved.text.includes(goodKey), false);
      assert.equal(other.requests.length, 0, "nothing reached the newly typed address");
      assert.equal(pinned.requests.length, 0, "nothing reached the old address either");
      const unchanged = (await providers()).providers.find((entry) => entry.provider_id === "legacy");
      assert.ok(unchanged);

      // Adding a model needs a check too, and a check needs a key that a connection holds.
      const extra = await save("legacy", form(pinned.baseUrl, [...models, { model_id: "m2", enabled: true }], { check_connection: true }));
      assert.equal(extra.status, 400);
      assert.equal(pinned.requests.length, 0);

      // An unverified provider without a connection cannot pass "Save and check"; plain Save renames without a network request.
      const checkedRename = await save("legacy", form(pinned.baseUrl, models, { display_name: "改了名字", check_connection: true }));
      assert.equal(checkedRename.status, 400);
      refusal(checkedRename.json, "model_provider.setup_invalid", "workbench.model-provider-setup.saved-key-could-not-be-read-enter-api");
      assert.equal(pinned.requests.length, 0);
      const renamed = await save("legacy", form(pinned.baseUrl, models, { display_name: "改了名字", check_connection: false }));
      assert.equal(renamed.status, 200, renamed.text);
      assert.equal(renamed.json.checked, false);
      assert.equal(pinned.requests.length, 0);

      // Typing the key again is the way through: it becomes a connection pinned to the address it was checked against.
      const retyped = await save("legacy", form(other.baseUrl, models, { api_key: goodKey, check_connection: true }));
      assert.equal(retyped.status, 200, retyped.text);
      assert.equal(retyped.json.checked, true);
      assert.equal(other.requests.length, 1);
      assert.equal(other.requests[0]!.offeredKey, goodKey);
      assert.equal(withConnectorConnections(home, (store) => store.list("model-api").length), 1);
    }, prepareHome);
  } finally { await pinned.close(); await other.close(); }
});

test("模板的名字也是界面文字：中文界面给中文名，英文界面给英文名，存下来的供应商名跟着当时的界面", async () => {
  await withHost(async ({ html }) => {
    const han = /\p{Script=Han}/u;
    const named = MODEL_PROVIDER_TEMPLATES.filter((template) => han.test(template.display_name));
    assert.deepEqual(named.map((template) => template.template_id).sort(), ["anthropic-compatible", "compatible-images", "gemini-images", "glm", "kimi", "openai-compatible", "openai-images", "qwen"],
      "the names that carry Chinese are the ones that are not brand names alone");
    const choiceLabels = (page: string) => [...page.matchAll(/<span class="mw-choice__label">([^<]*)<\/span>/g)].map((match) => match[1]!);
    const zh = await html("");
    const en = await html("", "en");
    assert.deepEqual(choiceLabels(zh), MODEL_PROVIDER_TEMPLATES.map((template) => template.display_name), "Chinese UI: every choice carries its own Chinese or brand name");
    assert.equal(choiceLabels(en).some((label) => han.test(label)), false, "English UI: no choice label is left in Chinese");
    for (const label of ["Anthropic-compatible", "OpenAI-compatible", "Qwen (Alibaba Cloud)", "Kimi (Moonshot)", "GLM (Zhipu)"]) assert.ok(choiceLabels(en).includes(label), label);
    assert.ok(choiceLabels(zh).includes("Anthropic 兼容") && choiceLabels(zh).includes("OpenAI 兼容"));
    assert.equal(choiceLabels(zh).some((label) => /-compatible|\(/.test(label)), false, "no English-only label in the Chinese UI");

    for (const template of MODEL_PROVIDER_TEMPLATES) {
      const inZh = await html(`?new=1&template=${template.template_id}`);
      const inEn = await html(`?new=1&template=${template.template_id}`, "en");
      const savedName = (page: string) => /data-model-name value="([^"]*)"/.exec(page)?.[1];
      assert.equal(savedName(inZh), template.display_name, `${template.template_id}: the name saved in the Chinese UI`);
      assert.equal(han.test(savedName(inEn) ?? ""), false, `${template.template_id}: the name saved in the English UI is English`);
      assert.match(inEn, /Still needed:/, `${template.template_id}: the note is English`);
    }
    assert.match(await html("?new=1&template=anthropic-compatible"), /Anthropic 兼容 的格式已选定，仍需填写 Base URL、API Key 和模型 ID。/);
    assert.match(await html("?new=1&template=anthropic-compatible", "en"), /Anthropic-compatible: the format is chosen\. Still needed: Base URL, API key and model ID\./);
    assert.match(await html("?new=1"), /data-model-name value="新服务商"/);
    assert.match(await html("?new=1", "en"), /data-model-name value="New provider"/);
  });
});

test("英文界面里，检查失败的原因也是英文", async () => {
  const standIn = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ origin }) => {
      const response = await fetch(`${origin}/api/settings/models/p`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", cookie: "molis_work_locale=en", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
        body: JSON.stringify(form(standIn.baseUrl, [{ model_id: "m", enabled: true }], { api_key: wrongKey, check_connection: true })),
      });
      assert.equal(response.status, 400);
      const body = await response.json() as Record<string, unknown>;
      const [text_key, text_args] = ["workbench.model-provider-setup.error.save-key", { status: 401 }] as const;
      assert.deepEqual([body.code, body.text_key, body.text_args], ["model_provider.key_rejected", text_key, text_args]);
      assert.equal(body.error, resolveActionErrorText({ text_key, text_args }, "en"));
    });
  } finally { await standIn.close(); }
});

test("PF-A04 ASC-53 上次检查跟着供应商走：保存时的检查记下来，改名不算变，换了到达方式就不算当前；手动测试失败也记下原因，不带密钥", async () => {
  const standIn = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ origin, save, providers }) => {
      const models = [{ model_id: "model-a", enabled: true }];
      const unchecked = await save("p", form(standIn.baseUrl, models, { api_key: goodKey }));
      assert.equal(unchecked.status, 200, unchecked.text);
      assert.equal((await providers()).health[0]?.last_check, undefined, "没检查过就是没检查过，不显示成通过");

      assert.equal((await save("p", form(standIn.baseUrl, [...models, { model_id: "model-b", enabled: true }], { check_connection: true }))).status, 200);
      let last = (await providers()).health[0]?.last_check;
      assert.equal(last?.outcome, "connected");
      assert.equal(last?.current, true);

      assert.equal((await save("p", form(standIn.baseUrl, models, { display_name: "改了名字", check_connection: true }))).json.checked, false);
      assert.equal((await providers()).health[0]?.last_check?.current, true, "改名、关掉一个模型，上次检查仍然算数");

      assert.equal((await save("p", form(standIn.baseUrl, models, { api_format: "anthropic-messages" }))).status, 200);
      last = (await providers()).health[0]?.last_check;
      assert.equal(last?.current, false, "到达方式变了（这次没要求检查），上次检查不再代表现在的配置");

      // The stored key is turned away: the manual test fails, and the reason is remembered for this version, without the key.
      assert.equal((await save("q", form(standIn.baseUrl, models, { api_key: wrongKey }))).status, 200);
      const tested = await fetch(`${origin}/api/settings/models/q/test`, { method: "POST",
        headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
        body: JSON.stringify({ model_id: "model-a" }) });
      assert.equal(tested.status, 400);
      // The manual test says what a save would say, in words, not the provider's raw error.
      const testedText = await tested.text();
      const refusal = JSON.parse(testedText);
      assert.deepEqual([refusal.code, refusal.text_key], ["model_provider.key_rejected", "common.error.model-auth"]);
      assert.doesNotMatch(testedText, /MODEL_HTTP_ERROR|provider rejected/);
      const listed = await providers();
      const failed = listed.health.find(entry => entry.provider_id === "q")?.last_check;
      assert.equal(failed?.outcome, "failed");
      assert.equal(failed?.code, "model_provider.key_rejected");
      assert.equal(failed?.current, true);
      assert.equal(JSON.stringify(listed).includes(wrongKey), false);
    });
  } finally { await standIn.close(); }
});

// BLIND-16 / BLIND-18 / D-30: a key is not needed to save, and a model served on this machine is checked, tested and saved without one.
test("BLIND-16 BLIND-18 D-30 没有密钥也能保存；本机免密钥的模型不带密钥检查、测试与保存，也不建连接", async () => {
  const local = await startModelStandIn("");
  try {
    await withHost(async ({ origin, save, providers, connections }) => {
      const models = [{ model_id: "qwen3", enabled: true }];
      const pending = await save("pending", form(local.baseUrl, models));
      assert.equal(pending.status, 200, pending.text);
      assert.equal((await providers()).health.find(entry => entry.provider_id === "pending")?.status, "needs-credential", "没有密钥也存下，页面说还差密钥");
      assert.equal(local.requests.length, 0, "没要求检查就不联网");

      const keyless = await save("ollama", form(local.baseUrl, models, { auth_mode: "none", check_connection: true }));
      assert.equal(keyless.status, 200, keyless.text);
      assert.equal(keyless.json.checked, true);
      assert.equal(local.requests.length, 1, "检查是一次探测请求");
      assert.equal(local.requests[0]!.offeredKey, "", "免密钥的请求不带密钥");
      assert.equal((await providers()).health.find(entry => entry.provider_id === "ollama")?.status, "ready");
      assert.deepEqual(await connections(), [], "免密钥不建连接");

      const tested = await fetch(`${origin}/api/settings/models/ollama/test`, { method: "POST",
        headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
        body: JSON.stringify({ model_id: "qwen3" }) });
      assert.equal(tested.status, 200, await tested.clone().text());
      assert.equal(local.requests.length, 2);
      assert.equal(local.requests[1]!.offeredKey, "");
    });
  } finally { await local.close(); }
});

test("保存并检查只跳过当前已验证通过的供应商：仅保存过或上次检查失败时仍执行检查", async () => {
  const standIn = await startModelStandIn(goodKey);
  try {
    await withHost(async ({ origin, save, providers }) => {
      const models = [{ model_id: "model-a", enabled: true }];
      // Saved without checking -> unchanged Save & Check MUST run the connection check.
      const savedOnly = await save("unchecked", form(standIn.baseUrl, models, { api_key: goodKey, check_connection: false }));
      assert.equal(savedOnly.status, 200, savedOnly.text);
      assert.equal(savedOnly.json.checked, false);
      assert.equal(standIn.requests.length, 0);
      assert.equal((await providers()).health.find((entry) => entry.provider_id === "unchecked")?.last_check, undefined);

      const checkedNow = await save("unchecked", form(standIn.baseUrl, models, { check_connection: true }));
      assert.equal(checkedNow.status, 200, checkedNow.text);
      assert.equal(checkedNow.json.checked, true);
      assert.equal(standIn.requests.length, 1, "unchecked provider runs connection check on unchanged Save & Check");
      const verifiedCheck = (await providers()).health.find((entry) => entry.provider_id === "unchecked")?.last_check;
      assert.equal(verifiedCheck?.outcome, "connected");
      assert.equal(verifiedCheck?.current, true);

      // Once verified (current + connected), renaming skips re-checking.
      const renamed = await save("unchecked", form(standIn.baseUrl, models, { display_name: "已验证改名", check_connection: true }));
      assert.equal(renamed.status, 200, renamed.text);
      assert.equal(renamed.json.checked, false);
      assert.equal(standIn.requests.length, 1);

      // A second verified provider (not index 0 in catalog health) also skips re-checking on rename.
      assert.equal((await save("second-ok", form(standIn.baseUrl, models, { api_key: goodKey, check_connection: true }))).status, 200);
      assert.equal(standIn.requests.length, 2);
      const secondRename = await save("second-ok", form(standIn.baseUrl, models, { display_name: "第二个已验证", check_connection: true }));
      assert.equal(secondRename.status, 200, secondRename.text);
      assert.equal(secondRename.json.checked, false);
      assert.equal(standIn.requests.length, 2);

      // Failed /test -> unchanged Save & Check MUST run the connection check instead of silently skipping.
      assert.equal((await save("failed", form(standIn.baseUrl, models, { api_key: wrongKey, check_connection: false }))).status, 200);
      const tested = await fetch(`${origin}/api/settings/models/failed/test`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": controlToken },
        body: JSON.stringify({ model_id: "model-a" }),
      });
      assert.equal(tested.status, 400);
      assert.equal(standIn.requests.length, 3);
      const failedCheck = (await providers()).health.find((entry) => entry.provider_id === "failed")?.last_check;
      assert.equal(failedCheck?.outcome, "failed");
      assert.equal(failedCheck?.current, true);

      const rechecked = await save("failed", form(standIn.baseUrl, models, { check_connection: true }));
      assert.equal(rechecked.status, 400);
      refusal(rechecked.json, "model_provider.key_rejected", "workbench.model-provider-setup.error.save-key", { status: 401 });
      assert.equal(standIn.requests.length, 4, "failed provider runs connection check on unchanged Save & Check");
    });
  } finally { await standIn.close(); }
});
