import assert from "node:assert/strict";
import test from "node:test";
import { withPageText } from "./fixtures/page-text.js";

import {
  inspectThinkingChoice,
  modelEndpointUrl,
  providerHealth,
  type ModelProviderRecord,
  type ModelProviderStatus,
} from "@molis-ai/molis-work-contracts/services/models";
import {
  formatContext,
  renderModelSettingsDocument as drawModelSettingsDocument,
  type ModelSettingsPrimitives,
} from "@molis-ai/molis-work-app-workbench";

const renderModelSettingsDocument: typeof drawModelSettingsDocument = (...args) => withPageText("zh", [], () => drawModelSettingsDocument(...args));

const p: ModelSettingsPrimitives = {
  readText: value => value,
  escape: (value) => String(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
};

function provider(overrides: Partial<ModelProviderRecord> = {}): ModelProviderRecord {
  return {
    provider_id: "minimax",
    display_name: "minimax",
    base_url: "https://api.minimaxi.com/anthropic",
    api_format: "anthropic-messages",
    credential_ref: "connector-connection:fixture:token",
    enabled: true,
    models: [{ model_id: "MiniMax-M3", context_tokens: 1_000_000, vision: true, enabled: true }],
    created_at: "2026-09-19T00:00:00Z",
    updated_at: "2026-09-19T00:00:00Z",
    ...overrides,
  };
}

test("image endpoint urls preserve a full endpoint and encode a custom model as one Gemini path segment", () => {
  const endpoint = "https://gateway.example/v1/images/generations";
  assert.equal(modelEndpointUrl({ api_format: "openai-images", base_url: endpoint }, "custom"), endpoint);
  const gemini = modelEndpointUrl({ api_format: "gemini-images", base_url: "https://gateway.example/v1beta/" }, "custom/v2");
  assert.equal(new URL(gemini).pathname, "/v1beta/models/custom%2Fv2:generateContent");
});

test("a transcription service is asked at its transcriptions address, never at the chat one", () => {
  for (const base_url of ["https://voice.example/v1", "https://voice.example/v1/", "https://voice.example/v1/audio/transcriptions"]) {
    assert.equal(modelEndpointUrl({ api_format: "openai-transcriptions", base_url }, "whisper-1"), "https://voice.example/v1/audio/transcriptions");
  }
});

/** 这两个地址是对着真实服务验证过的，别改坏。 */
test("两种格式的请求地址，就是真实跑通的那两个", () => {
  assert.equal(
    modelEndpointUrl({ base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages" }),
    "https://api.minimaxi.com/anthropic/v1/messages");
  assert.equal(
    modelEndpointUrl({ base_url: "https://api.minimaxi.com/v1", api_format: "openai-chat-completions" }),
    "https://api.minimaxi.com/v1/chat/completions");
});

test("Base URL 末尾的斜杠和已经写全的路径都不会被拼坏", () => {
  assert.equal(
    modelEndpointUrl({ base_url: "https://x.test/anthropic/", api_format: "anthropic-messages" }),
    "https://x.test/anthropic/v1/messages");
  assert.equal(
    modelEndpointUrl({ base_url: "https://x.test/v1/messages", api_format: "anthropic-messages" }),
    "https://x.test/v1/messages", "已经写到 /messages 就不再追加");
  // F-cf-10: /v1 base URLs do not double-prefix /v1/v1/messages, and hostnames containing "completion" still append /chat/completions.
  assert.equal(
    modelEndpointUrl({ base_url: "https://api.anthropic.com/v1", api_format: "anthropic-messages" }),
    "https://api.anthropic.com/v1/messages");
  assert.equal(
    modelEndpointUrl({ base_url: "https://api.anthropic.com/v1/", api_format: "anthropic-messages" }),
    "https://api.anthropic.com/v1/messages");
  assert.equal(
    modelEndpointUrl({ base_url: "https://completion-gateway.corp.example/v1", api_format: "openai-chat-completions" }),
    "https://completion-gateway.corp.example/v1/chat/completions");
  assert.equal(
    modelEndpointUrl({ base_url: "https://api.openai.com/v1/chat/completions", api_format: "openai-chat-completions" }),
    "https://api.openai.com/v1/chat/completions");
  assert.equal(
    modelEndpointUrl({ base_url: "https://api.openai.com/v1/completions", api_format: "openai-chat-completions" }),
    "https://api.openai.com/v1/completions");
});

test("供应商状态分清「没填密钥」「关掉了」「没启用模型」", () => {
  assert.equal(providerHealth(provider(), true).status, "ready");
  assert.equal(providerHealth(provider(), false).status, "needs-credential");
  assert.equal(providerHealth(provider({ enabled: false }), true).status, "disabled");
  assert.equal(providerHealth(provider({ models: [] }), true).status, "no-models");
  // 密钥是问密钥库要的，不是记录里存的——记录说有而实际没有会导致显示一个跑不了的供应商
  assert.equal(providerHealth(provider(), false).detail, "API key not configured");
});

test("模型设置只选择连接，不渲染密钥，并保留失效引用", () => {
  const withKey = renderModelSettingsDocument({
    templates: [],
    providers: [provider()],
    health: [providerHealth(provider(), true)],
    selected_provider_id: "minimax",
    connections: [{ connection_id: "saved-model-account", service_id: "model-api", display_name: "已保存账号", auth_method: "token", source: "managed", state: "connected", enabled: true, account_label: null }],
    selected_connection_ids: { minimax: "saved-model-account" },
    primitives: p,
  });
  assert.doesNotMatch(withKey, /type="password"[^>]*value=/);
  assert.match(withKey, /data-model-key-field hidden/);
  assert.match(withKey, /data-model-connection/);
  assert.match(withKey, /value="saved-model-account" selected>已保存账号/);
  assert.doesNotMatch(withKey, /href="\/settings\/(?:connections|connectors|functions)\b/);

  const withoutKey = renderModelSettingsDocument({
    templates: [],
    providers: [provider()],
    health: [providerHealth(provider(), false)],
    selected_provider_id: "minimax",
    primitives: p,
  });
  assert.match(withoutKey, /data-model-api-key/);
  assert.doesNotMatch(withoutKey, /请选择一条已保存的连接/);
  const unavailable = renderModelSettingsDocument({ templates: [], providers: [provider()], health: [providerHealth(provider(), false)],
    selected_provider_id: "minimax", primitives: p, selected_connection_ids: { minimax: "disconnected-account" },
    connections: [{ connection_id: "disconnected-account", service_id: "model-api", display_name: "原有账号", auth_method: "token", source: "managed", state: "disconnected", enabled: true, account_label: null }] });
  assert.match(unavailable, /value="disconnected-account" selected disabled>原有账号 · 连接不可用/);
  const missing = renderModelSettingsDocument({ templates: [], providers: [provider()], health: [], selected_provider_id: "minimax", primitives: p,
    selected_connection_ids: { minimax: "missing-account" } });
  assert.match(missing, /value="missing-account" selected disabled>原连接已不可用，请重新选择/);
  // 两种情况下都不该出现任何像密钥的 value
  for (const html of [withKey, withoutKey]) {
    assert.doesNotMatch(html, /data-model-api-key="[^"]*"\s+value=/, "密钥字段不能带 value");
  }
});

test("在模型设置管理保留的密钥，只能移除没有供应商或插件使用的密钥", () => {
  const key = { service_id: "model-api", display_name: "Key", auth_method: "token", source: "managed",
    state: "connected", enabled: true, account_label: null } as const;
  const model = {
    templates: [], providers: [provider()], health: [providerHealth(provider(), true)], primitives: p,
    selected_connection_ids: { minimax: "assigned" }, plugin_key_ids: ["plugin"],
    connections: [{ ...key, connection_id: "assigned" }, { ...key, connection_id: "plugin" },
      { ...key, connection_id: "spare", enabled: false, state: "disconnected" as const }, { ...key, connection_id: "other", service_id: "github" }],
    connection_updated_at: { assigned: "a", plugin: "b", spare: "c", other: "d" },
  };
  const html = renderModelSettingsDocument({ ...model, selected_provider_id: null });
  assert.match(html, /data-model-saved-keys/);
  assert.doesNotMatch(html, /data-model-saved-key="other"/);
  const actions = (id: string) => [...html.split(`data-model-saved-key="${id}"`)[1]!.split("</div>")[0]!.matchAll(/data-model-key-action="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(actions("assigned"), ["disable"]);
  assert.deepEqual(actions("plugin"), ["disable"]);
  assert.deepEqual(actions("spare"), ["enable", "remove"]);
  const edit = renderModelSettingsDocument({ ...model, selected_provider_id: "minimax" });
  assert.match(edit, /value="assigned" selected/);
  assert.doesNotMatch(edit, /value="(?:spare|other)"/);
});

test("两种 API 格式都在下拉里，当前的被选中", () => {
  const html = renderModelSettingsDocument({
    templates: [],
    providers: [provider()],
    health: [providerHealth(provider(), true)],
    selected_provider_id: "minimax",
    primitives: p,
  });
  assert.match(html, /value="anthropic-messages" selected/);
  assert.match(html, /value="openai-chat-completions"(?! selected)/);
  assert.match(html, /OpenAI Chat Completions/);
});

test("最大窗口和压缩率各有输入框：填过的照样显示，没填的留空，不猜", () => {
  const row = (model: Partial<ReturnType<typeof provider>["models"][number]>) => renderModelSettingsDocument({
    templates: [],
    providers: [provider({ models: [{ model_id: "x", enabled: true, ...model }] })],
    health: [providerHealth(provider(), true)], selected_provider_id: "minimax", primitives: p,
  }).split("<template")[0]!;
  const filled = row({ context_tokens: 1_000_000, max_output_tokens: 16_000, compact_at_percent: 80, vision: true });
  assert.match(filled, /data-model-window value="1M"/);
  assert.match(filled, /data-model-max-output value="16K"/);
  assert.match(filled, /data-model-compact value="80"/);
  assert.match(filled, /class="model-badge">视觉</);
  const empty = row({});
  assert.match(empty, /data-model-window value="" placeholder="120K"/);
  assert.match(empty, /data-model-max-output value=""/);
  assert.match(empty, /data-model-compact value=""/);
});

test("上下文数字的写法", () => {
  assert.equal(formatContext(1_000_000), "1M");
  assert.equal(formatContext(200_000), "200K");
  assert.equal(formatContext(128_000), "128K");
  assert.equal(formatContext(512), "512");
  assert.equal(formatContext(1_050_000), "1.05M");
  assert.equal(formatContext(131_072), "131072", "写短了会变成另一个数的，按原数显示");
});

test("供应商名字里的标记被转义", () => {
  const nasty = provider({ display_name: '<img src=x onerror="alert(1)">' });
  const html = renderModelSettingsDocument({
    templates: [],
    providers: [nasty], health: [providerHealth(nasty, true)],
    selected_provider_id: "minimax", primitives: p,
  });
  assert.equal(html.includes("<img src=x"), false);
  assert.match(html, /&lt;img src=x/);
});

test("缺少模板也可以手动配置，有供应商时先显示可打开的已配置列表", () => {
  const html = renderModelSettingsDocument({
    templates: [],
    providers: [], health: [], selected_provider_id: null, primitives: p,
  });
  assert.match(html, /还没有配置供应商/);
  assert.match(html, /data-model-add-provider/, "空状态下仍要能添加");
  assert.doesNotMatch(html, /model-provider-list/);
  const filled = renderModelSettingsDocument({
    templates: [], providers: [provider()], health: [], selected_provider_id: null, primitives: p,
  });
  assert.match(filled, /data-model-provider="minimax"/);
  assert.doesNotMatch(filled, /data-model-detail=/);
});

test("供应商模板的选项来自页面数据：页面没有自己的目录，给什么画什么，缺什么的提示按页面数据里写的填充情况说", () => {
  const templates = [
    { template_id: "alpha", display_name: "Alpha", fills_base_url: true, fills_model: true },
    { template_id: "middle", display_name: "Middle", fills_base_url: true, fills_model: false },
    { template_id: "beta", display_name: "Beta 兼容", fills_base_url: false, fills_model: false },
  ];
  const choiceIds = (html: string) => [...html.matchAll(/data-model-template="([^"]+)"/g)].map((match) => match[1]);
  const empty = renderModelSettingsDocument({ providers: [], health: [], selected_provider_id: null, templates, primitives: p });
  assert.deepEqual(choiceIds(empty), ["alpha", "middle", "beta"], "空状态只画页面数据给的选项，一个不多，一个不少");
  assert.match(empty, /class="mw-choice__label">Beta 兼容</);
  assert.deepEqual(choiceIds(renderModelSettingsDocument({ providers: [], health: [], selected_provider_id: null, templates: [], primitives: p })), [], "页面数据里没有就一个也不画");

  const draftOf = (draftTemplateId: string | null) => renderModelSettingsDocument({
    providers: [], health: [], selected_provider_id: null, templates, primitives: p,
    draft_provider: provider({ provider_id: "draft-1", display_name: "草稿" }), draft_template_id: draftTemplateId,
  });
  assert.doesNotMatch(draftOf("alpha"), /data-model-provider-remove/, "未保存的草稿只能取消");
  assert.match(draftOf("alpha"), /Alpha 的地址、格式和模型已填入，仍需填写 API Key。/);
  assert.match(draftOf("middle"), /Middle 的地址和格式已填入，仍需填写 API Key 和模型 ID。/);
  assert.match(draftOf("beta"), /Beta 兼容 的格式已选定，仍需填写 Base URL、API Key 和模型 ID。/);
  assert.match(draftOf("beta"), /aria-pressed="true"[^>]*data-model-template="beta"/, "选中的那个亮着");
  const unknown = draftOf("not-offered");
  assert.doesNotMatch(unknown, /aria-pressed="true"[^>]*data-model-template=/, "页面数据里没有的模板不亮，也不写提示");
  assert.doesNotMatch(unknown, /model-field-note">[^<]*仍需填写/);
});

test("RING-07 provider health uses readiness and credential states, not a success dot", () => {
  const cases: Array<[ModelProviderStatus, string]> = [["ready", "ready"], ["needs-credential", "reauth"],
    ["credential-unavailable", "unavailable"], ["no-models", "unavailable"], ["disabled", "disabled"]];
  for (const [status, expected] of cases) {
    const html = renderModelSettingsDocument({ templates: [], providers: [provider()],
      health: [{ ...providerHealth(provider(), true), status, detail: "连接状态说明" }], selected_provider_id: "minimax", primitives: p });
    assert.match(html, new RegExp(`data-mw-state="${expected}"`));
    assert.match(html, /title="连接状态说明"/);
    assert.doesNotMatch(html, /data-icon="dot"/);
  }
});

test("inspectThinkingChoice allows non-Anthropic text formats and refuses image formats", () => {
  assert.equal(inspectThinkingChoice({ api_format: "openai-chat-completions", thinking: "adaptive" }), null);
  assert.equal(inspectThinkingChoice({ api_format: "anthropic-messages", thinking: "adaptive" }), null);
  assert.notEqual(inspectThinkingChoice({ api_format: "openai-images", thinking: "adaptive" }), null);
});
