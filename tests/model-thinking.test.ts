// PA-22: base SDK adoption behavior and retained review/budget boundaries.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withPageText } from "./fixtures/page-text.js";

import { DatabaseSync } from "node:sqlite";
import type { ModelProviderRecord, ModelThinking } from "@molis-ai/molis-work-contracts/services/models";
import { ModelProviderStore, createModelProviderTables } from "@molis-ai/molis-work-service-models";
import { MODEL_PROVIDER_TEMPLATES } from "@molis-ai/molis-work-service-models/testing";
import { AgentReviewQueue, createPrologueNodeAdapter, prologueModelConfiguration } from "@molis-ai/molis-work-service-agent-host";
import { renderModelSettingsDocument as drawModelSettingsDocument, type ModelSettingsPrimitives } from "@molis-ai/molis-work-app-workbench";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { replyTokens, reservedOutputTokens, runModelParams } from "../horizontal/agent-host/dist/adapters/prologue-common.js";

/**
 * 思考档是用户对每个供应商的选择：多花用量和时间，所以没选过就是关着，关着时请求里一个字段都没有；
 * 只有 Anthropic 格式有这个字段，别的格式在保存时就说清楚；开着时每一轮记下这一点，请求里带上它。
 */

const renderModelSettingsDocument: typeof drawModelSettingsDocument = (...args) => withPageText("zh", [], () => drawModelSettingsDocument(...args));

const p: ModelSettingsPrimitives = {
  readText: value => value,
  escape: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
};
const record = (overrides: Partial<ModelProviderRecord> = {}): ModelProviderRecord => ({
  provider_id: "minimax", display_name: "minimax", base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages",
  credential_ref: "connector-connection:fixture:token", enabled: true, models: [{ model_id: "MiniMax-M3", enabled: true }],
  created_at: "2026-09-20T00:00:00Z", updated_at: "2026-09-20T00:00:00Z", ...overrides,
});

