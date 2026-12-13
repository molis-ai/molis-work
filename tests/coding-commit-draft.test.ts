import { allowedEditor } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitDraftMaterial, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { requestEnvelope } from "./coding-request-data.js";
import { DRAFT_RESULT } from "../apps/local-host/dist/draft-instructions.js";
import { replyLanguage } from "../apps/local-host/dist/reply-language.js";
import { promptHash, replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { createFormPlugin } from "@molis-ai/molis-work-plugin-form";
import { draftText, homeAgentDefinitions, rememberUiLocale } from "@molis-ai/molis-work-app-local-host";
import { registerPluginAgentDefinitions } from "../apps/local-host/dist/plugin-instructions.js";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const instructions = codingPrompts.filter(prompt => prompt.kind === "instruction");
const shipped = (id: string) => codingPrompts.find(prompt => prompt.prompt_id === id)!;
const CODING_COMMIT_DRAFT = shipped("coding.commit-draft"), CODING_HISTORY_SUMMARY = shipped("coding.history-summary");

const run = (task: string, answer: string, receipt: "round" | "person" | "host" | "missing" = "round") => ({
  ...(receipt === "round" ? { round: { origin_task: task, request: "continue" } }
    : receipt === "missing" ? {} : { original_input: { text: task, written_by: receipt } }),
  turns: [{ turn_id: "u", kind: "user", text: "MODEL_ONLY including an attachment", at: null },
    { turn_id: "a", kind: "assistant", text: answer, at: null }],
}) as unknown as AgentRunView;
const change = (path: string, before: string | null, after: string, execution = "applied", kind?: "added" | "modified" | "deleted") => ({ files: [{ path, kind: kind ?? (before === null ? "added" : "modified"), added_lines: kind === "deleted" ? 0 : 1, removed_lines: before === null ? 0 : 1,
  review: { review_id: "r", before_text: before, after_text: after, decision: "approved", execution } }] }) as never;

test("提交说明的材料：计划标题、每轮的要求与结论、实际落盘的改动；没落盘的不算；太长时先舍最早的轮次", () => {
  const { material } = commitDraftMaterial({ planTitle: "让 @ 引用支持无扩展名文件", rounds: [
    { number: 4, run: run("按计划执行", "改了 mentionedPaths"), change: change("src/mentions.ts", "a\nfilter(/[./]/)\nc\n", "a\nfilter(none)\nc\n") },
    { number: 5, run: run("删掉旧配置", "删除 legacy.cfg"), change: change("legacy.cfg", "old=1\n", "", "applied", "deleted") },
    { number: 9, run: run("只提到裸名字又读不到时不要留空标题", "加了 parts 为空时原样返回"), change: change("src/rejected.ts", "x\n", "y\n", "not-applied") },
  ] });
  assert.match(material, /^Plan: 让 @ 引用支持无扩展名文件\n\n### Round 4\nRequest: 按计划执行\nConclusion: 改了 mentionedPaths/);
  assert.doesNotMatch(material, /MODEL_ONLY|Request: continue/);
  assert.match(material, /#### src\/mentions\.ts \(modified, \+1 −1\)\n.*- filter\(\/\[\.\/\]\/\)\n\+ filter\(none\)/s);
  assert.match(material, /#### legacy\.cfg \(deleted, \+0 −1\)\n- old/);
  assert.doesNotMatch(material, /rejected\.ts/, "a write that never landed is not described as a change");
  const { material: long } = commitDraftMaterial({ rounds: Array.from({ length: 20 }, (_, index) => index + 1).map(number => ({ number, run: run("第 " + number + " 轮的要求", "x"), change: change("f" + number + ".ts", null, "y\n".repeat(20_000)) })) });
  assert.ok(long.includes("+ y\n".repeat(15_000)));
  assert.match(long, /### Round 1\n/, "the oldest applied round is still in the material"); assert.match(long, /### Round 20/);
});

test("commit drafts use only the person's original input if the round receipt is missing", () => {
  const { material } = commitDraftMaterial({ rounds: (["person", "host", "missing"] as const).map((receipt, i) => ({
    number: i + 1, run: run("TASK_" + receipt, "Applied", receipt), change: change(receipt + ".ts", "old", "new"),
  })) });
  assert.match(material, /Request: TASK_person/);
  assert.doesNotMatch(material, /TASK_host|TASK_missing|MODEL_ONLY/);
  assert.match(material, /#### host\.ts/);
  assert.match(material, /#### missing\.ts/);
});

test("packed SDK: short drafts share their owning Runtime, have no tools and leave no draft workspace", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-draft-")); const bodies: any[] = [];
  const reply = "feat: 裸名字也能用 @ 引用\n\n- 放行不带 . 和 / 的名字\n\n補足：対象は拡張子のないファイルです。";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    bodies.push(JSON.parse(raw));
    const events: string[] = [], emit = (type: string, value: unknown) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value as object })}\n\n`);
    emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 120, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply } });
    emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 30 } }); emit("message_stop", {});
    response.writeHead(200, { "content-type": "text/event-stream" }); response.end(events.join(""));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "d1cf6e7b-0b18-4d2d-8011-b58cf2e8dc41", appVersion: "1.0.0" }, storageRoot: join(home, "owner-runtime"), modelConfiguration: async () => null });
  const options = { homeDirectory: home, env: { MOLIS_WORK_TEXT_API_KEY: "test-only", MOLIS_WORK_TEXT_BASE_URL: `http://127.0.0.1:${address.port}`,
    MOLIS_WORK_TEXT_API_FORMAT: "anthropic-messages", MOLIS_WORK_TEXT_MODEL: "fixture" }, resolveInference: async () => adapter.inference };
  // A draft's instruction is always one its plugin registered, while it runs (PG-051): here Form's, so Coding's own prompts stay unused below.
  const form = createFormPlugin(), coding = createCodingPlugin();
  const running = (directory: string) => { for (const definition of [form, coding]) registerPluginAgentDefinitions(testPluginPlatformHome(directory, () => undefined), definition, `${definition.manifest.plugin_uuid}-install`); };
  running(home);
  const fixturePlugin = "320281a5-951e-4d88-8059-982a0578e75e", fixturePrompt = "form.draft-questions";
  const formCaller = { plugin_id: fixturePlugin, declaration: form };
  const rules = homeAgentDefinitions(home).prompts.view(`${fixturePlugin}/${fixturePrompt}`).default_body.split("\n")[0]!.slice(0, 20);
  const before = await readdir(home), refs: string[] = [];
  try {
    for (let index = 0; index < 2; index++) {
      const result = await draftText(options, { purpose: "起草 git 提交说明".repeat(16), prompt: fixturePrompt, material: "本人写的资料\nMATERIAL_BODY" },
        { plugin: formCaller, onProgress: event => { if (event.type === "started") refs.push(event.run_ref.id); } });
      assert.equal(result.text, reply, "the complete paid reply includes its extra explanation");
      assert.deepEqual(result.usage, { input: 120, output: 30 });
    }
    assert.equal(bodies.length, 2); assert.equal(new Set(refs).size, 2);
    for (const body of bodies) {
      assert.equal((body.tools ?? []).length, 0);
      assert.ok(JSON.stringify(body.system).includes(rules), "the registered instruction is the system text");
      assert.match(JSON.stringify(body.messages), /MATERIAL_BODY/);
    }
    assert.deepEqual(await readdir(home), before, "no per-draft runtime or directory is created");
    await assert.rejects(draftText(options, { purpose: "p", prompt: fixturePrompt, material: "" }, { plugin: formCaller }), { code: "actions.input_invalid" });
    assert.equal(bodies.length, 2);

    const definitions = homeAgentDefinitions(home), pluginId = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
    const plugin = { plugin_id: pluginId, declaration: coding };
    const named = { purpose: "整理材料", prompt: "coding.commit-draft", material: "UNTRUSTED_MATERIAL" };
    const key = `${pluginId}/${named.prompt}`;
    assert.equal(definitions.prompts.uses(key).length, 0);
    await assert.rejects(draftText(options, named), { code: "actions.host_context_missing" });
    await assert.rejects(draftText(options, { ...named, prompt: "missing" }, { plugin }), { code: "prompts.not_found" });
    await assert.rejects(draftText(options, named, { plugin: { ...plugin, plugin_id: "180d8725-84a4-4575-b313-1b2bc156db5b" } }), { code: "prompts.not_found" });
    for (const stop of ["cancel", "revoke"] as const) {
      const controller = new AbortController(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const pending = draftText(options, named, { plugin, signal: controller.signal, beforeDispatch: async () => {
        entered.resolve(); await release.promise; if (stop === "revoke") throw new Error("revoked");
      } });
      const rejected = assert.rejects(pending, stop === "cancel" ? { name: "AbortError" } : /revoked/);
      await entered.promise;
      if (stop === "cancel") controller.abort();
      release.resolve(); await rejected;
    }
    assert.equal(definitions.prompts.uses(key).length, 0, "rejected calls do not record prompt use");
    assert.equal(bodies.length, 2, "rejected calls do not dispatch a model");

    for (const prompt of instructions) {
      const promptKey = `${pluginId}/${prompt.prompt_id}`;
      assert.equal(definitions.prompts.view(promptKey).default_body, prompt.body);
      const edited = `User instructions for ${prompt.prompt_id}: ` + "Preserve evidence. ".repeat(240);
      definitions.prompts.save(promptKey, edited, allowedEditor("owner"));
      await draftText(options, { ...named, prompt: prompt.prompt_id }, { plugin });
      assert.match(JSON.stringify(bodies.at(-1).system), new RegExp(prompt.prompt_id));
      assert.ok(JSON.stringify(bodies.at(-1).system).includes(edited.trim()), "the whole text, up to its closing blank");
      assert.doesNotMatch(JSON.stringify(bodies.at(-1).system), /UNTRUSTED_MATERIAL/);
      assert.match(JSON.stringify(bodies.at(-1).messages), /UNTRUSTED_MATERIAL/);
      assert.deepEqual(definitions.prompts.uses(promptKey).map(use => [use.hash, use.user_revision, use.caller]), [[promptHash(prompt.body), 1, pluginId]]);
    }
    const otherHome = join(home, "another-home");
    running(otherHome);
    await draftText({ ...options, homeDirectory: otherHome }, named, { plugin });
    assert.ok(JSON.stringify(bodies.at(-1).system).includes(CODING_COMMIT_DRAFT.body.split("\n")[0]!));
    assert.doesNotMatch(JSON.stringify(bodies.at(-1).system), /User instructions/);
    assert.equal(bodies.length, 3 + instructions.length);

    // FSS-74: freeze the prompt and the same Home's language before the real authorization wait.
    const held = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), fresh = homeAgentDefinitions(otherHome);
    rememberUiLocale(otherHome, "en");
    const draft = draftText({ ...options, homeDirectory: otherHome }, named, { plugin, beforeDispatch: () => { entered.resolve(); return held.promise; } });
    await entered.promise;
    assert.equal(fresh.prompts.uses(key).length, 1, "preparation records no use while authorization is pending");
    rememberUiLocale(otherHome, "zh");
    fresh.prompts.save(key, "A later prompt edit", allowedEditor("owner"));
    held.resolve(); await draft;
    const frozen = JSON.stringify(bodies.at(-1).system);
    assert.ok(frozen.includes(CODING_COMMIT_DRAFT.body.split("\n")[0]!));
    assert.ok(frozen.includes(DRAFT_RESULT.body));
    assert.equal(frozen.split(replyLanguageLine(replyLanguage("en").name)).length, 2);
    assert.ok(!frozen.includes("A later prompt edit") && !frozen.includes(replyLanguageLine(replyLanguage("zh").name)));
    const content = bodies.at(-1).messages.at(-1).content;
    const text = typeof content === "string" ? content : content.find((part: { type: string }) => part.type === "text").text;
    assert.deepEqual(requestEnvelope(text, "draft"), { source: "draft", purpose: named.purpose, material: named.material });
    assert.deepEqual(fresh.prompts.uses(key).map(use => [use.hash, use.user_revision]), [[promptHash(CODING_COMMIT_DRAFT.body), null], [promptHash(CODING_COMMIT_DRAFT.body), null]]);

    await draftText({ ...options, homeDirectory: otherHome }, { ...named, prompt: "coding.history-summary" }, { plugin });
    const digest = JSON.stringify(bodies.at(-1).system);
    assert.ok(digest.includes(CODING_HISTORY_SUMMARY.body.split("\n")[0]!));
    assert.doesNotMatch(digest, /Reply language/, "a digest keeps the language of the conversation it sums up");
    assert.equal(fresh.prompts.uses(`${pluginId}/coding.history-summary`)[0]!.hash, promptHash(CODING_HISTORY_SUMMARY.body));

    // Decision 70: the clock ends only the wait for an answer. A draft that has come back is kept even when every 120 s clock runs
    // out while its last authority check is still pending; the caller's cancellation at that same point still drops it (C-09).
    const clocks: Array<() => void> = [], realAbortTimeout = AbortSignal.timeout, realSetTimeout = globalThis.setTimeout;
    t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
      if (milliseconds !== 120_000) return realAbortTimeout(milliseconds);
      const clock = new AbortController(); clocks.push(() => clock.abort(new DOMException("clock", "TimeoutError"))); return clock.signal;
    });
    t.mock.method(globalThis, "setTimeout", (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay !== 120_000 || !(new Error().stack ?? "").includes("createExecutionLifetime")) return realSetTimeout(callback, delay, ...args);
      clocks.push(() => callback(...args)); return realSetTimeout(() => {}, 0);
    });
    // The last authority check of a draft is the Host's own once the reply is in hand (`answered`); earlier ones, Prologue's included,
    // still count as waiting. A plain draft says how many checks there are, so the clock fires at exactly that last one.
    let checks = 0;
    await draftText(options, named, { plugin, beforeDispatch: () => { checks++; } });
    for (const stop of ["clock", "cancel"] as const) {
      const sent: number = bodies.length, usesBefore = definitions.prompts.uses(key).length, controller = new AbortController();
      let check = 0;
      const pending = draftText(options, named, { plugin, signal: controller.signal, beforeDispatch: async () => {
        if (++check < checks) return;
        assert.equal(bodies.length, sent + 1, "the last check comes after the model answered");
        if (stop === "clock") for (const fire of clocks.splice(0)) fire(); else controller.abort();
        await new Promise(resolve => setImmediate(resolve));
      } });
      if (stop === "clock") {
        assert.equal((await pending).text, reply, "an arrived draft outlives the clock");
        assert.equal(definitions.prompts.uses(key).length, usesBefore + 1);
      } else {
        await assert.rejects(pending, { name: "AbortError" });
        assert.equal(definitions.prompts.uses(key).length, usesBefore + 1, "a cancellation after the answer cannot unsend the draft");
      }
      assert.equal(bodies.length, sent + 1);
    }
    t.mock.restoreAll();
  } finally {
    await adapter.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true });
  }
});
