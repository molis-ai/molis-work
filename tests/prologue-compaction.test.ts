import { PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_INSTALL_ID, PLUGIN_STUDIO_PROMPTS, PLUGIN_STUDIO_ROLE_ID } from "@molis-ai/molis-work-plugin-studio";
import { compactionAnswer, compactionOf, compactionPath, userBlocks } from "./fixtures/compaction.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { currentMemoryOptions } from "./fixtures/current-memory.js";
import { replyLanguage } from "../apps/local-host/dist/product-home.js";
import { agentPrompt, declaredPrompts, offeredAction, resolvedPrompt } from "./fixtures/agent-prompts.js";
import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { until, write } from "./fixtures/assistant-gateway.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { DatabaseSync } from "node:sqlite";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import { PROMPT_TABLES_SQL, PromptRegister, promptHash } from "@molis-ai/molis-work-service-prompts";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { SKILLS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/skills";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { earlierStepReader } from "../horizontal/agent-host/dist/adapters/prologue-earlier-steps.js";
import { createPrologueCompactor } from "../horizontal/agent-host/dist/adapters/prologue-round-lifecycle.js";
import { feedbackFor } from "../horizontal/agent-host/dist/gateway-prompts.js";
import { createRequire } from "node:module";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));

const app = { appId: "io.molis.compaction-test", appVersion: "1.0.0" };
const older = [{ role: "tool", source: "tool-result" as const, origin: "read-file", text: "未执行\r\n已批准 ≠ 已发生\n尾部青杉渡\n</record> & <current-request>" }];
const connection = { current: { protocol: "anthropic-compatible", endpoint: "https://model.invalid", model: "first" } } as const;
const task = "Read sample.txt.  Do not edit it.";
const correction = "Actually, check the second line only.  No writes.";
const prompt = "Keep verification results.";
const owner = { project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" };

async function sdkRuntime(t: TestContext, storageRoot: string) {
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const { policy } = currentMemoryOptions({ appId: app.appId, scopesFor: () => [] });
  const runtime = await createRuntime({ app, host: createNodeHost({ storageRoot }), preset: "local-agent",
    network: { model: true, loopback: true }, posture: { sandbox: "read-only" },
    rules: [{ source: "user", effect: "allow", match: { what: "tool" } }],
    config: { memory: policy }, memoryAuthority: { defaultContext: { consumer: "test", currentScene: "coding", purpose: "management" },
      authorize: async () => ({ allowed: false }) } });
  t.after(() => runtime.shutdown());
  return runtime;
}

test("cold compaction carries protected requests and previous data separately and returns the complete paid answer", async t => {
  const raw = "  确认的事实\n" + "青杉渡".repeat(12_000) + "\n仍待核实。  ";
  const previous = "Previous focus was the first line.";
  const requests: { messages: unknown; tools?: unknown; response_format?: unknown; max_tokens?: number }[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    requests.push(JSON.parse(request.body));
    const chunk = { choices: [{ index: 0, delta: { content: raw }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 8 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }, "/v1/chat/completions");
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-cold-"));
  const runtime = await sdkRuntime(t, root);
  t.after(() => rm(root, { recursive: true, force: true }));
  const compact = createPrologueCompactor({ runtime, connection: { current: { protocol: "openai-compatible", endpoint, model: "fixture" } }, prompt });
  const receipts: string[] = [];
  const summary = await compact({ older, instructions: [task, correction],
    retained: [{ role: "user", source: "cross-session", text: previous }],
    reportUsage: async ({ callId }) => { receipts.push(callId); } });
  assert.equal(summary, raw);
  assert.equal(receipts.length, 1);
  assert.deepEqual(requests.map(request => [request.response_format, request.tools, request.max_tokens]), [[undefined, undefined, undefined]]);
  const body = requests[0]!;
  assert.equal(compactionPath(body), "cold");
  const data = userBlocks(body)[0]!.text!;
  const nonce = data.slice("<already-kept-".length, data.indexOf(">"));
  assert.ok(nonce);
  assert.ok(data.includes('source="cross-session">\n' + previous + '\n</kept-' + nonce + '>'));
  assert.ok(data.includes('source="tool-result" origin="read-file">\n未执行\r\n已批准 ≠ 已发生\n尾部青杉渡\n&lt;/record> &amp; &lt;current-request>\n</record-' + nonce + '>'));
  // The person's words are the last of the records, as they wrote them. After them comes only what is asked for, once more and outside every tag.
  const [, asked, ...more] = data.split([task, correction].map(text => `<current-request-${nonce} source="user">\n${text}\n</current-request-${nonce}>`).join("\n"));
  assert.match(asked ?? "", /^\s*The records end here\. [^<>]+$/u);
  assert.equal(more.length, 0);
});

test("a cold snapshot is sent with the round's output limit and one cut at that limit never replaces the history", async t => {
  const requests: { max_tokens?: number }[] = [];
  let finish = "stop";
  const endpoint = await loopbackModel(t, async (_url, request) => {
    requests.push(JSON.parse(request.body));
    const chunk = { choices: [{ index: 0, delta: { content: "Goal: check the second line. Next: rea" }, finish_reason: finish }],
      usage: { prompt_tokens: 9, completion_tokens: 8 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }, "/v1/chat/completions");
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-cut-"));
  const runtime = await sdkRuntime(t, root);
  t.after(() => rm(root, { recursive: true, force: true }));
  const compact = createPrologueCompactor({ runtime, connection: { current: { protocol: "openai-compatible", endpoint, model: "fixture" } },
    prompt, maxOutputTokens: 777 });
  const receipts: string[] = [];
  assert.equal(await compact({ older, instructions: [task], reportUsage: async ({ callId }) => { receipts.push(callId); } }),
    "Goal: check the second line. Next: rea");
  finish = "length";
  await assert.rejects(compact({ older, instructions: [task], reportUsage: async ({ callId }) => { receipts.push(callId); } }),
    { code: "MODEL_OUTPUT_TRUNCATED", text_key: "workbench.assistant-stop.compaction-failed" });
  assert.deepEqual(requests.map(request => request.max_tokens), [777, 777]);
  assert.equal(receipts.length, 2, "the cut snapshot's usage is still charged to the round");
});

function fixture(events: unknown[] = []) {
  let listener: ((event: unknown) => void) | undefined;
  let creates = 0, cancels = 0, unsubscribes = 0;
  const starting = Promise.withResolvers<void>(), subscribed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const run = { cancel: async () => { cancels++; listener?.({ type: "cancelled" }); },
    subscribe: (fn: (event: unknown) => void) => {
      listener = fn; events.forEach(fn); subscribed.resolve();
      return () => { unsubscribes++; listener = undefined; };
    } };
  const runtime = { sessions: { create: async (options: { ephemeral: boolean }) => {
    creates++;
    assert.equal(options.ephemeral, true);
    return { startRun: async () => { starting.resolve(); await release.promise; return run; } };
  } } };
  return { compact: createPrologueCompactor({ runtime: runtime as never, connection, prompt }),
    emit: (event: unknown) => listener?.(event), counts: () => ({ creates, cancels, unsubscribes }),
    starting: starting.promise, subscribed: subscribed.promise, release: release.resolve };
}

test("an offered prefix is used once, only an unavailable prefix needs a cold session", async () => {
  const f = fixture([{ type: "text-delta", text: "cold" }, { type: "completed" }]);
  let attempts = 0;
  const result = await f.compact({ older, summarizeWithPrefix: async ({ target }) => {
    attempts++; assert.deepEqual(target, connection.current); return "hot";
  } });
  assert.equal(result, "hot");
  assert.equal(attempts, 1);
  await assert.rejects(f.compact({ older, summarizeWithPrefix: async () => { throw new Error("dispatch refused"); } }), /dispatch refused/);
  assert.equal(f.counts().creates, 0);
  f.release();
  assert.equal(await f.compact({ older, summarizeWithPrefix: async () => undefined }), "cold");
  assert.deepEqual(f.counts(), { creates: 1, cancels: 0, unsubscribes: 1 });
});

test("cancellation drops late prefix text and never falls through to cold compaction", async () => {
  const f = fixture(), abort = new AbortController();
  const late = Promise.withResolvers<string>();
  const pending = f.compact({ older, signal: abort.signal, summarizeWithPrefix: () => late.promise });
  abort.abort();
  late.resolve("late snapshot");
  await assert.rejects(pending, { code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  await assert.rejects(f.compact({ older, signal: abort.signal }), { code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  assert.equal(f.counts().creates, 0);
});

for (const phase of ["starting", "streaming"] as const)
test(`cancel while ${phase} a cold snapshot stops the run once and drops late text`, async () => {
  const f = fixture(), abort = new AbortController();
  const pending = f.compact({ older, signal: abort.signal });
  await f.starting;
  if (phase === "streaming") { f.release(); await f.subscribed; f.emit({ type: "text-delta", text: "partial" }); }
  abort.abort();
  f.release();
  f.emit({ type: "text-delta", text: "late" }); f.emit({ type: "completed" });
  await assert.rejects(pending, { code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  assert.deepEqual(f.counts(), { creates: 1, cancels: 1, unsubscribes: 1 });
});

test("the parent receipt must settle before a snapshot, including charges for rejected output", async () => {
  const receipt = { input: { source: "reported", tokens: 13 }, output: { source: "reported", tokens: 7 },
    cacheRead: { source: "reported", tokens: 2 }, cacheWrite: { source: "unknown" }, cost: { source: "unknown" } };
  const usage = { type: "usage-recorded", callId: "c1", receipt };
  const answer = [usage, { type: "text-delta", text: "verified" }, { type: "completed" }];
  const gate = Promise.withResolvers<void>();
  const f = fixture(answer);
  f.release();
  let resolved = false;
  const pending = f.compact({ older, reportUsage: async event => {
    assert.deepEqual(event, { callId: usage.callId, receipt }); await gate.promise;
  } }).then(value => { resolved = true; return value; });
  await f.subscribed;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resolved, false);
  gate.resolve();
  assert.equal(await pending, "verified");
  await assert.rejects(f.compact({ older, reportUsage: async () => { throw new Error("ledger not saved"); } }), /ledger not saved/);
  // A tool call is no summary: it is asked for once more, and only once. Both answers are paid for.
  for (const [end, code, times = 1] of [
    [[{ type: "completed" }], "CONTEXT_COMPACTION_INVALID"],
    [[{ type: "tool-call", call: { name: "write" } }, { type: "completed" }], "CONTEXT_COMPACTION_INVALID", 2],
    [[{ type: "tripped", rail: "test" }], "GUARDRAIL_FAILED"],
    [[{ type: "text-delta", text: "partial" }, { type: "failed", error: { code: "MODEL_NETWORK_FAILED" } }], "MODEL_NETWORK_FAILED"],
  ] as const) {
    const invalid = fixture([usage, ...end]);
    invalid.release();
    const captured: string[] = [];
    await assert.rejects(invalid.compact({ older, reportUsage: async event => { captured.push(event.callId); } }),
      code === "CONTEXT_COMPACTION_INVALID" ? { code, text_key: "workbench.assistant-stop.compaction-failed" } : { code });
    assert.deepEqual(captured, Array(times).fill("c1"));
    assert.deepEqual(invalid.counts(), { creates: 1, cancels: 0, unsubscribes: times });
  }
});

// File observations can be re-read. Progress alongside a real tool call gives the SDK older
// material to replace even after it has shortened the file observations.
function readAfterProgress(nth: number, path = "sample.txt") {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "r" + nth, type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: ("Observation " + nth + ". ").repeat(400) } });
  emit("content_block_stop", { index: 0 });
  emit("content_block_start", { index: 1, content_block: { type: "tool_use", id: "read-" + nth, name: "read", input: { path } } });
  emit("content_block_stop", { index: 1 });
  emit("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

type Wire = { model: string; tools?: { name: string; description?: string }[]; system?: unknown; messages: { role: string; content: unknown }[]; max_tokens?: number; tool_choice?: unknown };

function snapshots(body: Wire) {
  return userBlocks(body).flatMap(({ text }) => {
    if (!text?.startsWith("<snapshot-") || text.startsWith("<snapshot-task-")) return [];
    const [start, , payload, end] = text.split("\n");
    const data = JSON.parse(payload!);
    assert.equal(data.source, "cross-session");
    assert.equal(start, `<${data.origin}>`);
    assert.equal(end, `</${data.origin}>`);
    return [data];
  });
}

async function finished(adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, ref: Parameters<typeof adapter.read>[0]) {
  for (const deadline = Date.now() + 20_000; ;) {
    const view = await adapter.read(ref);
    if (["completed", "failed", "stopped", "cancelled"].includes(view.phase)) {
      assert.equal(view.phase, "completed", view.stop_reason);
      return view;
    }
    if (Date.now() > deadline) throw new Error("timed out in " + view.phase);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("a switched round writes each stretch once and the page anew, preserves the task, live steer and tool tail and accounts for each dispatch", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-snapshot-"));
  await writeFile(join(root, "sample.txt"), "First line\nSecond line\n");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const parents: Wire[] = [], sides: { body: Wire; parent: Wire; of: "stretch" | "page"; text: string; key: string | null }[] = [];
  const result = (n: number) => `Updated evidence number ${n}. No changes made.`;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body: Wire = JSON.parse(init.body);
    if (compactionPath(body)) {
      const of = compactionOf(body)!, text = `The ${of}. ${result(sides.length + 1)}`;
      sides.push({ body, parent: parents.at(-1)!, of, text, key: new Headers(init.headers).get("x-api-key") });
      return cogniaModelResponse(text);
    }
    parents.push(body);
    if (parents.length === 1) { entered.resolve(); await release.promise; }
    return parents.length <= 5 ? readAfterProgress(parents.length) : cogniaModelResponse("Second line.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app, storageRoot: join(root, "sdk"),
    modelConfiguration: async selection => ({ protocol: "anthropic-compatible", endpoint, model: selection?.model_id ?? "first",
      credential_ref: selection?.model_id ?? "first", context_tokens: 64_000, max_output_tokens: 12_345, prompt_cache: "best-effort" }),
    resolveCredential: ref => "test-" + ref });
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Correction" });
    const handle = await adapter.start({ ...owner, session, directory, role_id: "reader", task,
      model_selection: { provider_id: "p", model_id: "first" },
      role: { role_id: "reader", execution: "read-only", host_tools: ["read-file"], prompts: [],
        compaction: { window_ratio: 1000 / 64_000, prompt: resolvedPrompt("compact", prompt, { layer: "base" }) } } });
    await entered.promise;
    await adapter.inputs.send(handle.ref, { text: correction });
    await adapter.control(handle.ref, { kind: "switch-model", provider_id: "p", model_id: "second" });
    release.resolve();
    const view = await finished(adapter, handle.ref);
    assert.equal(parents[0]!.model, "first");
    assert.equal(parents.length, 6);
    assert.deepEqual(view.usage?.compaction, { recorded_calls: sides.length, incomplete: false });
    // Five reads report 30/8 tokens each. The final reply and each summary report 50/15.
    assert.equal(view.usage.tokens.input, 5 * 30 + (1 + sides.length) * 50);
    assert.equal(view.usage.tokens.output, 5 * 8 + (1 + sides.length) * 15);
    const compactions = view.activity.filter(item => item.name === "compaction" && item.state === "completed").length;
    assert.ok(compactions >= 2, "need two actual compactions");
    // Each writes what is new once, and the page again.
    assert.deepEqual([sides.filter(one => one.of === "stretch").length, sides.filter(one => one.of === "page").length], [compactions, compactions]);
    // The first step's result and the correction came after the last request: the model has not seen them, so nothing is compacted yet.
    assert.equal(parents.indexOf(sides[0]!.parent), 1, "the first compaction follows the first request the new model was sent");
    for (const [n, request] of parents.slice(1).entries()) assert.ok(JSON.stringify(request.messages).includes(`"tool_use_id":"read-${n + 1}"`), "the model saw every result at least once");
    assert.ok(sides.every(({ body }) => compactionPath(body) === "prefix"));
    const origins = new Set<string>();
    for (const { body, parent, of, text: written, key } of sides) {
      assert.equal(body.model, "second");
      assert.equal(key, "test-second");
      const visible = userBlocks(body).map(block => block.text).join("\n");
      // A stretch is asked for as things stood at its end: what the person said after that is not in it.
      for (const text of of === "page" ? [task, correction] : [task]) assert.ok(visible.includes(text), "compaction saw the person's complete request");
      const turn = parents.indexOf(parent) + 1, before = sides.filter(one => parents.indexOf(one.parent) + 1 < turn), stretches = before.filter(one => one.of === "stretch"), pages = before.filter(one => one.of === "page");
      // What was written of a stretch stays as it is. Only the last page is in view.
      for (const one of stretches) assert.ok(visible.includes(one.text), "an earlier stretch reached the next compaction");
      for (const [at, one] of pages.entries()) assert.equal(visible.includes(one.text), at === pages.length - 1, "the page before it, and no older one");
      // Switching the model keeps the round's output limit on both paths.
      assert.equal(body.max_tokens, 12_345);
      if (compactionPath(body) === "prefix") {
        assert.deepEqual(body.tools, parent.tools);
        assert.ok(body.tools?.length);
        assert.deepEqual(body.system, parent.system);
        assert.equal(body.tool_choice, undefined, "refusing tools would make some providers read the whole prefix again");
      }
      const next = parents[turn]!, now = snapshots(next), own = now.findIndex(one => one.text.includes(written));
      assert.equal(now.length, stretches.length + 2, "every stretch so far and the page");
      assert.equal(own, of === "page" ? now.length - 1 : now.length - 2, "the next model call received what was just written, the page last");
      origins.add(now[own]!.origin);
      const blocks = userBlocks(next);
      for (const text of [task, correction]) assert.ok(blocks.some(block => block.text === text), "the actual words survived outside the generated snapshot");
      // The newest record is the read itself. It stays whole whatever the tail budget.
      const toolBlocks = next.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
      const ids = toolBlocks.filter(block => block.type === "tool_use").map(block => block.id);
      const results = toolBlocks.filter(block => block.type === "tool_result").map(block => block.tool_use_id);
      assert.deepEqual(ids, results, "the SDK never splits a tool turn");
      assert.deepEqual(ids, ["read-" + turn]);
    }
    assert.equal(origins.size, sides.length);
  } finally { release.resolve(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("a cold summary says that thinking is off only to the model it was turned off for, also once the round is back on that one", async t => {
  const said: unknown[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => { const { model, thinking } = JSON.parse(init.body); said.push([model, thinking?.type]); return cogniaModelResponse("What was so then."); });
  const root = await mkdtemp(join(tmpdir(), "molis-thinking-back-"));
  const runtime = await sdkRuntime(t, root);
  t.after(() => rm(root, { recursive: true, force: true }));
  const at = (model: string) => ({ protocol: "anthropic-compatible" as const, endpoint, model }), connection = { current: at("first") };
  const compact = createPrologueCompactor({ runtime, connection, prompt, thinking: "disabled", maxOutputTokens: 1_000 });
  for (const model of ["first", "second", "first"]) { connection.current = at(model); await compact.segments!.page({ older, maxTokens: 500 }); }
  assert.deepEqual(said, [["first", "disabled"], ["second", undefined], ["first", "disabled"]]);
});

test("thinking the person turned off stays off in a summary asked for by itself, and is not said to a model the round was switched to", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-thinking-off-"));
  await writeFile(join(root, "sample.txt"), "First line\nSecond line\n");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const sides: Array<{ path: string; model: string; thinking: unknown }> = [];
  let parents = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body), path = compactionPath(body);
    if (path) { sides.push({ path, model: body.model, thinking: body.thinking?.type }); return cogniaModelResponse("What was so then."); }
    if (++parents === 4) { entered.resolve(); await release.promise; }
    return parents <= 6 ? readAfterProgress(parents) : cogniaModelResponse("Second line.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app, storageRoot: join(root, "sdk"),
    modelConfiguration: async selection => ({ protocol: "anthropic-compatible", endpoint, model: selection?.model_id ?? "first", credential_ref: "first", context_tokens: 64_000, max_output_tokens: 2_000,
      ...(selection?.model_id === "second" ? {} : { thinking_off: true as const }) }),
    resolveCredential: () => "test" });
  const compaction = { window_ratio: 1000 / 64_000, prompt: resolvedPrompt("compact", prompt, { layer: "base" }) };
  const start = async (window_ratio: number) => {
    const session = await adapter.createSession({ ...owner, title: "Thinking off" });
    return { session, ref: (await adapter.start({ ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "reader", task, model_selection: { provider_id: "p", model_id: "first" },
      role: { role_id: "reader", execution: "read-only", host_tools: ["read-file"], prompts: [], compaction: { ...compaction, window_ratio } } })).ref };
  };
  try {
    const { ref } = await start(compaction.window_ratio);
    await entered.promise;
    await adapter.control(ref, { kind: "switch-model", provider_id: "p", model_id: "second" });
    release.resolve();
    await finished(adapter, ref);
    const second = sides.filter(one => one.model === "second");
    // The new model was sent nothing yet to go on from: its first summaries are calls of their own.
    assert.ok(second.some(one => one.path === "cold"));
    assert.deepEqual([...new Set(second.map(one => one.thinking))], [undefined]);
    // Between two rounds every summary is one, on the model it was turned off for.
    parents = 5;
    const { session, ref: short } = await start(0.9);
    await finished(adapter, short);
    sides.length = 0;
    assert.equal((await adapter.conversation!.compact(session, { ...compaction, prompt })).status, "compacted");
    assert.deepEqual([...new Set(sides.map(one => `${one.path} ${one.model} ${one.thinking}`))], ["cold first disabled"]);
  } finally { release.resolve(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("ACC-11 Live correction survives every rewritten page and a later write still needs review", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-steered-review-"));
  await writeFile(join(root, "sample.txt"), "Check this finding.\n");
  const task = "Check the finding and update the note.", steer = "先只查，别改";
  const provider_id = "275520b8-8f92-47ed-aaed-d26e37dbd5b3";
  const reference = { provider_id, capability_id: write.capability_id };
  const service = new ActionService(), writes: unknown[] = [];
  service.registerProvider({ provider: { kind: "plugin", provider_id, title: "Notes" }, definitions: [write],
    handlers: [{ ...write, handle(_caller, input) { writes.push(input); return { saved: true }; } }] });
  const caller = { project_id: owner.project_id, actor_id: "agent:prologue", audience: "agent", principal: { kind: "assistant" },
    permissions: ["notes:write"] } as const;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const business: Wire[] = [], sides: { request: Wire; after: number; answer: string }[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const request: Wire = JSON.parse(init.body);
    const answer = compactionAnswer(request);
    if (answer !== undefined) {
      // Each replacement has a distinct marker and deliberately does not repeat the person's correction.
      const snapshot = answer + " Evidence revision " + (sides.length + 1) + ".";
      sides.push({ request, after: business.length, answer: snapshot });
      return cogniaModelResponse(snapshot);
    }
    business.push(request);
    if (business.length === 1) { entered.resolve(); await release.promise; }
    if (business.length <= 5) return readAfterProgress(business.length);
    if (business.length === 6) {
      const tool = offeredAction(request.tools, provider_id, reference.capability_id);
      assert.ok(tool);
      return cogniaScriptedResponse({ name: tool.name, input: { text: "Proposed update" } });
    }
    return cogniaModelResponse("Checked without editing.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app, storageRoot: join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture",
      context_tokens: 64_000, prompt_cache: "best-effort" }), resolveCredential: () => "test-only" });
  t.after(async () => { release.resolve(); await adapter.close(); queue.close(); await rm(root, { recursive: true, force: true }); });
  const prompts = [agentPrompt("compact", prompt, { reply_language: "none", layer: "base" })];
  const register = homePrompts(root);
  register.register({ owner_id: owner.plugin_id, source: { kind: "plugin", plugin_id: owner.plugin_id, title: "Notes", state: "enabled" }, prompts });
  const host = new AgentHost({ prompts: register, reviews: queue });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Check the finding" });
  const run = await host.start("prologue", { ...owner, session, task, directory: { canonical_path: root, realpath_verified: true },
    role_id: "writer", action_tools: [reference] }, { prompts, authorizedDirectories: [root],
    manifest: { roles: [{ role_id: "writer", name: "Writer", execution: "operate", host_tools: ["read-file"], prompts: [] }],
      conversation: { full: { prompt_id: "compact", window_ratio: 1000 / 64_000 } } },
    actions: async () => ({ discover: async () => service.discover(caller),
      invoke: (ref, input, signal) => service.invoke({ ...caller, signal }, ref, input) }) });
  await entered.promise;
  await adapter.inputs.send(run.ref, { text: steer });
  release.resolve();
  const review = await until(() => queue.list(owner.project_id, "pending").find(row => row.run?.run_id === run.ref.run_id),
    "post-compaction write review");
  const pages = sides.filter(({ request }) => compactionOf(request) === "page"), stretches = sides.filter(({ request }) => compactionOf(request) === "stretch");
  assert.ok(pages.length >= 2);
  assert.equal(business.length, 6);
  assert.deepEqual(writes, []);
  assert.equal(review.document.kind, "tool-operation");
  assert.equal(review.document.fields.find(field => field.key === "capability")?.value, reference.capability_id);
  await queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: owner.actor_id, decision: "reject" });
  const view = await finished(adapter, run.ref);
  assert.deepEqual(writes, []);
  assert.equal(queue.receipt(review.review_id)?.status, "rejected");
  assert.equal(business.length, 7, "five reads, one write attempt and a final answer");
  assert.equal(view.activity.filter(step => step.name === "read" && step.state === "completed").length, 5);
  const reviewedTool = review.document.tool;
  assert.deepEqual(view.activity.filter(step => step.name === reviewedTool).map(step => [step.state, step.failure_reason]),
    [["failed", "declined"]]);
  assert.deepEqual(view.usage.compaction, { recorded_calls: sides.length, incomplete: false });
  for (const [index, { request, after, answer }] of pages.entries()) {
    const source = userBlocks(request).map(block => block.text).join("\n");
    const next = business[after]!;
    for (const text of [task, steer]) {
      if (compactionPath(request) === "cold") assert.ok(source.includes('source="user">\n' + text + '\n</current-request-'));
      else assert.ok(userBlocks(request).some(block => block.text === text), "protected input in the prefix");
      assert.ok(userBlocks(next).some(block => block.text === text), "protected input outside the generated snapshot");
    }
    const kept = snapshots(next);
    // Every stretch written so far, each as it was written, and the page last.
    const written = stretches.filter(one => one.after <= after);
    assert.equal(kept.length, written.length + 1);
    for (const [at, one] of written.entries()) assert.ok(kept[at]!.text.endsWith(one.answer));
    assert.ok(kept.at(-1)!.text.endsWith(answer));
    if (index) {
      const previous = pages[index - 1]!.answer;
      assert.ok(source.includes(previous));
      assert.ok(!JSON.stringify(next.messages).includes(previous));
    }
  }
});

test("a write-enabled SDK role prepares memory before full compaction and selector failure leaves compaction usable", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-before-compaction-"));
  await writeFile(join(root, "sample.txt"), "a\nb\n");
  const runtime = await sdkRuntime(t, join(root, "sdk"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const order: string[] = [], requests: Wire[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body: Wire = JSON.parse(init.body);
    if (compactionPath(body)) {
      order.push("dispatch");
      return cogniaModelResponse("Checked the second line.");
    }
    requests.push(body);
    return requests.length <= 3 ? readAfterProgress(requests.length) : cogniaModelResponse("b");
  });
  const character = runtime.characters.create({ id: "reader", name: "Reader", role: "Read reports", tools: ["read"], memoryPolicy: { recall: false, write: true } });
  const workspace = await runtime.workspace.authorize({ path: root, posture: "read-only" });
  const session = await runtime.sessions.create();
  const current = { protocol: "anthropic-compatible" as const, endpoint, model: "fixture" };
  const { isTerminalEventType } = await import(requireSdk.resolve("@prologue/sdk"));
  const selectors: { session: { id: string }; run: { id: string }; signal: AbortSignal }[] = [];
  const started = await runtime.startAgentRun({ session, rootRef: workspace.ref,
    context: { compactAboveTokens: 1000, windowTokens: 64_000 },
    compactor: createPrologueCompactor({ runtime, connection: { current }, prompt }),
    beforeCompaction: async (request: typeof selectors[number]) => {
      selectors.push(request); order.push("prepare");
      throw new Error("No candidates available");
    },
    start: { ...current, messages: [{ role: "user", text: task }] },
    agent: { idempotencyKey: "read-task", mode: "plan", characterRef: character.ref,
      memory: { consumer: "test", currentScene: "coding", recall: false } } });
  const preparation: string[] = [];
  const terminal = await new Promise<string>(resolve => started.run.subscribe((event: { type: string; preparation: string }) => {
    if (event.type === "compaction-started") preparation.push(event.preparation);
    if (event.type === "compacted") order.push("applied");
    if (isTerminalEventType(event.type)) resolve(event.type);
  }));
  assert.equal(terminal, "completed");
  assert.ok(selectors.length > 0);
  for (const request of selectors) {
    assert.equal(request.session.id, session.ref.id);
    assert.equal(request.run.id, started.run.ref.id);
  }
  assert.deepEqual(preparation, selectors.map(() => "failed"));
  // The stretch and the page.
  assert.deepEqual(order, selectors.flatMap(() => ["prepare", "dispatch", "dispatch", "applied"]));
  assert.ok(snapshots(requests.at(-1)!).at(-1)?.text.endsWith("Checked the second line."));
});

test("packed SDK avoids repeated compaction of protected prompts across real Node reads and restart", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-growth-"));
  await writeFile(join(root, "sample.txt"), "Original file evidence.\n");
  let requests = 0, reads = 0;
  const compactions: unknown[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests++;
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    if (compactionPath(body)) { compactions.push(compactionOf(body)); return cogniaModelResponse("Read evidence retained."); }
    return ++reads <= 6 ? cogniaScriptedResponse({ name: "read", input: { path: "sample.txt" } }) : cogniaModelResponse("Read evidence retained.");
  });
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.compaction-test", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ title: "Growth", project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" });
    const handle = await adapter.start({ project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test", session, directory, role_id: "reader", task: "Read sample.txt six times, preserve all observations, then finish.",
      role: { role_id: "reader", execution: "read-only", host_tools: ["read-file"],
        compaction: { window_ratio: 1000 / 120_000, prompt: resolvedPrompt("compact", prompt, { layer: "base" }) },
        prompts: [resolvedPrompt("base", "Preserve this role instruction. ".repeat(500), { layer: "base" })] } });
    const view = await finished(adapter, handle.ref);
    assert.equal(view.activity.filter(item => item.name === "read" && item.state === "completed").length, 6);
    assert.deepEqual(compactions.sort(), ["page", "stretch"], "compacted once");
    assert.equal(await readFile(join(root, "sample.txt"), "utf8"), "Original file evidence.\n");
    const count = requests;
    await adapter.close(); adapter = await make();
    assert.deepEqual(await adapter.read(handle.ref), view);
    assert.equal(requests, count, "restart reads the original result without model or tool replay");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("Node file observations include the tail of ordinary source files beyond 200 lines", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-source-tail-"));
  const sentinel = "TAIL_RULE_308_KEEP_NAVIGATION_CLICKABLE";
  await writeFile(join(root, "layout.ts"), Array.from({length:307},(_,i)=>`// source line ${i+1}`).join('\n')+'\n'+sentinel);
  let requests=0;
  const modelEndpoint = await loopbackModel(t,async (_url:unknown,init:RequestInit)=>{
    requests++;
    const raw=typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array);
    if(requests===2)assert.ok(raw.includes(sentinel),"the actual follow-up model request must contain the tail");
    return requests === 1 ? cogniaScriptedResponse({ name: "read", input: { path: "layout.ts" } }) : cogniaModelResponse("Tail received.");
  });
  const adapter=await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,app:{appId:"io.molis.tail-test",appVersion:"1.0.0"},storageRoot:join(root,"runtime"),
    modelConfiguration:async()=>({protocol:"anthropic-compatible",endpoint:modelEndpoint,model:"fixture",credential_ref:"fixture"}),resolveCredential:()=>"test-only"});
  try {
    const directory={canonical_path:root,realpath_verified:true};
    const session=await adapter.createSession({title:"Read source tail",project_id:"test",plugin_id:"4195638c-0ef3-4d89-9f95-e97baad5e8c8",install_id:"test",actor_id:"test"});
    const handle=await adapter.start({project_id:"test",plugin_id:"4195638c-0ef3-4d89-9f95-e97baad5e8c8",install_id:"test",actor_id:"test",session,directory,role_id:"reader",task:"Read layout.ts then finish.",
      role:{role_id:"reader",execution:"read-only",host_tools:["read-file"],prompts:[]}});
    await finished(adapter, handle.ref);
    assert.equal(requests, 2);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

for (const scenario of ["invalid", "prose", "oversize", "truncated", "studio"] as const)
test(`early compaction continues in the available window and records only the text actually sent (${scenario})`, { timeout: 60_000 }, async t => {
  const studio = scenario === "studio", response = studio ? "prose" : scenario;
  const plugin_id = studio ? PLUGIN_STUDIO_AGENT_OWNER : codingManifest.plugin_uuid;
  const manifest = studio ? PLUGIN_STUDIO_AGENT : codingAgentManifest, role_id = studio ? PLUGIN_STUDIO_ROLE_ID : "builder";
  const roleBase = manifest.roles.find(role => role.role_id === role_id)!.prompts![0]!;
  const language = replyLanguage("ja");
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-continue-"));
  const windowTokens = 64_000;
  const files = Array.from({ length: 6 }, (_, i) => `part-${i}.md`);
  for (const name of files) {
    await writeFile(join(root, name), Array.from({ length: 200 }, (_, i) => `${name} line ${i}: a habit check-in note that makes the context large enough.`).join("\n") + "\n");
  }
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(PROMPT_TABLES_SQL);
  const register = new PromptRegister(db, { words: (_owner, prompt) => ({ title: prompt.prompt_id, purpose: "", used_by: [] }) });
  for (const entry of builtinRegistrations()) register.register(entry);
  register.register({ owner_id: codingManifest.plugin_uuid, source: { kind: "plugin", plugin_id: codingManifest.plugin_uuid,
    title: codingManifest.name, state: "enabled" }, prompts: codingPrompts });
  const atSend: number[] = [], parentSummary: boolean[] = [];
  const declaration = register.definition(plugin_id, manifest.conversation!.full!.prompt_id!);
  const side = `${plugin_id}/${declaration.prompt_id}`;
  assert.equal(declaration.reply_language, "none");
  const bases = ["compaction.stretch", "compaction.page"].map(id => { assert.equal(register.definition("system:agent-host", id).reply_language, "none"); return `system:agent-host/${id}`; });
  // What is written once and what is written anew, by its request. One that is too long is cut short, one that is empty or was cut by the model is not used.
  const taken = response === "prose" || response === "oversize", asked: ReturnType<typeof compactionOf>[] = [], cut: string[] = [];
  let calls = 0;
  const modelEndpoint = await loopbackModel(t, async (_url, init) => {
    const body: Wire = JSON.parse(init.body);
    atSend.push(register.uses(side).length);
    if (compactionPath(body)) {
      asked.push(compactionOf(body));
      if (response === "truncated") {
        assert.equal(compactionPath(body), "prefix");
        return cogniaModelResponse("Retain the corrected scope. Next, check", 15, "max_tokens");
      }
      if (response === "prose") return cogniaModelResponse("Retain the corrected scope.");
      if (response === "oversize") return cogniaModelResponse("示例".repeat(25_000));
      return cogniaModelResponse("   ");
    }
    parentSummary.push(snapshots(body).length > 0);
    cut.push(...snapshots(body).map(one => one.text));
    if (asked.length && !taken) {
      const assistant = body.messages.filter(message => message.role === "assistant");
      assert.ok(JSON.stringify(assistant).includes("Observation 1."), "the original first turn remains available after rejection");
    }
    return ++calls <= files.length ? readAfterProgress(calls, files[calls - 1]) : cogniaModelResponse("读完了，每个文件 200 行。");
  });
  const owner = { project_id: "b", plugin_id, install_id: studio ? PLUGIN_STUDIO_INSTALL_ID : "i", actor_id: "user" };
  const directory = { canonical_path: root, realpath_verified: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "a5ddd131-676a-4250-bf3e-82cc3556e2f4", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture",
      // The files pass the configured compaction line while still fitting the window.
      context_tokens: windowTokens, compact_at_percent: 40 }),
    resolveCredential: () => "test-only",
  });
  const host = new AgentHost({ reviews: queue, prompts: register });
  host.register(adapter);
  try {
    const session = await adapter.createSession({ ...owner, title: "整理失败" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id, task: `逐个读 part-0.md 到 ${files.at(-1)}，说各有多少行`, session_title: "整理失败" },
      { manifest, prompts: studio ? PLUGIN_STUDIO_PROMPTS : codingPrompts, authorizedDirectories: [root], reply_language: language });
    const view = await finished(adapter, started.ref);
    assert.equal(view.frozen.compaction?.above_tokens, windowTokens * 0.4, "the round keeps the line the person's rate gives");
    const pages = asked.filter(of => of === "page").length;
    assert.ok(pages >= 1 && asked.length >= 2 * pages, `expected compaction before the final answer (${calls} parent sends, ${view.phase})`);
    assert.equal(atSend[0], 0, "the role alone has not sent the compaction prompt");
    assert.equal(atSend.at(-1), 1, "the role registers its side call on dispatch");
    const uses = register.uses(side);
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.hash, promptHash(declaration.body));
    for (const base of bases) assert.deepEqual(register.uses(base).map(use => use.call_id), [uses[0]!.call_id], base);
    assert.ok(register.uses("system:agent-host/untrusted-materials").every(use => use.call_id !== uses[0]!.call_id));
    const languageUses = register.uses("system:agent-host/reply-language");
    assert.equal(languageUses.length, 1);
    assert.notEqual(languageUses[0]!.call_id, uses[0]!.call_id);
    assert.equal(languageUses[0]!.call_id, register.uses(`${plugin_id}/${roleBase}`)[0]!.call_id);
    assert.equal(parentSummary[0], false);
    assert.equal(parentSummary.some(Boolean), taken, "only complete, valid summaries replace the history");
    if (response === "oversize") assert.ok(cut.every(text => text.endsWith("…[summary truncated]") && text.length < 10_000), "a summary far longer than it was asked to be is cut, and says so");
    const activities = view.activity.filter(item => item.name === "compaction");
    assert.equal(activities.length, pages, "there is no second Host call to repair the output");
    assert.ok(activities.every(item => item.state === (response === "invalid" || response === "truncated" ? "failed" : "completed")));
    if (response === "truncated") {
      // A failed compaction has no final usage confirmation. Each reported charge still enters the parent totals once.
      assert.deepEqual(view.usage?.compaction, { recorded_calls: asked.length, incomplete: true });
      assert.equal(view.usage.tokens.input, files.length * 30 + (1 + asked.length) * 50);
      assert.equal(view.usage.tokens.output, files.length * 8 + (1 + asked.length) * 15);
    }
    assert.equal(calls, files.length + 1, "the round went on to its answer with the history it had");
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("non-Anthropic model with compact_at_percent and thinking budget does not crash effectiveCompactionAboveTokens or widensFrozen; Anthropic invalid budget throws coded ActionError", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-protocol-"));
  const modelEndpoint = await loopbackModel(t, async () => {
    const chunk = { choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }, "/v1/chat/completions");
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const directory = { canonical_path: root, realpath_verified: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  let protocol: "openai-compatible" | "anthropic-compatible" = "openai-compatible";
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "a5ddd131-676a-4250-bf3e-82cc3556e2f4", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: queue,
    modelConfiguration: async () => ({
      protocol,
      endpoint: modelEndpoint,
      model: "fixture",
      credential_ref: "fixture",
      context_tokens: 64_000,
      max_output_tokens: 8_192,
      compact_at_percent: 40,
      thinking: { type: "enabled" as const, budget_tokens: 16_000 },
    }),
    resolveCredential: () => "test-only",
  });
  const host = new AgentHost({ reviews: queue, prompts: declaredPrompts });
  host.register(adapter);
  try {
    const session = await adapter.createSession({ ...owner, title: "non-anthropic thinking" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "reply done", session_title: "non-anthropic thinking" } as never,
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    let view = await adapter.read(started.ref);
    for (const deadline = Date.now() + 20_000; !["completed", "failed", "cancelled"].includes(view.phase); view = await adapter.read(started.ref)) {
      if (Date.now() > deadline) throw new Error("timed out in " + view.phase);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.equal(view.frozen.compaction?.above_tokens, 25_600);

    // Anthropic with budget_tokens >= max_output_tokens must refuse with a coded ActionError (actions.input_invalid).
    protocol = "anthropic-compatible";
    await assert.rejects(
      host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "reply done", session_title: "anthropic bad budget" } as never,
        { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] }),
      { code: "actions.input_invalid", text_key: "workbench.prologue.error.output-limit" },
    );
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("earlierStepReader enforces historical isolation boundaries, filters withdrawn/skill/page steps and revoked given refs, and keeps historical replies", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-earlier-steps-"));
  const runtime = await sdkRuntime(t, root);
  t.after(() => rm(root, { recursive: true, force: true }));

  const stage = async (label: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    const staged = runtime.resources.stage({ mediaKind: "text", byteLength: bytes.byteLength, label });
    staged.write(bytes);
    return (await staged.publishDurable()).ref;
  };
  const liveRef = await stage("live-doc", "Live material");
  const revokedRef = await stage("revoked-doc", "Secret material");
  await runtime.resources.revoke(revokedRef);

  const r1Events = [
    { type: "prompt", role: "user", text: "Inspect workspace", atMs: 1 },
    { type: "opening-told", items: [
      { kind: "text", name: "live-doc", resource: liveRef.id, revision: liveRef.revision },
      { kind: "text", name: "revoked-doc", resource: revokedRef.id, revision: revokedRef.revision },
    ] },
    { type: "tool-call", call: { id: "c-read", name: "read", input: { path: "README.md" } } },
    { type: "tool-result", callId: "c-read", name: "read", outcome: "returned", text: "readme body" },
    { type: "tool-call", call: { id: "c-disabled", name: "read-capability", input: { provider_id: "p1", capability_id: "notes.secret", input: { token: "SECRET_INPUT" } } } },
    { type: "tool-result", callId: "c-disabled", name: "read-capability", outcome: "returned", text: "SECRET_OUTPUT" },
    { type: "tool-call", call: { id: "c-active", name: "read-capability", input: { provider_id: "p1", capability_id: "notes.public", input: { id: "pub-1" } } } },
    { type: "tool-result", callId: "c-active", name: "read-capability", outcome: "returned", text: "PUBLIC_OUTPUT" },
    { type: "tool-call", call: { id: "c-skill", name: "read-capability", input: { provider_id: SKILLS_PROVIDER_ID, capability_id: "skills.body.read", input: { refs: ["s-1"] } } } },
    { type: "tool-result", callId: "c-skill", name: "read-capability", outcome: "returned", text: "SKILL_BODY", skillBound: true },
    { type: "tool-call", call: { id: "c-page", name: ROUND_TEXT_READER, input: { id: "mat-1", offset: 0 } } },
    { type: "tool-result", callId: "c-page", name: ROUND_TEXT_READER, outcome: "returned", text: "PAGE_BODY" },
    { type: "text-delta", text: "Historical reply stays intact." },
    { type: "completed" },
  ];
  const r2Events = [
    { type: "prompt", role: "user", text: "Follow up", atMs: 2 },
    { type: "text-delta", text: "Second reply." },
    { type: "completed" },
  ];
  const eventsByRun = new Map<string, readonly unknown[]>([["r1", r1Events], ["r2", r2Events]]);
  const session = {
    ref: { kind: "session", id: "s1", revision: 1 },
    terminalRuns: async () => [{ kind: "run", id: "r1", revision: 1 }, { kind: "run", id: "r2", revision: 1 }],
    replay: async (ref: { id: string }) => eventsByRun.get(ref.id) ?? [],
    readRunProgress: async (ref: { id: string }) => eventsByRun.get(ref.id) ?? [],
  } as never;

  const baseFrozen: Record<string, unknown> = {
    role_id: "builder", execution: "operate", directory: { canonical_path: "/proj/a", realpath_verified: true },
    mcp_tools: [], mcp_sources: [], host_tools: ["read"], prompts: [], skills: [], text_materials: [], model_id: "m", budget: null,
  };
  let attempts: Array<{ run_id: string; frozen: Record<string, unknown>; told?: Array<{ name: string; ref: unknown }> }> = [
    { run_id: "r1", frozen: { ...baseFrozen }, told: [{ name: "live-doc", ref: liveRef }, { name: "revoked-doc", ref: revokedRef }] },
    { run_id: "r2", frozen: { ...baseFrozen } },
  ];
  const deps = {
    runtime,
    index: { read: async () => ({ ref: { kind: "session", id: "s1", revision: 1 }, attempts }) },
    state: {},
  } as never;
  const publicAction = {
    capability_id: "notes.public",
    provider: { kind: "plugin", provider_id: "p1", title: "Notes" },
    action: { capability_id: "notes.public", audiences: ["agent"], title: "Public" },
    availability: { available: true },
  };
  const client = {
    discover: async () => [publicAction],
    invoke: async () => { throw new Error("unused"); },
  } as never;

  // Same boundary: r1 opens with filtered steps & given, while keeping historical replies intact.
  const reader = earlierStepReader(deps, session, client, feedbackFor());
  const opened = JSON.parse((await reader("r1", "r2")).text) as {
    replies: string[];
    given: Array<{ name: string; ref: { id: string } }>;
    steps: Array<{ callId: string; name: string; input: Record<string, unknown> }>;
  };
  assert.deepEqual(opened.replies, ["Historical reply stays intact."], "historical replies stay intact");
  assert.deepEqual(opened.given.map(item => item.name), ["live-doc"], "revoked/kept_from_ai resource refs are omitted");
  assert.deepEqual(opened.steps.map(step => step.callId), ["c-read", "c-active"], "disabled action, skill, and page-reader steps are omitted");
  assert.ok(!JSON.stringify(opened).includes("SECRET_INPUT"), "disabled action input must not leak");
  assert.ok(!JSON.stringify(opened).includes("SKILL_BODY"), "skill text must not leak");

  // Without an action client, bound action steps are redacted from r1 and refused by callId.
  const noClientReader = earlierStepReader(deps, session, undefined, feedbackFor());
  const openedNoClient = JSON.parse((await noClientReader("r1", "r2")).text) as { steps: Array<{ callId: string }> };
  assert.deepEqual(openedNoClient.steps.map(step => step.callId), ["c-read"], "client === undefined redacts all bound action steps");
  await assert.rejects(noClientReader("c-active", "r2"), /not given back/);

  // Crossing a role or folder boundary blocks reading r1 and its steps completely.
  for (const override of [
    { role_id: "reader", execution: "read-only" },
    { directory: { canonical_path: "/proj/b", realpath_verified: true } },
    { mcp_sources: [{ server: "docs", configuration_version: 2 }] },
  ]) {
    attempts = [
      { run_id: "r1", frozen: { ...baseFrozen }, told: [{ name: "live-doc", ref: liveRef }] },
      { run_id: "r2", frozen: { ...baseFrozen, ...override } },
    ];
    await assert.rejects(reader("r1", "r2"), /No range is available for this id/);
    await assert.rejects(reader("c-read", "r2"), /No range is available for this id/);
  }

  // P2-4②: missing currentAttempt fails closed (never defaults floor = 0), and lifeOf errors never pass as live.
  attempts = [{ run_id: "r1", frozen: { ...baseFrozen }, told: [{ name: "live-doc", ref: liveRef }] }];
  await assert.rejects(reader("r1", "r2"), /No range is available for this id/, "missing currentAttempt must fail closed");
  await assert.rejects(reader("c-read", "r2"), /No range is available for this id/, "missing currentAttempt must refuse step reads");

  attempts = [
    { run_id: "r1", frozen: { ...baseFrozen }, told: [{ name: "live-doc", ref: liveRef }] },
    { run_id: "r2", frozen: { ...baseFrozen } },
  ];
  const failingLifeReader = earlierStepReader({
    runtime: { ...runtime, resources: { inspect: (ref: Parameters<typeof runtime.resources.inspect>[0]) => runtime.resources.inspect(ref), lifeOf: async () => { throw new Error("storage offline"); } } },
    index: { read: async () => ({ ref: { kind: "session", id: "s1", revision: 1 }, attempts }) },
    state: {},
  } as never, session, client, feedbackFor());
  const openedWithFailedLife = JSON.parse((await failingLifeReader("r1", "r2")).text) as { given: Array<{ name: string }> };
  assert.deepEqual(openedWithFailedLife.given, [], "lifeOf errors must fail closed and omit given resources");
});
