import { resolveActionErrorText, runWithLocale } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { providerHealth, type ModelProviderHealth, type ModelProviderRecord } from "@molis-ai/molis-work-contracts/services/models";
import { renderModelSettingsDocument, settingsClientAsset, type ModelSettingsModel, type ModelSettingsPrimitives } from "@molis-ai/molis-work-app-workbench";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pageText } from "./fixtures/page-text.js";

installHostUiText();

/**
 * The model settings page as the service-connection decision's plan A (specs/assistant-service-connections §13.1, batch 13 ④b):
 * a draft asks for one key and says where to get it, the technical fields fold into 高级 unless nothing fills them, a saved provider
 * reads as four plain rows, and a check the service refuses is coded so the page can say it where it belongs.
 */

const p: ModelSettingsPrimitives = {
  readText: pageText("zh"),
  escape: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
};

const templates = [
  { template_id: "alpha", display_name: "Alpha", fills_base_url: true, fills_model: true },
  { template_id: "beta", display_name: "Beta 兼容", fills_base_url: false, fills_model: false },
];

function provider(overrides: Partial<ModelProviderRecord> = {}): ModelProviderRecord {
  return { provider_id: "alpha-1", display_name: "Alpha", base_url: "https://api.alpha.test/v1", api_format: "anthropic-messages",
    credential_ref: "connector-connection:alpha:token", enabled: true, models: [{ model_id: "alpha-large", enabled: true }],
    created_at: "2026-11-06T00:00:00.000Z", updated_at: "2026-11-06T00:00:00.000Z", ...overrides };
}

const render = (model: Omit<ModelSettingsModel, "primitives" | "templates"> & { templates?: ModelSettingsModel["templates"] }) =>
  runWithLocale("zh", () => renderModelSettingsDocument({ templates, ...model, primitives: p }));
/** Whatever sits inside the folded 高级, and whatever comes before it. */
const advanced = (html: string) => html.slice(html.indexOf('class="mw-collapsible model-advanced"'));
const before = (html: string) => html.slice(0, html.indexOf('class="mw-collapsible model-advanced"'));
const draft = (templateId: string | null) => render({ providers: [], health: [], selected_provider_id: null,
  draft_provider: provider({ provider_id: "draft-1", credential_ref: "" }), draft_template_id: templateId,
  key_hint: "在 Alpha 控制台的 API Keys 里新建一把" });

test("each use of a model is one line: the default the person picked, the first of theirs when it is gone, and what judges", () => {
  const two = provider({ models: [{ model_id: "alpha-large", enabled: true }, { model_id: "alpha-small", enabled: true }] });
  const judging = (current: string | null, options: readonly string[]) => {
    const option = (model_id: string) => ({ provider_id: "alpha-1", model_id, label: `Alpha · ${model_id}`, probabilities: false });
    return { status: { current: current === null ? null : option(current), follows_default: current !== null, default_label: current === null ? null : option(current).label }, options: options.map(option), typesafe: null, namesakes: [] };
  };
  const list = (model: Partial<ModelSettingsModel>) => render({ providers: [two], health: [{ ...providerHealth(two, true), status: "ready" }], selected_provider_id: null, ...model });
  const chosen = (html: string) => /data-model-default-choice[^>]*>.*?<option value="([^"]*)"[^>]* selected/s.exec(html)?.[1]?.replaceAll("&quot;", '"');
  assert.equal(chosen(list({})), '["alpha-1","alpha-large"]', "none picked: the first of theirs");
  assert.equal(chosen(list({ default_model: { provider_id: "alpha-1", model_id: "alpha-small" } })), '["alpha-1","alpha-small"]');
  const gone = list({ default_model: { provider_id: "alpha-1", model_id: "alpha-retired" } });
  assert.equal(chosen(gone), '["alpha-1","alpha-large"]');
  assert.match(gone, /alpha-retired/, "and it is said which one is gone");
  const judges = (view: ReturnType<typeof judging>) => { const html = list({ judgment: view }); return html.slice(html.indexOf("data-judgment-settings")); };
  assert.doesNotMatch(judges(judging("alpha-large", ["alpha-large"])), /disabled selected/);
  const offered = judges(judging(null, ["alpha-large"]));
  assert.match(offered, /还未选择判断模型/);
  assert.match(offered, /<option value="" disabled selected>选择模型<\/option>/, "nothing is shown as chosen");
  assert.doesNotMatch(judges(judging(null, [])), /data-judgment-pick/);
});

