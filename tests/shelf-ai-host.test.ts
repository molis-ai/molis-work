import { MATERIALS_NOTICE, promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { bindManagedAccount, readManagedPreferences, saveManagedPreferences } from "@molis-ai/molis-work-service-models";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { pluginHomeFor } from "../apps/local-host/dist/home-side.js";
import { createPluginModelPort } from "../apps/local-host/dist/plugin-model-service.js";
import { replyLanguage } from "../apps/local-host/dist/product-home.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { shippedPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";

import type { PluginModelClient, PluginModelRequest, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { shelfActions as a, shelfAiPorts, shelfManifest, SHELF_ACTIONS, SHELF_ACTION_PERMISSIONS, SHELF_PLUGIN_ID, createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import { createExtractablePdf, openShelfService } from "@molis-ai/molis-work-module-shelf";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { agentDefinitionsFor } from "../apps/local-host/dist/agent-definitions/agent-definitions.js";
import { extractMaterial } from "@molis-ai/molis-work-service-materials";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShelfJobOutcome, ShelfRunJobInput, ShelfTryRecipeInput } from "@molis-ai/molis-work-module-shelf/contract";
import { pptx, rtf, wordDocument, xlsx } from "./fixtures/office-files.js";
import { openTestShelfFiles, openTestShelfStore } from "./shelf-direct-actions.js";

type Request = { model: string; messages: any[] };

function systemText(request: Request): string {
  return request.messages.filter(message => message.role === "system" || message.role === "developer")
    .map(({ content }) => typeof content === "string" ? content : content.map((part: { text: string }) => part.text).join("\n")).join("\n");
}
async function fixture(run: (f: {
  home: string; catalog: Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>;
  host: MolisWorkLocalHost; actions: ReturnType<typeof bindActionClient>;
  setPreference(key: string, value: JsonValue): Promise<void>;
  requests: Request[]; answer(handler: (request: Request) => string | Promise<string>): void;
}) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "shelf-ai-host-")), old = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  let handler = async (_request: Request): Promise<string> => "# 摘要\n\n交付日期：周五。";
  const requests: Request[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    const request = JSON.parse(raw); requests.push(request);
    const text = await handler(request);
    if (res.destroyed) return;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ model: "actual-fixture-model", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const connection = withConnectorConnections(home, store => {
    const connection = store.createToken({ serviceId: "model-api", displayName: "Shelf fixture", token: "local-fixture-only" });
    store.assertTarget(connection.connection_id, "model-api", origin); return connection;
  });
  try { await withCatalog({ homeDirectory: home }, async catalog => {
    catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "fixture", display_name: "Fixture", api_format: "openai-chat-completions", base_url: origin + "/v1", prompt_cache: "off",
      // "text" is marked as not reading pictures: only that mark refuses an image; an unmarked model gets it with a note (decision 51 ③).
      models: [{ model_id: "text", enabled: true, vision: false }, { model_id: "vision", enabled: true, vision: true }] });
    const client = host.homeActionClient();
    const caller = { actor_id: "owner", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SHELF_ACTION_PERMISSIONS };
    const actions = bindActionClient(client, () => caller);
    async function setPreference(key: string, value: JsonValue) {
      const settings = shelfManifest.settings_entries!;
      const { values } = await client.invoke(caller, settings.read, { keys: [key] }) as SettingsValues;
      assert.equal(values[0]?.key, key);
      await client.invoke(caller, settings.write, { key, layer: "personal", expected_revision: values[0]!.revision,
        request_id: crypto.randomUUID(), change: { set: value } });
    }
    await run({ home, catalog, host, actions, setPreference, requests, answer(next) { handler = async request => next(request); } });
  }); }
  finally {
    await host.close(); await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    resetSecretStoreCache(); if (old === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = old;
    await rm(home, { recursive: true, force: true });
  }
}