test("思考档：没选过是关着；打开后保存下来；没有思考字段的格式在保存时拒绝", () => {
  const directory = mkdtempSync(join(tmpdir(), "model-thinking-"));
  const db = new DatabaseSync(join(directory, "catalog.db"));
  try {
    createModelProviderTables(db as never);
    const store = new ModelProviderStore({ db: db as never, secrets: { get: () => null } });
    const base = { provider_id: "minimax", display_name: "minimax", base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages" as const,
      credential_ref: "connector-connection:fixture:token" };
    assert.equal(store.upsert(base).thinking, "off");
    assert.equal(store.upsert({ ...base, thinking: "adaptive" }).thinking, "adaptive");
    assert.equal(store.upsert(base).thinking, "adaptive", "saving without the field keeps the choice");
    assert.equal(store.upsert({ ...base, provider_id: "openai", base_url: "https://api.openai.com/v1", api_format: "openai-chat-completions", thinking: "adaptive" }).thinking, "adaptive",
      "OpenAI-compatible text formats accept thinking and degrade to reasoning_effort");
    assert.throws(() => store.upsert({ ...base, provider_id: "images", base_url: "https://api.openai.com/v1", api_format: "openai-images", thinking: "adaptive" }),
      { code: "model_provider.invalid", text_key: "workbench.model-provider-setup.error.thinking-unsupported" });
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// BLIND-19: thinking within a budget is a choice of its own, kept as the budget, read back the same, and shown on the settings page.
test("BLIND-19 思考预算：按预算思考存下来、读回来一样；不是正整数的预算保存时就拒；设置页选中并带出预算", () => {
  const directory = mkdtempSync(join(tmpdir(), "model-thinking-budget-"));
  const db = new DatabaseSync(join(directory, "catalog.db"));
  try {
    createModelProviderTables(db as never);
    const store = new ModelProviderStore({ db: db as never, secrets: { get: () => null } });
    const base = { provider_id: "minimax", display_name: "minimax", base_url: "https://api.minimaxi.com/anthropic", api_format: "anthropic-messages" as const,
      credential_ref: "connector-connection:fixture:token" };
    const budget = { type: "enabled" as const, budget_tokens: 16_000 };
    assert.deepEqual(store.upsert({ ...base, thinking: budget }).thinking, budget);
    assert.deepEqual(new ModelProviderStore({ db: db as never, secrets: { get: () => null } }).get("minimax")?.thinking, budget, "read back from the row");
    for (const bad of [{ type: "enabled", budget_tokens: 0 }, { type: "enabled", budget_tokens: 1.5 }, { type: "enabled" }, { type: "on", budget_tokens: 9 }]) {
      assert.throws(() => store.upsert({ ...base, thinking: bad as never }), (error: { code?: string }) => error.code === "model_provider.invalid", JSON.stringify(bad));
    }
    assert.deepEqual(store.get("minimax")?.thinking, budget, "a refused save leaves the budget as it was");
    assert.equal(store.upsert({ ...base, thinking: "adaptive" }).thinking, "adaptive", "adaptive stays a choice");
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
  const selection = prologueModelConfiguration({ provider: record({ thinking: { type: "enabled", budget_tokens: 16_000 } }), model: { model_id: "m", enabled: true }, api_key: "k" });
  assert.deepEqual(selection?.thinking, { type: "enabled", budget_tokens: 16_000 });
  const html = renderModelSettingsDocument({ templates: [], providers: [record({ thinking: { type: "enabled", budget_tokens: 16_000 } })], health: [], selected_provider_id: "minimax", primitives: p });
  assert.match(html, /data-model-thinking="minimax">.*value="budget" selected/s);
  assert.match(html, /data-model-thinking-budget-field>.*value="16000" data-model-thinking-budget/s, "the budget field is shown with the saved budget");
  const adaptive = renderModelSettingsDocument({ templates: [], providers: [record({ thinking: "adaptive" })], health: [], selected_provider_id: "minimax", primitives: p });
  assert.match(adaptive, /data-model-thinking-budget-field hidden/, "the budget field stays out of the way until a budget is chosen");
});

test("思考档：关着时配置里没有这个字段；设置页保留两种文字协议的思考档", () => {
  const selection = (provider: ModelProviderRecord) => prologueModelConfiguration({ provider, model: { model_id: "m", enabled: true }, api_key: "k" });
  assert.equal("thinking" in (selection(record())! as object), false);
  assert.equal("thinking" in (selection(record({ thinking: "off" }))! as object), false);
  assert.equal(selection(record({ thinking: "adaptive" }))?.thinking, "adaptive");
  const html = renderModelSettingsDocument({ templates: [], providers: [record({ thinking: "adaptive" })], health: [], selected_provider_id: "minimax", primitives: p });
  assert.match(html, /data-model-thinking="minimax">.*value="adaptive" selected/s);
  assert.match(html, /模型先思考再回答，可能增加用量和等待时间/);
  const openai = renderModelSettingsDocument({ templates: [], providers: [record({ provider_id: "openai", api_format: "openai-chat-completions", thinking: "adaptive" })], health: [], selected_provider_id: "openai", primitives: p });
  assert.match(openai, /data-model-thinking="openai">.*value="adaptive" selected/s);
});

test("thinking off is said to a marked model only: by protocol, without the round's own effort, and never when thinking is on", () => {
  const configured = (thinking: ModelProviderRecord["thinking"], thinking_off?: boolean) => prologueModelConfiguration({
    provider: record({ api_format: "openai-chat-completions", ...(thinking ? { thinking } : {}) }),
    model: { model_id: "m", enabled: true, ...(thinking_off === undefined ? {} : { thinking_off }) }, api_key: "k" })!;
  assert.deepEqual(runModelParams(configured("off", true), null), { thinking: "disabled" });
  assert.deepEqual(runModelParams(configured(undefined, true), null), { thinking: "disabled" });
  assert.deepEqual(runModelParams(configured("off"), null), {});
  assert.deepEqual(runModelParams(configured("off", false), null), {});
  assert.deepEqual(runModelParams(configured("off", true), null, "high"), { reasoningEffort: "high" });
  assert.deepEqual(runModelParams(configured("adaptive", true), null), { reasoningEffort: "medium", maxOutputTokens: 32_768 });
  assert.deepEqual(runModelParams(configured({ type: "enabled", budget_tokens: 40_000 }, true), null), { reasoningEffort: "medium", maxOutputTokens: 44_096 });
  assert.equal(runModelParams({ protocol: "anthropic-compatible", thinking_off: true }, null).thinking, "disabled");
  assert.deepEqual(runModelParams({ protocol: "openai-responses", thinking_off: true }, null), {}, "a protocol without the field sends nothing");
  assert.deepEqual(MODEL_PROVIDER_TEMPLATES.flatMap(template => template.models.filter(model => model.thinking_off).map(model => model.model_id)), ["deepseek-flash"]);
});

test("Anthropic reply limits follow the effective window, with explicit limits and thinking taking priority", () => {
  const model = { protocol: "anthropic-compatible" };
  for (const [window, expected] of [[3_000, 1_024], [64_003, 16_000], [200_000, 32_000]] as const) {
    assert.equal(runModelParams(model, null, undefined, window).maxOutputTokens, expected);
    assert.equal(replyTokens(model, window), expected);
    assert.equal(reservedOutputTokens(window, model), expected);
  }
  const configured = { ...model, max_output_tokens: 40_000 };
  assert.equal(replyTokens(configured, 64_000), 40_000);
  assert.equal(replyTokens({ ...configured, budget: { max_output_tokens: 900 } }, 64_000), 40_000, "the person's own limit for the model comes before what a round is started with");
  assert.equal(replyTokens({ ...model, budget: { max_output_tokens: 900 } }, 64_000), 900);
  assert.equal(replyTokens({ ...model, thinking: "adaptive" }, 64_000), 32_768);
  assert.deepEqual(runModelParams({ protocol: "openai-compatible" }, null, undefined, 64_000), {});
});

test("packed SDK: 开着时请求带上思考档、这一轮记下它；关着时请求里没有这个字段", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-thinking-")), project = join(root, "project");await mkdir(project);
  const bodies: any[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    const events: string[] = [], emit = (type: string, value: unknown) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value as object })}\n\n`);
    emit("message_start", { message: { id: "m" + bodies.length, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "先想一想。" } });
    emit("content_block_stop", { index: 0 });
    emit("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 1, delta: { type: "text_delta", text: "好的。" } });
    emit("content_block_stop", { index: 1 });emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } });emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  let thinking: ModelThinking | undefined = "adaptive";
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "molis.thinking.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "test", ...(thinking ? { thinking } : {}) }),
    resolveCredential: () => "test-only" });
  try {
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" }, directory = { canonical_path: project, realpath_verified: true };
    const role = { role_id: "reader", execution: "read-only" as const, prompts: [], host_tools: [] };
    const session = await adapter.createSession({ ...owner, title: "thinking" });
    const done = async (ref: never) => { for (let i = 0; i < 200; i++) { const view = await adapter.read(ref); if (view.phase === "completed") return view; await new Promise(r => setTimeout(r, 25)); } throw new Error("run did not complete"); };
    const on = await done((await adapter.start({ ...owner, directory, session, task: "说一句话。", role_id: "reader", role })).ref as never);
    assert.deepEqual(bodies[0].thinking, { type: "adaptive" });
    assert.equal(bodies[0].max_tokens, 32_768, "thinking and the answer share one output limit, raised while thinking is on");
    assert.equal(on.frozen.thinking, "adaptive", "the round records that it was asked to think");
    assert.ok(on.activity.some(item => item.name === "reasoning"), "the thinking is shown as its own activity, not as the answer");
    assert.equal(on.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "好的。");
    thinking = undefined;
    const off = await done((await adapter.start({ ...owner, directory, session, task: "再说一句。", role_id: "reader", role, budget: { context_window_tokens: 64_003 } })).ref as never);
    assert.equal("thinking" in bodies.at(-1), false, "off sends no thinking field at all");
    assert.equal(bodies.at(-1).max_tokens, 16_000, "the round's window cap narrows the default output ceiling");
    assert.equal(replyTokens({ protocol: "anthropic-compatible" }, off.frozen.model_context!.window_tokens), bodies.at(-1).max_tokens);
    assert.equal(off.frozen.thinking, undefined);
    // The raised ceiling only replaces the SDK default: an output budget the round was given is what goes out.
    thinking = "adaptive";
    await done((await adapter.start({ ...owner, directory, session, task: "第三句。", role_id: "reader", role, budget: { max_output_tokens: 900 } })).ref as never);
    assert.deepEqual(bodies.at(-1).thinking, { type: "adaptive" });
    assert.equal(bodies.at(-1).max_tokens, 900, "the round's own output budget wins over the thinking ceiling");
    // BLIND-19: a thinking budget goes out as the protocol's budget, and the answer keeps room above it.
    thinking = { type: "enabled", budget_tokens: 16_000 };
    const budgeted = await done((await adapter.start({ ...owner, directory, session, task: "第四句。", role_id: "reader", role })).ref as never);
    assert.deepEqual(bodies.at(-1).thinking, { type: "enabled", budget_tokens: 16_000 });
    assert.equal(bodies.at(-1).max_tokens, 32_768);
    assert.deepEqual(budgeted.frozen.thinking, { type: "enabled", budget_tokens: 16_000 }, "the round records the budget it thought with");
    thinking = { type: "enabled", budget_tokens: 1_024 };
    const beforeRefusal = bodies.length;
    await assert.rejects(async () => {
      const started = await adapter.start({ ...owner, directory, session, task: "不够", role_id: "reader", role, budget: { max_output_tokens: 400 } });
      await done(started.ref as never);
    }, { code: "actions.input_invalid", text_key: "workbench.prologue.error.output-limit" });
    assert.equal(bodies.length, beforeRefusal);
    thinking = { type: "enabled", budget_tokens: 40_000 };
    await done((await adapter.start({ ...owner, directory, session, task: "第五句。", role_id: "reader", role })).ref as never);
    assert.deepEqual(bodies.at(-1).thinking, { type: "enabled", budget_tokens: 40_000 }, "a budget above the usual ceiling is not cut down");
    assert.equal(bodies.at(-1).max_tokens, 44_096, "the ceiling rises to the budget plus the answer's room");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("packed SDK: 回答被输出上限截断时接着写，几段连成一条回答，界面记下一次续写", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-continue-")), project = join(root, "project");await mkdir(project);
  const bodies: any[] = [];
  const replies = [{ text: "计划第一段，", stop: "max_tokens" }, { text: "计划第二段。", stop: "end_turn" }];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    const reply = replies[bodies.length - 1] ?? replies.at(-1)!;
    const events: string[] = [], emit = (type: string, value: unknown) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value as object })}\n\n`);
    emit("message_start", { message: { id: "m" + bodies.length, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "想一想。" } });
    emit("content_block_stop", { index: 0 });
    emit("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 1, delta: { type: "text_delta", text: reply.text } });
    emit("content_block_stop", { index: 1 });emit("message_delta", { delta: { stop_reason: reply.stop, stop_sequence: null }, usage: { output_tokens: 4 } });emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "molis.continue.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "test", thinking: "adaptive" as const }),
    resolveCredential: () => "test-only" });
  try {
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" }, directory = { canonical_path: project, realpath_verified: true };
    const role = { role_id: "planner", execution: "read-only" as const, prompts: [], host_tools: [] };
    const session = await adapter.createSession({ ...owner, title: "continue" });
    const handle = await adapter.start({ ...owner, directory, session, task: "写一份计划。", role_id: "planner", role });
    let view = await adapter.read(handle.ref);
    for (let i = 0; i < 200 && view.phase !== "completed" && view.phase !== "failed"; i++) { await new Promise(r => setTimeout(r, 25)); view = await adapter.read(handle.ref); }
    assert.equal(view.phase, "completed");
    assert.equal(bodies.length, 2);
    assert.ok(JSON.stringify(bodies[1].messages).includes("计划第一段，"), "the cut-off part goes back so the model knows where it stopped");
    assert.deepEqual(view.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text), ["计划第一段，计划第二段。"], "one answer, not two");
    assert.ok(view.activity.some(item => item.name === "continue-writing"), "the continuation is shown, not hidden");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