test("making pictures is a line of its own: the image model in use, the first of theirs when the pick is gone, and with none the way to add a service", () => {
  const choices = [{ provider_id: "studio", model_id: "draw", label: "Studio · Draw" }, { provider_id: "other", model_id: "paint", label: "Other · Paint" }];
  const line = (image_model: ModelSettingsModel["image_model"]) => {
    const html = render({ providers: [provider()], health: [], selected_provider_id: null, image_model }), at = html.indexOf("data-model-image>");
    return at < 0 ? "" : html.slice(at, html.indexOf("data-model-image-error", at));
  };
  const chosen = (html: string) => /data-model-image-choice[^>]*>.*?<option value="([^"]*)"[^>]* selected/s.exec(html)?.[1]?.replaceAll("&quot;", '"');
  const picked = line({ choices, current: choices[1]! });
  assert.equal(chosen(picked), '["other","paint"]');
  assert.match(picked, /生图/);
  assert.equal(picked.match(/<option/g)?.length, 2, "only what can be used now is offered");
  const gone = line({ choices, current: choices[0]!, unavailable: { label: "Retired" } });
  assert.equal(chosen(gone), '["studio","draw"]');
  assert.match(gone, /Retired/, "and it is said which one is gone");
  const none = line({ choices: [], current: null });
  assert.doesNotMatch(none, /<select/);
  assert.match(none, /<button[^>]*data-model-choose="image"/, "with none, the line leads to adding a service");
});

test("ASC-60 a draft asks for one key and says where to get it; what its template fills in folds into 高级", () => {
  const filled = draft("alpha");
  assert.match(before(filled), /<label for="model-api-key">Alpha 的 API 密钥<\/label>/, "the key is asked by the provider's name");
  assert.match(before(filled), /在 Alpha 控制台的 API Keys 里新建一把。密钥将加密保存在本机，保存后不再显示。/, "where to get the key, and where it is kept");
  assert.match(before(filled), /data-model-rows/, "the models stay on the default path (§13.2)");
  assert.doesNotMatch(before(filled), /data-model-base-url|data-model-api-format|data-model-prompt-cache|data-model-thinking|data-model-name/, "nothing technical before 高级");
  for (const hook of ["data-model-base-url", "data-model-api-format", "data-model-prompt-cache", "data-model-thinking", "data-model-name"]) {
    assert.match(advanced(filled), new RegExp(hook), `${hook} is in 高级`);
  }
  assert.doesNotMatch(filled, /class="mw-collapsible model-advanced"[^>]*open/, "高级 starts folded");
  assert.match(filled, /data-connection-progress data-state="running"/, "the first key shows its steps");
  assert.match(filled, /第 1 步，共 3 步：填写密钥/);
  assert.match(filled, /data-model-save=""[^>]*>[\s\S]*?保存[\s\S]*?mw-btn__key/, "one primary direct-save action with its key");
  assert.match(filled, /data-model-save-check=""[^>]*>[\s\S]*?检查并保存/, "explicit secondary check-and-save button remains offered");

  const compatible = draft("beta");
  assert.match(before(compatible), /data-model-base-url/, "a template that cannot know the address asks for it on the default path");
  assert.match(advanced(compatible), /data-model-api-format/, "its format is known, so it stays in 高级");
  const blank = draft(null);
  assert.match(before(blank), /data-model-base-url[\s\S]*data-model-api-format/, "the blank form asks for address and format");
  assert.doesNotMatch(advanced(blank), /data-model-base-url|data-model-api-format/, "each field is drawn once");
});

test("列表区分未检查、当前可连接、检查失败和检查后已更改的配置", () => {
  const overview = (last_check?: ModelProviderHealth["last_check"]) => render({
    providers: [provider()], selected_provider_id: null,
    health: [{ provider_id: "alpha-1", status: "ready", detail: "", last_check }],
  });
  const at = "2026-11-06T10:08:00.000Z";
  assert.match(overview(), /未检查/);
  assert.match(overview({ at, outcome: "connected", current: true }), /连接正常/);
  assert.match(overview({ at, outcome: "failed", code: "model_provider.key_rejected", current: true }), /检查未通过/);
  for (const outcome of ["connected", "failed"] as const) {
    const changed = overview({ at, outcome, current: false });
    assert.match(changed, /未检查/);
    assert.doesNotMatch(changed, /连接正常|检查未通过/);
  }
});