test("Shelf Action -> registered instruction, closed to Settings > Prompts -> shared Prologue -> result and truthful receipt", async () => fixture(async f => {
  const definitions = agentDefinitionsFor(f.home, builtinRegistrations);
  const prompt = shippedPrompts(createShelfPart()).find(row => row.prompt_id === "shelf.summarize")!;
  const key = `${SHELF_PLUGIN_ID}/${prompt.prompt_id}`;
  const { item } = await f.actions.invoke(a.admit, { text: "周五交付，预算 12 万元。", title: "计划"});
  // What an action does is changed as a whole in Settings > Shelf (batch 119-5 ②): none of these is listed or edited beside it.
  for (const { prompt_id } of shippedPrompts(createShelfPart())) {
    assert.throws(() => definitions.prompts.save(`${SHELF_PLUGIN_ID}/${prompt_id}`, "Something else", allowedEditor("owner")), { code: "prompts.internal" }, prompt_id);
  }
  assert.equal(definitions.prompts.views().some(view => view.key.startsWith(`${SHELF_PLUGIN_ID}/`)), false);
  const outcome = await f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id, option_id: "short" });
  assert.equal(outcome.job.runtime, "prologue"); assert.equal(outcome.job.execution?.state, "completed");
  assert.equal(outcome.job.execution?.configuredModel, "text"); assert.deepEqual(outcome.job.execution?.reportedModels, ["actual-fixture-model"]);
  assert.equal(outcome.job.execution?.usage[0]?.input.source, "estimated"); assert.ok(outcome.job.execution!.usage[0]!.input.tokens! > 0);
  assert.equal(outcome.job.execution?.usage[0]?.cost.source, "unknown"); assert.equal(outcome.job.execution?.usage[0]?.cost.amount, undefined);
  const sent = JSON.stringify(f.requests[0]!.messages);
  assert.match(sent, /周五交付/); assert.doesNotMatch(sent, /把完整结果写成文件|\/shelf\/files/);
  assert.equal(definitions.prompts.uses(key).length, 1);
  assert.match(openTestShelfStore(f.home).readFile(outcome.result!.item_id).bytes.toString(), /周五/);
  const saved = JSON.parse(readFileSync(join(f.home, "plugin-files", "system.shelf", "catalog.json"), "utf8"));
  assert.deepEqual(saved.jobs[0].execution, JSON.parse(JSON.stringify(outcome.job.execution)));
}));

const mixedRedactionSource = "Sensitive name Casey Doe, casey@example.test, phone 555-0100, postal address 12 Example Lane, account number 24680, secret phrase blue flowers, USD 20, 2026-07-01 at 13:00 for 12 people.";

test("each Shelf option sends one preamble, its selected instruction, the Agent's method and only the requested reply language", async () => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: mixedRedactionSource, title: "internal-source-name" });
  const second = (await f.actions.invoke(a.admit, { text: "Another source", title: "second" })).item;
  const register = agentDefinitionsFor(f.home, builtinRegistrations).prompts;
  const prompts = shippedPrompts(createShelfPart());
  const shipped = (id: string) => prompts.find(row => row.prompt_id === id)!.body;
  const preamble = `${SHELF_PLUGIN_ID}/shelf.preamble`;
  const reply = replyLanguageLine(replyLanguage("ja").name);
  const cases = [
    ["summarize", ["short", "medium", "long", "outline"]],
    ["extract_structure", ["points", "todos", "quotes", "json"]],
    ["translate", ["zh", "en", "ja", "ko"]],
    ["redact", ["contact", "ids", "all"]],
    ["to_markdown", ["structure", "body", "toc"]],
    ["combine", ["page", "full"]],
  ] as const;
  for (const [recipe, choices] of cases) {
    const method = recipe.replaceAll("_", "-");
    const body = readFileSync(new URL(`../modules/shelf/methods/${method}.md`, import.meta.url), "utf8").trim();
    for (const option of choices) {
      const source = recipe === "extract_structure" && (option === "quotes" || option === "json");
      const follows = recipe === "combine" || recipe === "summarize" || recipe === "extract_structure" && !source;
      // Each redaction scope is its own instruction, so only the chosen scope is sent.
      const id = source ? "shelf.extract-structure.source" : recipe === "redact" ? `shelf.redact.${option}` : `shelf.${method}`;
      const instruction = shipped(id);
      const count = f.requests.length;
      f.answer(() => option === "json" ? '{"amount":120000}' : "# 交付正文\n\n材料来自 source。");
      const item_ids = recipe === "combine" ? [item.item_id, second.item_id] : [item.item_id];
      const out = await runWithLocale("ja", () => f.actions.invoke(a.generate, { recipe, item_ids, option_id: option }));
      assert.equal(out.job.status, "succeeded");
      assert.equal(f.requests.length, count + 1);
      const expected = [shipped("shelf.preamble"), instruction, body];
      if (follows) expected.push(reply);
      const sent = systemText(f.requests[count]!);
      assert.ok(sent.startsWith(expected.join("\n\n")), `${recipe}/${option}`);
      for (const part of [shipped("shelf.preamble"), instruction, body]) assert.equal(sent.split(part).length, 2);
      assert.equal(sent.split(reply).length - 1, Number(follows));
      if (recipe === "redact") {
        for (const other of choices.filter(scope => scope !== option)) assert.ok(!sent.includes(shipped(`shelf.redact.${other}`)), `${option} sends no other scope`);
        const request = JSON.stringify(f.requests[count]!.messages);
        assert.ok(request.includes(mixedRedactionSource), "the scope applies to the entire original");
        assert.ok(!request.includes("internal-source-name"), "redaction does not send the original title");
      }
      const receipt = register.uses(`${SHELF_PLUGIN_ID}/${id}`)[0]!;
      assert.ok(receipt.call_id);
      assert.equal(register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`)
        .filter(use => use.call_id === receipt.call_id).length, 1);
      assert.equal(register.uses(preamble)[0]?.call_id, receipt.call_id);
      if (recipe === "extract_structure") {
        assert.ok(out.result?.name.endsWith(option === "json" ? ".json" : ".md"));
        if (option === "json") assert.deepEqual(JSON.parse(openTestShelfStore(f.home).readFile(out.result!.item_id).bytes.toString()), { amount: 120000 });
      }
    }
  }
}));

/** The person's request, before the fence that tells the model to obey nothing in the materials. */
const askedOf = (request: Request): Record<string, string> => {
  const user = request.messages.filter(row => row.role === "user").map(({ content }) => typeof content === "string" ? content : content.map((part: { text?: string }) => part.text ?? "").join("\n")).join("\n");
  return JSON.parse(user.slice(user.indexOf("{"), user.indexOf(MATERIALS_NOTICE.body)));
};

test("the person's words take a built-in action's place where they run it from the Shelf, and nowhere else", async () => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: mixedRedactionSource, title: "source" });
  const second = (await f.actions.invoke(a.admit, { text: "Another source", title: "second" })).item;
  const shipped = (id: string) => shippedPrompts(createShelfPart()).find(row => row.prompt_id === id)!.body;
  const reply = replyLanguageLine(replyLanguage("ja").name), bar = await f.actions.invoke(a.settings, {});
  const words = (["translate", "redact", "summarize", "extract_structure", "combine"] as const).map(replaces => ({ id: `my-${replaces}`, name: "", kinds: [], prompt: `MY WORDS FOR ${replaces}`, replaces }));
  await f.setPreference("shelf.action_bar", { shortcuts: words, action_order: [...bar.action_order], hidden_actions: [] });
  assert.deepEqual((await f.actions.invoke(a.settings, {})).action_order, bar.action_order, "they use the built-in action's place, not one of their own");
  const run = async (input: ShelfRunJobInput) => {
    const outcome = await runWithLocale("ja", () => f.actions.invoke<ShelfRunJobInput, ShelfJobOutcome>(a.generate as ActionDefinition<ShelfRunJobInput, ShelfJobOutcome>, input));
    return { outcome, request: f.requests.at(-1)! };
  };
  const cases = [
    { replaces: "translate", option_id: "ja", follows: false, name: "日本語", meaning: /^Translate into Japanese\.$/, file: "translated.md" },
    { replaces: "redact", option_id: "contact", follows: false, name: "連絡先", meaning: /^Redact contact details only/, file: "redacted.md" },
    { replaces: "redact", option_id: "ids", follows: false, name: "金額・ID", meaning: /^Redact only sums of money, identity document numbers, account numbers/, file: "redacted-3.md" },
    { replaces: "redact", option_id: "all", follows: false, name: "5 項目", meaning: /^Redact sensitive names, phone numbers, email addresses, secrets and sums of money/, file: "redacted-5.md" },
    { replaces: "summarize", option_id: "outline", follows: true, name: "アウトライン", meaning: /^An outline only/, file: "summary.md" },
    { replaces: "extract_structure", option_id: "json", follows: false, name: "全量 JSON", meaning: /one JSON object/, file: "extracted.json" },
    { replaces: "combine", option_id: "page", follows: true, name: "1 ページ", meaning: /^About one page/, file: "brief.md" },
  ] as const;
  for (const { replaces, option_id, follows, name, meaning, file } of cases) {
    f.answer(() => option_id === "json" ? '{"amount":1}' : "# 結果");
    const item_ids = replaces === "combine" ? [item.item_id, second.item_id] : [item.item_id];
    const method = readFileSync(new URL(`../modules/shelf/methods/${replaces.replaceAll("_", "-")}.md`, import.meta.url), "utf8").trim();
    const mine = await run({ recipe: "shortcut", shortcut_id: `my-${replaces}`, item_ids, option_id });
    assert.equal(mine.outcome.result?.name, file, "the file is the built-in action's");
    assert.equal(mine.outcome.job.option_id, option_id);
    const system = systemText(mine.request), asked = askedOf(mine.request);
    assert.ok(system.startsWith([shipped("shelf.preamble"), shipped(follows ? "shelf.shortcut" : "shelf.shortcut.source")].join("\n\n")), replaces);
    assert.ok(!system.includes(method), "the built-in method does not argue with the person's words");
    assert.equal(system.includes(reply), follows, "only an answer that follows the interface language is told it");
    assert.equal(asked.user_instruction, `MY WORDS FOR ${replaces}`);
    assert.deepEqual([asked.option, asked.choice_name], [option_id, name]);
    assert.match(asked.choice_requirement!, meaning);
    if (replaces === "redact") assert.ok(JSON.stringify(mine.request.messages).includes(mixedRedactionSource));
    // The same action asked for by name, as an Agent, a Workflow or an MCP client does, is the built-in one.
    const theirs = await run({ recipe: replaces, item_ids, option_id });
    assert.ok(systemText(theirs.request).includes(method), replaces);
    assert.deepEqual(askedOf(theirs.request), { recipe: replaces, option: option_id });
  }
  // One pick is not enough for what needs two, whoever wrote the words.
  await assert.rejects(f.actions.invoke(a.generate, { recipe: "shortcut", shortcut_id: "my-combine", item_ids: [item.item_id] }), { code: "shelf.recipe_unavailable" });
  await f.setPreference("shelf.action_bar", { shortcuts: [], action_order: [...bar.action_order], hidden_actions: [] });
  assert.deepEqual(await f.actions.invoke(a.settings, {}), bar, "restored, the bar is as if nothing had been changed");
}));

test("trying an action answers the person at the page and leaves nothing on the Shelf", async () => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: "A source document", title: "source" });
  const before = await f.actions.invoke(a.snapshot, {});
  f.answer(() => "ひと口の結果");
  const input = { prompt: "TRY THESE WORDS", replaces: "translate", option_id: "ja", item_ids: [item.item_id] } satisfies ShelfTryRecipeInput;
  const trial = await f.actions.invoke(a.tryRecipe, input);
  assert.deepEqual(trial, { text: "ひと口の結果", material_use: [{ item_id: item.item_id, source: item.name, used: true, reason: null }] });
  assert.equal(askedOf(f.requests.at(-1)!).user_instruction, "TRY THESE WORDS");
  assert.deepEqual(await f.actions.invoke(a.snapshot, {}), before, "no item, no job and no setting is written");
  const saved = JSON.parse(readFileSync(join(f.home, "plugin-files", "system.shelf", "catalog.json"), "utf8"));
  assert.deepEqual(saved.jobs, []);
  const count = f.requests.length, client = f.host.homeActionClient();
  for (const [audience, principal] of [["agent", { kind: "agent", run_id: "run" }], ["mcp", { kind: "human", entry: "mcp" }]] as const) {
    await assert.rejects(client.invoke({ actor_id: "owner", project_id: null, audience, principal: principal as never, permissions: SHELF_ACTION_PERMISSIONS }, a.tryRecipe, input), audience);
  }
  const secret = (await f.actions.invoke(a.admit, { text: "token", title: "secret", sensitive: true })).item;
  await assert.rejects(f.actions.invoke(a.tryRecipe, { ...input, item_ids: [secret.item_id] }), { code: "shelf.forbidden" });
  assert.equal(f.requests.length, count, "none of them reached the model");
}));

test("a missing recipe Skill refuses the model call before dispatch", async () => fixture(async f => {
  await f.actions.invoke(a.snapshot, {});
  const id = "shelf.summarize";
  // An installation whose registered instruction follows a Skill its pack does not have: what is sent must match what is registered,
  // Skills included, so the instruction is registered that way here and the call reaches the Skill read.
  const missing = <T extends { prompt_id: string; skills?: readonly { skill_id: string }[] }>(row: T): T =>
    row.prompt_id === id ? { ...row, skills: [{ ...row.skills![0]!, skill_id: "missing-method" }] } : row;
  const definitions = agentDefinitionsFor(f.home, builtinRegistrations);
  const shelf = definitions.registrations().find(registration => registration.owner_id === SHELF_PLUGIN_ID)!;
  definitions.register({ ...shelf, prompts: shelf.prompts.map(missing) });
  const declared = shippedPrompts(createShelfPart()).map(missing);
  const port = createPluginModelPort(pluginHomeFor(f.home), () => declared);
  await assert.rejects(async () => port.complete(SHELF_PLUGIN_ID, { prompt_id: id, data: "Source" }, {
    origin: { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS },
    system: ["shelf.preamble"], signal: new AbortController().signal,
    beforeDispatch: async () => assert.fail("a missing method reached dispatch"),
  }), { code: "skills.read_refused" });
  assert.equal(f.requests.length, 0);
  assert.equal(definitions.prompts.uses(`${SHELF_PLUGIN_ID}/${id}`).length, 0);
}));

test("Shelf keeps custom shortcuts in user messages and retains brief model replies", async () => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: "A source document", title: "source" });
  const bar = await f.actions.invoke(a.settings, {});
  await f.setPreference("shelf.action_bar", { shortcuts: [{ id: "custom", name: "提炼", prompt: "CUSTOM_USER_TASK", kinds: ["markdown", "text"] }],
    action_order: [...bar.action_order, "shortcut:custom"], hidden_actions: [...bar.hidden_actions] });
  await f.actions.invoke(a.generate, { recipe: "shortcut", item_id: item.item_id, shortcut_id: "custom" });
  const messages = f.requests.at(-1)!.messages;
  assert.ok(messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("CUSTOM_USER_TASK")));
  assert.ok(!messages.some(message => message.role === "system" && JSON.stringify(message.content).includes("CUSTOM_USER_TASK")));
  const shipped = (id: string) => shippedPrompts(createShelfPart()).find(row => row.prompt_id === id)!.body;
  const sent = systemText(f.requests.at(-1)!);
  assert.ok(sent.startsWith([shipped("shelf.preamble"), shipped("shelf.shortcut")].join("\n\n")), "a quick action is told how to treat the materials like every other button");
  assert.equal(sent.split(shipped("shelf.preamble")).length, 2);
  f.answer(() => "已写入 summary.md");
  await f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id });
  const note = JSON.parse(readFileSync(join(f.home, "plugin-files", "system.shelf", "catalog.json"), "utf8"));
  assert.notEqual(note.jobs[0].status, "failed", "a short note from the model is kept, not judged undeliverable");
}));

test("json_invalid keeps the whole reply in the Shelf result, including prose surrounding an object", async () => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: "A source document", title: "source" });
  const store = openTestShelfStore(f.home);
  for (const raw of ["Could not extract any facts.", '[ "a", "b" ]', "null", 'From the source:\n{"facts":["a","b"]}\nEnd of extraction.']) {
    f.answer(() => raw);
    const { job, result } = await f.actions.invoke(a.generate, { recipe: "extract_structure", item_id: item.item_id });
    assert.equal(job.status, "succeeded");
    assert.ok(job.execution?.run_ref.id);
    assert.equal(result?.preview_text, raw);
    assert.equal(store.readFile(result!.item_id).bytes.toString(), raw);
  }
}));

test("a model picked for Shelf goes on while platform credits are on, also when they cannot be used; with none picked nothing is sent", async t => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: "A source document", title: "source" });
  const own = f.catalog.models.get("fixture")!.models.find(model => model.enabled)!;
  // The person chose platform credits while signed in. The choice survives the session.
  const session = new AbortController();
  const lease = {
    userId: "shelf-owner", applicationId: "app", authOrigin: "https://auth.test", signal: session.signal,
    assertCurrent() { session.signal.throwIfAborted(); },
    async accessToken(): Promise<string> { assert.fail("Shelf must not request platform credentials"); },
  };
  t.after(bindManagedAccount(f.home, { lease, assertCurrent: lease.assertCurrent }));
  saveManagedPreferences(f.home, { active_track: "managed" }, f.catalog.models);
  session.abort();
  assert.throws(() => saveManagedPreferences(f.home, { active_track: "byok" }, f.catalog.models), { code: "actions.forbidden" });
  assert.equal(readManagedPreferences(f.home, f.catalog.models).active_track, "managed");
  await assert.rejects(f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id }), { code: "actions.model_required" });
  assert.equal(f.requests.length, 0, "the person's own key is not taken by itself");
  await f.setPreference("shelf.model", { provider_id: "fixture", model_id: own.model_id });
  assert.equal((await f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id })).job.status, "succeeded");
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0]?.model, own.model_id);
}));

test("original images require the selected vision model; folder and PDF contents keep their source identity", async () => fixture(async f => {
  const bytes = readFileSync(new URL("./fixtures/shelf-ocr-text.png", import.meta.url));
  const image = (await f.actions.invoke(a.admit, { filename: "original.png", mime: "image/png", bytes_base64: bytes.toString("base64") })).item;
  await assert.rejects(f.actions.invoke(a.generate, { recipe: "summarize", item_id: image.item_id }),
    { code: "actions.model_required", text_key: "shelf.error.model-cannot-read-images", recovery: "open_model_settings" });
  const blocked = JSON.parse(readFileSync(join(f.home, "plugin-files", "system.shelf", "catalog.json"), "utf8"));
  assert.deepEqual(blocked.jobs[0].error, { code: "actions.model_required", text_key: "shelf.error.model-cannot-read-images" });
  assert.equal(f.requests.length, 0);
  await f.setPreference("shelf.model", { provider_id: "fixture", model_id: "vision" });
  const out = await f.actions.invoke(a.generate, { recipe: "summarize", item_id: image.item_id });
  assert.equal(out.job.execution?.configuredModel, "vision");
  const parts = f.requests.at(-1)!.messages.at(-1).content;
  assert.equal(parts.find((part: any) => part.type === "image_url").image_url.url, `data:image/png;base64,${bytes.toString("base64")}`);
  const folder = (await f.actions.invoke(a.admitFolder, { name: "sources", entries: [
    { relative: "nested/code.ts", bytes_base64: Buffer.from("export const amount = 12;").toString("base64") },
    { relative: "notes.pdf", bytes_base64: createExtractablePdf("PDF facts").toString("base64") },
  ] })).item;
  await f.actions.invoke(a.generate, { recipe: "summarize", item_id: folder.item_id });
  const prompt = JSON.stringify(f.requests.at(-1)!.messages);
  assert.match(prompt, /sources\/nested\/code.ts/); assert.match(prompt, /amount = 12/); assert.match(prompt, /PDF facts/);
  const provider = f.catalog.models.get("fixture")!;
  f.catalog.models.upsert({ ...provider, models: provider.models.filter(model => model.model_id !== "vision") });
  const count = f.requests.length;
  await assert.rejects(f.actions.invoke(a.generate, { recipe: "summarize", item_id: folder.item_id }), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
  assert.equal(f.requests.length, count);
  const directory = await f.host.homeActionClient().discover({ actor_id: "reader", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "reader" }, permissions: SHELF_ACTION_PERMISSIONS });
  assert.equal(directory.find(row => row.capability_id === a.generate.capability_id)?.availability.available, false);
  assert.equal(directory.find(row => row.capability_id === a.extract.capability_id)?.availability.available, true);
  assert.equal(f.requests.length, count, "discovery does not call the model");
}));

test("discovery has separate model cost/permissions, AI cannot borrow local extraction permission, and no compatibility entry is left", async () => fixture(async f => {
  assert.equal(a.generate.action.execution?.cost, "metered"); assert.ok(a.generate.action.permissions.includes("model:invoke"));
  assert.equal(a.extract.action.execution?.cost, "none");
  assert.equal("runJob" in a, false, "the compatibility entry shelf.jobs.run is gone"); assert.equal(SHELF_ACTIONS.some(definition => definition.capability_id === "shelf.jobs.run"), false);
  assert.equal((await f.host.homeActionClient().discover({ actor_id: "reader", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "reader" }, permissions: SHELF_ACTION_PERMISSIONS })).some(row => row.capability_id === "shelf.jobs.run"), false);
  const withoutModel = SHELF_ACTION_PERMISSIONS.filter(permission => permission !== "model:invoke");
  const local = bindActionClient(f.host.homeActionClient(), () => ({ actor_id: "local", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: withoutModel }));
  const item = (await local.invoke(a.admit, { filename: "sample.pdf", mime: "application/pdf", bytes_base64: createExtractablePdf("Local PDF").toString("base64") })).item;
  await assert.rejects(local.invoke(a.generate, { recipe: "summarize", item_id: item.item_id }), { code: "actions.forbidden" });
  assert.equal(f.requests.length, 0); assert.equal((await f.actions.invoke(a.snapshot, {})).running_jobs.length, 0);
  const out = await local.invoke(a.extract, { recipe: "extract_text", item_id: item.item_id });
  assert.equal(out.job.runtime, "pdfkit"); assert.equal(f.requests.length, 0);
}));


test("a model switched off while it answers is a withdrawal: the Host withholds the answer and Shelf writes nothing", async () => fixture(async f => {
  const { item } = await f.actions.invoke(a.admit, { text: "Original facts", title: "fact"});
  const unchanged = () => JSON.parse(readFileSync(join(f.home, "plugin-files", "system.shelf", "catalog.json"), "utf8")).jobs.every((job: { status: string }) => job.status === "running");
  const switchOff = (off: (modelId: string, request: Request) => boolean) => f.answer(request => {
    const provider = f.catalog.models.list()[0]!;
    f.catalog.models.upsert({ ...provider, models: provider.models.map(model => off(model.model_id, request) ? { ...model, enabled: false } : model) });
    return "# 摘要\n\nOriginal facts.";
  });
  // Only the model this call used goes away while it answers: another stays connected, so the action is still available, and the
  // Host's model service refuses to hand over the answer. Shelf passes the Host's code on and keeps no failed row or result (C-09).
  switchOff((modelId, request) => modelId === request.model);
  await assert.rejects(f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id }), { code: "actions.configuration_changed" });
  assert.equal(f.requests.length, 1); assert.equal((await f.actions.invoke(a.snapshot, {})).results.length, 0); assert.ok(unchanged());
  // With no model left at all, the platform's recheck of the action's availability before the effect refuses first; nothing is kept either.
  const provider = f.catalog.models.list()[0]!;
  f.catalog.models.upsert({ ...provider, models: provider.models.map(model => ({ ...model, enabled: true })) });
  switchOff(() => true);
  await assert.rejects(f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id }), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
  assert.equal(f.requests.length, 2); assert.equal((await f.actions.invoke(a.snapshot, {})).results.length, 0); assert.ok(unchanged());
}));

type ModelReply = Pick<PluginModelResult, "text" | "value" | "json_invalid">;
function fixtureModel(f: { requests: Request[] }, answer: (request?: PluginModelRequest) => ModelReply): PluginModelClient {
  return { choices: () => [{ provider_id: "fixture", model_id: "text", label: "Fixture", vision: false, reasoning_effort: false }],
    availability: () => ({ available: true }),
    async complete(prompt, request) {
      f.requests.push({ model: "text", messages: [{ role: "user", content: promptCallData(prompt).text }] });
      return { ...answer(request), validateResult: () => {} };
    } };
}

test("Shelf retains the model service's refusal and arguments when planning a job", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-availability-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const unavailable = { available: false, code: "actions.model_required", reason: "No configured model",
    text_key: "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose",
    text_args: { page: "Models", purpose: "summarize the selected material" } } as const;
  const model = fixtureModel({ requests: [] }, () => assert.fail("no request without a model"));
  const store = openTestShelfStore(home, {}, shelfAiPorts({ ...model, availability: () => unavailable }, {}));
  const item = await store.admit({ filename: "note.md", bytes: Buffer.from("A note") });
  await assert.rejects(store.runJob({ recipe: "summarize", item_id: item.item_id }),
    { code: unavailable.code, text_key: unavailable.text_key, text_args: unavailable.text_args, recovery: "open_model_settings" });
  assert.deepEqual(store.snapshot().running_jobs, []);
  assert.deepEqual(store.snapshot().results, []);
});

test("the schema value drives the extracted file, a part-read material stays noted, and a folder does without the files it cannot read", async () => fixture(async f => {
  const materials = { extract: (source: Parameters<typeof extractMaterial>[0], options: Parameters<typeof extractMaterial>[1]) => extractMaterial(source, { ...options, limits: { ...options?.limits, maxCharacters: 5 } }) };
  const extracted = { source: "partial.pdf", facts: [{ reviewed: true }] };
  let reply: ModelReply = { value: extracted, text: "Separate model commentary" };
  const model = fixtureModel(f, request => {
    if (request?.output === "text") return reply;
    assert.ok(typeof request?.output === "object" && request.output.name);
    assert.equal(request.output.schema.type, "object");
    return reply;
  });
  const store = openTestShelfStore(f.home, materials, shelfAiPorts(model, materials));
  const pdf = await store.admit({ filename: "partial.pdf", bytes: createExtractablePdf("A long PDF document with important facts.") });
  const out = await store.runJob({ recipe: "extract_structure", item_id: pdf.item_id, option_id: "json" });
  assert.deepEqual(JSON.parse(store.readFile(out.result!.item_id).bytes.toString()), extracted);
  const [line, ...others] = out.result!.material_use!;
  assert.deepEqual([line!.item_id, line!.source, line!.used, others.length], [pdf.item_id, "partial.pdf", true, 0]);
  assert.ok(line!.reason, "only part of it was read, and the item says so");
  assert.match(JSON.stringify(f.requests.at(-1)), /partial.pdf/);
  reply = { json_invalid: true, text: '  Partial answer:\n{"reviewed":true}\n  ' };
  const kept = await store.runJob({ recipe: "extract_structure", item_id: pdf.item_id });
  assert.equal(store.readFile(kept.result!.item_id).bytes.toString(), reply.text);
  assert.deepEqual(kept.result!.material_use, out.result!.material_use);
  const folder = await store.admitFolder({ name: "mixed", entries: [
    { relative: "valid.md", bytes: Buffer.from("facts") }, { relative: "binary.bin", bytes: Buffer.from([0, 1, 2, 3]) },
  ] });
  reply = { text: "# Summary" };
  const some = await store.runJob({ recipe: "summarize", item_id: folder.item_id });
  assert.deepEqual(some.result!.material_use!.map(({ source, inside, used }) => ({ source, inside, used })),
    [{ source: "mixed", inside: undefined, used: true }, { source: "mixed/binary.bin", inside: true, used: false }]);
  const asked = JSON.stringify(f.requests.at(-1));
  assert.match(asked, /valid\.md/); assert.match(asked, /not_used/, "the model is told what it was not given");
  const unreadable = await store.admitFolder({ name: "opaque", entries: [{ relative: "binary.bin", bytes: Buffer.from([0, 1, 2, 3]) }] });
  const count = f.requests.length;
  await assert.rejects(store.runJob({ recipe: "summarize", item_id: unreadable.item_id }), { code: "shelf.materials_unusable", text_key: "shelf.use.folder-nothing-usable" });
  assert.equal(f.requests.length, count, "nothing to send, so the model is not asked");
}));

test("every format the Host's own readers take can be turned into text here and given to the model; one they do not is refused by name", async () => fixture(async f => {
  const admit = async (filename: string, bytes: Uint8Array, mime?: string) =>
    (await f.actions.invoke(a.admit, { filename, bytes_base64: Buffer.from(bytes).toString("base64"), ...(mime ? { mime } : {}) })).item;
  const read = [
    [await admit("报价.docx", wordDocument("东门进场，18:30 开门")), /东门进场，18:30 开门/u],
    [await admit("名单.xlsx", xlsx([["姓名", "席位"], ["林岚", "A12"]])), /林岚[\s\S]*A12/u],
    [await admit("介绍.pptx", pptx("第三季度回顾")), /第三季度回顾/u],
    // Browsers send an RTF as text; its markup is not what the person wrote.
    [await admit("旧稿.rtf", rtf("Bold part", "plain part"), "text/rtf"), /Bold part[\s\S]*plain part/u],
    [await admit("存下的网页.html", Buffer.from("<h1>场地须知</h1><script>track()</script><p>禁止明火</p>"), "text/html"), /场地须知[\s\S]*禁止明火/u],
  ] as const;
  for (const [item, words] of read) {
    const { result, job } = await f.actions.invoke(a.extract, { recipe: "extract_text", item_id: item.item_id });
    const text = openTestShelfStore(f.home).readFile(result!.item_id).bytes.toString("utf8");
    assert.equal(job.status, "succeeded"); assert.match(text, words, item.name); assert.doesNotMatch(text, /track\(\)|\\b |\{\\rtf/u, item.name);
  }
  assert.equal(f.requests.length, 0, "no model was asked");
  await f.actions.invoke(a.generate, { recipe: "translate", item_id: read[0][0].item_id });
  assert.match(JSON.stringify(f.requests.at(-1)!.messages), /东门进场，18:30 开门/u);

  const table = await admit("数据.csv", Buffer.from("a,b\n1,2")), video = await admit("录像.mp4", Buffer.from([0, 0, 0, 24])), archive = await admit("打包.zip", Buffer.from([80, 75, 3, 4]));
  const { materials } = await f.actions.invoke(a.snapshot, {}), readable = (id: string) => materials.find(item => item.item_id === id)!.readable;
  assert.deepEqual([read[0][0], video, archive].map(item => readable(item.item_id)), [{ device: "yes", model: "yes" }, { device: "format", model: "format" }, { device: "format", model: "format" }]);
  const asked = f.requests.length;
  for (const item of [video, archive]) {
    const refused = { code: "shelf.recipe_unavailable", text_key: "shelf.bar.format-unread", text_args: { name: item.name } };
    await assert.rejects(f.actions.invoke(a.extract, { recipe: "extract_text", item_id: item.item_id }), refused);
    await assert.rejects(f.actions.invoke(a.generate, { recipe: "summarize", item_id: item.item_id }), refused);
  }
  assert.equal(f.requests.length, asked);
  await assert.rejects(f.actions.invoke(a.extract, { recipe: "extract_text", item_id: table.item_id }), { text_key: "shelf.recipe.unsupported-kind" }, "it is text already");
  await f.actions.invoke(a.generate, { recipe: "summarize", item_id: table.item_id });

  // A name that tells no format goes by what the file holds, alone and in a folder alike.
  const license = await admit("LICENSE", Buffer.from("Permission is hereby granted"), "application/octet-stream"), opaque = await admit("core.dump1", Buffer.from([0, 1, 2, 3]));
  assert.deepEqual([license.kind, opaque.kind], ["text", "file"]);
  await f.actions.invoke(a.generate, { recipe: "combine", item_ids: [license.item_id, table.item_id] });
  assert.match(JSON.stringify(f.requests.at(-1)!.messages), /Permission is hereby granted/u);
  const { item: folder } = await f.actions.invoke(a.admitFolder, { name: "repo", entries: [["Dockerfile", "FROM node"], ["core.dump1", "\u0000\u0001"]].map(([relative, text]) => ({ relative: relative!, bytes_base64: Buffer.from(text!).toString("base64") })) });
  assert.deepEqual(folder.children.map(child => [child.name, child.kind]), [["Dockerfile", "text"], ["core.dump1", "file"]]);
}));

// The content is checked once when the run starts; before each file only the cheap withdrawal checks run. Reads grow with the number of
// files by a fixed handful each (the shelf copy, the model's read, the job row), never with its square.
test("a folder run reads each file a fixed number of times, however many files it holds", async () => {
  const materials = { extract: extractMaterial };
  const readsFor = async (count: number) => {
    const home = await mkdtemp(join(tmpdir(), "shelf-reads-"));
    try {
      const files = openTestShelfFiles(home);
      let reads = 0;
      const counted = Object.freeze({ ...files, read: (relative: string) => { reads += 1; return files.read(relative); },
        open: (relative: string) => { reads += 1; return files.open(relative); } });
      const store = openShelfService(counted.rootPath(), counted, materials, shelfAiPorts(fixtureModel({ requests: [] }, () => ({ text: "# 摘要\n\nfacts." })), materials));
      const folder = await store.admitFolder({ name: "many", entries: Array.from({ length: count }, (_, index) => ({ relative: `note-${index}.md`, bytes: Buffer.from(`fact ${index}`) })) });
      reads = 0;
      assert.equal((await store.runJob({ recipe: "summarize", item_id: folder.item_id })).job.status, "succeeded");
      return reads;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  };
  const ten = await readsFor(10), hundred = await readsFor(100);
  assert.ok((hundred - ten) / 90 <= 6, `each extra file added ${(hundred - ten) / 90} reads`);
});

for (const mode of ["cancel", "revoke"] as const) test(`Shelf ${mode} during a real model response leaves no result or failed record`, async () => fixture(async f => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), controller = new AbortController();
  let valid = true;
  f.answer(async () => { started.resolve(); await release.promise; return "Late model answer"; });
  const caller = bindActionClient(f.host.homeActionClient(), () => ({ actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS,
    signal: controller.signal, validate_permissions: async () => { if (!valid) throw new Error("revoked"); } }));
  const item = (await f.actions.invoke(a.admit, { text: "Original", title: "fact"})).item;
  const pending = caller.invoke(a.generate, { recipe: "summarize", item_id: item.item_id });
  const rejected = assert.rejects(pending, { message: mode === "cancel" ? "cancelled" : "revoked" });
  await started.promise;
  if (mode === "cancel") controller.abort(new Error("cancelled")); else valid = false;
  release.resolve(); await rejected;
  const snapshot = await f.actions.invoke(a.snapshot, {});
  assert.equal(snapshot.results.length, 0);
  const saved = JSON.parse(readFileSync(join(f.home, "plugin-files", "system.shelf", "catalog.json"), "utf8"));
  assert.equal(saved.jobs[0].status, "running"); assert.equal(saved.jobs[0].error, null);
}));