test("ASC-61 a saved provider reads as four plain rows: its key, whether it answers and when, what it can do, who uses it", () => {
  const second = provider({ provider_id: "alpha-2", display_name: "Alpha 备用", credential_ref: "connector-connection:alpha:token" });
  const page = (last?: ModelProviderHealth["last_check"], selected = "alpha-1") => render({
    providers: [provider({ models: [{ model_id: "a", enabled: true }, { model_id: "b", enabled: true }, { model_id: "c", enabled: true }] }), second],
    health: [{ ...providerHealth(provider(), true), ...(last ? { last_check: last } : {}) }, providerHealth(second, true)],
    selected_provider_id: selected,
    connections: [{ connection_id: "conn-alpha", service_id: "model-api", display_name: "Alpha 密钥", auth_method: "token", source: "managed", enabled: true, state: "connected", account_label: null }],
    selected_connection_ids: { "alpha-1": "conn-alpha", "alpha-2": "conn-alpha" },
  });
  const never = page();
  const facts = never.slice(never.indexOf('class="mw-card model-facts"'), never.indexOf("</article>"));
  assert.deepEqual([...facts.matchAll(/<strong>([^<]+)<\/strong><span>/g)].map((match) => match[1]), ["使用密钥", "连接状态", "支持能力", "使用位置"]);
  assert.match(facts, /<strong>Alpha 密钥<\/strong>/, "the key by its connection's name, never its value");
  assert.match(facts, /data-mw-state="idle"[\s\S]*?未检查/, "direct save does not claim a connectivity check");
  assert.match(facts, /已启用 a、b 等 3 个模型/);
  assert.match(facts, /默认模型：未单独指定模型时默认使用此模型/, "the first provider that can run is the default");
  assert.match(facts, /这个密钥同时用于 Alpha 备用/, "a key two providers share says so");
  assert.match(page(undefined, "alpha-2"), /仅在显式选择的场景中使用/);
  assert.match(never, /data-model-saved/, "a provider with a key is told apart from a first connection");
  assert.doesNotMatch(never, /data-connection-progress/, "a saved provider has no first-key steps");

  const at = new Date(2026, 10, 6, 10, 8).toISOString();
  assert.match(page({ at, outcome: "connected", current: true }), /data-mw-state="connected"[\s\S]*?连接正常 · 11月6日 10:08 检查/);
  assert.match(page({ at, outcome: "connected", current: false }), /修改后还未检查 · 上次 11月6日 10:08 连接正常/);
  assert.match(page({ at, outcome: "failed", code: "model_provider.key_rejected", current: true }), /data-mw-state="failed"[\s\S]*?密钥被拒 · 11月6日 10:08/);
  const limited = page({ at, outcome: "failed", code: "model_provider.rate_limited", retry_at: new Date(2026, 10, 6, 10, 9).toISOString(), current: true });
  assert.match(limited, /data-mw-state="retrying"[\s\S]*?请求太多或额度用完 · 11月6日 10:08 · 11月6日 10:09 后再查/, "a 429 says both causes and when it checks again");
  assert.match(advanced(limited), /model_provider\.rate_limited/, "the raw check is in 高级's diagnostics, not in the rows");
  assert.doesNotMatch(before(limited), /model_provider\./);

  // 高级 says the template filled the address only when it did; a proxy or custom address is told what the field is for.
  const inAdvanced = (fromTemplate: boolean) => advanced(render({ providers: [provider()], health: [providerHealth(provider(), true)], selected_provider_id: "alpha-1", address_from_template: fromTemplate }));
  assert.match(inAdvanced(true), /模板已经填好；只有用代理或自己部署的服务才改。/);
  assert.doesNotMatch(inAdvanced(false), /模板已经填好/);
  assert.match(inAdvanced(false), /这个服务的接口地址；换代理或自己部署的服务时改这里。/);
});

const managed: NonNullable<ModelSettingsModel["managed"]> = { signed_in: true, space_kind: "local", owner_kind: "USER", active_track: "managed", selected_model_id: "molis/deepseek-flash", available_credits: "100", monthly_used_credits: "0", monthly_request_count: 0,
    cache_hit_ratio: null, plan_name: null, period_ends_at: null, billing_console_url: null, unavailable_reason: null, models: [] };

test("team settings expose only the platform model even with a saved provider and no credits", () => {
  const html = render({ providers: [provider({})], health: [], selected_provider_id: "alpha-1", managed: { ...managed, space_kind: "team", owner_kind: "TENANT", active_track: "byok", available_credits: "0" } });
  assert.match(html, /data-managed-model/);
  assert.doesNotMatch(html, /api\.alpha\.test|data-managed-enabled|data-managed-switch-byok|data-model-choose|data-model-fallback-choice|data-model-provider/);
});

function creditPage(overrides: Partial<typeof managed>) {
  return render({ managed: { ...managed, ...overrides }, providers: [], health: [], selected_provider_id: null });
}

test("pending credits keep the controls and empty update positions until a real failure arrives", () => {
  const empty = { available_credits: null, monthly_used_credits: null, monthly_request_count: null };
  const cold = creditPage({ ...empty, status_pending: true });
  assert.match(cold, /data-managed-track="" data-managed-pending="1"/);
  assert.match(cold, /data-managed-available>—</);
  assert.match(cold, /data-managed-used>—</);
  assert.match(cold, /data-managed-usage=""><\/span>/, "the live hint stays empty while the value shows the only placeholder");
  for (const slot of ["warning", "downgrade", "notice"]) {
    assert.ok(cold.includes(`<div data-managed-${slot}></div>`));
  }
  assert.match(cold, /href="\/settings\/subscription" data-managed-subscribe/);
  assert.match(cold, /data-managed-enabled/);
  assert.match(cold, /<select[^>]*data-managed-model/);

  const failed = { ...empty, unavailable_reason: "gateway_unavailable" };
  assert.doesNotMatch(creditPage({ ...failed, status_pending: true }), /暂时无法读取平台积分状态/);
  const settled = creditPage({ ...failed, status_pending: false });
  assert.doesNotMatch(settled, /data-managed-pending/);
  assert.match(settled, /data-managed-notice><p[^>]*>暂时无法读取平台积分状态/);
});

test("an unreported monthly cache hit rate is distinct from a measured zero", () => {
  const usage = (cache_hit_ratio: number | null) => {
    const html = creditPage({ monthly_request_count: 12, cache_hit_ratio });
    const hint = /data-managed-usage=""[^>]*>([^<]+)/.exec(html)?.[1];
    assert.ok(hint);
    return hint;
  };
  assert.equal(usage(0), p.readText("workbench.settings-models.managed-monthly-usage", { count: 12, ratio: 0 }));
  assert.match(usage(null), /12/);
  assert.doesNotMatch(usage(null), /%/);
});

test("pending cached credits preserve decimal precision, usage and active warnings", () => {
  const cached = creditPage({
    status_pending: true, available_credits: "900719925474099312000000",
    monthly_used_credits: "125000000", monthly_request_count: 12, cache_hit_ratio: 0.375,
  });
  assert.match(cached, /data-managed-pending="1"/);
  assert.match(cached, /data-managed-available>9007199254740993\.12 积分</);
  assert.match(cached, /data-managed-used>1\.25 积分</);
  assert.match(cached, /data-managed-usage="">12 次调用 · 缓存命中率 38%</);
  assert.doesNotMatch(cached, /暂时无法读取平台积分状态/);
  const low = creditPage({ status_pending: true, available_credits: "0", output_downgraded: true });
  assert.match(low, /data-managed-warning><div[^>]*data-managed-low-credits/);
  assert.match(low, /data-managed-switch-byok/);
  assert.match(low, /data-managed-downgrade><p[^>]*data-managed-output-downgraded/);
});

test("pending credits stay off provider details and drafts", () => {
  const model = { managed: { ...managed, status_pending: true }, providers: [provider()], health: [] };
  assert.doesNotMatch(render({ ...model, selected_provider_id: "alpha-1" }), /data-managed-track/);
  assert.doesNotMatch(render({ ...model, selected_provider_id: null, draft_provider: provider({ credential_ref: "" }) }), /data-managed-track/);
});

test("platform credits precede both the personal model picker and saved providers", () => {
  for (const providers of [[], [provider()]]) {
    const html = render({ managed, providers, health: [], selected_provider_id: null });
    const credits = html.indexOf("data-managed-track");
    assert.ok(credits >= 0);
    assert.ok(html.indexOf("data-model-template=") > credits);
    if (providers.length) assert.ok(html.indexOf("data-model-provider=") > credits);
  }
});

test("while platform credits are on, no service of the person's own is called the default, and no backup is offered for it", () => {
  const second = provider({ provider_id: "alpha-2", display_name: "Alpha 备用" });
  const page = (active_track: "managed" | "byok", selected?: string) => render({
    providers: [provider(), second], health: [providerHealth(provider(), true), providerHealth(second, true)], selected_provider_id: selected ?? null,
    managed: { ...managed, active_track },
  });
  assert.match(page("byok", "alpha-1"), /默认模型：未单独指定模型时默认使用此模型/);
  assert.doesNotMatch(page("managed", "alpha-1"), /默认模型：未单独指定模型时默认使用此模型/);
  assert.match(page("managed", "alpha-1"), /仅在显式选择的场景中使用/);
  // The backup is chosen on the list of services.
  assert.match(page("byok"), /data-model-fallback-choice/);
  assert.doesNotMatch(page("managed"), /data-model-fallback-choice/);
});

test("ASC-62 a save whose check the service refuses is coded, writes nothing, and the page reads the provider's last check", { timeout: 60_000 }, async (t) => {
  const good = "stand-in-good-key-0123456789", wrong = "stand-in-wrong-key-0123456789", throttled = "stand-in-throttled-key-0123456789";
  const standIn = await startModelStandIn(good, "MOLIS_OK", { throttledKey: throttled });
  t.after(() => standIn.close());
  const root = await mkdtemp(path.join(tmpdir(), "molis-model-plan-a-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const controlToken = "model-plan-a-control-token-0123456789abcdef";
  const server: Server = createMolisWorkWebServer({ homeDirectory: path.join(root, "home"), controlToken });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const save = (apiKey: string) => fetch(`${origin}/api/settings/models/stand-in`, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ display_name: "Stand-in", base_url: standIn.baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off",
      models: [{ model_id: "stand-in-model", enabled: true }], api_key: apiKey, check_connection: true }),
  });
  const providers = async () => ((await (await fetch(`${origin}/api/settings/models`)).json()) as { providers: unknown[] }).providers;

  for (const [key, code] of [[wrong, "model_provider.key_rejected"], [throttled, "model_provider.rate_limited"]] as const) {
    const refused = await save(key);
    assert.equal(refused.status, 400);
    const body = await refused.json() as { error: string; code?: string; text_key?: string };
    assert.equal(body.code, code, "the page is told why, so it can say it where it belongs");
    assert.equal(body.text_key, key === wrong ? "workbench.model-provider-setup.error.save-key" : "workbench.model-provider-setup.error.save-limit");
    assert.equal(body.error, resolveActionErrorText(body, "zh"));
    assert.equal(body.error.includes(key), false, "the reason never quotes the key");
    assert.deepEqual(await providers(), [], "a refused check saves nothing");
  }
  const saved = await save(good);
  assert.equal(saved.status, 200);
  assert.equal(((await saved.json()) as { checked: boolean }).checked, true);
  const html = await (await fetch(`${origin}/settings/models?provider=stand-in`)).text();
  assert.match(html, /class="mw-card model-facts"/, "the saved provider reads as its four rows");
  assert.match(html, /连接正常 · \d{1,2}月\d{1,2}日 \d\d:\d\d 检查/, "with the check the save just ran, and when");
  assert.match(html, /在所用服务的控制台中获取 API 密钥|data-model-connection/, "the key field says where to get a key, or offers the saved one");
  assert.equal(html.includes(good), false, "the key is nowhere in the page");
  assert.doesNotMatch(html, /模板已经填好/, "the stand-in's address is no template's, so the page does not say a template filled it");
});

// D-16 (12 assets): the primary Save saves directly (check_connection: false), an explicit Save & Check stays secondary, and removing a
// provider is one step with Undo.
test("D-16 model settings: direct save, explicit save and check, one-step remove with undo", () => {
  const modelHtml = runWithLocale("zh", () => renderModelSettingsDocument({
    providers: [{
      provider_id: "p1", display_name: "Alpha", base_url: "https://api.example.com", api_format: "openai-chat-completions",
      credential_ref: "cred-1", enabled: true, models: [{ model_id: "m1", enabled: true }],
      created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
    }],
    health: [{ provider_id: "p1", status: "ready", credential_status: "present", detail: "" }],
    templates: [],
    selected_provider_id: "p1",
    primitives: p,
  }));
  assert.doesNotMatch(modelHtml, /data-model-delete-confirm|data-model-save-only/, "no 2-step provider remove dialog or legacy save-only button");
  assert.match(modelHtml, /data-model-save=""[^>]*>[\s\S]*?保存/);
  assert.match(modelHtml, /data-model-save-check=""[^>]*>[\s\S]*?检查并保存/);
  const modelScript = settingsClientAsset("/assets/molis-work-settings-models.js");
  assert.ok(modelScript);
  assert.match(modelScript, /data-model-save-check/);
  assert.match(modelScript, /modelUndoRemove/);
});
